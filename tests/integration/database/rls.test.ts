import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseHandle } from '../../../src/infrastructure/database/connection.js';
import {
  createOwnerDatabase,
  createRlsContext,
  deleteTenants,
  dropRlsContext,
  hasDatabase,
  runMigrations,
  uniqueSlug,
} from '../helpers/services.js';
import type { RlsContext } from '../helpers/services.js';

const TENANT_TABLES = [
  'tenants',
  'tenant_configs',
  'api_keys',
  'otp_challenges',
  'delivery_records',
  'telegram_links',
  'telegram_link_tokens',
  'webhook_endpoints',
  'webhook_deliveries',
] as const;

describe.skipIf(!hasDatabase)('PostgreSQL row-level security', () => {
  let owner!: DatabaseHandle;
  let rls: RlsContext | undefined;
  let tenantA = '';
  let tenantB = '';
  let keyIdA = '';
  let keyIdB = '';
  let challengeB = '';

  beforeAll(async () => {
    owner = createOwnerDatabase();
    await runMigrations();
    tenantA = randomUUID();
    tenantB = randomUUID();
    keyIdA = `key_a_${randomBytes(6).toString('hex')}`;
    keyIdB = `key_b_${randomBytes(6).toString('hex')}`;
    challengeB = `ch_${randomBytes(8).toString('hex')}`;

    const now = new Date();
    const expiresAt = new Date(now.getTime() + 300_000);
    const endpointA = randomUUID();
    const endpointB = randomUUID();
    const challengeA = `ch_${randomBytes(8).toString('hex')}`;

    await owner.sql`
      INSERT INTO tenants (id, slug, name) VALUES
        (${tenantA}, ${uniqueSlug('rls-a')}, 'RLS Tenant A'),
        (${tenantB}, ${uniqueSlug('rls-b')}, 'RLS Tenant B')
    `;
    await owner.sql`
      INSERT INTO tenant_configs (tenant_id) VALUES (${tenantA}), (${tenantB})
    `;
    await owner.sql`
      INSERT INTO api_keys (tenant_id, key_id, key_hash, name) VALUES
        (${tenantA}, ${keyIdA}, ${randomBytes(32).toString('hex')}, 'A key'),
        (${tenantB}, ${keyIdB}, ${randomBytes(32).toString('hex')}, 'B key')
    `;
    await owner.sql`
      INSERT INTO otp_challenges
        (id, tenant_id, channel, destination, code_hash, code_length, max_attempts, expires_at)
      VALUES
        (${challengeA}, ${tenantA}, 'sms', '+10000000001', 'hash-a', 6, 5, ${expiresAt.toISOString()}),
        (${challengeB}, ${tenantB}, 'sms', '+10000000002', 'hash-b', 6, 5, ${expiresAt.toISOString()})
    `;
    await owner.sql`
      INSERT INTO delivery_records
        (tenant_id, challenge_id, channel, provider, idempotency_key)
      VALUES
        (${tenantA}, ${challengeA}, 'sms', 'fake', ${`idem-a-${challengeA}`}),
        (${tenantB}, ${challengeB}, 'sms', 'fake', ${`idem-b-${challengeB}`})
    `;
    await owner.sql`
      INSERT INTO telegram_links (tenant_id, external_ref, chat_id) VALUES
        (${tenantA}, 'user-a', 'chat-a'),
        (${tenantB}, 'user-b', 'chat-b')
    `;
    await owner.sql`
      INSERT INTO telegram_link_tokens (tenant_id, external_ref, token_hash, expires_at) VALUES
        (${tenantA}, 'user-a', ${`token-a-${challengeA}`}, ${expiresAt.toISOString()}),
        (${tenantB}, 'user-b', ${`token-b-${challengeB}`}, ${expiresAt.toISOString()})
    `;
    await owner.sql`
      INSERT INTO webhook_endpoints (id, tenant_id, url, secret_ciphertext) VALUES
        (${endpointA}, ${tenantA}, 'https://example.test/a', 'cipher-a'),
        (${endpointB}, ${tenantB}, 'https://example.test/b', 'cipher-b')
    `;
    await owner.sql`
      INSERT INTO webhook_deliveries
        (tenant_id, endpoint_id, event_type, event_key, payload)
      VALUES
        (${tenantA}, ${endpointA}, 'otp.verified', 'event-a', '{}'::jsonb),
        (${tenantB}, ${endpointB}, 'otp.verified', 'event-b', '{}'::jsonb)
    `;

    rls = await createRlsContext(owner);
  });

  afterAll(async () => {
    if (!owner) {
      return;
    }
    await dropRlsContext(owner, rls);
    await deleteTenants(owner, [tenantA, tenantB]);
    await owner.close();
  });

  it('enables row-level security on every tenant-owned table', async () => {
    const rows = await owner.sql<{ relname: string; relrowsecurity: boolean }[]>`
      SELECT relname, relrowsecurity
      FROM pg_class
      WHERE relnamespace = 'public'::regnamespace
    `;

    for (const table of TENANT_TABLES) {
      expect(rows.find((row) => row.relname === table)?.relrowsecurity, table).toBe(true);
    }
  });

  it('only returns rows for the configured tenant', async () => {
    if (!rls) {
      throw new Error('RLS context was not initialized');
    }

    await rls.handle.sql`SELECT set_config('app.tenant_id', ${tenantA}, false)`;
    await rls.handle.sql`SELECT set_config('app.api_key_id', '', false)`;

    for (const table of TENANT_TABLES) {
      const rows = await rls.handle.sql.unsafe(`SELECT count(*)::int AS count FROM ${table}`);
      expect(rows[0]?.count, table).toBe(1);
    }

    const foreign = await rls.handle.sql`
      SELECT id FROM otp_challenges WHERE id = ${challengeB}
    `;
    expect(foreign).toHaveLength(0);
  });

  it('blocks cross-tenant inserts at the database boundary', async () => {
    if (!rls) {
      throw new Error('RLS context was not initialized');
    }

    await rls.handle.sql`SELECT set_config('app.tenant_id', ${tenantA}, false)`;

    await expect(
      rls.handle.sql`
        INSERT INTO tenants (id, slug, name)
        VALUES (${randomUUID()}, ${uniqueSlug('rls-blocked')}, 'Blocked tenant')
      `,
    ).rejects.toThrow(/row-level security|violates/i);

    await expect(
      rls.handle.sql`
        INSERT INTO otp_challenges
          (id, tenant_id, channel, destination, code_hash, code_length, max_attempts, expires_at)
        VALUES
          (${randomUUID()}, ${tenantB}, 'sms', '+10000000003', 'hash-x', 6, 5, ${new Date().toISOString()})
      `,
    ).rejects.toThrow(/row-level security|violates/i);
  });

  it('allows API-key lookup only for the configured key id', async () => {
    if (!rls) {
      throw new Error('RLS context was not initialized');
    }

    await rls.handle.sql`SELECT set_config('app.tenant_id', '', false)`;
    await rls.handle.sql`SELECT set_config('app.api_key_id', ${keyIdA}, false)`;

    const keyA = await rls.handle.sql<{ key_id: string }[]>`SELECT key_id FROM api_keys`;
    expect(keyA.map((row) => row.key_id)).toEqual([keyIdA]);

    await rls.handle.sql`SELECT set_config('app.api_key_id', ${keyIdB}, false)`;
    const keyB = await rls.handle.sql<{ key_id: string }[]>`SELECT key_id FROM api_keys`;
    expect(keyB.map((row) => row.key_id)).toEqual([keyIdB]);

    await rls.handle.sql`SELECT set_config('app.api_key_id', '', false)`;
    const none = await rls.handle.sql`SELECT key_id FROM api_keys`;
    expect(none).toHaveLength(0);
  });
});
