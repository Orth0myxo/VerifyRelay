import { randomUUID } from 'node:crypto';
import { conflict } from '../../../../shared/errors/index.js';
import type { ApiKeyRecord, CreateApiKeyInput } from '../../../../modules/auth/types.js';
import type { ApiKeyStore } from '../../interfaces/api-key-store.js';

export class InMemoryApiKeyStore implements ApiKeyStore {
  private readonly keys = new Map<string, ApiKeyRecord>();

  async create(input: CreateApiKeyInput): Promise<ApiKeyRecord> {
    if (this.keys.has(input.keyId)) {
      throw conflict('API key id already exists');
    }

    const record: ApiKeyRecord = {
      id: randomUUID(),
      tenantId: input.tenantId,
      keyId: input.keyId,
      keyHash: input.keyHash,
      name: input.name,
      scopes: [...input.scopes],
      status: 'active',
      lastUsedAt: null,
      expiresAt: input.expiresAt,
      revokedAt: null,
      createdAt: input.now,
    };

    this.keys.set(record.keyId, record);
    return { ...record, scopes: [...record.scopes] };
  }

  async findByKeyId(keyId: string): Promise<ApiKeyRecord | null> {
    const record = this.keys.get(keyId);
    return record ? { ...record, scopes: [...record.scopes] } : null;
  }

  async listByTenant(tenantId: string): Promise<ApiKeyRecord[]> {
    return [...this.keys.values()]
      .filter((record) => record.tenantId === tenantId)
      .map((record) => ({ ...record, scopes: [...record.scopes] }));
  }

  async revoke(tenantId: string, keyId: string, at: Date): Promise<boolean> {
    const record = this.keys.get(keyId);
    if (!record || record.tenantId !== tenantId) {
      return false;
    }

    this.keys.set(keyId, { ...record, status: 'revoked', revokedAt: at });
    return true;
  }

  async touchLastUsed(tenantId: string, keyId: string, at: Date): Promise<void> {
    const record = this.keys.get(keyId);
    if (!record || record.tenantId !== tenantId) {
      return;
    }

    this.keys.set(keyId, { ...record, lastUsedAt: at });
  }
}
