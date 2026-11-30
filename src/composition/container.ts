import { Redis } from 'ioredis';
import type { Env } from '../config/env.js';
import {
  AesGcmPayloadCipher,
  parseQueueEncryptionKey,
} from '../infrastructure/crypto/aes-gcm-payload-cipher.js';
import { InMemoryApiKeyStore } from '../infrastructure/database/adapters/in-memory/api-key.store.js';
import { InMemoryChallengeStore } from '../infrastructure/database/adapters/in-memory/challenge.store.js';
import { InMemoryDeliveryStore } from '../infrastructure/database/adapters/in-memory/delivery.store.js';
import { InMemoryMaintenanceStore } from '../infrastructure/database/adapters/in-memory/maintenance.store.js';
import { InMemoryTelegramLinkStore } from '../infrastructure/database/adapters/in-memory/telegram-link.store.js';
import { InMemoryTenantStore } from '../infrastructure/database/adapters/in-memory/tenant.store.js';
import { InMemoryWebhookStore } from '../infrastructure/database/adapters/in-memory/webhook.store.js';
import { PostgresApiKeyStore } from '../infrastructure/database/adapters/postgres/api-key.store.js';
import { PostgresChallengeStore } from '../infrastructure/database/adapters/postgres/challenge.store.js';
import { PostgresDeliveryStore } from '../infrastructure/database/adapters/postgres/delivery.store.js';
import { PostgresMaintenanceStore } from '../infrastructure/database/adapters/postgres/maintenance.store.js';
import { PostgresTelegramLinkStore } from '../infrastructure/database/adapters/postgres/telegram-link.store.js';
import { PostgresTenantStore } from '../infrastructure/database/adapters/postgres/tenant.store.js';
import { PostgresWebhookStore } from '../infrastructure/database/adapters/postgres/webhook.store.js';
import { createDatabase } from '../infrastructure/database/connection.js';
import type { DatabaseHandle } from '../infrastructure/database/connection.js';
import type { ApiKeyStore } from '../infrastructure/database/interfaces/api-key-store.js';
import type { ChallengeStore } from '../infrastructure/database/interfaces/challenge-store.js';
import type { DeliveryStore } from '../infrastructure/database/interfaces/delivery-store.js';
import type { MaintenanceStore } from '../infrastructure/database/interfaces/maintenance-store.js';
import type { TelegramLinkStore } from '../infrastructure/database/interfaces/telegram-link-store.js';
import type { TenantStore } from '../infrastructure/database/interfaces/tenant-store.js';
import type { WebhookStore } from '../infrastructure/database/interfaces/webhook-store.js';
import { BullMQDeliveryQueue } from '../infrastructure/queue/bullmq/bullmq-delivery.queue.js';
import { InMemoryDeliveryQueue } from '../infrastructure/queue/in-memory/in-memory-delivery.queue.js';
import { RedisRateLimiter } from '../infrastructure/rate-limit/redis.rate-limiter.js';
import { createAuthenticateHook } from '../modules/auth/authenticate.js';
import { DeliveryService } from '../modules/delivery/delivery.service.js';
import { RetentionService } from '../modules/maintenance/retention.service.js';
import { OtpService } from '../modules/otp/otp.service.js';
import { InMemoryRateLimiter } from '../modules/otp/rate-limiter.js';
import type { RateLimiter } from '../modules/otp/rate-limiter.js';
import { createProviderRegistry } from '../modules/providers/factory.js';
import { ProviderRegistry } from '../modules/providers/registry.js';
import { InMemoryReplayGuard } from '../modules/providers/replay-guard.js';
import { ProviderWebhookService } from '../modules/providers/webhook.service.js';
import { createTelegramServices } from '../modules/telegram/telegram.factory.js';
import type { TelegramServices } from '../modules/telegram/telegram.factory.js';
import { WebhookDeliveryEventPublisher } from '../modules/webhooks/delivery-event.publisher.js';
import { createOutboundWebhookService } from '../modules/webhooks/webhook.factory.js';
import type { OutboundWebhookService } from '../modules/webhooks/webhook.service.js';
import type { DeliveryQueue } from '../modules/delivery/queue.js';
import type { DeliveryEventErrorHandler } from '../modules/delivery/events.js';
import type { AppServices } from '../app.js';

export interface ContainerOptions {
  onEventError?: DeliveryEventErrorHandler;
}

export interface Stores {
  tenants: TenantStore;
  apiKeys: ApiKeyStore;
  challenges: ChallengeStore;
  deliveries: DeliveryStore;
  telegramLinks: TelegramLinkStore;
  webhooks: WebhookStore;
  maintenance: MaintenanceStore;
}

