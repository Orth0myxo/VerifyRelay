import { eq } from 'drizzle-orm';
import type { DatabaseHandle } from '../../connection.js';
import { withTenant } from '../../context.js';
import { tenantConfigs, tenants } from '../../schema.js';
import type { CreateTenantRecord, TenantStore } from '../../interfaces/tenant-store.js';
import type {
  Tenant,
  TenantConfig,
  TenantConfigInput,
  TenantWithConfig,
} from '../../../../modules/tenants/types.js';

type TenantRow = typeof tenants.$inferSelect;
type TenantConfigRow = typeof tenantConfigs.$inferSelect;

function mapTenant(row: TenantRow): Tenant {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function mapConfig(row: TenantConfigRow): TenantConfig {
  return {
    tenantId: row.tenantId,
    otpLength: row.otpLength,
    otpTtlSeconds: row.otpTtlSeconds,
    maxVerifyAttempts: row.maxVerifyAttempts,
    resendCooldownSeconds: row.resendCooldownSeconds,
    maxResends: row.maxResends,
    smsEnabled: row.smsEnabled,
    telegramEnabled: row.telegramEnabled,
    primaryProvider: row.primaryProvider,
    secondaryProvider: row.secondaryProvider,
    fallbackEnabled: row.fallbackEnabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PostgresTenantStore implements TenantStore {
  constructor(private readonly handle: DatabaseHandle) {}

  async createTenant(input: CreateTenantRecord): Promise<TenantWithConfig> {
    return withTenant(this.handle, input.id, async (db) => {
      const [tenantRow] = await db
        .insert(tenants)
        .values({
          id: input.id,
          slug: input.slug,
          name: input.name,
          status: input.status,
          createdAt: input.now,
          updatedAt: input.now,
        })
        .returning();

      const [configRow] = await db
        .insert(tenantConfigs)
        .values({
          tenantId: input.id,
          ...input.config,
          createdAt: input.now,
          updatedAt: input.now,
        })
        .returning();

      if (!tenantRow || !configRow) {
        throw new Error('Failed to create tenant');
      }

      return { tenant: mapTenant(tenantRow), config: mapConfig(configRow) };
    });
  }

  async findTenantById(tenantId: string): Promise<Tenant | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      const [row] = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
      return row ? mapTenant(row) : null;
    });
  }

  async getConfig(tenantId: string): Promise<TenantConfig | null> {
    return withTenant(this.handle, tenantId, async (db) => {
      const [row] = await db
        .select()
        .from(tenantConfigs)
        .where(eq(tenantConfigs.tenantId, tenantId))
        .limit(1);
      return row ? mapConfig(row) : null;
    });
  }

  async upsertConfig(
    tenantId: string,
    config: TenantConfigInput,
    now: Date,
  ): Promise<TenantConfig> {
    return withTenant(this.handle, tenantId, async (db) => {
      const [row] = await db
        .insert(tenantConfigs)
        .values({
          tenantId,
          ...config,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: tenantConfigs.tenantId,
          set: {
            ...config,
            updatedAt: now,
          },
        })
        .returning();

      if (!row) {
        throw new Error('Failed to update tenant configuration');
      }

      return mapConfig(row);
    });
  }
}
