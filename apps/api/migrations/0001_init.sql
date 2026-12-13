-- 0001_init: core schema, vector + keyword search indexes, and Row-Level Security.
--
-- Design notes
-- * Every user-owned table carries user_id, even when derivable through a join. That lets one
--   uniform RLS policy guard every table (R2) and lets retrieval filter without joins.
-- * Statuses are TEXT + CHECK rather than PG enums: easier to evolve in later migrations.
-- * The app connects as role app_user (no BYPASSRLS, not owner). Migrations run as owner.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS citext;

-- ---------------------------------------------------------------- auth
CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- SHA-256 of the cookie token. A database leak does not yield usable session cookies.
  token_hash   bytea NOT NULL UNIQUE,
  user_agent   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL
);
CREATE INDEX sessions_user_idx ON sessions(user_id);
CREATE INDEX sessions_expires_idx ON sessions(expires_at);

-- ---------------------------------------------------------------- documents
CREATE TABLE documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title              text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
  -- The ONLY version retrieval may read from (R3). FK added below.
  current_version_id uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_user_idx ON documents(user_id, updated_at DESC);

CREATE TABLE document_versions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id         uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version_number      integer NOT NULL CHECK (version_number > 0),
  filename            text NOT NULL,
  mime_type           text NOT NULL,
  size_bytes          bigint NOT NULL CHECK (size_bytes > 0),
  sha256              text NOT NULL,
  storage_key         text NOT NULL,
  page_count          integer,
  status              text NOT NULL DEFAULT 'queued'
                        CHECK (status IN ('queued', 'processing', 'ready', 'failed', 'superseded')),
  progress            jsonb,
  error_code          text,
  error_message       text,
  summary             text,
  topics              text[] NOT NULL DEFAULT '{}',
  suggested_questions text[] NOT NULL DEFAULT '{}',
  injection_flags     jsonb NOT NULL DEFAULT '[]',
  transcribed_pages   integer[] NOT NULL DEFAULT '{}',
  unreadable_pages    integer[] NOT NULL DEFAULT '{}',
  created_at          timestamptz NOT NULL DEFAULT now(),
  ready_at            timestamptz,
  UNIQUE (document_id, version_number),
  -- Target for the composite FK below.
  UNIQUE (id, document_id)
);
CREATE INDEX document_versions_doc_idx ON document_versions(document_id, version_number DESC);

-- current_version_id must point at a version OF THIS document — enforced by the database,
-- not by application code. If that version row is ever deleted, only current_version_id is
-- nulled (PG15+ column-list SET NULL), never documents.id.
ALTER TABLE documents
  ADD CONSTRAINT documents_current_version_fk
  FOREIGN KEY (current_version_id, id)
  REFERENCES document_versions(id, document_id)
  ON DELETE SET NULL (current_version_id)
  DEFERRABLE INITIALLY DEFERRED;

-- ---------------------------------------------------------------- chunks (+ embeddings)
CREATE TABLE chunks (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id  uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id   uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  ordinal      integer NOT NULL,
  kind         text NOT NULL CHECK (kind IN ('text', 'table', 'transcribed')),
  heading_path text[] NOT NULL DEFAULT '{}',
  page_start   integer,
  page_end     integer,
  -- What the model and the user see.
  content      text NOT NULL,
  -- content + contextual header (document title, section, page). What we embed and keyword-index.
  embed_text   text NOT NULL,
  token_count  integer NOT NULL,
  embedding    vector(1024) NOT NULL,
  tsv          tsvector GENERATED ALWAYS AS (to_tsvector('english', embed_text)) STORED,
  UNIQUE (version_id, ordinal)
);
CREATE INDEX chunks_embedding_hnsw ON chunks USING hnsw (embedding vector_cosine_ops);
CREATE INDEX chunks_tsv_gin ON chunks USING gin (tsv);
CREATE INDEX chunks_user_version_idx ON chunks(user_id, version_id);
CREATE INDEX chunks_document_idx ON chunks(document_id);

-- ---------------------------------------------------------------- chat
CREATE TABLE conversations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        text NOT NULL DEFAULT 'New conversation',
  -- NULL = all documents; otherwise answers are restricted to these.
  document_ids uuid[],
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_user_idx ON conversations(user_id, updated_at DESC);

CREATE TABLE messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user', 'assistant')),
  content         text NOT NULL,
  answer_status   text CHECK (answer_status IN
                    ('answered', 'partial', 'not_found', 'conflict', 'redacted', 'ungrounded')),
  -- Retrieval diagnostics: chunk ids, scores, model, latency, token usage. Never text.
  trace           jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conversation_idx ON messages(conversation_id, created_at);

CREATE TABLE citations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id  uuid NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- Deleting a document deletes every citation of it (R6).
  document_id uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id  uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  chunk_id    uuid REFERENCES chunks(id) ON DELETE SET NULL,
  ordinal     integer NOT NULL,
  page        integer,
  section     text,
  cited_text  text NOT NULL,
  transcribed boolean NOT NULL DEFAULT false,
  superseded  boolean NOT NULL DEFAULT false
);
CREATE INDEX citations_message_idx ON citations(message_id);
CREATE INDEX citations_document_idx ON citations(document_id);

-- ---------------------------------------------------------------- Row-Level Security (R2)
-- The API sets app.user_id per transaction (SET LOCAL via set_config(..., true)).
-- Unset => NULL => every policy evaluates to false => zero rows, never someone else's rows.
CREATE FUNCTION app_current_user_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.user_id', true), '')::uuid $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['documents', 'document_versions', 'chunks', 'conversations', 'messages', 'citations']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id())',
      t || '_owner_only', t);
  END LOOP;
END $$;

-- ---------------------------------------------------------------- privileges for the app role
-- (The role itself is created outside migrations: docker/postgres-init for local, the hosting
-- provider's console for deployments — role passwords never live in migration files.)
GRANT USAGE ON SCHEMA public TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  users, sessions, documents, document_versions, chunks, conversations, messages, citations
  TO app_user;
GRANT EXECUTE ON FUNCTION app_current_user_id() TO app_user;
