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
