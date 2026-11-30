import 'dotenv/config';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createContainer } from './composition/container.js';
import { createLogger } from './infrastructure/logging/logger.js';
import { createDependencyProbes } from './modules/monitoring/dependency-probes.js';

const env = loadEnv();

const logger = createLogger({
  level: env.LOG_LEVEL,
  serviceName: env.SERVICE_NAME,
  serviceVersion: env.SERVICE_VERSION,
  pretty: env.NODE_ENV === 'development',
});

const container = createContainer(env, {
  onEventError: (error, event) => {
    logger.error({ err: error, eventKey: event.key }, 'delivery event publication failed');
  },
});
const readinessProbes = createDependencyProbes({
  database: container.database,
  redis: container.redis,
  required: env.NODE_ENV === 'production',
});

const app = createApp({
  serviceName: env.SERVICE_NAME,
  serviceVersion: env.SERVICE_VERSION,
  loggerInstance: logger,
  readinessProbes,
  metricsEnabled: env.METRICS_ENABLED === 'true',
  services: container.appServices,
});

app.addHook('onClose', async () => {
  await container.close();
});

async function start(): Promise<void> {
  try {
    await app.listen({ host: env.HOST, port: env.PORT });
  } catch (error) {
    logger.error({ err: error }, 'failed to start server');
    process.exitCode = 1;
  }
}

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  logger.info({ signal }, 'shutting down');
  try {
    await app.close();
  } catch (error) {
    logger.error({ err: error }, 'error during shutdown');
  }
  process.exit(0);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void shutdown(signal);
  });
}

void start();
