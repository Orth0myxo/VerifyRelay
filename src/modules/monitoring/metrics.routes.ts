import type { FastifyPluginAsync } from 'fastify';
import type { MetricsRegistry } from '../../infrastructure/metrics/metrics.js';

export interface MetricsRoutesOptions {
  metrics: MetricsRegistry;
}

export const metricsRoutes: FastifyPluginAsync<MetricsRoutesOptions> = async (app, options) => {
  app.get('/metrics', async (_request, reply) => {
    reply.header('content-type', 'text/plain; version=0.0.4; charset=utf-8');
    reply.header('cache-control', 'no-store');
    return options.metrics.render();
  });
};
