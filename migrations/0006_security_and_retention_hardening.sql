-- Security and retention hardening.
--
-- Maintenance helpers are SECURITY DEFINER because they intentionally operate
-- across tenants. They must not be executable by PUBLIC or by the API runtime
-- role; only the worker role may call them. The bodies below also remove the
-- writable public schema from the definer search path.

CREATE OR REPLACE FUNCTION public.app_due_webhook_tenants(at timestamptz, batch_size integer)
RETURNS TABLE (tenant_id uuid)
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
  SELECT DISTINCT d.tenant_id
  FROM public.webhook_deliveries d
  WHERE d.status = 'pending' AND d.next_attempt_at <= at
  LIMIT batch_size
$$;

CREATE OR REPLACE FUNCTION public.app_requeue_stale_webhook_deliveries(
  stale_before timestamptz,
  at timestamptz
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  updated integer;
BEGIN
  UPDATE public.webhook_deliveries
  SET status = 'pending',
      next_attempt_at = at,
      last_error = 'worker_lease_expired',
      updated_at = at
  WHERE status = 'delivering' AND updated_at <= stale_before;
  GET DIAGNOSTICS updated = ROW_COUNT;
  RETURN updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_delete_terminal_challenges(
  before timestamptz,
  batch_size integer
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  WITH victims AS (
    SELECT id FROM public.otp_challenges
    WHERE status <> 'pending' AND updated_at < before
    ORDER BY updated_at
    LIMIT batch_size
  )
  DELETE FROM public.otp_challenges c USING victims v WHERE c.id = v.id;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_delete_terminal_deliveries(
  before timestamptz,
  batch_size integer
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  WITH victims AS (
    SELECT id FROM public.delivery_records
    WHERE state IN ('delivered', 'failed', 'expired', 'unknown') AND updated_at < before
    ORDER BY updated_at
    LIMIT batch_size
  )
  DELETE FROM public.delivery_records d USING victims v WHERE d.id = v.id;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_delete_webhook_deliveries(
  before timestamptz,
  batch_size integer
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  WITH victims AS (
    SELECT id FROM public.webhook_deliveries
    WHERE status IN ('delivered', 'failed') AND updated_at < before
    ORDER BY updated_at
    LIMIT batch_size
  )
  DELETE FROM public.webhook_deliveries d USING victims v WHERE d.id = v.id;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END;
$$;

CREATE OR REPLACE FUNCTION public.app_delete_telegram_link_tokens(
  before timestamptz,
  batch_size integer
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
  deleted integer;
BEGIN
  WITH victims AS (
    SELECT id FROM public.telegram_link_tokens
    WHERE expires_at < before
    ORDER BY expires_at
    LIMIT batch_size
  )
  DELETE FROM public.telegram_link_tokens t USING victims v WHERE t.id = v.id;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  RETURN deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.app_due_webhook_tenants(timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_requeue_stale_webhook_deliveries(
  timestamptz,
  timestamptz
) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_delete_terminal_challenges(timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_delete_terminal_deliveries(timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_delete_webhook_deliveries(timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_delete_telegram_link_tokens(timestamptz, integer) FROM PUBLIC;

-- These helpers are only used by RLS policies. Grant them explicitly to the
-- runtime roles during provisioning instead of relying on PUBLIC execute.
REVOKE ALL ON FUNCTION public.app_current_tenant_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.app_current_api_key_id() FROM PUBLIC;

-- Delivery records are retained longer than their originating challenges. Keep
-- the historical challenge id, but remove the cascading foreign key so deleting
-- an expired challenge cannot delete a still-retained delivery.
ALTER TABLE public.delivery_records
  DROP CONSTRAINT IF EXISTS delivery_records_challenge_id_fkey;

COMMENT ON COLUMN public.delivery_records.challenge_id IS
  'Historical challenge id; intentionally not a foreign key because deliveries outlive challenges.';

-- Older deployments allowed duplicate provider message ids. Keep every delivery
-- record for audit/retention, but clear the duplicate provider id on all but the
-- newest row before enforcing the uniqueness invariant below.
WITH ranked_delivery_provider_ids AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY tenant_id, provider, provider_message_id
           ORDER BY updated_at DESC, created_at DESC, id DESC
         ) AS duplicate_rank
  FROM public.delivery_records
  WHERE provider_message_id IS NOT NULL
)
UPDATE public.delivery_records AS delivery
SET provider_message_id = NULL
FROM ranked_delivery_provider_ids AS ranked
WHERE delivery.id = ranked.id
  AND ranked.duplicate_rank > 1;

-- Provider message ids are only unique within a provider for a tenant.
CREATE UNIQUE INDEX IF NOT EXISTS delivery_records_tenant_provider_message_idx
  ON public.delivery_records (tenant_id, provider, provider_message_id)
  WHERE provider_message_id IS NOT NULL;

-- A chat may have historical revoked links, but only one active link per tenant.
ALTER TABLE public.telegram_links
  DROP CONSTRAINT IF EXISTS telegram_links_tenant_id_chat_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS telegram_links_tenant_chat_active_idx
  ON public.telegram_links (tenant_id, chat_id)
  WHERE status = 'active';
