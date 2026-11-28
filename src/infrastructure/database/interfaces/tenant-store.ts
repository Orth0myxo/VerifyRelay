import type {
  Tenant,
  TenantConfig,
  TenantConfigInput,
  TenantStatus,
  TenantWithConfig,
} from '../../../modules/tenants/types.js';

export interface CreateTenantRecord {
  id: string;
  slug: string;
  name: string;
  status: TenantStatus;
  config: TenantConfigInput;
  now: Date;
}

export interface TenantStore {
  createTenant(input: CreateTenantRecord): Promise<TenantWithConfig>;
  findTenantById(tenantId: string): Promise<Tenant | null>;
  getConfig(tenantId: string): Promise<TenantConfig | null>;
  upsertConfig(tenantId: string, config: TenantConfigInput, now: Date): Promise<TenantConfig>;
}
