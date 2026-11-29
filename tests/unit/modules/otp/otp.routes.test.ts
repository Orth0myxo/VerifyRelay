import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../../src/app.js';
import {
  AesGcmPayloadCipher,
  createQueueEncryptionKey,
  parseQueueEncryptionKey,
} from '../../../../src/infrastructure/crypto/aes-gcm-payload-cipher.js';
import { InMemoryApiKeyStore } from '../../../../src/infrastructure/database/adapters/in-memory/api-key.store.js';
import { InMemoryChallengeStore } from '../../../../src/infrastructure/database/adapters/in-memory/challenge.store.js';
import { InMemoryDeliveryStore } from '../../../../src/infrastructure/database/adapters/in-memory/delivery.store.js';
import { InMemoryTenantStore } from '../../../../src/infrastructure/database/adapters/in-memory/tenant.store.js';
import { InMemoryDeliveryQueue } from '../../../../src/infrastructure/queue/in-memory/in-memory-delivery.queue.js';
import { createAuthenticateHook } from '../../../../src/modules/auth/authenticate.js';
import { DeliveryService } from '../../../../src/modules/delivery/delivery.service.js';
import { OtpService } from '../../../../src/modules/otp/otp.service.js';
import { InMemoryRateLimiter } from '../../../../src/modules/otp/rate-limiter.js';
import type { OtpRateLimitPolicy } from '../../../../src/modules/otp/rate-limiter.js';
import { ProviderRegistry } from '../../../../src/modules/providers/registry.js';
import type {
  Provider,
  ProviderSendRequest,
  ProviderSendResult,
  ProviderStatusResult,
  ProviderWebhookRequest,
  ValidatedProviderEvent,
} from '../../../../src/modules/providers/types.js';
import { TenantService } from '../../../../src/modules/tenants/tenant.service.js';

const START = new Date('2026-01-01T00:00:00.000Z');
const PEPPER = 'test-pepper-at-least-16-chars';
const HIGH_LIMITS: OtpRateLimitPolicy = {
  requestPerDestination: { limit: 1000, windowSeconds: 300 },
  requestPerTenant: { limit: 1000, windowSeconds: 300 },
  resendPerChallenge: { limit: 1000, windowSeconds: 300 },
};

class FakeProvider implements Provider {
  readonly name = 'fake';
  readonly requests: ProviderSendRequest[] = [];

