#!/bin/sh
# Runs once, on first start of an empty Postgres volume.
# Creates the least-privilege role the API connects as. It is NOT a superuser, NOT the table
# owner and has NO BYPASSRLS, so Row-Level Security policies always apply to it.
set -eu

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<-EOSQL
  CREATE ROLE app_user LOGIN PASSWORD '${APP_DB_PASSWORD}'
    NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  -- CREATE is needed because pg-boss runs "CREATE SCHEMA IF NOT EXISTS" on every start, and
  -- Postgres checks that privilege before it checks existence. It grants schema creation only:
  -- app_user still owns no user tables and cannot bypass RLS.
  GRANT CONNECT, CREATE ON DATABASE "${POSTGRES_DB}" TO app_user;
  -- pg-boss (job queue) keeps its tables in its own schema, owned by the app role.
  CREATE SCHEMA IF NOT EXISTS pgboss AUTHORIZATION app_user;
EOSQL
