import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../../src/app.js';
import { loadEnv } from '../../../../src/config/env.js';
import {
  AesGcmPayloadCipher,
  createQueueEncryptionKey,
  parseQueueEncryptionKey,
} from '../../../../src/infrastructure/crypto/aes-gcm-payload-cipher.js';
import { InMemoryApiKeyStore } from '../../../../src/infrastructure/database/adapters/in-memory/api-key.store.js';
import { InMemoryChallengeStore } from '../../../../src/infrastructure/database/adapters/in-memory/challenge.store.js';
import { InMemoryDeliveryStore } from '../../../../src/infrastructure/database/adapters/in-memory/delivery.store.js';
import { InMemoryTenantStore } from '../../../../src/infrastructure/database/adapters/in-memory/tenant.store.js';
import { InMemoryTelegramLinkStore } from '../../../../src/infrastructure/database/adapters/in-memory/telegram-link.store.js';
import type { HttpClient } from '../../../../src/infrastructure/http/http-client.js';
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
import { createTelegramServices } from '../../../../src/modules/telegram/telegram.factory.js';
import { TenantService } from '../../../../src/modules/tenants/tenant.service.js';

const START = new Date('2026-01-01T00:00:00.000Z');
const PEPPER = 'test-pepper-at-least-16-chars';
const HIGH_LIMITS: OtpRateLimitPolicy = {
  requestPerDestination: { limit: 1000, windowSeconds: 300 },
  requestPerTenant: { limit: 1000, windowSeconds: 300 },
  resendPerChallenge: { limit: 1000, windowSeconds: 300 },
};

class FakeProvider implements Provider {
  readonly name: string;
  readonly requests: ProviderSendRequest[] = [];

  constructor(name = 'fake') {
    this.name = name;
  }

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
  statuslessToken: string;
  tenantId: string;
  challengeStore: InMemoryChallengeStore;
  advance(seconds: number): void;
}

interface HarnessOptions {
  providers?: string[];
  primaryProvider?: string;
  telegram?: boolean;
}

const apps: FastifyInstance[] = [];

