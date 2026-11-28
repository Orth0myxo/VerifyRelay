import { and, eq } from 'drizzle-orm';
import type { DatabaseHandle } from '../../connection.js';
import { withApiKeyLookup, withTenant } from '../../context.js';
import { apiKeys } from '../../schema.js';
import type { ApiKeyStore } from '../../interfaces/api-key-store.js';
import type { ApiKeyRecord, ApiScope, CreateApiKeyInput } from '../../../../modules/auth/types.js';

type ApiKeyRow = typeof apiKeys.$inferSelect;

function mapApiKey(row: ApiKeyRow): ApiKeyRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    keyId: row.keyId,
    keyHash: row.keyHash,
    name: row.name,
    scopes: row.scopes as ApiScope[],
    status: row.status,
    lastUsedAt: row.lastUsedAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
  };
}

export class PostgresApiKeyStore implements ApiKeyStore {
  constructor(private readonly handle: DatabaseHandle) {}

  async create(input: CreateApiKeyInput): Promise<ApiKeyRecord> {
    return withTenant(this.handle, input.tenantId, async (db) => {
      const [row] = await db
        .insert(apiKeys)
        .values({
          tenantId: input.tenantId,
          keyId: input.keyId,
          keyHash: input.keyHash,
          name: input.name,
          scopes: input.scopes,
          status: 'active',
          expiresAt: input.expiresAt,
          createdAt: input.now,
        })
        .returning();

      if (!row) {
        throw new Error('Failed to create API key');
      }

      return mapApiKey(row);
    });
  }

  async findByKeyId(keyId: string): Promise<ApiKeyRecord | null> {
    return withApiKeyLookup(this.handle, keyId, async (db) => {
      const [row] = await db.select().from(apiKeys).where(eq(apiKeys.keyId, keyId)).limit(1);
      return row ? mapApiKey(row) : null;
    });
  }

  async listByTenant(tenantId: string): Promise<ApiKeyRecord[]> {
    return withTenant(this.handle, tenantId, async (db) => {
      const rows = await db.select().from(apiKeys).where(eq(apiKeys.tenantId, tenantId));
      return rows.map(mapApiKey);
    });
  }

  async revoke(tenantId: string, keyId: string, at: Date): Promise<boolean> {
    return withTenant(this.handle, tenantId, async (db) => {
      const rows = await db
        .update(apiKeys)
        .set({ status: 'revoked', revokedAt: at })
        .where(and(eq(apiKeys.tenantId, tenantId), eq(apiKeys.keyId, keyId)))
        .returning({ keyId: apiKeys.keyId });

      return rows.length > 0;
    });
  }

  async touchLastUsed(tenantId: string, keyId: string, at: Date): Promise<void> {
    await withTenant(this.handle, tenantId, async (db) => {
      await db
        .update(apiKeys)
        .set({ lastUsedAt: at })
        .where(and(eq(apiKeys.tenantId, tenantId), eq(apiKeys.keyId, keyId)));
    });
  }
}
