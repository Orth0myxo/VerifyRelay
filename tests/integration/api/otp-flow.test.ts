import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app.js';
import {
  AesGcmPayloadCipher,
  createQueueEncryptionKey,
  parseQueueEncryptionKey,
} from '../../../src/infrastructure/crypto/aes-gcm-payload-cipher.js';
import { PostgresApiKeyStore } from '../../../src/infrastructure/database/adapters/postgres/api-key.store.js';
import { PostgresChallengeStore } from '../../../src/infrastructure/database/adapters/postgres/challenge.store.js';
import { PostgresDeliveryStore } from '../../../src/infrastructure/database/adapters/postgres/delivery.store.js';
import { PostgresTenantStore } from '../../../src/infrastructure/database/adapters/postgres/tenant.store.js';
import type { DatabaseHandle } from '../../../src/infrastructure/database/connection.js';
import { BullMQDeliveryQueue } from '../../../src/infrastructure/queue/bullmq/bullmq-delivery.queue.js';
import { createBullMQDeliveryWorker } from '../../../src/infrastructure/queue/bullmq/bullmq-delivery.worker.js';
import { RedisRateLimiter } from '../../../src/infrastructure/rate-limit/redis.rate-limiter.js';
import { createAuthenticateHook } from '../../../src/modules/auth/authenticate.js';
import { DeliveryService } from '../../../src/modules/delivery/delivery.service.js';
import { OtpService } from '../../../src/modules/otp/otp.service.js';
import { ProviderRegistry } from '../../../src/modules/providers/registry.js';
import { TenantService } from '../../../src/modules/tenants/tenant.service.js';
import {
  createOwnerDatabase,
  deleteTenants,
  hasDatabase,
  hasRedis,
  redisUrl,
  runMigrations,
  uniqueName,
  uniqueSlug,
  waitFor,
} from '../helpers/services.js';
import { FakeProvider } from '../helpers/fake-provider.js';

const enabled = hasDatabase && hasRedis;
const PEPPER = 'integration-pepper-at-least-16-chars';

