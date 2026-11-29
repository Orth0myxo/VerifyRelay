import type { TenantConfig } from '../tenants/types.js';
import type { OtpPolicy } from './types.js';

export function toOtpPolicy(config: TenantConfig): OtpPolicy {
  return {
    otpLength: config.otpLength,
    ttlSeconds: config.otpTtlSeconds,
    maxAttempts: config.maxVerifyAttempts,
    resendCooldownSeconds: config.resendCooldownSeconds,
    maxResends: config.maxResends,
  };
}
