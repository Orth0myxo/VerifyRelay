import { describe, expect, it } from 'vitest';
import { hashApiKey, parseApiKey } from '../../../../src/modules/auth/api-key.js';
import { InMemoryApiKeyStore } from '../../../../src/infrastructure/database/adapters/in-memory/api-key.store.js';
import { InMemoryTenantStore } from '../../../../src/infrastructure/database/adapters/in-memory/tenant.store.js';
import { TenantService } from '../../../../src/modules/tenants/tenant.service.js';

const NOW = new Date('2026-01-01T00:00:00.000Z');

function build() {
  const tenants = new InMemoryTenantStore();
  const apiKeys = new InMemoryApiKeyStore();
  let counter = 0;

  const service = new TenantService({
    tenants,
    apiKeys,
    now: () => NOW,
    newId: () => `tenant-${++counter}`,
  });

  return { service, tenants, apiKeys };
}

describe('TenantService.createTenant', () => {
  it('creates a tenant with default configuration', async () => {
    const { service } = build();

    const created = await service.createTenant({ slug: 'acme', name: 'Acme' });

    expect(created.tenant).toMatchObject({
      id: 'tenant-1',
      slug: 'acme',
      name: 'Acme',
      status: 'active',
    });
    expect(created.config).toMatchObject({
      tenantId: 'tenant-1',
      otpLength: 6,
      otpTtlSeconds: 300,
      maxVerifyAttempts: 5,
      smsEnabled: true,
      telegramEnabled: false,
    });
  });

  it('applies configuration overrides', async () => {
    const { service } = build();

    const created = await service.createTenant({
      slug: 'acme',
      name: 'Acme',
      config: { otpLength: 8, telegramEnabled: true },
    });

    expect(created.config.otpLength).toBe(8);
    expect(created.config.telegramEnabled).toBe(true);
    expect(created.config.otpTtlSeconds).toBe(300);
  });

  it('rejects duplicate slugs', async () => {
    const { service } = build();

    await service.createTenant({ slug: 'acme', name: 'Acme' });

    await expect(service.createTenant({ slug: 'acme', name: 'Other' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });

  it('rejects invalid input', async () => {
    const { service } = build();

    await expect(service.createTenant({ slug: 'Acme Inc', name: 'Acme' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
    await expect(
      service.createTenant({ slug: 'acme', name: 'Acme', config: { otpLength: 99 } }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

describe('TenantService API keys', () => {
  it('issues a key once and stores only its hash', async () => {
    const { service, apiKeys } = build();
    await service.createTenant({ slug: 'acme', name: 'Acme' });

    const issued = await service.issueApiKey('tenant-1', { name: 'backend' });
    const parsed = parseApiKey(issued.plaintext);
    const stored = await apiKeys.findByKeyId(issued.record.keyId);

    expect(parsed?.keyId).toBe(issued.record.keyId);
    expect(stored?.keyHash).toBe(hashApiKey(issued.plaintext));
    expect(JSON.stringify(stored)).not.toContain(issued.plaintext);
    expect(issued.record).not.toHaveProperty('plaintext');
  });

  it('uses the requested scopes or defaults', async () => {
    const { service } = build();
    await service.createTenant({ slug: 'acme', name: 'Acme' });

    const withScopes = await service.issueApiKey('tenant-1', {
      name: 'admin',
      scopes: ['admin'],
    });
    const withDefaults = await service.issueApiKey('tenant-1', { name: 'default' });

    expect(withScopes.record.scopes).toEqual(['admin']);
    expect(withDefaults.record.scopes).toEqual([
      'otp:request',
      'otp:verify',
      'otp:resend',
      'otp:status',
    ]);
  });

  it('isolates keys by tenant', async () => {
    const { service, apiKeys } = build();
    await service.createTenant({ slug: 'acme', name: 'Acme' });
    await service.createTenant({ slug: 'globex', name: 'Globex' });

    const acmeKey = await service.issueApiKey('tenant-1', { name: 'acme' });
    const globexKey = await service.issueApiKey('tenant-2', { name: 'globex' });

    await expect(service.revokeApiKey('tenant-2', acmeKey.record.keyId)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });

    await service.revokeApiKey('tenant-1', acmeKey.record.keyId);

    expect((await apiKeys.findByKeyId(acmeKey.record.keyId))?.status).toBe('revoked');
    expect((await apiKeys.findByKeyId(globexKey.record.keyId))?.status).toBe('active');
    expect(await service.listApiKeys('tenant-1')).toHaveLength(1);
    expect(await service.listApiKeys('tenant-2')).toHaveLength(1);
  });

  it('rotates a key by issuing a replacement and revoking the old one', async () => {
    const { service, apiKeys } = build();
    await service.createTenant({ slug: 'acme', name: 'Acme' });
    const original = await service.issueApiKey('tenant-1', { name: 'original' });

    const rotated = await service.rotateApiKey('tenant-1', original.record.keyId, {
      name: 'rotated',
    });

    expect(rotated.revokedKeyId).toBe(original.record.keyId);
    expect(rotated.plaintext).not.toBe(original.plaintext);
    expect((await apiKeys.findByKeyId(original.record.keyId))?.status).toBe('revoked');
    expect((await apiKeys.findByKeyId(rotated.record.keyId))?.status).toBe('active');
  });

  it('refuses to issue keys for inactive tenants', async () => {
    const { service, tenants } = build();
    await service.createTenant({ slug: 'acme', name: 'Acme' });
    tenants.setStatus('tenant-1', 'suspended');

    await expect(service.issueApiKey('tenant-1', { name: 'x' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });
});

describe('TenantService configuration', () => {
  it('updates configuration and preserves unspecified values', async () => {
    const { service } = build();
    await service.createTenant({ slug: 'acme', name: 'Acme' });

    const updated = await service.updateConfig('tenant-1', {
      otpLength: 8,
      telegramEnabled: true,
    });

    expect(updated.otpLength).toBe(8);
    expect(updated.telegramEnabled).toBe(true);
    expect(updated.otpTtlSeconds).toBe(300);
  });

  it('rejects invalid configuration updates', async () => {
    const { service } = build();
    await service.createTenant({ slug: 'acme', name: 'Acme' });

    await expect(service.updateConfig('tenant-1', { otpLength: 2 })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
    });
  });

  it('returns not found for unknown tenants', async () => {
    const { service } = build();

    await expect(service.getConfig('missing')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
