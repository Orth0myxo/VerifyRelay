import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { TenantStore } from '../../infrastructure/database/interfaces/tenant-store.js';
import { badRequest, notFound } from '../../shared/errors/index.js';
import { success } from '../../shared/http/response.js';
import type { AuthContext } from '../auth/auth-context.js';
import type { preHandlerHookHandler } from 'fastify';
import { requireScopes } from '../auth/authenticate.js';
import type { DeliveryService } from '../delivery/delivery.service.js';
import { selectSmsProviderName } from '../providers/selection.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { TelegramLinkingService } from '../telegram/telegram-linking.service.js';
import type { OtpService } from './otp.service.js';
import { maskDestination } from './masking.js';
import type { OtpChannel, OtpPolicy } from './types.js';
import type { TenantConfig } from '../tenants/types.js';

const requestBodySchema = z.object({
  channel: z.enum(['sms', 'telegram']),
  destination: z.string().trim().min(1).max(128).optional(),
  externalRef: z.string().trim().min(1).max(128).optional(),
  provider: z.string().trim().min(1).max(64).optional(),
});

const resendBodySchema = z.object({
  challengeId: z.string().min(1).max(128),
});

const statusParamsSchema = z.object({
  challengeId: z.string().min(1).max(128),
});

const verifyBodySchema = z.object({
  challengeId: z.string().min(1).max(128),
  code: z.string().regex(/^\d{4,10}$/, 'code must be 4 to 10 digits'),
});

export interface OtpRouteDependencies {
  authenticate: preHandlerHookHandler;
  otp: OtpService;
  delivery: DeliveryService;
  tenants: TenantStore;
  providers: ProviderRegistry;
  telegramLinking?: Pick<TelegramLinkingService, 'requireChatId'> | null;
}

export function toOtpPolicy(config: TenantConfig): OtpPolicy {
  return {
    otpLength: config.otpLength,
    ttlSeconds: config.otpTtlSeconds,
    maxAttempts: config.maxVerifyAttempts,
    resendCooldownSeconds: config.resendCooldownSeconds,
    maxResends: config.maxResends,
  };
}

function selectProvider(
  config: TenantConfig,
  providers: ProviderRegistry,
  channel: OtpChannel,
  explicitProvider?: string,
): string {
  if (channel === 'telegram') {
    if (!config.telegramEnabled) {
      throw badRequest('Telegram delivery is disabled for this tenant');
    }
    if (!providers.has('telegram')) {
      throw badRequest('Telegram provider is not configured');
    }
    return 'telegram';
  }

  const smsProviderNames = providers.names().filter((name) => name !== 'telegram');
  const name = selectSmsProviderName(config, smsProviderNames, explicitProvider ?? null);
  if (!name) {
    throw badRequest('No SMS provider is configured for this tenant');
  }
  return name;
}

async function resolveDestination(
  tenantId: string,
  channel: OtpChannel,
  destination: string | undefined,
  externalRef: string | undefined,
  linking: Pick<TelegramLinkingService, 'requireChatId'> | null | undefined,
): Promise<string> {
  if (channel === 'telegram') {
    if (!externalRef) {
      throw badRequest('externalRef is required for Telegram delivery');
    }
    if (!linking) {
      throw badRequest('Telegram linking is not configured');
    }
    return linking.requireChatId(tenantId, externalRef);
  }

  if (!destination) {
    throw badRequest('destination is required for SMS delivery');
  }
  return destination;
}

