export type TenantStatus = 'active' | 'suspended' | 'disabled';

export interface Tenant {
  id: string;
  slug: string;
  name: string;
  status: TenantStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface TenantConfig {
  tenantId: string;
  otpLength: number;
  otpTtlSeconds: number;
  maxVerifyAttempts: number;
  resendCooldownSeconds: number;
  maxResends: number;
  smsEnabled: boolean;
  telegramEnabled: boolean;
  primaryProvider: string | null;
  secondaryProvider: string | null;
  fallbackEnabled: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export type TenantConfigInput = Omit<TenantConfig, 'tenantId' | 'createdAt' | 'updatedAt'>;

export type TenantConfigPatch = Partial<TenantConfigInput>;

export interface TenantWithConfig {
  tenant: Tenant;
  config: TenantConfig;
}

export interface NewTenantInput {
  slug: string;
  name: string;
  config?: TenantConfigPatch;
}

export const DEFAULT_TENANT_CONFIG: TenantConfigInput = {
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
};

export function toTenantConfigInput(config: TenantConfig): TenantConfigInput {
  return {
    otpLength: config.otpLength,
    otpTtlSeconds: config.otpTtlSeconds,
    maxVerifyAttempts: config.maxVerifyAttempts,
    resendCooldownSeconds: config.resendCooldownSeconds,
    maxResends: config.maxResends,
    smsEnabled: config.smsEnabled,
    telegramEnabled: config.telegramEnabled,
    primaryProvider: config.primaryProvider,
    secondaryProvider: config.secondaryProvider,
    fallbackEnabled: config.fallbackEnabled,
  };
}