export interface RuntimeContainer {
  env: Env;
  database?: DatabaseHandle;
  redis?: Redis;
  stores: Stores;
  rateLimiter: RateLimiter;
  queue: DeliveryQueue;
  appServices: AppServices;
  telegram: TelegramServices | null;
  outboundWebhooks: OutboundWebhookService | null;
  retention: RetentionService;
  close(): Promise<void>;
}

function requireSecret(name: string, value: string | undefined): string {
  if (!value) {
    throw new Error(`${name} is required to start the service`);
  }
  return value;
}

export function createContainer(env: Env, options: ContainerOptions = {}): RuntimeContainer {
  const database = env.DATABASE_URL ? createDatabase(env.DATABASE_URL) : undefined;
  const stores: Stores = database
    ? {
        tenants: new PostgresTenantStore(database),
        apiKeys: new PostgresApiKeyStore(database),
        challenges: new PostgresChallengeStore(database),
        deliveries: new PostgresDeliveryStore(database),
        telegramLinks: new PostgresTelegramLinkStore(database),
        webhooks: new PostgresWebhookStore(database),
        maintenance: new PostgresMaintenanceStore(database),
      }
    : {
        tenants: new InMemoryTenantStore(),
        apiKeys: new InMemoryApiKeyStore(),
        challenges: new InMemoryChallengeStore(),
        deliveries: new InMemoryDeliveryStore(),
        telegramLinks: new InMemoryTelegramLinkStore(),
        webhooks: new InMemoryWebhookStore(),
        maintenance: new InMemoryMaintenanceStore(),
      };

  const redis = env.REDIS_URL
    ? new Redis(env.REDIS_URL, { maxRetriesPerRequest: null })
    : undefined;
  const rateLimiter: RateLimiter = redis ? new RedisRateLimiter(redis) : new InMemoryRateLimiter();
  const queue: DeliveryQueue = redis
    ? new BullMQDeliveryQueue({ connection: { url: env.REDIS_URL as string } })
    : new InMemoryDeliveryQueue();

  const pepper = requireSecret('OTP_HASH_PEPPER', env.OTP_HASH_PEPPER);
  const cipher = new AesGcmPayloadCipher(
    parseQueueEncryptionKey(requireSecret('QUEUE_ENCRYPTION_KEY', env.QUEUE_ENCRYPTION_KEY)),
  );

  const otp = new OtpService({
    challenges: stores.challenges,
    rateLimiter,
    pepper,
  });

  const telegram = createTelegramServices(env, {
    store: stores.telegramLinks,
    rateLimiter,
  });

  const smsProviders = createProviderRegistry(env);
  const providerList = [...smsProviders.list()];
  if (telegram) {
    providerList.push(telegram.provider);
  }
  const providers = new ProviderRegistry(providerList);

  const outboundWebhooks = createOutboundWebhookService(env, { store: stores.webhooks });
  const deliveryEvents = outboundWebhooks
    ? new WebhookDeliveryEventPublisher(outboundWebhooks)
    : null;

  const delivery = new DeliveryService({
    deliveries: stores.deliveries,
    challenges: stores.challenges,
    queue,
    cipher,
    providers: providerList,
    events: deliveryEvents,
    ...(options.onEventError ? { onEventError: options.onEventError } : {}),
  });

  const providerWebhooks = new ProviderWebhookService({
    providers,
    deliveries: stores.deliveries,
    replayGuard: new InMemoryReplayGuard(),
    events: deliveryEvents,
    ...(options.onEventError ? { onEventError: options.onEventError } : {}),
  });

  const appServices: AppServices = {
    authenticate: createAuthenticateHook({
      apiKeys: stores.apiKeys,
      tenants: stores.tenants,
    }),
    otp,
    delivery,
    tenants: stores.tenants,
    providers,
    telegram,
    providerWebhooks,
    outboundWebhooks,
  };

  const retention = new RetentionService({ store: stores.maintenance });

  return {
    env,
    ...(database ? { database } : {}),
    ...(redis ? { redis } : {}),
    stores,
    rateLimiter,
    queue,
    appServices,
    telegram,
    outboundWebhooks,
    retention,
    async close(): Promise<void> {
      const closeableQueue = queue as DeliveryQueue & { close?: () => Promise<void> };
      await closeableQueue.close?.();
      if (redis) {
        await redis.quit();
      }
      if (database) {
        await database.close();
      }
    },
  };
}
