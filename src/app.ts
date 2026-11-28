import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import { healthRoutes } from './modules/monitoring/health.routes.js';
import type { ReadinessProbe } from './modules/monitoring/readiness.js';
import { registerErrorHandler } from './shared/errors/error-handler.js';

export interface CreateAppOptions {
  serviceName?: string;
  serviceVersion?: string;
  loggerInstance?: Logger;
  readinessProbes?: ReadinessProbe[];
}

export function createApp(options: CreateAppOptions = {}): FastifyInstance {
  const app = Fastify({
    ...(options.loggerInstance ? { loggerInstance: options.loggerInstance } : { logger: false }),
    genReqId: (request) => {
      const header = request.headers['x-request-id'];
      if (typeof header === 'string' && header.trim() !== '') {
        return header;
      }
      return randomUUID();
    },
  }) as unknown as FastifyInstance;

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id);
    return payload;
  });

  registerErrorHandler(app);

  void app.register(healthRoutes, {
    prefix: '/v1',
    serviceName: options.serviceName ?? 'otp-infrastructure',
    serviceVersion: options.serviceVersion ?? '0.1.0',
    probes: options.readinessProbes ?? [],
  });

  return app;
}
