import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badRequest } from '../../shared/errors/index.js';
import { success } from '../../shared/http/response.js';
import type { ProviderWebhookService } from './webhook.service.js';

const querySchema = z.object({
  tenantId: z.string().uuid(),
});

const paramsSchema = z.object({
  provider: z.string().trim().min(1).max(64),
});

export interface ProviderRouteDependencies {
  webhooks: ProviderWebhookService;
}

export async function providerRoutes(
  app: FastifyInstance,
  deps: ProviderRouteDependencies,
): Promise<void> {
  app.post('/webhooks/providers/:provider', async (request, reply) => {
    const params = paramsSchema.safeParse(request.params);
    if (!params.success) {
      throw badRequest('Invalid provider webhook path', params.error.flatten());
    }
    const query = querySchema.safeParse(request.query);
    if (!query.success) {
      throw badRequest('tenantId query parameter is required', query.error.flatten());
    }

    const result = await deps.webhooks.handle({
      tenantId: query.data.tenantId,
      provider: params.data.provider,
      request: {
        headers: request.headers,
        body: request.body,
        ...(request.rawBody !== undefined ? { rawBody: request.rawBody } : {}),
      },
    });

    return reply.send(success(result, request.id));
  });
}
