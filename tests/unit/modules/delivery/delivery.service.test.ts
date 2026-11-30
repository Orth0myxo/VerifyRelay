import { describe, expect, it } from 'vitest';
import {
  AesGcmPayloadCipher,
  createQueueEncryptionKey,
  parseQueueEncryptionKey,
} from '../../../../src/infrastructure/crypto/aes-gcm-payload-cipher.js';
import { InMemoryChallengeStore } from '../../../../src/infrastructure/database/adapters/in-memory/challenge.store.js';
import { InMemoryDeliveryStore } from '../../../../src/infrastructure/database/adapters/in-memory/delivery.store.js';
import { InMemoryDeliveryQueue } from '../../../../src/infrastructure/queue/in-memory/in-memory-delivery.queue.js';
import { DeliveryService } from '../../../../src/modules/delivery/delivery.service.js';
import type {
  DeliveryEvent,
  DeliveryEventPublisher,
} from '../../../../src/modules/delivery/events.js';
import { deliveryIdempotencyKey } from '../../../../src/modules/delivery/idempotency.js';
import type { RequestOtpResult } from '../../../../src/modules/otp/types.js';
import { InMemoryRateLimiter } from '../../../../src/modules/otp/rate-limiter.js';
import type { OtpRateLimitPolicy } from '../../../../src/modules/otp/rate-limiter.js';
import type { OtpPolicy, RequestOtpInput } from '../../../../src/modules/otp/types.js';
import { OtpService } from '../../../../src/modules/otp/otp.service.js';
import type {
  Provider,
  ProviderSendRequest,
  ProviderSendResult,
  ProviderStatusResult,
  ProviderWebhookRequest,
  ValidatedProviderEvent,
} from '../../../../src/modules/providers/types.js';

const START = new Date('2026-01-01T00:00:00.000Z');
const PEPPER = 'test-pepper-at-least-16-chars';

const POLICY: OtpPolicy = {
  otpLength: 6,
  ttlSeconds: 300,
  maxAttempts: 3,
  resendCooldownSeconds: 60,
  maxResends: 2,
};

const HIGH_LIMITS: OtpRateLimitPolicy = {
  requestPerDestination: { limit: 1000, windowSeconds: 300 },
  requestPerTenant: { limit: 1000, windowSeconds: 300 },
  resendPerChallenge: { limit: 1000, windowSeconds: 300 },
};

class FakeProvider implements Provider {
  readonly name: string;
  readonly requests: ProviderSendRequest[] = [];
  private readonly results: ProviderSendResult[];
  private throwNext: Error | null = null;
  private messageSeq = 0;

  constructor(name = 'fake', results: ProviderSendResult[] = []) {
    this.name = name;
    this.results = results;
  }

  failNextWith(error: Error): void {
    this.throwNext = error;
  }

  async sendMessage(request: ProviderSendRequest): Promise<ProviderSendResult> {
    this.requests.push(request);

    if (this.throwNext) {
      const error = this.throwNext;
      this.throwNext = null;
      throw error;
    }

    return (
      this.results.shift() ?? {
        outcome: 'accepted',
        providerMessageId: `msg_${++this.messageSeq}`,
      }
    );
  }

  async getMessageStatus(): Promise<ProviderStatusResult> {
    return { status: 'unknown' };
  }

  async validateWebhook(_request: ProviderWebhookRequest): Promise<ValidatedProviderEvent | null> {
    return null;
  }

  normalizeResponse(): ProviderSendResult {
    return { outcome: 'unknown', code: 'unused', message: 'unused' };
  }
}

interface BuildOptions {
  providerResults?: ProviderSendResult[];
  maxAttempts?: number;
  retryBaseSeconds?: number;
  retryMaxSeconds?: number;
  events?: DeliveryEventPublisher | null;
  onEventError?: (error: unknown, event: DeliveryEvent) => void;
}

class RecordingPublisher implements DeliveryEventPublisher {
  readonly events: DeliveryEvent[] = [];
  fail = false;

  async publish(event: DeliveryEvent): Promise<void> {
    if (this.fail) {
      throw new Error('publish failed');
    }
    this.events.push(event);
  }
}

