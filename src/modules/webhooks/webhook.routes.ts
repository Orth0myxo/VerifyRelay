import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { preHandlerHookHandler } from 'fastify';
import { badRequest, notFound } from '../../shared/errors/index.js';
import { success } from '../../shared/http/response.js';
import type { AuthContext } from '../auth/auth-context.js';
import { requireScopes } from '../auth/authenticate.js';
import type { OutboundWebhookService } from './webhook.service.js';

const createEndpointBodySchema = z.object({
  url: z.string().url(),
  description: z.string().trim().min(1).max(200).optional(),
  secret: z.string().min(16).max(256).optional(),
});

const endpointParamsSchema = z.object({
  endpointId: z.string().uuid(),
});

export interface WebhookRouteDependencies {
  authenticate: preHandlerHookHandler;
  service: OutboundWebhookService;
}

export async function webhookRoutes(
  app: FastifyInstance,
  deps: WebhookRouteDependencies,
): Promise<void> {
  const { authenticate, service } = deps;
  const admin = [authenticate, requireScopes(['admin'])];

  app.post('/webhooks/endpoints', { preHandler: admin }, async (request, reply) => {
    const auth = request.auth as AuthContext;
    const parsed = createEndpointBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw badRequest('Invalid webhook endpoint', parsed.error.flatten());
    }

    const result = await service.createEndpoint({
      tenantId: auth.tenantId,
      url: parsed.data.url,
      ...(parsed.data.description ? { description: parsed.data.description } : {}),
      ...(parsed.data.secret ? { secret: parsed.data.secret } : {}),
    });

    return reply.status(201).send(
      success(
        {
          endpoint: {
            id: result.endpoint.id,
            url: result.endpoint.url,
            description: result.endpoint.description,
            status: result.endpoint.status,
            createdAt: result.endpoint.createdAt,
          },
          secret: result.secret,
        },
        request.id,
      ),
    );
  });

  app.get('/webhooks/endpoints', { preHandler: admin }, async (request, reply) => {
    const auth = request.auth as AuthContext;
    const endpoints = await service.listEndpoints(auth.tenantId);
    return reply.send(
      success(
        endpoints.map((endpoint) => ({
          id: endpoint.id,
          url: endpoint.url,
          description: endpoint.description,
          status: endpoint.status,
          createdAt: endpoint.createdAt,
        })),
        request.id,
      ),
    );
  });

  app.delete('/webhooks/endpoints/:endpointId', { preHandler: admin }, async (request, reply) => {
    const auth = request.auth as AuthContext;
    const parsed = endpointParamsSchema.safeParse(request.params);
    if (!parsed.success) {
      throw badRequest('Invalid webhook endpoint id', parsed.error.flatten());
    }

    const endpoint = await service.disableEndpoint(auth.tenantId, parsed.data.endpointId);
    if (!endpoint) {
      throw notFound('Webhook endpoint not found');
    }

    return reply.send(success({ id: endpoint.id, status: endpoint.status }, request.id));
  });
}
