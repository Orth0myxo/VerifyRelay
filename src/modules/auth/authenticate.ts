import type { FastifyRequest, preHandlerHookHandler } from 'fastify';
import type { ApiKeyStore } from '../../infrastructure/database/interfaces/api-key-store.js';
import type { TenantStore } from '../../infrastructure/database/interfaces/tenant-store.js';
import { forbidden, unauthorized } from '../../shared/errors/index.js';
import { parseApiKey, verifyApiKeyHash } from './api-key.js';
import type { ApiScope } from './types.js';

export interface AuthDependencies {
  apiKeys: ApiKeyStore;
  tenants: TenantStore;
  now?: () => Date;
}

export function extractApiKey(headers: FastifyRequest['headers']): string | null {
  const authorization = headers.authorization;
  if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
    const token = authorization.slice('Bearer '.length).trim();
    return token === '' ? null : token;
  }

  const headerKey = headers['x-api-key'];
  if (typeof headerKey === 'string' && headerKey.trim() !== '') {
    return headerKey.trim();
  }

  return null;
}

export function createAuthenticateHook(deps: AuthDependencies): preHandlerHookHandler {
  const now = deps.now ?? (() => new Date());

  return async (request) => {
    const plaintext = extractApiKey(request.headers);
    if (!plaintext) {
      throw unauthorized('Missing API key');
    }

    const parsed = parseApiKey(plaintext);
    if (!parsed) {
      throw unauthorized('Invalid API key');
    }

    const record = await deps.apiKeys.findByKeyId(parsed.keyId);
    if (!record) {
      throw unauthorized('Invalid API key');
    }

    if (record.status !== 'active') {
      throw unauthorized('API key is not active');
    }

    if (record.expiresAt && record.expiresAt.getTime() <= now().getTime()) {
      throw unauthorized('API key has expired');
    }

    if (!verifyApiKeyHash(plaintext, record.keyHash)) {
      throw unauthorized('Invalid API key');
    }

    const tenant = await deps.tenants.findTenantById(record.tenantId);
    if (!tenant || tenant.status !== 'active') {
      throw forbidden('Tenant is not active');
    }

    request.auth = {
      tenantId: tenant.id,
      apiKeyId: record.id,
      scopes: record.scopes,
    };

    try {
      await deps.apiKeys.touchLastUsed(record.tenantId, record.keyId, now());
    } catch (error) {
      request.log.warn({ err: error }, 'failed to record api key usage');
    }
  };
}

export function requireScopes(required: readonly ApiScope[]): preHandlerHookHandler {
  return async (request) => {
    const scopes = request.auth?.scopes ?? [];
    if (!required.every((scope) => scopes.includes(scope))) {
      throw forbidden('Missing required scope');
    }
  };
}
