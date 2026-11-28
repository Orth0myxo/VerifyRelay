import 'dotenv/config';
import { createApp } from './app.js';
import { loadEnv } from './config/env.js';
import { createDatabase } from './infrastructure/database/connection.js';
import { createLogger } from './infrastructure/logging/logger.js';

const env = loadEnv();

const logger = createLogger({
  level: env.LOG_LEVEL,
  serviceName: env.SERVICE_NAME,
  serviceVersion: env.SERVICE_VERSION,
  pretty: env.NODE_ENV === 'development',
});

const database = env.DATABASE_URL ? createDatabase(env.DATABASE_URL) : undefined;
const readinessProbes = database ? [{ name: 'database', check: () => database.ping() }] : [];

const app = createApp({
  serviceName: env.SERVICE_NAME,
  serviceVersion: env.SERVICE_VERSION,
  loggerInstance: logger,
  readinessProbes,
});

if (database) {
  app.addHook('onClose', async () => {
    await database.close();
  });
}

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
