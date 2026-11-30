import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const tenantTables = [
  'tenants',
  'tenant_configs',
  'api_keys',
  'otp_challenges',
  'delivery_records',
  'telegram_links',
  'telegram_link_tokens',
];

const isolationPolicies = [
  'tenants_isolation',
  'tenant_configs_isolation',
  'api_keys_isolation',
  'otp_challenges_isolation',
  'delivery_records_isolation',
  'telegram_links_isolation',
  'telegram_link_tokens_isolation',
];

async function readInitialMigration(): Promise<string> {
  return readFile(path.resolve(process.cwd(), 'migrations/0001_init.sql'), 'utf8');
}

async function readMigration(name: string): Promise<string> {
  return readFile(path.resolve(process.cwd(), 'migrations', name), 'utf8');
}

describe('initial migration', () => {
  it('creates the core tables', async () => {
    const sql = await readInitialMigration();

    for (const table of tenantTables) {
      expect(sql).toContain(`CREATE TABLE ${table}`);
    }
  });

  it('enables row-level security on every tenant-owned table', async () => {
    const sql = await readInitialMigration();

    for (const table of tenantTables) {
      expect(sql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
    }
  });

  it('defines isolation policies and an API key lookup policy', async () => {
    const sql = await readInitialMigration();

    for (const policy of isolationPolicies) {
      expect(sql).toContain(`CREATE POLICY ${policy}`);
    }

    expect(sql).toContain('CREATE POLICY api_keys_lookup');
    expect(sql).toContain("current_setting('app.tenant_id'");
    expect(sql).toContain("current_setting('app.api_key_id'");
  });

  it('defines the delivery state machine values', async () => {
    const sql = await readInitialMigration();

    for (const state of [
      'queued',
      'processing',
      'accepted',
      'sent',
      'delivered',
      'failed',
      'expired',
      'unknown',
    ]) {
      expect(sql).toContain(`'${state}'`);
    }
  });
});

describe('outbound webhook migration', () => {
  it('creates webhook tables with row-level security', async () => {
    const sql = await readMigration('0004_outbound_webhooks.sql');

    for (const table of ['webhook_endpoints', 'webhook_deliveries']) {
      expect(sql).toContain(`CREATE TABLE ${table}`);
      expect(sql).toContain(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
    }

    expect(sql).toContain('CREATE POLICY webhook_endpoints_isolation');
    expect(sql).toContain('CREATE POLICY webhook_deliveries_isolation');
    expect(sql).toContain('UNIQUE (tenant_id, endpoint_id, event_key)');
  });
});

describe('maintenance function migration', () => {
  it('defines security-definer helpers for cross-tenant jobs', async () => {
    const sql = await readMigration('0005_maintenance_functions.sql');

    for (const fn of [
      'app_due_webhook_tenants',
      'app_requeue_stale_webhook_deliveries',
      'app_delete_terminal_challenges',
      'app_delete_terminal_deliveries',
      'app_delete_webhook_deliveries',
      'app_delete_telegram_link_tokens',
    ]) {
      expect(sql).toContain(`FUNCTION ${fn}`);
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION ${fn}`);
    }
    expect(sql).toContain('SECURITY DEFINER');
    expect(sql).toContain('SET search_path = public, pg_temp');
  });
});

describe('security and retention hardening migration', () => {
  it('hardens every security-definer helper', async () => {
    const sql = await readMigration('0006_security_and_retention_hardening.sql');
    const helpers = [
      'app_due_webhook_tenants',
      'app_requeue_stale_webhook_deliveries',
      'app_delete_terminal_challenges',
      'app_delete_terminal_deliveries',
      'app_delete_webhook_deliveries',
      'app_delete_telegram_link_tokens',
    ];

    expect(sql.match(/SET search_path = pg_catalog, pg_temp/g)).toHaveLength(helpers.length);
    for (const fn of helpers) {
      expect(sql).toContain(`REVOKE ALL ON FUNCTION public.${fn}`);
    }
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.app_current_tenant_id() FROM PUBLIC');
    expect(sql).toContain('REVOKE ALL ON FUNCTION public.app_current_api_key_id() FROM PUBLIC');
  });

  it('decouples delivery retention from challenge deletion', async () => {
    const sql = await readMigration('0006_security_and_retention_hardening.sql');

    expect(sql).toContain('DROP CONSTRAINT IF EXISTS delivery_records_challenge_id_fkey');
    expect(sql).not.toContain('DROP COLUMN challenge_id');
    expect(sql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS delivery_records_tenant_provider_message_idx',
    );
    expect(sql).toContain('(tenant_id, provider, provider_message_id)');
  });

  it('clears duplicate provider ids before enforcing uniqueness', async () => {
    const sql = await readMigration('0006_security_and_retention_hardening.sql');
    const cleanup = sql.indexOf('WITH ranked_delivery_provider_ids AS');
    const uniqueIndex = sql.indexOf(
      'CREATE UNIQUE INDEX IF NOT EXISTS delivery_records_tenant_provider_message_idx',
    );

    expect(cleanup).toBeGreaterThan(-1);
    expect(cleanup).toBeLessThan(uniqueIndex);
    expect(sql).toContain('SET provider_message_id = NULL');
    expect(sql).toContain('AND ranked.duplicate_rank > 1');
    expect(sql.slice(cleanup, uniqueIndex)).not.toContain('DELETE');
  });

  it('allows relinking a chat after revocation', async () => {
    const sql = await readMigration('0006_security_and_retention_hardening.sql');

    expect(sql).toContain('DROP CONSTRAINT IF EXISTS telegram_links_tenant_id_chat_id_key');
    expect(sql).toContain(
      'CREATE UNIQUE INDEX IF NOT EXISTS telegram_links_tenant_chat_active_idx',
    );
    expect(sql).toContain("WHERE status = 'active'");
  });
});

describe('runtime role provisioning', () => {
  it('keeps maintenance helpers away from the API role', async () => {
    const sql = await readFile(
      path.resolve(process.cwd(), 'deploy/postgres/runtime-role.sql'),
      'utf8',
    );

    expect(sql).toContain("current_setting('otp.runtime_user')");
    expect(sql).toContain("current_setting('otp.worker_user')");
    expect(sql).toContain('REVOKE ALL PRIVILEGES ON TABLE _migrations');
    expect(sql).toContain('TO :"worker_user"');
    expect(sql).not.toMatch(
      /GRANT EXECUTE ON FUNCTION public\.app_delete_terminal_challenges[^;]*TO :"runtime_user"/,
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.app_current_tenant_id() TO :"runtime_user", :"worker_user"',
    );
    expect(sql).toContain(
      'GRANT EXECUTE ON FUNCTION public.app_current_api_key_id() TO :"runtime_user", :"worker_user"',
    );
    expect(sql).toMatch(
      /GRANT EXECUTE ON FUNCTION public\.app_delete_terminal_challenges\([\s\S]*?\) TO :"worker_user";/,
    );
  });
});
