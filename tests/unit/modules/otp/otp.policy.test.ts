import { describe, expect, it } from 'vitest';
import { toOtpPolicy } from '../../../../src/modules/otp/otp.policy.js';
import { DEFAULT_TENANT_CONFIG } from '../../../../src/modules/tenants/types.js';

describe('toOtpPolicy', () => {
  it('maps tenant configuration to the engine policy', () => {
    const policy = toOtpPolicy({
      tenantId: 'tenant-a',
      ...DEFAULT_TENANT_CONFIG,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    });

    expect(policy).toEqual({
      otpLength: DEFAULT_TENANT_CONFIG.otpLength,
      ttlSeconds: DEFAULT_TENANT_CONFIG.otpTtlSeconds,
      maxAttempts: DEFAULT_TENANT_CONFIG.maxVerifyAttempts,
      resendCooldownSeconds: DEFAULT_TENANT_CONFIG.resendCooldownSeconds,
      maxResends: DEFAULT_TENANT_CONFIG.maxResends,
    });
  });
});
