import type { FastifyPluginAsync } from 'fastify';
import { success } from '../../shared/http/response.js';

export interface HealthRoutesOptions {
  serviceName: string;
  serviceVersion: string;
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
    reply.header('cache-control', 'no-store');
    return success(
      {
        status: 'ready',
        checks: {},
        timestamp: new Date().toISOString(),
      },
      request.id,
    );
  });
};
