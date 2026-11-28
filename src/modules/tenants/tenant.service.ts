import { randomUUID } from 'node:crypto';
import type { ApiKeyStore } from '../../infrastructure/database/interfaces/api-key-store.js';
import type { TenantStore } from '../../infrastructure/database/interfaces/tenant-store.js';
import { badRequest, conflict, notFound } from '../../shared/errors/index.js';
import { generateApiKey } from '../auth/api-key.js';
import { DEFAULT_API_KEY_SCOPES } from '../auth/types.js';
import type { ApiKeyRecord, IssueApiKeyInput } from '../auth/types.js';
import {
  issueApiKeySchema,
  newTenantSchema,
  tenantConfigInputSchema,
  tenantConfigPatchSchema,
} from './tenant.schemas.js';
import { DEFAULT_TENANT_CONFIG, toTenantConfigInput } from './types.js';
import type { NewTenantInput, TenantConfig, TenantConfigPatch, TenantWithConfig } from './types.js';

export interface TenantServiceDependencies {
  tenants: TenantStore;
  apiKeys: ApiKeyStore;
  now?: () => Date;
  newId?: () => string;
}

export class TenantService {
  private readonly deps: TenantServiceDependencies;
  private readonly now: () => Date;
  private readonly newId: () => string;

  constructor(deps: TenantServiceDependencies) {
    this.deps = deps;
    this.now = deps.now ?? (() => new Date());
    this.newId = deps.newId ?? randomUUID;
  }

  async createTenant(input: NewTenantInput): Promise<TenantWithConfig> {
    const parsed = newTenantSchema.safeParse(input);
    if (!parsed.success) {
      throw badRequest('Invalid tenant input', parsed.error.flatten());
    }

    const config = tenantConfigInputSchema.safeParse({
      ...DEFAULT_TENANT_CONFIG,
      ...parsed.data.config,
    });
    if (!config.success) {
      throw badRequest('Invalid tenant configuration', config.error.flatten());
    }

    return this.deps.tenants.createTenant({
      id: this.newId(),
      slug: parsed.data.slug,
      name: parsed.data.name,
      status: 'active',
      config: config.data,
      now: this.now(),
    });
  }

  async getConfig(tenantId: string): Promise<TenantConfig> {
    const config = await this.deps.tenants.getConfig(tenantId);
    if (!config) {
      throw notFound('Tenant not found');
    }
    return config;
  }

  async updateConfig(tenantId: string, patch: TenantConfigPatch): Promise<TenantConfig> {
    const parsed = tenantConfigPatchSchema.safeParse(patch);
    if (!parsed.success) {
      throw badRequest('Invalid tenant configuration', parsed.error.flatten());
    }

    const existing = await this.deps.tenants.getConfig(tenantId);
    if (!existing) {
      throw notFound('Tenant not found');
    }

    const merged = tenantConfigInputSchema.safeParse({
      ...toTenantConfigInput(existing),
      ...parsed.data,
    });
    if (!merged.success) {
      throw badRequest('Invalid tenant configuration', merged.error.flatten());
    }

    return this.deps.tenants.upsertConfig(tenantId, merged.data, this.now());
  }

  async issueApiKey(
    tenantId: string,
    input: IssueApiKeyInput,
  ): Promise<{ plaintext: string; record: ApiKeyRecord }> {
    const tenant = await this.deps.tenants.findTenantById(tenantId);
    if (!tenant) {
      throw notFound('Tenant not found');
    }
    if (tenant.status !== 'active') {
      throw conflict('Tenant is not active');
    }

    const parsed = issueApiKeySchema.safeParse(input);
    if (!parsed.success) {
      throw badRequest('Invalid API key input', parsed.error.flatten());
    }

    const generated = generateApiKey(parsed.data.environment ?? 'live');
    const record = await this.deps.apiKeys.create({
      tenantId,
      keyId: generated.keyId,
      keyHash: generated.keyHash,
      name: parsed.data.name,
      scopes: parsed.data.scopes ?? [...DEFAULT_API_KEY_SCOPES],
      expiresAt: parsed.data.expiresAt ?? null,
      now: this.now(),
    });

    return { plaintext: generated.plaintext, record };
  }

  async revokeApiKey(tenantId: string, keyId: string): Promise<{ keyId: string }> {
    const record = await this.deps.apiKeys.findByKeyId(keyId);
    if (!record || record.tenantId !== tenantId) {
      throw notFound('API key not found');
    }

    const revoked = await this.deps.apiKeys.revoke(tenantId, keyId, this.now());
    if (!revoked) {
      throw notFound('API key not found');
    }

    return { keyId };
  }

  async rotateApiKey(
    tenantId: string,
    keyId: string,
    input: IssueApiKeyInput,
  ): Promise<{ plaintext: string; record: ApiKeyRecord; revokedKeyId: string }> {
    const existing = await this.deps.apiKeys.findByKeyId(keyId);
    if (!existing || existing.tenantId !== tenantId) {
      throw notFound('API key not found');
    }

    const issued = await this.issueApiKey(tenantId, input);
    await this.deps.apiKeys.revoke(tenantId, keyId, this.now());

    return { ...issued, revokedKeyId: keyId };
  }

  async listApiKeys(tenantId: string): Promise<ApiKeyRecord[]> {
    return this.deps.apiKeys.listByTenant(tenantId);
  }
}
