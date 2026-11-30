import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { preHandlerHookHandler } from 'fastify';
import type { TenantStore } from './infrastructure/database/interfaces/tenant-store.js';
import { defaultMetrics } from './infrastructure/metrics/metrics.js';
import type { MetricsRegistry } from './infrastructure/metrics/metrics.js';
import { healthRoutes } from './modules/monitoring/health.routes.js';
import { metricsRoutes } from './modules/monitoring/metrics.routes.js';
import type { ReadinessProbe } from './modules/monitoring/readiness.js';
import type { OtpService } from './modules/otp/otp.service.js';
import { otpRoutes } from './modules/otp/otp.routes.js';
import type { DeliveryService } from './modules/delivery/delivery.service.js';
import type { ProviderRegistry } from './modules/providers/registry.js';
import type { ProviderWebhookService } from './modules/providers/webhook.service.js';
import { providerRoutes } from './modules/providers/provider.routes.js';
import type { TelegramServices } from './modules/telegram/telegram.factory.js';
import { telegramRoutes } from './modules/telegram/telegram.routes.js';
import type { OutboundWebhookService } from './modules/webhooks/webhook.service.js';
import { webhookRoutes } from './modules/webhooks/webhook.routes.js';
import { registerErrorHandler } from './shared/errors/error-handler.js';
import { registerRawBodyParser } from './shared/http/raw-body.js';

export interface AppServices {
  authenticate: preHandlerHookHandler;
  otp: OtpService;
  delivery: DeliveryService;
  tenants: TenantStore;
  providers: ProviderRegistry;
  telegram?: TelegramServices | null;
  providerWebhooks?: ProviderWebhookService | null;
  outboundWebhooks?: OutboundWebhookService | null;
}

export interface CreateAppOptions {
  serviceName?: string;
  serviceVersion?: string;
  loggerInstance?: Logger;
  readinessProbes?: ReadinessProbe[];
  metrics?: MetricsRegistry;
  metricsEnabled?: boolean;
  services?: AppServices;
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

  const metrics = options.metrics ?? defaultMetrics;
  const metricsEnabled = options.metricsEnabled ?? true;
  const startedAt = new WeakMap<object, bigint>();

  app.addHook('onRequest', async (request) => {
    startedAt.set(request, process.hrtime.bigint());
  });

  app.addHook('onResponse', async (request, reply) => {
    const start = startedAt.get(request);
    if (!start) {
      return;
    }
    const route = request.routeOptions?.url ?? 'unmatched';
    const labels = { method: request.method, route, status: reply.statusCode };
    metrics.increment('http_requests_total', labels);
    metrics.observe(
      'http_request_duration_seconds',
      Number(process.hrtime.bigint() - start) / 1_000_000_000,
      { method: request.method, route },
    );
  });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-request-id', request.id);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('cache-control', 'no-store');
    return payload;
  });

  registerErrorHandler(app);

  if (options.services) {
    registerRawBodyParser(app);
    const services = options.services;
    void app.register(otpRoutes, {
      prefix: '/v1',
      ...services,
      telegramLinking: services.telegram?.linking ?? null,
    });
    if (services.telegram) {
      void app.register(telegramRoutes, {
        prefix: '/v1',
        authenticate: services.authenticate,
        linking: services.telegram.linking,
        webhook: services.telegram.webhook,
      });
    }
    if (services.providerWebhooks) {
      void app.register(providerRoutes, {
        prefix: '/v1',
        webhooks: services.providerWebhooks,
      });
    }
    if (services.outboundWebhooks) {
      void app.register(webhookRoutes, {
        prefix: '/v1',
        authenticate: services.authenticate,
        service: services.outboundWebhooks,
      });
    }
  }

  if (metricsEnabled) {
    void app.register(metricsRoutes, { prefix: '/v1', metrics });
  }

  void app.register(healthRoutes, {
    prefix: '/v1',
    serviceName: options.serviceName ?? 'otp-infrastructure',
    serviceVersion: options.serviceVersion ?? '0.1.0',
    probes: options.readinessProbes ?? [],
  });

  return app;
}