describe.skipIf(!enabled)('OTP API over PostgreSQL and Redis', () => {
  let owner!: DatabaseHandle;
  let redis: Redis;
  let app: FastifyInstance | undefined;
  let worker: ReturnType<typeof createBullMQDeliveryWorker> | undefined;
  let queue: BullMQDeliveryQueue | undefined;
  let provider: FakeProvider;
  let deliveryStore: PostgresDeliveryStore;
  let tenantA = '';
  let tenantB = '';
  let tokenA = '';
  let tokenB = '';
  let prefix = '';

  beforeAll(async () => {
    owner = createOwnerDatabase();
    await runMigrations();
    redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
    provider = new FakeProvider();

    const tenants = new PostgresTenantStore(owner);
    const apiKeys = new PostgresApiKeyStore(owner);
    const challenges = new PostgresChallengeStore(owner);
    deliveryStore = new PostgresDeliveryStore(owner);

    const queueName = uniqueName('api-delivery');
    prefix = uniqueName('bull');
    queue = new BullMQDeliveryQueue({
      connection: { url: redisUrl },
      queueName,
      prefix,
    });

    const delivery = new DeliveryService({
      deliveries: deliveryStore,
      challenges,
      queue,
      cipher: new AesGcmPayloadCipher(parseQueueEncryptionKey(createQueueEncryptionKey())),
      providers: [provider],
      maxAttempts: 2,
      retryBaseSeconds: 1,
      retryMaxSeconds: 1,
    });

    const otp = new OtpService({
      challenges,
      rateLimiter: new RedisRateLimiter(redis),
      pepper: PEPPER,
      newCode: () => '123456',
      rateLimits: {
        requestPerDestination: { limit: 2, windowSeconds: 60 },
        requestPerTenant: { limit: 100, windowSeconds: 60 },
        resendPerChallenge: { limit: 100, windowSeconds: 60 },
      },
    });

    const tenantService = new TenantService({ tenants, apiKeys });
    const createdA = await tenantService.createTenant({
      slug: uniqueSlug('api-a'),
      name: 'API Tenant A',
    });
    const createdB = await tenantService.createTenant({
      slug: uniqueSlug('api-b'),
      name: 'API Tenant B',
    });
    tenantA = createdA.tenant.id;
    tenantB = createdB.tenant.id;
    await tenantService.updateConfig(tenantA, { primaryProvider: 'fake', smsEnabled: true });
    await tenantService.updateConfig(tenantB, { primaryProvider: 'fake', smsEnabled: true });
    tokenA = (await tenantService.issueApiKey(tenantA, { name: 'api-a' })).plaintext;
    tokenB = (await tenantService.issueApiKey(tenantB, { name: 'api-b' })).plaintext;

    app = createApp({
      services: {
        authenticate: createAuthenticateHook({ apiKeys, tenants }),
        otp,
        delivery,
        tenants,
        providers: new ProviderRegistry([provider]),
      },
    });
    await app.ready();

    worker = createBullMQDeliveryWorker({
      connection: { url: redisUrl },
      service: delivery,
      queueName,
      prefix,
      concurrency: 1,
    });
  });

  afterAll(async () => {
    await worker?.close();
    await app?.close();
    await queue?.close();

    if (redis) {
      if (prefix) {
        const queueKeys = await redis.keys(`${prefix}:*`);
        if (queueKeys.length > 0) {
          await redis.del(...queueKeys);
        }
      }
      const rateLimitKeys = await redis.keys('otp:rl:*');
      const ours = rateLimitKeys.filter(
        (key) =>
          (tenantA.length > 0 && key.includes(tenantA)) ||
          (tenantB.length > 0 && key.includes(tenantB)),
      );
      if (ours.length > 0) {
        await redis.del(...ours);
      }
      await redis.quit();
    }

    if (owner) {
      await deleteTenants(owner, [tenantA, tenantB]);
      await owner.close();
    }
  });

  function auth(token: string): Record<string, string> {
    return { authorization: `Bearer ${token}` };
  }

  it('creates a challenge, processes the delivery and verifies the code', async () => {
    const response = await app!.inject({
      method: 'POST',
      url: '/v1/otp/request',
      headers: auth(tokenA),
      payload: { channel: 'sms', destination: '+10000000100', externalRef: 'user-a' },
    });
    const body = response.json();

    expect(response.statusCode).toBe(201);
    expect(body.data.delivery.state).toBe('queued');
    expect(JSON.stringify(body)).not.toContain('123456');

    const accepted = await waitFor(
      async () => {
        const record = await deliveryStore.findById(tenantA, body.data.delivery.id);
        return record?.state === 'accepted' ? record : null;
      },
      { timeoutMs: 10_000 },
    );
    expect(accepted.providerMessageId).toBeTruthy();
    expect(provider.requests.some((request) => request.challengeId === body.data.challengeId)).toBe(
      true,
    );

    const verify = await app!.inject({
      method: 'POST',
      url: '/v1/otp/verify',
      headers: auth(tokenA),
      payload: { challengeId: body.data.challengeId, code: '123456' },
    });

    expect(verify.statusCode).toBe(200);
    expect(verify.json().data).toMatchObject({
      status: 'verified',
      challengeId: body.data.challengeId,
    });
    expect(JSON.stringify(verify.json())).not.toContain('codeHash');
  });

  it('enforces the Redis destination rate limit', async () => {
    const payload = { channel: 'sms', destination: '+10000000101' };
    const first = await app!.inject({
      method: 'POST',
      url: '/v1/otp/request',
      headers: auth(tokenA),
      payload,
    });
    const second = await app!.inject({
      method: 'POST',
      url: '/v1/otp/request',
      headers: auth(tokenA),
      payload,
    });
    const third = await app!.inject({
      method: 'POST',
      url: '/v1/otp/request',
      headers: auth(tokenA),
      payload,
    });

    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);
    expect(third.statusCode).toBe(429);
    expect(third.json().error.code).toBe('RATE_LIMITED');
  });

  it('does not reveal another tenant challenge and verifies the owner', async () => {
    const requested = await app!.inject({
      method: 'POST',
      url: '/v1/otp/request',
      headers: auth(tokenB),
      payload: { channel: 'sms', destination: '+10000000102', externalRef: 'user-b' },
    });
    expect(requested.statusCode).toBe(201);
    const challengeId = requested.json().data.challengeId;

    const crossTenant = await app!.inject({
      method: 'POST',
      url: '/v1/otp/verify',
      headers: auth(tokenA),
      payload: { challengeId, code: '123456' },
    });
    expect(crossTenant.statusCode).toBe(200);
    expect(crossTenant.json().data).toMatchObject({ status: 'not_found' });

    const ownerVerify = await app!.inject({
      method: 'POST',
      url: '/v1/otp/verify',
      headers: auth(tokenB),
      payload: { challengeId, code: '123456' },
    });
    expect(ownerVerify.statusCode).toBe(200);
    expect(ownerVerify.json().data).toMatchObject({ status: 'verified' });
  });
});
