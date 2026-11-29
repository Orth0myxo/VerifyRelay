import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
import { DeliveryService } from '../../../src/modules/delivery/delivery.service.js';
import type { DeliveryQueueJob } from '../../../src/modules/delivery/queue.js';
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

describe.skipIf(!enabled)('BullMQ delivery queue and worker', () => {
  let owner!: DatabaseHandle;
  let tenantId = '';
  let redis: Redis;

  beforeAll(async () => {
    owner = createOwnerDatabase();
    await runMigrations();
    redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
    const tenants = new PostgresTenantStore(owner);
    const apiKeys = new PostgresApiKeyStore(owner);
    const service = new TenantService({ tenants, apiKeys });
    const created = await service.createTenant({
      slug: uniqueSlug('bullmq'),
      name: 'BullMQ Tenant',
    });
    tenantId = created.tenant.id;
    await service.updateConfig(tenantId, { primaryProvider: 'fake', smsEnabled: true });
  });

  afterAll(async () => {
    if (owner) {
      await deleteTenants(owner, [tenantId]);
      await owner.close();
    }
    await redis?.quit();
  });

  async function cleanupQueue(prefix: string): Promise<void> {
    const keys = await redis.keys(`${prefix}:*`);
    if (keys.length > 0) {
      await redis.del(...keys);
    }
  }

  it('enqueues a delivery, processes it and schedules a delayed retry', async () => {
    const queueName = uniqueName('delivery');
    const prefix = uniqueName('bull');
    const challenges = new PostgresChallengeStore(owner);
    const deliveries = new PostgresDeliveryStore(owner);
    const provider = new FakeProvider('fake', [
      { outcome: 'transient_error', code: 'busy', message: 'Busy', retryAfterSeconds: 1 },
    ]);
    const queue = new BullMQDeliveryQueue({
      connection: { url: redisUrl },
      queueName,
      prefix,
    });
    const service = new DeliveryService({
      deliveries,
      challenges,
      queue,
      cipher: new AesGcmPayloadCipher(parseQueueEncryptionKey(createQueueEncryptionKey())),
      providers: [provider],
      maxAttempts: 2,
      retryBaseSeconds: 1,
      retryMaxSeconds: 1,
    });
    const worker = createBullMQDeliveryWorker({
      connection: { url: redisUrl },
      service,
      queueName,
      prefix,
      concurrency: 1,
    });

    try {
      const now = new Date();
      const challenge = await challenges.create({
        id: `ch_${uniqueName('bullmq')}`,
        tenantId,
        externalRef: null,
        channel: 'sms',
        destination: '+10000000030',
        codeHash: 'hash-bullmq',
        codeLength: 6,
        maxAttempts: 5,
        expiresAt: new Date(now.getTime() + 300_000),
        now,
      });

      const delivery = await service.enqueueOtpDelivery({
        tenantId,
        challenge,
        code: '123456',
        provider: 'fake',
      });

      const accepted = await waitFor(
        async () => {
          const record = await deliveries.findById(tenantId, delivery.id);
          return record?.state === 'accepted' ? record : null;
        },
        { timeoutMs: 15_000 },
      );

      expect(accepted.attempt).toBe(2);
      expect(provider.requests).toHaveLength(2);
      expect(provider.requests.map((request) => request.destination)).toEqual([
        '+10000000030',
        '+10000000030',
      ]);
    } finally {
      await worker.close();
      await queue.close();
      await cleanupQueue(prefix);
    }
  });

  it('deduplicates jobs by delivery id and attempt', async () => {
    const queueName = uniqueName('dedupe');
    const prefix = uniqueName('bull');
    const queue = new BullMQDeliveryQueue({
      connection: { url: redisUrl },
      queueName,
      prefix,
    });
    const probe = new Queue<DeliveryQueueJob>(queueName, {
      connection: { url: redisUrl },
      prefix,
    });
    const job: DeliveryQueueJob = {
      deliveryId: 'dlv_dedupe',
      attempt: 1,
      payload: 'payload',
    };

    try {
      await queue.enqueue(job);
      await queue.enqueue(job);

      const counts = await waitFor(
        async () => {
          const value = await probe.getJobCounts('waiting', 'delayed');
          return value.waiting === 1 ? value : null;
        },
        { timeoutMs: 5_000 },
      );

      expect(counts.waiting).toBe(1);
    } finally {
      await probe.close();
      await queue.close();
      await cleanupQueue(prefix);
    }
  });

  it('moves undecodable jobs to the dead-letter queue', async () => {
    const queueName = uniqueName('deadletter');
    const prefix = uniqueName('bull');
    const challenges = new PostgresChallengeStore(owner);
    const deliveries = new PostgresDeliveryStore(owner);
    const queue = new BullMQDeliveryQueue({
      connection: { url: redisUrl },
      queueName,
      prefix,
    });
    const service = new DeliveryService({
      deliveries,
      challenges,
      queue,
      cipher: new AesGcmPayloadCipher(parseQueueEncryptionKey(createQueueEncryptionKey())),
      providers: [new FakeProvider()],
    });
    const worker = createBullMQDeliveryWorker({
      connection: { url: redisUrl },
      service,
      queueName,
      prefix,
      concurrency: 1,
    });
    const deadLetterProbe = new Queue<{ job: DeliveryQueueJob; reason: string }>(
      `${queueName}-dead-letter`,
      { connection: { url: redisUrl }, prefix },
    );

    try {
      await queue.enqueue({
        deliveryId: 'missing',
        attempt: 1,
        payload: 'not-encrypted',
      });

      const jobs = await waitFor(
        async () => {
          const waiting = await deadLetterProbe.getJobs(['waiting']);
          return waiting.length > 0 ? waiting : null;
        },
        { timeoutMs: 10_000 },
      );

      expect(jobs[0]?.data).toMatchObject({ reason: 'payload_decryption_failed' });
    } finally {
      await worker.close();
      await deadLetterProbe.close();
      await queue.close();
      await cleanupQueue(prefix);
    }
  });
});