export async function otpRoutes(app: FastifyInstance, deps: OtpRouteDependencies): Promise<void> {
  const { authenticate, otp, delivery, tenants, providers, telegramLinking } = deps;
  const requireAuth = [authenticate, requireScopes(['otp:request'])];

  app.post('/otp/request', { preHandler: requireAuth }, async (request, reply) => {
    const auth = request.auth as AuthContext;
    const parsed = requestBodySchema.safeParse(request.body);
    if (!parsed.success) {
      throw badRequest('Invalid OTP request', parsed.error.flatten());
    }

    const body = parsed.data;
    const config = await tenants.getConfig(auth.tenantId);
    if (!config) {
      throw notFound('Tenant not found');
    }

    const destination = await resolveDestination(
      auth.tenantId,
      body.channel,
      body.destination,
      body.externalRef,
      telegramLinking,
    );
    const provider = selectProvider(config, providers, body.channel, body.provider);
    const policy = toOtpPolicy(config);

    const result = await otp.requestOtp({
      tenantId: auth.tenantId,
      channel: body.channel,
      destination,
      ...(body.externalRef ? { externalRef: body.externalRef } : {}),
      policy,
    });

    const deliveryRecord = await delivery.enqueueOtpDelivery({
      tenantId: auth.tenantId,
      challenge: result.challenge,
      code: result.code,
      provider,
      channel: body.channel,
    });

    return reply.status(201).send(
      success(
        {
          challengeId: result.challenge.id,
          channel: result.challenge.channel,
          destination: maskDestination(result.challenge.destination),
          status: result.challenge.status,
          expiresAt: result.challenge.expiresAt,
          delivery: {
            id: deliveryRecord.id,
            state: deliveryRecord.state,
            provider: deliveryRecord.provider,
          },
        },
        request.id,
      ),
    );
  });

  app.post(
    '/otp/resend',
    { preHandler: [authenticate, requireScopes(['otp:resend'])] },
    async (request, reply) => {
      const auth = request.auth as AuthContext;
      const parsed = resendBodySchema.safeParse(request.body);
      if (!parsed.success) {
        throw badRequest('Invalid OTP resend request', parsed.error.flatten());
      }

      const config = await tenants.getConfig(auth.tenantId);
      if (!config) {
        throw notFound('Tenant not found');
      }

      const existing = await otp.findChallenge(auth.tenantId, parsed.data.challengeId);
      if (!existing) {
        throw notFound('Challenge not found');
      }

      const latestDelivery = await delivery.findLatestForChallenge(auth.tenantId, existing.id);
      const previousProvider =
        latestDelivery &&
        latestDelivery.channel === existing.channel &&
        providers.has(latestDelivery.provider)
          ? latestDelivery.provider
          : undefined;
      const provider = selectProvider(config, providers, existing.channel, previousProvider);
      const result = await otp.resendOtp({
        tenantId: auth.tenantId,
        challengeId: parsed.data.challengeId,
        policy: toOtpPolicy(config),
      });

      const deliveryRecord = await delivery.enqueueOtpDelivery({
        tenantId: auth.tenantId,
        challenge: result.challenge,
        code: result.code,
        provider,
        channel: result.challenge.channel,
      });

      return reply.send(
        success(
          {
            challengeId: result.challenge.id,
            channel: result.challenge.channel,
            destination: maskDestination(result.challenge.destination),
            status: result.challenge.status,
            expiresAt: result.challenge.expiresAt,
            delivery: {
              id: deliveryRecord.id,
              state: deliveryRecord.state,
              provider: deliveryRecord.provider,
            },
          },
          request.id,
        ),
      );
    },
  );

  app.get(
    '/otp/:challengeId/status',
    { preHandler: [authenticate, requireScopes(['otp:status'])] },
    async (request, reply) => {
      const auth = request.auth as AuthContext;
      const parsed = statusParamsSchema.safeParse(request.params);
      if (!parsed.success) {
        throw badRequest('Invalid OTP status request', parsed.error.flatten());
      }

      const challenge = await otp.getChallengeStatus(auth.tenantId, parsed.data.challengeId);
      if (!challenge) {
        throw notFound('Challenge not found');
      }

      const deliveryRecord = await delivery.findLatestForChallenge(auth.tenantId, challenge.id);

      return reply.send(
        success(
          {
            challengeId: challenge.id,
            channel: challenge.channel,
            status: challenge.status,
            expiresAt: challenge.expiresAt,
            delivery: deliveryRecord
              ? {
                  id: deliveryRecord.id,
                  state: deliveryRecord.state,
                  provider: deliveryRecord.provider,
                  attempt: deliveryRecord.attempt,
                  updatedAt: deliveryRecord.updatedAt,
                  deliveredAt: deliveryRecord.deliveredAt,
                  failureCode: deliveryRecord.failureCode,
                }
              : null,
          },
          request.id,
        ),
      );
    },
  );

  app.post(
    '/otp/verify',
    { preHandler: [authenticate, requireScopes(['otp:verify'])] },
    async (request, reply) => {
      const auth = request.auth as AuthContext;
      const parsed = verifyBodySchema.safeParse(request.body);
      if (!parsed.success) {
        throw badRequest('Invalid OTP verification request', parsed.error.flatten());
      }

      const result = await otp.verifyOtp({
        tenantId: auth.tenantId,
        challengeId: parsed.data.challengeId,
        code: parsed.data.code,
      });

      if (result.status === 'verified') {
        return reply.send(
          success(
            {
              status: result.status,
              challengeId: result.challenge.id,
              verifiedAt: result.challenge.verifiedAt,
            },
            request.id,
          ),
        );
      }

      return reply.send(success(result, request.id));
    },
  );
}
