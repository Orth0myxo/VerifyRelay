import type { FastifyInstance, FastifyRequest } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../../src/app.js';
import { InMemoryApiKeyStore } from '../../../../src/infrastructure/database/adapters/in-memory/api-key.store.js';
import { InMemoryTenantStore } from '../../../../src/infrastructure/database/adapters/in-memory/tenant.store.js';
import { generateApiKey } from '../../../../src/modules/auth/api-key.js';
import {
  createAuthenticateHook,
  extractApiKey,
  requireScopes,
} from '../../../../src/modules/auth/authenticate.js';
import { TenantService } from '../../../../src/modules/tenants/tenant.service.js';

const NOW = new Date('2026-01-01T00:00:00.000Z');
const apps: FastifyInstance[] = [];

async function setup() {
  const tenants = new InMemoryTenantStore();
  const apiKeys = new InMemoryApiKeyStore();
  let counter = 0;

  const service = new TenantService({
    tenants,
    apiKeys,
    now: () => NOW,
    newId: () => `tenant-${++counter}`,
  });

  await service.createTenant({ slug: 'acme', name: 'Acme' });

  const app = createApp();
  apps.push(app);

  const authenticate = createAuthenticateHook({ apiKeys, tenants, now: () => NOW });

  app.get('/protected', { preHandler: authenticate }, async (request) => ({
    tenantId: request.auth?.tenantId,
    scopes: request.auth?.scopes,
  }));

  app.get('/admin', { preHandler: [authenticate, requireScopes(['admin'])] }, async () => ({
    ok: true,
  }));

  return { app, service, tenants, apiKeys };
}

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

describe('extractApiKey', () => {
  it('reads bearer tokens and x-api-key headers', () => {
    expect(extractApiKey({ authorization: 'Bearer abc' } as FastifyRequest['headers'])).toBe('abc');
    expect(extractApiKey({ 'x-api-key': 'def' } as FastifyRequest['headers'])).toBe('def');
    expect(extractApiKey({} as FastifyRequest['headers'])).toBeNull();
    expect(extractApiKey({ authorization: 'Basic abc' } as FastifyRequest['headers'])).toBeNull();
    expect(extractApiKey({ authorization: 'Bearer   ' } as FastifyRequest['headers'])).toBeNull();
  });
});

describe('authenticate hook', () => {
  it('rejects requests without a key', async () => {
    const { app } = await setup();

    const response = await app.inject({ method: 'GET', url: '/protected' });

    expect(response.statusCode).toBe(401);
    expect(response.json()).toMatchObject({ success: false, error: { code: 'UNAUTHORIZED' } });
  });

  it('rejects malformed and unknown keys uniformly', async () => {
    const { app } = await setup();

    const malformed = await app.inject({
      method: 'GET',
      url: '/protected',
      headers: bearer('not-a-key'),
    });
    const unknown = await app.inject({
      method: 'GET',
      url: '/protected',
      headers: bearer(generateApiKey('live').plaintext),
    });

    expect(malformed.statusCode).toBe(401);
    expect(unknown.statusCode).toBe(401);
  });

  it('rejects a valid key id with the wrong secret', async () => {
    const { app, service } = await setup();
    const issued = await service.issueApiKey('tenant-1', { name: 'backend' });
    const forged = generateApiKey('live', issued.record.keyId);

    const response = await app.inject({
      method: 'GET',
      url: '/protected',
      headers: bearer(forged.plaintext),
    });

    expect(response.statusCode).toBe(401);
  });

  it('authenticates a valid bearer key and attaches tenant context', async () => {
    const { app, service, apiKeys } = await setup();
    const issued = await service.issueApiKey('tenant-1', { name: 'backend' });

    const response = await app.inject({
      method: 'GET',
      url: '/protected',
      headers: bearer(issued.plaintext),
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      tenantId: 'tenant-1',
      scopes: ['otp:request', 'otp:verify', 'otp:resend', 'otp:status'],
    });
    expect((await apiKeys.findByKeyId(issued.record.keyId))?.lastUsedAt).toEqual(NOW);
  });

  it('authenticates via x-api-key', async () => {
    const { app, service } = await setup();
    const issued = await service.issueApiKey('tenant-1', { name: 'backend' });

    const response = await app.inject({
      method: 'GET',
      url: '/protected',
      headers: { 'x-api-key': issued.plaintext },
    });

    expect(response.statusCode).toBe(200);
  });

  it('rejects revoked keys', async () => {
    const { app, service } = await setup();
    const issued = await service.issueApiKey('tenant-1', { name: 'backend' });
    await service.revokeApiKey('tenant-1', issued.record.keyId);

    const response = await app.inject({
      method: 'GET',
      url: '/protected',
      headers: bearer(issued.plaintext),
    });

    expect(response.statusCode).toBe(401);
  });

  it('rejects expired keys', async () => {
    const { app, service } = await setup();
    const issued = await service.issueApiKey('tenant-1', {
      name: 'expired',
      expiresAt: new Date('2025-12-31T00:00:00.000Z'),
    });

    const response = await app.inject({
      method: 'GET',
      url: '/protected',
      headers: bearer(issued.plaintext),
    });

    expect(response.statusCode).toBe(401);
  });

  it('rejects keys belonging to inactive tenants', async () => {
    const { app, service, tenants } = await setup();
    const issued = await service.issueApiKey('tenant-1', { name: 'backend' });
    tenants.setStatus('tenant-1', 'suspended');

    const response = await app.inject({
      method: 'GET',
      url: '/protected',
      headers: bearer(issued.plaintext),
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ success: false, error: { code: 'FORBIDDEN' } });
  });

  it('enforces scopes', async () => {
    const { app, service } = await setup();
    const limited = await service.issueApiKey('tenant-1', {
      name: 'limited',
      scopes: ['otp:request'],
    });
    const admin = await service.issueApiKey('tenant-1', { name: 'admin', scopes: ['admin'] });

    const forbidden = await app.inject({
      method: 'GET',
      url: '/admin',
      headers: bearer(limited.plaintext),
    });
    const allowed = await app.inject({
      method: 'GET',
      url: '/admin',
      headers: bearer(admin.plaintext),
    });

    expect(forbidden.statusCode).toBe(403);
    expect(allowed.statusCode).toBe(200);
  });
});