function build(options: BuildOptions = {}) {
  let now = new Date(START);
  let idSeq = 0;
  let codeSeq = 0;

  const challengeStore = new InMemoryChallengeStore();
  const deliveryStore = new InMemoryDeliveryStore();
  const queue = new InMemoryDeliveryQueue(() => now);
  const cipher = new AesGcmPayloadCipher(parseQueueEncryptionKey(createQueueEncryptionKey()));
  const provider = new FakeProvider('fake', options.providerResults ?? []);

  const otp = new OtpService({
    challenges: challengeStore,
    rateLimiter: new InMemoryRateLimiter(),
    pepper: PEPPER,
    now: () => now,
    newChallengeId: () => `ch_test_${++idSeq}`,
    newCode: (length) => String(++codeSeq).padStart(length, '0').slice(-length),
    rateLimits: HIGH_LIMITS,
  });

  const service = new DeliveryService({
    deliveries: deliveryStore,
    challenges: challengeStore,
    queue,
    cipher,
    providers: [provider],
    now: () => now,
    newDeliveryId: () => `dlv_test_${++idSeq}`,
    maxAttempts: options.maxAttempts ?? 3,
    retryBaseSeconds: options.retryBaseSeconds ?? 10,
    retryMaxSeconds: options.retryMaxSeconds ?? 60,
    events: options.events ?? null,
    onEventError: options.onEventError,
  });

  return {
    service,
    otp,
    provider,
    queue,
    cipher,
    challengeStore,
    deliveryStore,
    now: () => now,
    advance: (seconds: number) => {
      now = new Date(now.getTime() + seconds * 1000);
    },
  };
}

type Bundle = ReturnType<typeof build>;

function createChallenge(bundle: Bundle, overrides: Partial<RequestOtpInput> = {}) {
  return bundle.otp.requestOtp({
    tenantId: 'tenant-a',
    channel: 'sms',
    destination: '+15551234567',
    externalRef: 'user-1',
    policy: POLICY,
    ...overrides,
  });
}

function enqueue(bundle: Bundle, created: RequestOtpResult, provider = 'fake') {
  return bundle.service.enqueueOtpDelivery({
    tenantId: created.challenge.tenantId,
    challenge: created.challenge,
    code: created.code,
    provider,
  });
}

describe('DeliveryService.enqueueOtpDelivery', () => {
  it('creates a queued delivery record and encrypts the job payload', async () => {
    const bundle = build();
    const created = await createChallenge(bundle);

    const record = await enqueue(bundle, created);

    expect(record).toMatchObject({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      channel: 'sms',
      provider: 'fake',
      state: 'queued',
      attempt: 1,
      maxAttempts: 3,
      codeVersion: 1,
      idempotencyKey: deliveryIdempotencyKey(created.challenge.id, 1),
    });
    expect(record.requestAt).toEqual(START);
    expect(record.queuedAt).toEqual(START);
    expect(bundle.queue.size).toBe(1);

    const job = bundle.queue.dequeue();
    expect(job).not.toBeNull();
    expect(job?.deliveryId).toBe(record.id);
    expect(job?.attempt).toBe(1);
    expect(job?.payload).not.toContain('+15551234567');
    expect(JSON.parse(bundle.cipher.decrypt(job!.payload))).toMatchObject({
      version: 1,
      deliveryId: record.id,
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      codeVersion: 1,
      code: created.code,
      destination: '+15551234567',
      attempt: 1,
      maxAttempts: 3,
    });
  });

  it('is idempotent for the same challenge version', async () => {
    const bundle = build();
    const created = await createChallenge(bundle);

    const first = await enqueue(bundle, created);
    const second = await enqueue(bundle, created);

    expect(second.id).toBe(first.id);
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(bundle.queue.size).toBe(1);
  });

  it('publishes a minimal queued event without destination or code', async () => {
    const publisher = new RecordingPublisher();
    const bundle = build({ events: publisher });
    const created = await createChallenge(bundle);

    const record = await enqueue(bundle, created);

    expect(publisher.events).toHaveLength(1);
    expect(publisher.events[0]).toMatchObject({
      tenantId: 'tenant-a',
      deliveryId: record.id,
      challengeId: created.challenge.id,
      channel: 'sms',
      provider: 'fake',
      state: 'queued',
      type: 'otp.delivery.queued',
      key: `delivery:${record.id}:queued`,
      attempt: 1,
    });
    const serialized = JSON.stringify(publisher.events[0]);
    expect(serialized).not.toContain('+15551234567');
    expect(serialized).not.toContain(created.code);
  });

  it('does not break enqueue when the event publisher fails', async () => {
    const publisher = new RecordingPublisher();
    publisher.fail = true;
    const errors: unknown[] = [];
    const bundle = build({
      events: publisher,
      onEventError: (error) => errors.push(error),
    });
    const created = await createChallenge(bundle);

    const record = await enqueue(bundle, created);

    expect(record.state).toBe('queued');
    expect(errors).toHaveLength(1);
  });

  it('surfaces a publisher failure when no error handler is configured', async () => {
    const publisher = new RecordingPublisher();
    publisher.fail = true;
    const bundle = build({ events: publisher });
    const created = await createChallenge(bundle);

    await expect(enqueue(bundle, created)).rejects.toThrow('publish failed');
    await expect(
      bundle.deliveryStore.findByChallengeId('tenant-a', created.challenge.id),
    ).resolves.toMatchObject({
      state: 'queued',
    });
  });

  it('does not break enqueue when the event error handler throws', async () => {
    const publisher = new RecordingPublisher();
    publisher.fail = true;
    const bundle = build({
      events: publisher,
      onEventError: () => {
        throw new Error('handler failed');
      },
    });
    const created = await createChallenge(bundle);

    const record = await enqueue(bundle, created);

    expect(record.state).toBe('queued');
  });

  it('rejects an unknown provider', async () => {
    const bundle = build();
    const created = await createChallenge(bundle);

    await expect(enqueue(bundle, created, 'missing')).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
  });

  it('rejects a challenge from another tenant', async () => {
    const bundle = build();
    const created = await createChallenge(bundle);

    await expect(
      bundle.service.enqueueOtpDelivery({
        tenantId: 'tenant-b',
        challenge: created.challenge,
        code: created.code,
        provider: 'fake',
      }),
    ).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });
});

