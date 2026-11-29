-- Security-definer helpers for cross-tenant background jobs. The runtime role is
-- non-owner and therefore cannot bypass RLS; these functions expose only the
-- narrow queries the worker needs.

CREATE OR REPLACE FUNCTION app_due_webhook_tenants(at timestamptz, batch_size integer)
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT DISTINCT d.tenant_id
  FROM webhook_deliveries d
  WHERE d.status = 'pending' AND d.next_attempt_at <= at
  LIMIT batch_size
$$;

CREATE OR REPLACE FUNCTION app_requeue_stale_webhook_deliveries(
  stale_before timestamptz,
  at timestamptz
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  updated integer;
BEGIN
  UPDATE webhook_deliveries
  SET status = 'pending',
      next_attempt_at = at,
      last_error = 'worker_lease_expired',
      updated_at = at
  WHERE status = 'delivering' AND updated_at <= stale_before;
  GET DIAGNOSTICS updated = ROW_COUNT;
  RETURN updated;
END;
$$;

CREATE OR REPLACE FUNCTION app_delete_terminal_challenges(before timestamptz, batch_size integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  WITH victims AS (
    SELECT id FROM otp_challenges
    WHERE status <> 'pending' AND updated_at < before
    ORDER BY updated_at
    LIMIT batch_size
  )
  DELETE FROM otp_challenges c USING victims v WHERE c.id = v.id;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END;
$$;

CREATE OR REPLACE FUNCTION app_delete_terminal_deliveries(before timestamptz, batch_size integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  WITH victims AS (
    SELECT id FROM delivery_records
    WHERE state IN ('delivered', 'failed', 'expired', 'unknown') AND updated_at < before
    ORDER BY updated_at
    LIMIT batch_size
  )
  DELETE FROM delivery_records d USING victims v WHERE d.id = v.id;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END;
$$;

CREATE OR REPLACE FUNCTION app_delete_webhook_deliveries(before timestamptz, batch_size integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  WITH victims AS (
    SELECT id FROM webhook_deliveries
    WHERE status IN ('delivered', 'failed') AND updated_at < before
    ORDER BY updated_at
    LIMIT batch_size
  )
  DELETE FROM webhook_deliveries d USING victims v WHERE d.id = v.id;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END;
$$;

CREATE OR REPLACE FUNCTION app_delete_telegram_link_tokens(before timestamptz, batch_size integer)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  WITH victims AS (
    SELECT id FROM telegram_link_tokens
    WHERE expires_at < before
    ORDER BY expires_at
    LIMIT batch_size
  )
  DELETE FROM telegram_link_tokens t USING victims v WHERE t.id = v.id;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END;
$$;

GRANT EXECUTE ON FUNCTION app_due_webhook_tenants(timestamptz, integer) TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_requeue_stale_webhook_deliveries(timestamptz, timestamptz) TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_delete_terminal_challenges(timestamptz, integer) TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_delete_terminal_deliveries(timestamptz, integer) TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_delete_webhook_deliveries(timestamptz, integer) TO PUBLIC;
GRANT EXECUTE ON FUNCTION app_delete_telegram_link_tokens(timestamptz, integer) TO PUBLIC;