  async sendMessage(request: ProviderSendRequest): Promise<ProviderSendResult> {
    this.requests.push(request);
    return { outcome: 'accepted', providerMessageId: `msg_${this.requests.length}` };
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

interface Harness {
  app: FastifyInstance;
  token: string;
  tenantId: string;
  challengeStore: InMemoryChallengeStore;
  advance(seconds: number): void;
}

const apps: FastifyInstance[] = [];

async function buildHarness(): Promise<Harness> {
  let now = new Date(START);
  let idSeq = 0;
  let codeSeq = 0;

  const tenants = new InMemoryTenantStore();
  const apiKeys = new InMemoryApiKeyStore();
  const challenges = new InMemoryChallengeStore();
  const deliveries = new InMemoryDeliveryStore();
  const queue = new InMemoryDeliveryQueue(() => now);
  const provider = new FakeProvider();

  const tenantService = new TenantService({
    tenants,
    apiKeys,
    now: () => now,
    newId: () => `00000000-0000-4000-8000-${String(++idSeq).padStart(12, '0')}`,
  });
  const created = await tenantService.createTenant({ slug: 'acme', name: 'Acme' });
  await tenantService.updateConfig(created.tenant.id, {
    primaryProvider: 'fake',
    smsEnabled: true,
  });
  const issued = await tenantService.issueApiKey(created.tenant.id, { name: 'backend' });

  const otp = new OtpService({
    challenges,
    rateLimiter: new InMemoryRateLimiter(),
    pepper: PEPPER,
    now: () => now,
    newChallengeId: () => `ch_test_${++idSeq}`,
    newCode: (length) => String(++codeSeq).padStart(length, '0').slice(-length),
    rateLimits: HIGH_LIMITS,
  });

  const delivery = new DeliveryService({
    deliveries,
    challenges,
    queue,
    cipher: new AesGcmPayloadCipher(parseQueueEncryptionKey(createQueueEncryptionKey())),
    providers: [provider],
    now: () => now,
    newDeliveryId: () => `dlv_test_${++idSeq}`,
  });

  const app = createApp({
    services: {
      authenticate: createAuthenticateHook({ apiKeys, tenants, now: () => now }),
      otp,
      delivery,
      tenants,
      providers: new ProviderRegistry([provider]),
    },
  });
  apps.push(app);

  return {
    app,
    token: issued.plaintext,
    tenantId: created.tenant.id,
    challengeStore: challenges,
    advance: (seconds) => {
      now = new Date(now.getTime() + seconds * 1000);
    },
  };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function auth(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

describe('OTP routes', () => {
  it('requires authentication', async () => {
    const { app } = await buildHarness();

    const response = await app.inject({
      method: 'POST',
      url: '/v1/otp/request',
      payload: { channel: 'sms', destination: '+2348000000000' },
    });

    expect(response.statusCode).toBe(401);
  });

  it('creates a challenge and enqueues delivery without returning the code', async () => {
    const { app, token, tenantId, challengeStore } = await buildHarness();

    const response = await app.inject({
      method: 'POST',
      url: '/v1/otp/request',
      headers: auth(token),
      payload: { channel: 'sms', destination: '+2348000000000', externalRef: 'user-1' },
    });
    const body = response.json();

    expect(response.statusCode).toBe(201);
    expect(body.success).toBe(true);
    expect(body.data.challengeId).toMatch(/^ch_test_/);
    expect(body.data.delivery.state).toBe('queued');
    expect(body.data.delivery.provider).toBe('fake');
    expect(JSON.stringify(body)).not.toContain('000001');

    const challenge = await challengeStore.findById(tenantId, body.data.challengeId);
    expect(challenge?.destination).toBe('+2348000000000');
    expect(challenge?.externalRef).toBe('user-1');
  });

  it('verifies a code and returns business outcomes without hashes', async () => {
    const { app, token } = await buildHarness();

    const requested = await app.inject({
      method: 'POST',
      url: '/v1/otp/request',
      headers: auth(token),
      payload: { channel: 'sms', destination: '+2348000000000' },
    });
    const challengeId = requested.json().data.challengeId;

    const wrong = await app.inject({
      method: 'POST',
      url: '/v1/otp/verify',
      headers: auth(token),
      payload: { challengeId, code: '999999' },
    });
    expect(wrong.statusCode).toBe(200);
    expect(wrong.json().data).toMatchObject({ status: 'invalid', attemptsRemaining: 4 });

    const correct = await app.inject({
      method: 'POST',
      url: '/v1/otp/verify',
      headers: auth(token),
      payload: { challengeId, code: '000001' },
    });
    expect(correct.statusCode).toBe(200);
    expect(correct.json().data.status).toBe('verified');
    expect(JSON.stringify(correct.json())).not.toContain('codeHash');
  });

  it('resends with a new code version after the cooldown', async () => {
    const { app, token, advance } = await buildHarness();

    const requested = await app.inject({
      method: 'POST',
      url: '/v1/otp/request',
      headers: auth(token),
      payload: { channel: 'sms', destination: '+2348000000000' },
    });
    const challengeId = requested.json().data.challengeId;

    advance(61);

    const resent = await app.inject({
      method: 'POST',
      url: '/v1/otp/resend',
      headers: auth(token),
      payload: { challengeId },
    });
    expect(resent.statusCode).toBe(200);
    expect(resent.json().data.challengeId).toBe(challengeId);
    expect(resent.json().data.delivery.id).not.toBe(requested.json().data.delivery.id);

    const oldCode = await app.inject({
      method: 'POST',
      url: '/v1/otp/verify',
      headers: auth(token),
      payload: { challengeId, code: '000001' },
    });
    expect(oldCode.json().data.status).toBe('invalid');

    const newCode = await app.inject({
      method: 'POST',
      url: '/v1/otp/verify',
      headers: auth(token),
      payload: { challengeId, code: '000002' },
    });
    expect(newCode.json().data.status).toBe('verified');
  });

  it('rejects SMS requests when no provider is configured', async () => {
    const { app, token } = await buildHarness();

    const response = await app.inject({
      method: 'POST',
      url: '/v1/otp/request',
      headers: auth(token),
      payload: { channel: 'sms', destination: '+2348000000000', provider: 'missing' },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
  });
});
