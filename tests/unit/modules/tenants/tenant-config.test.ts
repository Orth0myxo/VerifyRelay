import { describe, expect, it } from 'vitest';
import {
  newTenantSchema,
  tenantConfigInputSchema,
} from '../../../../src/modules/tenants/tenant.schemas.js';
import {
  DEFAULT_TENANT_CONFIG,
  toTenantConfigInput,
} from '../../../../src/modules/tenants/types.js';

describe('tenant configuration', () => {
  it('has safe defaults', () => {
    expect(DEFAULT_TENANT_CONFIG).toEqual({
      otpLength: 6,
      otpTtlSeconds: 300,
      maxVerifyAttempts: 5,
      resendCooldownSeconds: 60,
      maxResends: 3,
      smsEnabled: true,
      telegramEnabled: false,
      primaryProvider: null,
      secondaryProvider: null,
      fallbackEnabled: false,
    });
  });

  it('validates configuration bounds', () => {
    const base = DEFAULT_TENANT_CONFIG;

    expect(tenantConfigInputSchema.safeParse({ ...base, otpLength: 3 }).success).toBe(false);
    expect(tenantConfigInputSchema.safeParse({ ...base, otpLength: 11 }).success).toBe(false);
    expect(tenantConfigInputSchema.safeParse({ ...base, otpLength: 8 }).success).toBe(true);
    expect(tenantConfigInputSchema.safeParse({ ...base, otpTtlSeconds: 30 }).success).toBe(false);
    expect(tenantConfigInputSchema.safeParse({ ...base, otpTtlSeconds: 3601 }).success).toBe(false);
    expect(tenantConfigInputSchema.safeParse({ ...base, maxVerifyAttempts: 0 }).success).toBe(
      false,
    );
    expect(tenantConfigInputSchema.safeParse({ ...base, maxResends: 21 }).success).toBe(false);
  });

  it('rejects Telegram as an SMS provider', () => {
    const base = DEFAULT_TENANT_CONFIG;

    expect(
      tenantConfigInputSchema.safeParse({ ...base, primaryProvider: 'telegram' }).success,
    ).toBe(false);
    expect(
      tenantConfigInputSchema.safeParse({ ...base, secondaryProvider: 'TELEGRAM' }).success,
    ).toBe(false);
    expect(
      tenantConfigInputSchema.safeParse({ ...base, primaryProvider: 'africastalking' }).success,
    ).toBe(true);
  });

  it('validates tenant slugs', () => {
    expect(newTenantSchema.safeParse({ slug: 'acme', name: 'Acme' }).success).toBe(true);
    expect(newTenantSchema.safeParse({ slug: 'acme-corp', name: 'Acme Corp' }).success).toBe(true);
    expect(newTenantSchema.safeParse({ slug: 'Acme Inc', name: 'Acme' }).success).toBe(false);
    expect(newTenantSchema.safeParse({ slug: 'acme--corp', name: 'Acme' }).success).toBe(false);
    expect(newTenantSchema.safeParse({ slug: 'a', name: 'A' }).success).toBe(false);
    expect(newTenantSchema.safeParse({ slug: 'acme', name: '   ' }).success).toBe(false);
  });

  it('strips persistence fields when producing config input', () => {
    const config = {
      ...DEFAULT_TENANT_CONFIG,
      tenantId: 'tenant-1',
      createdAt: new Date(),
      updatedAt: new Date(),
    };

    const input = toTenantConfigInput(config);

    expect(input).not.toHaveProperty('tenantId');
    expect(input).not.toHaveProperty('createdAt');
    expect(input).not.toHaveProperty('updatedAt');
  });
});