describe('DeliveryService.processJob', () => {
  it('marks a provider acceptance without claiming delivery', async () => {
    const bundle = build({
      providerResults: [
        { outcome: 'accepted', providerMessageId: 'msg_1', response: { ok: true } },
      ],
    });
    const created = await createChallenge(bundle);
    const record = await enqueue(bundle, created);
    const job = bundle.queue.dequeue()!;

    const result = await bundle.service.processJob(job);

    expect(result).toEqual({ outcome: 'accepted', deliveryId: record.id });
    const stored = await bundle.deliveryStore.findById('tenant-a', record.id);
    expect(stored).toMatchObject({
      state: 'accepted',
      attempt: 1,
      providerMessageId: 'msg_1',
      failureCode: null,
    });
    expect(stored?.providerAcceptedAt).toEqual(START);
    expect(stored?.deliveredAt).toBeNull();
    expect(bundle.provider.requests).toHaveLength(1);
    expect(bundle.provider.requests[0]).toMatchObject({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      deliveryId: record.id,
      destination: '+15551234567',
      code: created.code,
      idempotencyKey: record.idempotencyKey,
    });
    expect(bundle.queue.deadLetterEntries).toHaveLength(0);
  });

  it('publishes accepted and failed events after durable transitions', async () => {
    const publisher = new RecordingPublisher();
    const bundle = build({
      events: publisher,
      providerResults: [{ outcome: 'accepted', providerMessageId: 'msg_1' }],
    });
    const created = await createChallenge(bundle);
    const record = await enqueue(bundle, created);

    await bundle.service.processJob(bundle.queue.dequeue()!);

    expect(publisher.events.map((event) => event.type)).toEqual([
      'otp.delivery.queued',
      'otp.delivery.accepted',
    ]);
    expect(publisher.events[1]).toMatchObject({
      deliveryId: record.id,
      state: 'accepted',
      key: `delivery:${record.id}:accepted`,
    });
  });

  it('publishes failed events for terminal provider errors', async () => {
    const publisher = new RecordingPublisher();
    const bundle = build({
      events: publisher,
      providerResults: [
        { outcome: 'permanent_error', code: 'invalid_number', message: 'Number rejected' },
      ],
    });
    const created = await createChallenge(bundle);
    const record = await enqueue(bundle, created);

    await bundle.service.processJob(bundle.queue.dequeue()!);

    expect(publisher.events.at(-1)).toMatchObject({
      deliveryId: record.id,
      state: 'failed',
      type: 'otp.delivery.failed',
      failureCode: 'invalid_number',
      key: `delivery:${record.id}:failed`,
    });
  });
  it('ignores a duplicate job after acceptance', async () => {
    const bundle = build();
    const created = await createChallenge(bundle);
    await enqueue(bundle, created);
    const job = bundle.queue.dequeue()!;

    await bundle.service.processJob(job);
    const duplicate = await bundle.service.processJob(job);

    expect(duplicate).toMatchObject({ outcome: 'ignored', deliveryId: job.deliveryId });
    expect(bundle.provider.requests).toHaveLength(1);
  });

  it('does not retry permanent provider errors', async () => {
    const bundle = build({
      providerResults: [
        { outcome: 'permanent_error', code: 'invalid_number', message: 'Number rejected' },
      ],
    });
    const created = await createChallenge(bundle);
    const record = await enqueue(bundle, created);

    const result = await bundle.service.processJob(bundle.queue.dequeue()!);

    expect(result).toEqual({
      outcome: 'failed',
      deliveryId: record.id,
      failureCode: 'invalid_number',
    });
    const stored = await bundle.deliveryStore.findById('tenant-a', record.id);
    expect(stored).toMatchObject({
      state: 'failed',
      failureCode: 'invalid_number',
      failureReason: 'Number rejected',
    });
    expect(bundle.queue.deadLetterEntries).toHaveLength(1);
  });

  it('retries transient errors with backoff and then succeeds', async () => {
    const bundle = build({
      providerResults: [
        { outcome: 'transient_error', code: 'provider_busy', message: 'Try later' },
        { outcome: 'accepted', providerMessageId: 'msg_retry' },
      ],
    });
    const created = await createChallenge(bundle);
    const record = await enqueue(bundle, created);

    const first = await bundle.service.processJob(bundle.queue.dequeue()!);
    expect(first).toMatchObject({
      outcome: 'retry_scheduled',
      deliveryId: record.id,
      attempt: 2,
    });
    if (first.outcome !== 'retry_scheduled') {
      throw new Error('expected retry');
    }
    expect(first.nextAttemptAt.getTime()).toBe(START.getTime() + 10_000);

    const queued = await bundle.deliveryStore.findById('tenant-a', record.id);
    expect(queued).toMatchObject({
      state: 'queued',
      attempt: 2,
      failureCode: 'provider_busy',
    });
    expect(bundle.queue.pending()).toHaveLength(0);

    bundle.advance(10);
    const retryJob = bundle.queue.dequeue();
    expect(retryJob?.attempt).toBe(2);

    const second = await bundle.service.processJob(retryJob!);
    expect(second).toEqual({ outcome: 'accepted', deliveryId: record.id });
    expect(bundle.provider.requests).toHaveLength(2);
    expect(bundle.provider.requests[0]?.idempotencyKey).toBe(record.idempotencyKey);
    expect(bundle.provider.requests[1]?.idempotencyKey).toBe(record.idempotencyKey);

    const accepted = await bundle.deliveryStore.findById('tenant-a', record.id);
    expect(accepted).toMatchObject({
      state: 'accepted',
      attempt: 2,
      providerMessageId: 'msg_retry',
    });
  });

  it('clamps provider retry-after delays to the configured maximum', async () => {
    const bundle = build({
      retryMaxSeconds: 5,
      providerResults: [
        {
          outcome: 'transient_error',
          code: 'provider_busy',
          message: 'Try later',
          retryAfterSeconds: 9999,
        },
        { outcome: 'accepted', providerMessageId: 'msg_retry' },
      ],
    });
    const created = await createChallenge(bundle);
    const record = await enqueue(bundle, created);

    const result = await bundle.service.processJob(bundle.queue.dequeue()!);

    expect(result).toMatchObject({ outcome: 'retry_scheduled', deliveryId: record.id });
    if (result.outcome !== 'retry_scheduled') {
      throw new Error('expected retry');
    }
    expect(result.nextAttemptAt.getTime()).toBe(START.getTime() + 5_000);
  });

  it('fails after exhausting retries and dead-letters the job', async () => {
    const bundle = build({
      maxAttempts: 2,
      providerResults: [
        { outcome: 'transient_error', code: 'provider_busy', message: 'Try later' },
        { outcome: 'transient_error', code: 'provider_busy', message: 'Still busy' },
      ],
    });
    const created = await createChallenge(bundle);
    const record = await enqueue(bundle, created);

    await bundle.service.processJob(bundle.queue.dequeue()!);
    bundle.advance(10);
    const result = await bundle.service.processJob(bundle.queue.dequeue()!);

    expect(result).toEqual({
      outcome: 'failed',
      deliveryId: record.id,
      failureCode: 'retry_exhausted',
    });
    const stored = await bundle.deliveryStore.findById('tenant-a', record.id);
    expect(stored).toMatchObject({ state: 'failed', failureCode: 'retry_exhausted', attempt: 2 });
    expect(bundle.queue.deadLetterEntries).toHaveLength(1);
  });

  it('marks ambiguous provider timeouts as unknown without retrying', async () => {
    const bundle = build({
      providerResults: [{ outcome: 'unknown', code: 'timeout', message: 'Provider timed out' }],
    });
    const created = await createChallenge(bundle);
    const record = await enqueue(bundle, created);

    const result = await bundle.service.processJob(bundle.queue.dequeue()!);

    expect(result).toEqual({
      outcome: 'unknown',
      deliveryId: record.id,
      failureCode: 'timeout',
    });
    const stored = await bundle.deliveryStore.findById('tenant-a', record.id);
    expect(stored).toMatchObject({ state: 'unknown', failureCode: 'timeout' });
    expect(bundle.queue.deadLetterEntries).toHaveLength(1);
    expect(bundle.queue.size).toBe(0);
  });

  it('marks provider exceptions as unknown without retrying', async () => {
    const bundle = build();
    const created = await createChallenge(bundle);
    const record = await enqueue(bundle, created);
    bundle.provider.failNextWith(new Error('socket hang up'));

    const result = await bundle.service.processJob(bundle.queue.dequeue()!);

    expect(result).toEqual({
      outcome: 'unknown',
      deliveryId: record.id,
      failureCode: 'provider_exception',
    });
    expect((await bundle.deliveryStore.findById('tenant-a', record.id))?.failureReason).toBe(
      'socket hang up',
    );
    expect(bundle.queue.deadLetterEntries).toHaveLength(1);
  });

  it('suppresses a superseded code version', async () => {
    const bundle = build();
    const created = await createChallenge(bundle);
    await enqueue(bundle, created);

    bundle.advance(61);
    const resent = await bundle.otp.resendOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      policy: POLICY,
    });
    expect(resent.challenge.codeVersion).toBe(2);

    const result = await bundle.service.processJob(bundle.queue.dequeue()!);

    expect(result).toEqual({
      outcome: 'expired',
      deliveryId: expect.any(String),
      failureCode: 'code_superseded',
    });
    expect(bundle.provider.requests).toHaveLength(0);
    const stored = await bundle.deliveryStore.findById(
      'tenant-a',
      (result as { deliveryId: string }).deliveryId,
    );
    expect(stored).toMatchObject({ state: 'expired', failureCode: 'code_superseded' });
  });

  it('suppresses delivery after the code expires', async () => {
    const bundle = build();
    const created = await createChallenge(bundle);
    await enqueue(bundle, created);

    bundle.advance(301);

    const result = await bundle.service.processJob(bundle.queue.dequeue()!);

    expect(result).toMatchObject({ outcome: 'expired', failureCode: 'code_expired' });
    expect(bundle.provider.requests).toHaveLength(0);
  });

  it('suppresses delivery after the challenge is verified', async () => {
    const bundle = build();
    const created = await createChallenge(bundle);
    await enqueue(bundle, created);

    await bundle.otp.verifyOtp({
      tenantId: 'tenant-a',
      challengeId: created.challenge.id,
      code: created.code,
    });

    const result = await bundle.service.processJob(bundle.queue.dequeue()!);

    expect(result).toMatchObject({ outcome: 'expired', failureCode: 'challenge_not_pending' });
    expect(bundle.provider.requests).toHaveLength(0);
  });

  it('never resolves a delivery through another tenant', async () => {
    const bundle = build();
    const created = await createChallenge(bundle);
    await enqueue(bundle, created);

    const job = bundle.queue.dequeue()!;
    const payload = JSON.parse(bundle.cipher.decrypt(job.payload));
    payload.tenantId = 'tenant-b';

    const result = await bundle.service.processJob({
      ...job,
      payload: bundle.cipher.encrypt(JSON.stringify(payload)),
    });

    expect(result).toMatchObject({ outcome: 'ignored', reason: 'delivery_not_found' });
    expect(bundle.provider.requests).toHaveLength(0);
  });

  it('dead-letters tampered payloads without calling the provider', async () => {
    const bundle = build();
    const created = await createChallenge(bundle);
    await enqueue(bundle, created);

    const job = bundle.queue.dequeue()!;
    const result = await bundle.service.processJob({
      ...job,
      payload: `${job.payload.slice(0, -2)}aa`,
    });

    expect(result).toEqual({ outcome: 'invalid', reason: 'payload_decryption_failed' });
    expect(bundle.provider.requests).toHaveLength(0);
    expect(bundle.queue.deadLetterEntries).toHaveLength(1);
  });
});
