import { z } from 'zod';

export const otpPolicySchema = z.object({
  otpLength: z.number().int().min(4).max(10),
  ttlSeconds: z.number().int().min(60).max(3600),
  maxAttempts: z.number().int().min(1).max(20),
  resendCooldownSeconds: z.number().int().min(0).max(3600),
  maxResends: z.number().int().min(0).max(20),
});

export const requestOtpSchema = z.object({
  tenantId: z.string().min(1),
  channel: z.enum(['sms', 'telegram']),
  destination: z.string().trim().min(1).max(128),
  externalRef: z.string().trim().min(1).max(128).nullable().optional(),
  policy: otpPolicySchema,
});

export const resendOtpSchema = z.object({
  tenantId: z.string().min(1),
  challengeId: z.string().min(1).max(128),
  policy: otpPolicySchema,
});

export const verifyOtpSchema = z.object({
  tenantId: z.string().min(1),
  challengeId: z.string().min(1).max(128),
  code: z.string().regex(/^\d{4,10}$/, 'code must be 4 to 10 digits'),
});
