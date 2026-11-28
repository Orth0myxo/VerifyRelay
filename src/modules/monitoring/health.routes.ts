import type { FastifyPluginAsync } from 'fastify';
import { success } from '../../shared/http/response.js';
import { runReadinessProbes } from './readiness.js';
import type { ReadinessProbe } from './readiness.js';

export interface HealthRoutesOptions {
  serviceName: string;
  serviceVersion: string;
  probes?: ReadinessProbe[];
}

export const healthRoutes: FastifyPluginAsync<HealthRoutesOptions> = async (app, options) => {
  app.get('/health', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    return success(
      {
        status: 'ok',
        service: options.serviceName,
        version: options.serviceVersion,
        uptimeSeconds: Math.floor(process.uptime()),
        timestamp: new Date().toISOString(),
      },
      request.id,
    );
  });

  app.get('/ready', async (request, reply) => {
    const checks = await runReadinessProbes(options.probes ?? []);
    const ready = checks.every((check) => check.status === 'up');

    reply.header('cache-control', 'no-store');
    reply.status(ready ? 200 : 503);
    return success(
      {
        status: ready ? 'ready' : 'not_ready',
        checks,
        timestamp: new Date().toISOString(),
      },
      request.id,
    );
  });
};
