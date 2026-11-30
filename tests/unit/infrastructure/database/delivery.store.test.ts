import { describe, expect, it } from 'vitest';
import { InMemoryDeliveryStore } from '../../../../src/infrastructure/database/adapters/in-memory/delivery.store.js';
import type { CreateDeliveryInput } from '../../../../src/modules/delivery/types.js';

const START = new Date('2026-01-01T00:00:00.000Z');
const LATER = new Date(START.getTime() + 5_000);

function input(overrides: Partial<CreateDeliveryInput> = {}): CreateDeliveryInput {
  return {
    id: 'dlv_1',
    tenantId: 'tenant-a',
    challengeId: 'ch_1',
    channel: 'sms',
    provider: 'fake',
    idempotencyKey: 'otp:ch_1:v1',
    codeVersion: 1,
    codeExpiresAt: new Date(START.getTime() + 300_000),
    maxAttempts: 3,
    now: START,
    ...overrides,
  };
}

describe('InMemoryDeliveryStore', () => {
  it('creates a queued record and deduplicates by idempotency key', async () => {
    const store = new InMemoryDeliveryStore();

    const first = await store.create(input());
    const second = await store.create(input({ id: 'dlv_2' }));

    expect(first.created).toBe(true);
    expect(first.record).toMatchObject({
      id: 'dlv_1',
      state: 'queued',
      attempt: 1,
      requestAt: START,
      queuedAt: START,
    });
    expect(second.created).toBe(false);
    expect(second.record.id).toBe('dlv_1');
  });

  it('walks the accepted -> sent -> delivered transitions', async () => {
    const store = new InMemoryDeliveryStore();
    await store.create(input());

    const processing = await store.markProcessing('tenant-a', 'dlv_1', LATER);
    expect(processing).toMatchObject({ state: 'processing', processingAt: LATER });

    const accepted = await store.markAccepted('tenant-a', 'dlv_1', {
      providerMessageId: 'msg_1',
      providerResponse: { ok: true },
      at: LATER,
    });
    expect(accepted).toMatchObject({
      state: 'accepted',
      providerMessageId: 'msg_1',
      providerAcceptedAt: LATER,
    });

    const sent = await store.markSent('tenant-a', 'dlv_1', LATER);
    expect(sent).toMatchObject({ state: 'sent', sentAt: LATER });

    const delivered = await store.markDelivered('tenant-a', 'dlv_1', LATER);
    expect(delivered).toMatchObject({ state: 'delivered', deliveredAt: LATER });
  });

  it('rejects transitions from the wrong state', async () => {
    const store = new InMemoryDeliveryStore();
    await store.create(input());

    expect(await store.markSent('tenant-a', 'dlv_1', LATER)).toBeNull();
    expect(await store.markDelivered('tenant-a', 'dlv_1', LATER)).toBeNull();

    await store.markProcessing('tenant-a', 'dlv_1', LATER);
    expect(await store.markProcessing('tenant-a', 'dlv_1', LATER)).toBeNull();
  });

  it('schedules a retry with an incremented attempt', async () => {
    const store = new InMemoryDeliveryStore();
    await store.create(input());
    await store.markProcessing('tenant-a', 'dlv_1', LATER);

    const nextAttemptAt = new Date(LATER.getTime() + 30_000);
    const retried = await store.scheduleRetry('tenant-a', 'dlv_1', {
      nextAttemptAt,
      failureCode: 'provider_busy',
      failureReason: 'Try later',
      at: LATER,
    });

    expect(retried).toMatchObject({
      state: 'queued',
      attempt: 2,
      nextAttemptAt,
      failureCode: 'provider_busy',
    });
  });

  it('marks ambiguous provider results unknown and does not expire them', async () => {
    const store = new InMemoryDeliveryStore();
    await store.create(input());
    await store.markProcessing('tenant-a', 'dlv_1', LATER);

    const unknown = await store.markUnknown('tenant-a', 'dlv_1', {
      code: 'timeout',
      reason: 'Provider timed out',
      at: LATER,
    });
    expect(unknown).toMatchObject({ state: 'unknown', failureCode: 'timeout' });

    expect(
      await store.markExpired('tenant-a', 'dlv_1', {
        code: 'late',
        reason: 'Too late',
        at: LATER,
      }),
    ).toBeNull();
  });

  it('records terminal failures and expires queued work', async () => {
    const store = new InMemoryDeliveryStore();
    await store.create(input());

    const expired = await store.markExpired('tenant-a', 'dlv_1', {
      code: 'code_expired',
      reason: 'TTL elapsed',
      at: LATER,
    });
    expect(expired).toMatchObject({ state: 'expired', failureCode: 'code_expired' });

    expect(
      await store.markFailed('tenant-a', 'dlv_1', {
        code: 'late',
        reason: 'Too late',
        at: LATER,
      }),
    ).toBeNull();
  });

  it('finds the latest delivery for a challenge by code version and creation time', async () => {
    const store = new InMemoryDeliveryStore();
    await store.create(input({ id: 'dlv_1', idempotencyKey: 'otp:ch_1:v1' }));
    await store.create(
      input({
        id: 'dlv_2',
        idempotencyKey: 'otp:ch_1:v2',
        codeVersion: 2,
        now: LATER,
      }),
    );
    await store.create(
      input({
        id: 'dlv_3',
        idempotencyKey: 'otp:ch_1:v3',
        codeVersion: 2,
        now: new Date(LATER.getTime() + 1_000),
      }),
    );

    await expect(store.findByChallengeId('tenant-a', 'ch_1')).resolves.toMatchObject({
      id: 'dlv_3',
      codeVersion: 2,
    });
    await expect(store.findByChallengeId('tenant-b', 'ch_1')).resolves.toBeNull();
    await expect(store.findByChallengeId('tenant-a', 'missing')).resolves.toBeNull();
  });
  it('looks up provider message ids within a tenant and provider', async () => {
    const store = new InMemoryDeliveryStore();
    await store.create(input({ id: 'dlv_1', provider: 'fake', idempotencyKey: 'idem-1' }));
    await store.create(input({ id: 'dlv_2', provider: 'other', idempotencyKey: 'idem-2' }));
    await store.markProcessing('tenant-a', 'dlv_1', LATER);
    await store.markProcessing('tenant-a', 'dlv_2', LATER);
    await store.markAccepted('tenant-a', 'dlv_1', { providerMessageId: 'shared', at: LATER });
    await store.markAccepted('tenant-a', 'dlv_2', { providerMessageId: 'shared', at: LATER });

    await expect(
      store.findByProviderMessageId('tenant-a', 'fake', 'shared'),
    ).resolves.toMatchObject({
      id: 'dlv_1',
    });
    await expect(
      store.findByProviderMessageId('tenant-a', 'other', 'shared'),
    ).resolves.toMatchObject({ id: 'dlv_2' });
    await expect(
      store.findByProviderMessageId('tenant-a', 'missing', 'shared'),
    ).resolves.toBeNull();
    await expect(store.findByProviderMessageId('tenant-b', 'fake', 'shared')).resolves.toBeNull();
  });

  it('reconciles unknown deliveries from later provider callbacks', async () => {
    const store = new InMemoryDeliveryStore();
    await store.create(input());
    await store.markProcessing('tenant-a', 'dlv_1', LATER);
    await store.markAccepted('tenant-a', 'dlv_1', { providerMessageId: 'msg_1', at: LATER });
    await store.markUnknown('tenant-a', 'dlv_1', {
      code: 'provider_unknown',
      reason: 'ambiguous',
      at: LATER,
    });

    const delivered = await store.markDelivered('tenant-a', 'dlv_1', LATER);
    expect(delivered).toMatchObject({ state: 'delivered', deliveredAt: LATER });
  });

  it('allows unknown deliveries to be accepted or failed', async () => {
    const store = new InMemoryDeliveryStore();
    await store.create(input({ id: 'dlv_1', idempotencyKey: 'idem-1' }));
    await store.create(input({ id: 'dlv_2', idempotencyKey: 'idem-2' }));
    await store.markProcessing('tenant-a', 'dlv_1', LATER);
    await store.markProcessing('tenant-a', 'dlv_2', LATER);
    await store.markUnknown('tenant-a', 'dlv_1', {
      code: 'provider_unknown',
      reason: 'ambiguous',
      at: LATER,
    });
    await store.markUnknown('tenant-a', 'dlv_2', {
      code: 'provider_unknown',
      reason: 'ambiguous',
      at: LATER,
    });

    await expect(
      store.markAccepted('tenant-a', 'dlv_1', { providerMessageId: 'msg_late', at: LATER }),
    ).resolves.toMatchObject({ state: 'accepted', providerMessageId: 'msg_late' });
    await expect(
      store.markFailed('tenant-a', 'dlv_2', {
        code: 'provider_failed',
        reason: 'rejected',
        at: LATER,
      }),
    ).resolves.toMatchObject({ state: 'failed', failureCode: 'provider_failed' });
  });

  it('never returns records across tenants', async () => {
    const store = new InMemoryDeliveryStore();
    await store.create(input());

    expect(await store.findById('tenant-b', 'dlv_1')).toBeNull();
    expect(await store.markProcessing('tenant-b', 'dlv_1', LATER)).toBeNull();
  });
});
