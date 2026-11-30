import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresApiKeyStore } from '../../../src/infrastructure/database/adapters/postgres/api-key.store.js';
import { PostgresChallengeStore } from '../../../src/infrastructure/database/adapters/postgres/challenge.store.js';
import { PostgresDeliveryStore } from '../../../src/infrastructure/database/adapters/postgres/delivery.store.js';
import { PostgresTelegramLinkStore } from '../../../src/infrastructure/database/adapters/postgres/telegram-link.store.js';
import { PostgresTenantStore } from '../../../src/infrastructure/database/adapters/postgres/tenant.store.js';
import { PostgresWebhookStore } from '../../../src/infrastructure/database/adapters/postgres/webhook.store.js';
import type { DatabaseHandle } from '../../../src/infrastructure/database/connection.js';
import { TenantService } from '../../../src/modules/tenants/tenant.service.js';
import { toTenantConfigInput } from '../../../src/modules/tenants/types.js';
import {
  createOwnerDatabase,
  deleteTenants,
  hasDatabase,
  runMigrations,
  uniqueName,
  uniqueSlug,
} from '../helpers/services.js';

describe.skipIf(!hasDatabase)('PostgreSQL stores', () => {
  let owner!: DatabaseHandle;
  let tenantA = '';
  let tenantB = '';
  let keyId = '';
  let tenants: PostgresTenantStore;
  let apiKeys: PostgresApiKeyStore;
  let challenges: PostgresChallengeStore;
  let deliveries: PostgresDeliveryStore;
  let telegramLinks: PostgresTelegramLinkStore;
  let webhooks: PostgresWebhookStore;

  beforeAll(async () => {
    owner = createOwnerDatabase();
    await runMigrations();
    tenants = new PostgresTenantStore(owner);
    apiKeys = new PostgresApiKeyStore(owner);
    challenges = new PostgresChallengeStore(owner);
    deliveries = new PostgresDeliveryStore(owner);
    telegramLinks = new PostgresTelegramLinkStore(owner);
    webhooks = new PostgresWebhookStore(owner);

    const service = new TenantService({ tenants, apiKeys });
    const createdA = await service.createTenant({
      slug: uniqueSlug('store-a'),
      name: 'Store Tenant A',
    });
    const createdB = await service.createTenant({
      slug: uniqueSlug('store-b'),
      name: 'Store Tenant B',
    });
    tenantA = createdA.tenant.id;
    tenantB = createdB.tenant.id;

    await service.updateConfig(tenantA, { primaryProvider: 'fake', smsEnabled: true });
    const issued = await service.issueApiKey(tenantA, { name: 'integration' });
    keyId = issued.record.keyId;
  });

  afterAll(async () => {
    if (!owner) {
      return;
    }
    await deleteTenants(owner, [tenantA, tenantB]);
    await owner.close();
  });

  it('round-trips tenants, configuration and API keys', async () => {
    const tenant = await tenants.findTenantById(tenantA);
    expect(tenant).toMatchObject({ id: tenantA, name: 'Store Tenant A', status: 'active' });

    const config = await tenants.getConfig(tenantA);
    expect(config).not.toBeNull();
    if (!config) {
      throw new Error('Tenant config missing');
    }
    expect(config.primaryProvider).toBe('fake');

    const updated = await tenants.upsertConfig(
      tenantA,
      { ...toTenantConfigInput(config), otpLength: 8 },
      new Date(),
    );
    expect(updated.otpLength).toBe(8);

    const key = await apiKeys.findByKeyId(keyId);
    expect(key).toMatchObject({ tenantId: tenantA, status: 'active' });
    expect(await apiKeys.findByKeyId(`missing_${keyId}`)).toBeNull();

    const touchedAt = new Date();
    await apiKeys.touchLastUsed(tenantA, keyId, touchedAt);
    expect((await apiKeys.findByKeyId(keyId))?.lastUsedAt).toEqual(touchedAt);

    expect(await apiKeys.listByTenant(tenantB)).toHaveLength(0);
    expect(await apiKeys.revoke(tenantA, keyId, touchedAt)).toBe(true);
    expect((await apiKeys.findByKeyId(keyId))?.status).toBe('revoked');
  });

  it('enforces challenge lifecycle transitions and tenant isolation', async () => {
    const now = new Date();
    const future = new Date(now.getTime() + 300_000);
    const challenge = await challenges.create({
      id: `ch_${uniqueName('store')}`,
      tenantId: tenantA,
      externalRef: 'user-1',
      channel: 'sms',
      destination: '+10000000001',
      codeHash: 'hash-1',
      codeLength: 6,
      maxAttempts: 2,
      expiresAt: future,
      now,
    });

    expect(challenge).toMatchObject({ tenantId: tenantA, status: 'pending', attempts: 0 });
    expect(await challenges.findById(tenantB, challenge.id)).toBeNull();
    expect(await challenges.invalidateActive(tenantA, { externalRef: 'user-1' }, now)).toBe(1);
    expect((await challenges.findById(tenantA, challenge.id))?.status).toBe('invalidated');

    const attempts = await challenges.create({
      id: `ch_${uniqueName('attempts')}`,
      tenantId: tenantA,
      externalRef: 'user-2',
      channel: 'sms',
      destination: '+10000000002',
      codeHash: 'hash-2',
      codeLength: 6,
      maxAttempts: 2,
      expiresAt: future,
      now,
    });
    expect(await challenges.incrementAttempts(tenantA, attempts.id, now)).toMatchObject({
      attempts: 1,
      status: 'pending',
    });
    expect(await challenges.incrementAttempts(tenantA, attempts.id, now)).toMatchObject({
      attempts: 2,
      status: 'locked',
    });
    expect(await challenges.incrementAttempts(tenantB, attempts.id, now)).toBeNull();

    const verifiable = await challenges.create({
      id: `ch_${uniqueName('verify')}`,
      tenantId: tenantA,
      externalRef: null,
      channel: 'sms',
      destination: '+10000000003',
      codeHash: 'hash-3',
      codeLength: 6,
      maxAttempts: 5,
      expiresAt: future,
      now,
    });
    expect(await challenges.markVerified(tenantA, verifiable.id, now)).toBe(true);
    expect((await challenges.findById(tenantA, verifiable.id))?.status).toBe('verified');
    expect(await challenges.markVerified(tenantB, verifiable.id, now)).toBe(false);

    const expired = await challenges.create({
      id: `ch_${uniqueName('expired')}`,
      tenantId: tenantA,
      externalRef: null,
      channel: 'sms',
      destination: '+10000000004',
      codeHash: 'hash-4',
      codeLength: 6,
      maxAttempts: 5,
      expiresAt: new Date(now.getTime() - 1_000),
      now,
    });
    expect(await challenges.markExpired(tenantA, expired.id, now)).toBe(true);

    const invalidatable = await challenges.create({
      id: `ch_${uniqueName('invalidate')}`,
      tenantId: tenantA,
      externalRef: null,
      channel: 'sms',
      destination: '+10000000005',
      codeHash: 'hash-5',
      codeLength: 6,
      maxAttempts: 5,
      expiresAt: future,
      now,
    });
    expect(await challenges.markInvalidated(tenantA, invalidatable.id, now)).toBe(true);

    const replaceable = await challenges.create({
      id: `ch_${uniqueName('replace')}`,
      tenantId: tenantA,
      externalRef: null,
      channel: 'sms',
      destination: '+10000000006',
      codeHash: 'hash-6',
      codeLength: 6,
      maxAttempts: 5,
      expiresAt: future,
      now,
    });
    const replaced = await challenges.replaceCode(tenantA, replaceable.id, {
      codeHash: 'hash-7',
      expiresAt: new Date(future.getTime() + 1_000),
      now,
    });
    expect(replaced).toMatchObject({ codeHash: 'hash-7', codeVersion: 2, resendCount: 1 });
  });

  it('walks delivery states and deduplicates by idempotency key', async () => {
    const now = new Date();
    const future = new Date(now.getTime() + 300_000);
    const challenge = await challenges.create({
      id: `ch_${uniqueName('delivery')}`,
      tenantId: tenantA,
      externalRef: null,
      channel: 'sms',
      destination: '+10000000010',
      codeHash: 'hash-d',
      codeLength: 6,
      maxAttempts: 5,
      expiresAt: future,
      now,
    });
    const idempotencyKey = uniqueName('idem');

    const created = await deliveries.create({
      id: randomUUID(),
      tenantId: tenantA,
      challengeId: challenge.id,
      channel: 'sms',
      provider: 'fake',
      idempotencyKey,
      codeVersion: 1,
      codeExpiresAt: future,
      maxAttempts: 3,
      now,
    });
    expect(created.created).toBe(true);
    expect(created.record.state).toBe('queued');

    const duplicate = await deliveries.create({
      id: randomUUID(),
      tenantId: tenantA,
      challengeId: challenge.id,
      channel: 'sms',
      provider: 'fake',
      idempotencyKey,
      codeVersion: 1,
      codeExpiresAt: future,
      maxAttempts: 3,
      now,
    });
    expect(duplicate.created).toBe(false);
    expect(duplicate.record.id).toBe(created.record.id);
    expect(await deliveries.findById(tenantB, created.record.id)).toBeNull();

    expect(await deliveries.markProcessing(tenantA, created.record.id, now)).toMatchObject({
      state: 'processing',
    });
    expect(
      await deliveries.markAccepted(tenantA, created.record.id, {
        providerMessageId: 'msg-1',
        providerResponse: { ok: true },
        at: now,
      }),
    ).toMatchObject({ state: 'accepted', providerMessageId: 'msg-1' });
    expect(await deliveries.markSent(tenantA, created.record.id, now)).toMatchObject({
      state: 'sent',
    });
    expect(await deliveries.markDelivered(tenantA, created.record.id, now)).toMatchObject({
      state: 'delivered',
    });
    expect(await deliveries.findByProviderMessageId(tenantA, 'fake', 'msg-1')).toMatchObject({
      id: created.record.id,
    });
    expect(await deliveries.findByProviderMessageId(tenantB, 'fake', 'msg-1')).toBeNull();
  });

  it('schedules retries and records terminal failures', async () => {
    const now = new Date();
    const future = new Date(now.getTime() + 300_000);
    const challenge = await challenges.create({
      id: `ch_${uniqueName('failure')}`,
      tenantId: tenantA,
      externalRef: null,
      channel: 'sms',
      destination: '+10000000011',
      codeHash: 'hash-f',
      codeLength: 6,
      maxAttempts: 5,
      expiresAt: future,
      now,
    });

    async function createDelivery() {
      return deliveries.create({
        id: randomUUID(),
        tenantId: tenantA,
        challengeId: challenge.id,
        channel: 'sms',
        provider: 'fake',
        idempotencyKey: uniqueName('idem'),
        codeVersion: 1,
        codeExpiresAt: future,
        maxAttempts: 3,
        now,
      });
    }

    const retryable = await createDelivery();
    await deliveries.markProcessing(tenantA, retryable.record.id, now);
    expect(
      await deliveries.scheduleRetry(tenantA, retryable.record.id, {
        nextAttemptAt: future,
        failureCode: 'provider_busy',
        failureReason: 'Try later',
        at: now,
      }),
    ).toMatchObject({ state: 'queued', attempt: 2, failureCode: 'provider_busy' });

    const failed = await createDelivery();
    expect(
      await deliveries.markFailed(tenantA, failed.record.id, {
        code: 'provider_rejected',
        reason: 'Rejected',
        at: now,
      }),
    ).toMatchObject({ state: 'failed', failureCode: 'provider_rejected' });

    const expired = await createDelivery();
    expect(
      await deliveries.markExpired(tenantA, expired.record.id, {
        code: 'code_expired',
        reason: 'Expired',
        at: now,
      }),
    ).toMatchObject({ state: 'expired' });

    const unknown = await createDelivery();
    await deliveries.markProcessing(tenantA, unknown.record.id, now);
    expect(
      await deliveries.markUnknown(tenantA, unknown.record.id, {
        code: 'provider_timeout',
        reason: 'Timeout',
        at: now,
      }),
    ).toMatchObject({ state: 'unknown' });

    expect(await deliveries.markProcessing(tenantB, failed.record.id, now)).toBeNull();
  });

  it('consumes Telegram link tokens once and isolates links by tenant', async () => {
    const now = new Date();
    const future = new Date(now.getTime() + 300_000);
    const token = await telegramLinks.createLinkToken({
      id: randomUUID(),
      tenantId: tenantA,
      externalRef: 'tg-user',
      tokenHash: uniqueName('token'),
      expiresAt: future,
      now,
    });

    const link = await telegramLinks.consumeLinkToken({
      tenantId: tenantA,
      tokenHash: token.tokenHash,
      chatId: 'chat-1',
      at: now,
    });
    expect(link).toMatchObject({ tenantId: tenantA, externalRef: 'tg-user', status: 'active' });
    expect(
      await telegramLinks.consumeLinkToken({
        tenantId: tenantA,
        tokenHash: token.tokenHash,
        chatId: 'chat-1',
        at: now,
      }),
    ).toBeNull();
    expect(await telegramLinks.findActiveLink(tenantA, 'tg-user')).toMatchObject({
      chatId: 'chat-1',
    });
    expect(await telegramLinks.findActiveLink(tenantB, 'tg-user')).toBeNull();
    expect(await telegramLinks.revokeLink(tenantA, 'tg-user', now)).toMatchObject({
      status: 'revoked',
    });
    expect(await telegramLinks.revokeLink(tenantA, 'tg-user', now)).toBeNull();
  });

  it('creates, claims and transitions outbound webhook deliveries', async () => {
    const now = new Date();
    const future = new Date(now.getTime() + 300_000);
    const endpoint = await webhooks.createEndpoint({
      id: randomUUID(),
      tenantId: tenantA,
      url: 'https://example.test/hook',
      secretCiphertext: 'cipher',
      now,
    });

    expect(await webhooks.findEndpoint(tenantB, endpoint.id)).toBeNull();
    expect(await webhooks.listActiveEndpoints(tenantA)).toHaveLength(1);

    const created = await webhooks.createDelivery({
      id: randomUUID(),
      tenantId: tenantA,
      endpointId: endpoint.id,
      eventType: 'otp.verified',
      eventKey: uniqueName('event'),
      payload: { challengeId: 'ch_1' },
      maxAttempts: 3,
      now,
    });
    expect(created.created).toBe(true);

    const duplicate = await webhooks.createDelivery({
      id: randomUUID(),
      tenantId: tenantA,
      endpointId: endpoint.id,
      eventType: 'otp.verified',
      eventKey: created.delivery.eventKey,
      payload: { challengeId: 'ch_1' },
      maxAttempts: 3,
      now,
    });
    expect(duplicate.created).toBe(false);
    expect(duplicate.delivery.id).toBe(created.delivery.id);

    expect(await webhooks.listDueTenantIds(now, 10)).toContain(tenantA);
    const claimed = await webhooks.claimDue(tenantA, now, 10);
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({ id: created.delivery.id, status: 'delivering' });
    expect(await webhooks.claimDue(tenantB, now, 10)).toHaveLength(0);

    expect(await webhooks.markDelivered(tenantA, created.delivery.id, now)).toMatchObject({
      status: 'delivered',
    });

    const retryable = await webhooks.createDelivery({
      id: randomUUID(),
      tenantId: tenantA,
      endpointId: endpoint.id,
      eventType: 'otp.verified',
      eventKey: uniqueName('event'),
      payload: {},
      maxAttempts: 3,
      now,
    });
    await webhooks.claimDue(tenantA, now, 10);
    expect(
      await webhooks.scheduleRetry(tenantA, retryable.delivery.id, {
        nextAttemptAt: future,
        error: 'retry',
        at: now,
      }),
    ).toMatchObject({ status: 'pending', lastError: 'retry' });

    const failing = await webhooks.createDelivery({
      id: randomUUID(),
      tenantId: tenantA,
      endpointId: endpoint.id,
      eventType: 'otp.verified',
      eventKey: uniqueName('event'),
      payload: {},
      maxAttempts: 3,
      now,
    });
    await webhooks.claimDue(tenantA, now, 10);
    expect(await webhooks.markFailed(tenantA, failing.delivery.id, 'boom', now)).toMatchObject({
      status: 'failed',
      lastError: 'boom',
    });

    expect(await webhooks.disableEndpoint(tenantA, endpoint.id, now)).toMatchObject({
      status: 'disabled',
    });
    expect(await webhooks.disableEndpoint(tenantA, endpoint.id, now)).toBeNull();
  });
});
