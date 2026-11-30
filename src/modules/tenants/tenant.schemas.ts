import { z } from 'zod';
import { API_SCOPES } from '../auth/types.js';

const smsProviderNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((value) => value.toLowerCase() !== 'telegram', {
    message: 'Telegram is a channel provider, not an SMS provider',
  });

export const tenantConfigInputSchema = z.object({
  otpLength: z.number().int().min(4).max(10),
  otpTtlSeconds: z.number().int().min(60).max(3600),
  maxVerifyAttempts: z.number().int().min(1).max(20),
  resendCooldownSeconds: z.number().int().min(0).max(3600),
  maxResends: z.number().int().min(0).max(20),
  smsEnabled: z.boolean(),
  telegramEnabled: z.boolean(),
  primaryProvider: smsProviderNameSchema.nullable(),
  secondaryProvider: smsProviderNameSchema.nullable(),
  fallbackEnabled: z.boolean(),
});

export const tenantConfigPatchSchema = tenantConfigInputSchema.partial();

export const newTenantSchema = z.object({
  slug: z
    .string()
    .min(2)
    .max(64)
    .regex(
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      'slug must be lowercase alphanumeric words separated by single hyphens',
    ),
  name: z.string().trim().min(1).max(200),
  config: tenantConfigPatchSchema.optional(),
});

export const issueApiKeySchema = z.object({
  name: z.string().trim().min(1).max(100),
  scopes: z.array(z.enum(API_SCOPES)).min(1).optional(),
  expiresAt: z.date().nullable().optional(),
  environment: z.enum(['live', 'test']).optional(),
});
