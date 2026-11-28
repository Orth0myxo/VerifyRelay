CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE tenant_status AS ENUM ('active', 'suspended', 'disabled');
CREATE TYPE api_key_status AS ENUM ('active', 'revoked', 'expired');
CREATE TYPE otp_channel AS ENUM ('sms', 'telegram');
CREATE TYPE challenge_status AS ENUM ('pending', 'verified', 'expired', 'invalidated', 'locked');
CREATE TYPE delivery_state AS ENUM (
  'queued',
  'processing',
  'accepted',
  'sent',
  'delivered',
  'failed',
  'expired',
  'unknown'
);
CREATE TYPE telegram_link_status AS ENUM ('active', 'revoked');

CREATE OR REPLACE FUNCTION app_current_tenant_id() RETURNS uuid
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.tenant_id', true), '')::uuid
$$;

CREATE OR REPLACE FUNCTION app_current_api_key_id() RETURNS text
LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('app.api_key_id', true), '')
$$;

CREATE TABLE tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  status tenant_status NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenant_configs (
  tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  otp_length integer NOT NULL DEFAULT 6,
  otp_ttl_seconds integer NOT NULL DEFAULT 300,
  max_verify_attempts integer NOT NULL DEFAULT 5,
  resend_cooldown_seconds integer NOT NULL DEFAULT 60,
  max_resends integer NOT NULL DEFAULT 3,
  sms_enabled boolean NOT NULL DEFAULT true,
  telegram_enabled boolean NOT NULL DEFAULT false,
  primary_provider text,
  secondary_provider text,
  fallback_enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tenant_configs_otp_length_check CHECK (otp_length BETWEEN 4 AND 10),
  CONSTRAINT tenant_configs_otp_ttl_check CHECK (otp_ttl_seconds BETWEEN 60 AND 3600),
  CONSTRAINT tenant_configs_attempts_check CHECK (max_verify_attempts BETWEEN 1 AND 20),
  CONSTRAINT tenant_configs_resend_cooldown_check CHECK (resend_cooldown_seconds BETWEEN 0 AND 3600),
  CONSTRAINT tenant_configs_max_resends_check CHECK (max_resends BETWEEN 0 AND 20)
);

CREATE TABLE api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  key_id text NOT NULL UNIQUE,
  key_hash text NOT NULL UNIQUE,
  name text NOT NULL,
  scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
  status api_key_status NOT NULL DEFAULT 'active',
  last_used_at timestamptz,
  expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX api_keys_tenant_idx ON api_keys (tenant_id);

CREATE TABLE otp_challenges (
  id text PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  external_ref text,
  channel otp_channel NOT NULL,
  destination text NOT NULL,
  code_hash text NOT NULL,
  code_length integer NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL,
  resend_count integer NOT NULL DEFAULT 0,
  status challenge_status NOT NULL DEFAULT 'pending',
  expires_at timestamptz NOT NULL,
  verified_at timestamptz,
  invalidated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX otp_challenges_tenant_status_idx ON otp_challenges (tenant_id, status);
CREATE INDEX otp_challenges_tenant_external_idx ON otp_challenges (tenant_id, external_ref);
CREATE INDEX otp_challenges_expires_idx ON otp_challenges (expires_at);

CREATE TABLE delivery_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  challenge_id text NOT NULL REFERENCES otp_challenges(id) ON DELETE CASCADE,
  channel otp_channel NOT NULL,
  provider text NOT NULL,
  provider_message_id text,
  state delivery_state NOT NULL DEFAULT 'queued',
  attempt integer NOT NULL DEFAULT 1,
  idempotency_key text NOT NULL UNIQUE,
  request_at timestamptz,
  queued_at timestamptz,
  processing_at timestamptz,
  provider_request_at timestamptz,
  provider_accepted_at timestamptz,
  delivered_at timestamptz,
  failure_code text,
  failure_reason text,
  provider_response jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX delivery_records_tenant_challenge_idx ON delivery_records (tenant_id, challenge_id);
CREATE INDEX delivery_records_provider_message_idx ON delivery_records (provider_message_id);

CREATE TABLE telegram_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  external_ref text NOT NULL,
  chat_id text NOT NULL,
  status telegram_link_status NOT NULL DEFAULT 'active',
  linked_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, external_ref),
  UNIQUE (tenant_id, chat_id)
);

CREATE TABLE telegram_link_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  external_ref text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX telegram_link_tokens_expires_idx ON telegram_link_tokens (expires_at);

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_configs ENABLE ROW LEVEL SECURITY;
ALTER TABLE api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE otp_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE delivery_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE telegram_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE telegram_link_tokens ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenants_isolation ON tenants
  USING (id = app_current_tenant_id())
  WITH CHECK (id = app_current_tenant_id());

CREATE POLICY tenant_configs_isolation ON tenant_configs
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

CREATE POLICY api_keys_isolation ON api_keys
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

CREATE POLICY api_keys_lookup ON api_keys
  FOR SELECT
  USING (key_id = app_current_api_key_id());

CREATE POLICY otp_challenges_isolation ON otp_challenges
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

CREATE POLICY delivery_records_isolation ON delivery_records
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

CREATE POLICY telegram_links_isolation ON telegram_links
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());

CREATE POLICY telegram_link_tokens_isolation ON telegram_link_tokens
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
