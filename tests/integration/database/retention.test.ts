import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresMaintenanceStore } from '../../../src/infrastructure/database/adapters/postgres/maintenance.store.js';
import type { DatabaseHandle } from '../../../src/infrastructure/database/connection.js';
import { RetentionService } from '../../../src/modules/maintenance/retention.service.js';
import {
  createOwnerDatabase,
  deleteTenants,
  hasDatabase,
  runMigrations,
  uniqueSlug,
} from '../helpers/services.js';

describe.skipIf(!hasDatabase)('PostgreSQL retention and maintenance functions', () => {
  let owner!: DatabaseHandle;
  let tenantId = '';
  let challengeKept = '';
  let challengeDeleted = '';
  let deliveryKept = '';
  let deliveryDeleted = '';
  let tokenKept = '';
  let tokenDeleted = '';
  let webhookKept = '';
  let webhookDeleted = '';
  let webhookRequeued = '';

  beforeAll(async () => {
    owner = createOwnerDatabase();
    await runMigrations();
    tenantId = randomUUID();
    challengeKept = `ch_${randomBytes(8).toString('hex')}`;
    challengeDeleted = `ch_${randomBytes(8).toString('hex')}`;
    deliveryKept = randomUUID();
    deliveryDeleted = randomUUID();
    tokenKept = `token_${randomBytes(8).toString('hex')}`;
    tokenDeleted = `token_${randomBytes(8).toString('hex')}`;
    webhookKept = randomUUID();
    webhookDeleted = randomUUID();
    webhookRequeued = randomUUID();
    const endpointId = randomUUID();

    const now = new Date();
    const old = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);
    const future = new Date(now.getTime() + 24 * 60 * 60 * 1000);

    await owner.sql`
      INSERT INTO tenants (id, slug, name)
      VALUES (${tenantId}, ${uniqueSlug('retention')}, 'Retention Tenant')
    `;
    await owner.sql`
      INSERT INTO otp_challenges
        (id, tenant_id, channel, destination, code_hash, code_length, max_attempts,
         status, expires_at, created_at, updated_at)
      VALUES
        (${challengeKept}, ${tenantId}, 'sms', '+10000000020', 'hash-k', 6, 5,
         'pending', ${future.toISOString()}, ${old.toISOString()}, ${old.toISOString()}),
        (${challengeDeleted}, ${tenantId}, 'sms', '+10000000021', 'hash-d', 6, 5,
         'verified', ${future.toISOString()}, ${old.toISOString()}, ${old.toISOString()})
    `;
    await owner.sql`
      INSERT INTO delivery_records
        (id, tenant_id, challenge_id, channel, provider, state, attempt, max_attempts,
         idempotency_key, code_version, code_expires_at, request_at, queued_at,
         created_at, updated_at)
      VALUES
        (${deliveryKept}, ${tenantId}, ${challengeKept}, 'sms', 'fake', 'queued', 1, 3,
         ${`idem-kept-${deliveryKept}`}, 1, ${future.toISOString()}, ${old.toISOString()}, ${old.toISOString()}, ${old.toISOString()}, ${old.toISOString()}),
        (${deliveryDeleted}, ${tenantId}, ${challengeKept}, 'sms', 'fake', 'delivered', 1, 3,
         ${`idem-deleted-${deliveryDeleted}`}, 1, ${future.toISOString()}, ${old.toISOString()}, ${old.toISOString()}, ${old.toISOString()}, ${old.toISOString()})
    `;
    await owner.sql`
      INSERT INTO telegram_link_tokens
        (id, tenant_id, external_ref, token_hash, expires_at, created_at)
      VALUES
        (${randomUUID()}, ${tenantId}, 'kept', ${tokenKept}, ${future.toISOString()}, ${old.toISOString()}),
        (${randomUUID()}, ${tenantId}, 'deleted', ${tokenDeleted}, ${old.toISOString()}, ${old.toISOString()})
    `;
    await owner.sql`
      INSERT INTO webhook_endpoints (id, tenant_id, url, secret_ciphertext)
      VALUES (${endpointId}, ${tenantId}, 'https://example.test/retention', 'cipher')
    `;
    await owner.sql`
      INSERT INTO webhook_deliveries
        (id, tenant_id, endpoint_id, event_type, event_key, payload, status, attempts,
         max_attempts, next_attempt_at, created_at, updated_at)
      VALUES
        (${webhookKept}, ${tenantId}, ${endpointId}, 'otp.verified', 'kept', '{}'::jsonb,
         'pending', 1, 3, ${future.toISOString()}, ${old.toISOString()}, ${old.toISOString()}),
        (${webhookDeleted}, ${tenantId}, ${endpointId}, 'otp.verified', 'deleted', '{}'::jsonb,
         'failed', 1, 3, ${old.toISOString()}, ${old.toISOString()}, ${old.toISOString()}),
        (${webhookRequeued}, ${tenantId}, ${endpointId}, 'otp.verified', 'requeued', '{}'::jsonb,
         'delivering', 1, 3, ${old.toISOString()}, ${old.toISOString()}, ${new Date(now.getTime() - 20 * 60 * 1000).toISOString()})
    `;
  });

  afterAll(async () => {
    if (!owner) {
      return;
    }
    await deleteTenants(owner, [tenantId]);
    await owner.close();
  });

  it('deletes expired terminal rows and requeues stale webhook leases', async () => {
    const now = new Date();
    const store = new PostgresMaintenanceStore(owner);
    const retention = new RetentionService({
      store,
      now: () => now,
      policy: {
        challengeDays: 1,
        deliveryDays: 1,
        webhookDeliveryDays: 1,
        telegramTokenGraceHours: 1,
        batchSize: 100,
        maxBatches: 10,
      },
    });

    const result = await retention.run();

    expect(result).toEqual({
      challenges: 1,
      deliveries: 1,
      webhookDeliveries: 1,
      telegramTokens: 1,
      requeuedWebhookDeliveries: 1,
    });

    const challenges = await owner.sql<{ id: string }[]>`
      SELECT id FROM otp_challenges WHERE tenant_id = ${tenantId}
    `;
    expect(challenges.map((row) => row.id).sort()).toEqual([challengeKept]);

    const deliveries = await owner.sql<{ id: string }[]>`
      SELECT id FROM delivery_records WHERE tenant_id = ${tenantId}
    `;
    expect(deliveries.map((row) => row.id)).toEqual([deliveryKept]);

    const tokens = await owner.sql<{ token_hash: string }[]>`
      SELECT token_hash FROM telegram_link_tokens WHERE tenant_id = ${tenantId}
    `;
    expect(tokens.map((row) => row.token_hash)).toEqual([tokenKept]);

    const webhookRows = await owner.sql<
      { id: string; status: string; last_error: string | null; next_attempt_at: string }[]
    >`
      SELECT id, status, last_error, next_attempt_at
      FROM webhook_deliveries
      WHERE tenant_id = ${tenantId}
      ORDER BY id
    `;
    expect(webhookRows.map((row) => row.id).sort()).toEqual([webhookKept, webhookRequeued].sort());
    const requeued = webhookRows.find((row) => row.id === webhookRequeued);
    expect(requeued).toMatchObject({
      status: 'pending',
      last_error: 'worker_lease_expired',
    });
    expect(new Date(requeued?.next_attempt_at ?? '').getTime()).toBe(now.getTime());

    expect(await store.listDueWebhookTenants(now, 10)).toContain(tenantId);
  });
});
