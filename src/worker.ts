import 'dotenv/config';
import { createBullMQDeliveryWorker } from './infrastructure/queue/bullmq/bullmq-delivery.worker.js';
import { createLogger } from './infrastructure/logging/logger.js';
import { loadEnv } from './config/env.js';
import { createContainer } from './composition/container.js';
import { createDependencyProbes } from './modules/monitoring/dependency-probes.js';
import { createWorkerHealthApp } from './modules/monitoring/worker-health.js';

const env = loadEnv();

const logger = createLogger({
  level: env.LOG_LEVEL,
  serviceName: `${env.SERVICE_NAME}-worker`,
  serviceVersion: env.SERVICE_VERSION,
  pretty: env.NODE_ENV === 'development',
});

const container = createContainer(env, {
  onEventError: (error, event) => {
    logger.error({ err: error, eventKey: event.key }, 'delivery event publication failed');
  },
});
const outboxIntervalMs = Number(process.env.WEBHOOK_WORKER_INTERVAL_SECONDS ?? '10') * 1000;
const retentionIntervalMs = Number(process.env.RETENTION_INTERVAL_SECONDS ?? '3600') * 1000;

let deliveryWorker: ReturnType<typeof createBullMQDeliveryWorker> | undefined;
let outboxTimer: NodeJS.Timeout | undefined;
let retentionTimer: NodeJS.Timeout | undefined;
let outboxRunning = false;
let retentionRunning = false;
let workerReady = false;

const healthApp = createWorkerHealthApp({
  serviceName: `${env.SERVICE_NAME}-worker`,
  serviceVersion: env.SERVICE_VERSION,
  probes: [
    ...createDependencyProbes({
      database: container.database,
      redis: container.redis,
      required: env.NODE_ENV === 'production',
    }),
    { name: 'worker', check: async () => workerReady },
  ],
});

async function runOutbox(): Promise<void> {
  if (outboxRunning || !container.outboundWebhooks) {
    return;
  }
  outboxRunning = true;
  try {
    const now = new Date();
    const tenantIds = await container.stores.maintenance.listDueWebhookTenants(now, 50);
    for (const tenantId of tenantIds) {
      await container.outboundWebhooks.processDue(tenantId, 20);
    }
  } catch (error) {
    logger.error({ err: error }, 'outbound webhook poll failed');
  } finally {
    outboxRunning = false;
  }
}

async function runRetention(): Promise<void> {
  if (retentionRunning) {
    return;
  }
  retentionRunning = true;
  try {
    const result = await container.retention.run();
    logger.info(result, 'retention run complete');
  } catch (error) {
    logger.error({ err: error }, 'retention run failed');
  } finally {
    retentionRunning = false;
  }
}

async function start(): Promise<void> {
  await healthApp.listen({ host: env.HOST, port: env.WORKER_HEALTH_PORT });

  if (env.REDIS_URL) {
    deliveryWorker = createBullMQDeliveryWorker({
      connection: { url: env.REDIS_URL },
      service: container.appServices.delivery,
      concurrency: Number(process.env.WORKER_CONCURRENCY ?? '5'),
    });
    deliveryWorker.on('failed', (job, error) => {
      logger.error({ jobId: job?.id, err: error }, 'delivery job failed');
    });
    logger.info('delivery worker started');
  } else {
    logger.warn('REDIS_URL is not set; delivery worker is disabled');
  }

  if (container.outboundWebhooks) {
    outboxTimer = setInterval(() => {
      void runOutbox();
    }, outboxIntervalMs);
    void runOutbox();
    logger.info({ intervalMs: outboxIntervalMs }, 'outbound webhook worker started');
  }

  retentionTimer = setInterval(() => {
    void runRetention();
  }, retentionIntervalMs);
  void runRetention();

  workerReady = true;
}

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  logger.info({ signal }, 'shutting down worker');
  if (outboxTimer) {
    clearInterval(outboxTimer);
  }
  if (retentionTimer) {
    clearInterval(retentionTimer);
  }
  workerReady = false;
  await deliveryWorker?.close();
  await healthApp.close();
  await container.close();
  process.exit(0);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void shutdown(signal);
  });
}

void start().catch(async (error) => {
  logger.error({ err: error }, 'failed to start worker');
  if (outboxTimer) {
    clearInterval(outboxTimer);
  }
  if (retentionTimer) {
    clearInterval(retentionTimer);
  }
  await deliveryWorker?.close().catch(() => undefined);
  await healthApp.close().catch(() => undefined);
  await container.close().catch(() => undefined);
  process.exitCode = 1;
});
