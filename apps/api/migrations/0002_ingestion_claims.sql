-- 0002_ingestion_claims: make background ingestion safe against crashes and duplicate jobs.
--
-- * claim_id: the job currently responsible for a version. Only the job holding the claim may
--   finalize it, so a duplicate/stale job can never overwrite a newer run's result.
-- * heartbeat_at: bumped on every progress update; lets the worker find stalled versions.

ALTER TABLE document_versions
  ADD COLUMN claim_id     uuid,
  ADD COLUMN heartbeat_at timestamptz;

-- The worker's reconciler must find stalled work across ALL users, which RLS (correctly) forbids
-- the app role from doing. This narrowly-scoped SECURITY DEFINER function returns only IDs —
-- never content — of versions stuck in queued/processing, and nothing else.
CREATE FUNCTION stalled_ingestions(stale_after interval)
  RETURNS TABLE (user_id uuid, document_id uuid, version_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = public, pg_temp
AS $$
  SELECT v.user_id, v.document_id, v.id
    FROM document_versions v
   WHERE v.status IN ('queued', 'processing')
     AND coalesce(v.heartbeat_at, v.created_at) < now() - stale_after
   ORDER BY v.created_at
   LIMIT 100
$$;

REVOKE ALL ON FUNCTION stalled_ingestions(interval) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION stalled_ingestions(interval) TO app_user;
