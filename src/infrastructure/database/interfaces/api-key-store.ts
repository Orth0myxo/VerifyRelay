import type { ApiKeyRecord, CreateApiKeyInput } from '../../../modules/auth/types.js';

export interface ApiKeyStore {
  create(input: CreateApiKeyInput): Promise<ApiKeyRecord>;
  findByKeyId(keyId: string): Promise<ApiKeyRecord | null>;
  listByTenant(tenantId: string): Promise<ApiKeyRecord[]>;
  revoke(tenantId: string, keyId: string, at: Date): Promise<boolean>;
  touchLastUsed(tenantId: string, keyId: string, at: Date): Promise<void>;
}