async function buildHarness(options: HarnessOptions = {}): Promise<Harness> {
  let now = new Date(START);
  let idSeq = 0;
  let codeSeq = 0;

  const tenants = new InMemoryTenantStore();
  const apiKeys = new InMemoryApiKeyStore();
  const challenges = new InMemoryChallengeStore();
  const deliveries = new InMemoryDeliveryStore();
  const queue = new InMemoryDeliveryQueue(() => now);
  const providers = (options.providers ?? ['fake']).map((name) => new FakeProvider(name));
  const provider = providers[0];
  if (!provider) {
    throw new Error('at least one provider is required');
  }
  const noopHttp: HttpClient = {
    async request() {
      return { status: 500, headers: {}, body: '{}' };
    },
  };

  const tenantService = new TenantService({
    tenants,
    apiKeys,
    now: () => now,
    newId: () => `00000000-0000-4000-8000-${String(++idSeq).padStart(12, '0')}`,
  });
  const created = await tenantService.createTenant({ slug: 'acme', name: 'Acme' });
  await tenantService.updateConfig(created.tenant.id, {
    primaryProvider: options.primaryProvider ?? provider.name,
    smsEnabled: true,
    telegramEnabled: options.telegram ?? false,
  });
  const issued = await tenantService.issueApiKey(created.tenant.id, { name: 'backend' });
  const statusless = await tenantService.issueApiKey(created.tenant.id, {
    name: 'statusless',
    scopes: ['otp:request'],
  });
  const telegram = options.telegram
    ? createTelegramServices(
        loadEnv({
          NODE_ENV: 'test',
          TELEGRAM_BOT_TOKEN: '123:test-token',
          TELEGRAM_BOT_USERNAME: 'OtpBot',
        }),
        {
          store: new InMemoryTelegramLinkStore(),
          rateLimiter: new InMemoryRateLimiter(),
          http: noopHttp,
        },
      )
    : null;
  const providerList = [...providers, ...(telegram ? [telegram.provider] : [])];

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
    providers: providerList,
    now: () => now,
    newDeliveryId: () => `dlv_test_${++idSeq}`,
  });

  const app = createApp({
    services: {
      authenticate: createAuthenticateHook({ apiKeys, tenants, now: () => now }),
      otp,
      delivery,
      tenants,
      providers: new ProviderRegistry(providerList),
      telegram,
    },
  });
  apps.push(app);

  return {
    app,
    token: issued.plaintext,
    statuslessToken: statusless.plaintext,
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
    expect(body.data.destination).toBe('+*********0000');
    expect(JSON.stringify(body)).not.toContain('+2348000000000');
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

  it('preserves the explicit provider across resend', async () => {
    const { app, token, advance } = await buildHarness({
      providers: ['fake', 'fake2'],
      primaryProvider: 'fake',
    });

    const requested = await app.inject({
      method: 'POST',
      url: '/v1/otp/request',
      headers: auth(token),
      payload: { channel: 'sms', destination: '+2348000000000', provider: 'fake2' },
    });
    expect(requested.statusCode).toBe(201);
    expect(requested.json().data.delivery.provider).toBe('fake2');

    advance(61);

    const resent = await app.inject({
      method: 'POST',
      url: '/v1/otp/resend',
      headers: auth(token),
      payload: { challengeId: requested.json().data.challengeId },
    });

    expect(resent.statusCode).toBe(200);
    expect(resent.json().data.delivery.provider).toBe('fake2');
    expect(resent.json().data.destination).toBe('+*********0000');
  });

  it('returns delivery status without exposing the destination', async () => {
    const { app, token } = await buildHarness();
    const requested = await app.inject({
      method: 'POST',
      url: '/v1/otp/request',
      headers: auth(token),
      payload: { channel: 'sms', destination: '+2348000000000' },
    });
    const challengeId = requested.json().data.challengeId;

    const response = await app.inject({
      method: 'GET',
      url: `/v1/otp/${challengeId}/status`,
      headers: auth(token),
    });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.data).toMatchObject({
      challengeId,
      channel: 'sms',
      status: 'pending',
      delivery: {
        state: 'queued',
        provider: 'fake',
        attempt: 1,
        deliveredAt: null,
        failureCode: null,
      },
    });
    expect(JSON.stringify(body)).not.toContain('+2348000000000');
    expect(JSON.stringify(body)).not.toContain('codeHash');
  });

  it('requires otp:status and scopes challenges to the tenant', async () => {
    const { app, token, statuslessToken, challengeStore } = await buildHarness();

    const requested = await app.inject({
      method: 'POST',
      url: '/v1/otp/request',
      headers: auth(token),
      payload: { channel: 'sms', destination: '+2348000000000' },
    });
    const challengeId = requested.json().data.challengeId;

    const forbidden = await app.inject({
      method: 'GET',
      url: `/v1/otp/${challengeId}/status`,
      headers: auth(statuslessToken),
    });
    expect(forbidden.statusCode).toBe(403);

    await challengeStore.create({
      id: 'ch_other_tenant',
      tenantId: '00000000-0000-4000-8000-000000000999',
      externalRef: null,
      channel: 'sms',
      destination: '+2348000000001',
      codeHash: 'hash',
      codeLength: 6,
      maxAttempts: 5,
      expiresAt: new Date(START.getTime() + 300_000),
      now: START,
    });

    const crossTenant = await app.inject({
      method: 'GET',
      url: '/v1/otp/ch_other_tenant/status',
      headers: auth(token),
    });
    expect(crossTenant.statusCode).toBe(404);

    const missing = await app.inject({
      method: 'GET',
      url: '/v1/otp/missing/status',
      headers: auth(token),
    });
    expect(missing.statusCode).toBe(404);
  });

  it('returns a null delivery when a challenge has no delivery record', async () => {
    const { app, token, tenantId, challengeStore } = await buildHarness();
    await challengeStore.create({
      id: 'ch_without_delivery',
      tenantId,
      externalRef: null,
      channel: 'sms',
      destination: '+2348000000000',
      codeHash: 'hash',
      codeLength: 6,
      maxAttempts: 5,
      expiresAt: new Date(START.getTime() + 300_000),
      now: START,
    });

    const response = await app.inject({
      method: 'GET',
      url: '/v1/otp/ch_without_delivery/status',
      headers: auth(token),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json().data.delivery).toBeNull();
  });

  it('returns 400 for an unlinked Telegram recipient', async () => {
    const { app, token } = await buildHarness({ telegram: true });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/otp/request',
      headers: auth(token),
      payload: { channel: 'telegram', externalRef: 'missing-user' },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'No active Telegram link for this recipient',
    });
  });

  it('rejects Telegram as an explicit SMS provider', async () => {
    const { app, token } = await buildHarness({ telegram: true });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/otp/request',
      headers: auth(token),
      payload: { channel: 'sms', destination: '+2348000000000', provider: 'telegram' },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_ERROR');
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
