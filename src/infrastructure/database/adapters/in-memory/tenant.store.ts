import { conflict, notFound } from '../../../../shared/errors/index.js';
import type { CreateTenantRecord, TenantStore } from '../../interfaces/tenant-store.js';
import type {
  Tenant,
  TenantConfig,
  TenantConfigInput,
  TenantWithConfig,
} from '../../../../modules/tenants/types.js';

export class InMemoryTenantStore implements TenantStore {
  private readonly tenants = new Map<string, Tenant>();
  private readonly configs = new Map<string, TenantConfig>();

  async createTenant(input: CreateTenantRecord): Promise<TenantWithConfig> {
    for (const tenant of this.tenants.values()) {
      if (tenant.slug === input.slug) {
        throw conflict('Tenant slug already exists');
      }
    }

    const tenant: Tenant = {
      id: input.id,
      slug: input.slug,
      name: input.name,
      status: input.status,
      createdAt: input.now,
      updatedAt: input.now,
    };

    const config: TenantConfig = {
      tenantId: input.id,
      ...input.config,
      createdAt: input.now,
      updatedAt: input.now,
    };

    this.tenants.set(tenant.id, tenant);
    this.configs.set(tenant.id, config);

    return { tenant: { ...tenant }, config: { ...config } };
  }

  async findTenantById(tenantId: string): Promise<Tenant | null> {
    const tenant = this.tenants.get(tenantId);
    return tenant ? { ...tenant } : null;
  }

  setStatus(tenantId: string, status: Tenant['status']): void {
    const tenant = this.tenants.get(tenantId);
    if (tenant) {
      this.tenants.set(tenantId, { ...tenant, status });
    }
  }

  async getConfig(tenantId: string): Promise<TenantConfig | null> {
    const config = this.configs.get(tenantId);
    return config ? { ...config } : null;
  }

  async upsertConfig(
    tenantId: string,
    config: TenantConfigInput,
    now: Date,
  ): Promise<TenantConfig> {
    const existing = this.configs.get(tenantId);
    if (!existing) {
      throw notFound('Tenant not found');
    }

    const updated: TenantConfig = {
      tenantId,
      ...config,
      createdAt: existing.createdAt,
      updatedAt: now,
    };

    this.configs.set(tenantId, updated);
    return { ...updated };
  }
}
