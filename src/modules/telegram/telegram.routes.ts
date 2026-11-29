import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badRequest } from '../../shared/errors/index.js';
import { success } from '../../shared/http/response.js';
import type { AuthContext } from '../auth/auth-context.js';
import type { preHandlerHookHandler } from 'fastify';
import { requireScopes } from '../auth/authenticate.js';
import type { TelegramLinkingService } from './telegram-linking.service.js';
import type { TelegramWebhookService } from './telegram-webhook.service.js';

const createLinkBodySchema = z.object({
  externalRef: z.string().trim().min(1).max(128),
});

const externalRefParamsSchema = z.object({
  externalRef: z.string().trim().min(1).max(128),
});

export interface TelegramRouteDependencies {
  authenticate: preHandlerHookHandler;
  linking: TelegramLinkingService;
  webhook: TelegramWebhookService | null;
}

export async function telegramRoutes(
  app: FastifyInstance,
  deps: TelegramRouteDependencies,
): Promise<void> {
  const { authenticate, linking, webhook } = deps;

  app.post(
    '/telegram/links',
    { preHandler: [authenticate, requireScopes(['telegram:link'])] },
    async (request, reply) => {
      const auth = request.auth as AuthContext;
      const parsed = createLinkBodySchema.safeParse(request.body);
      if (!parsed.success) {
        throw badRequest('Invalid Telegram link request', parsed.error.flatten());
      }

      const result = await linking.createLinkToken({
        tenantId: auth.tenantId,
        externalRef: parsed.data.externalRef,
      });

      return reply.status(201).send(success(result, request.id));
    },
  );

  app.delete(
    '/telegram/links/:externalRef',
    { preHandler: [authenticate, requireScopes(['telegram:link'])] },
    async (request, reply) => {
      const auth = request.auth as AuthContext;
      const parsed = externalRefParamsSchema.safeParse(request.params);
      if (!parsed.success) {
        throw badRequest('Invalid Telegram link reference', parsed.error.flatten());
      }

      const link = await linking.revokeLink(auth.tenantId, parsed.data.externalRef);
      return reply.send(
        success({ revoked: link !== null, externalRef: parsed.data.externalRef }, request.id),
      );
    },
  );

  if (webhook) {
    app.post('/webhooks/telegram', async (request, reply) => {
      const result = await webhook.handle({
        headers: request.headers,
        body: request.body,
      });
      return reply.send(success(result, request.id));
    });
  }
}
