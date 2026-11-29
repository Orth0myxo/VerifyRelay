import { createHash, randomBytes } from 'node:crypto';

const PREFIX = 'tl';
const TENANT_HEX_LENGTH = 32;
const SECRET_BYTES = 18;

export interface ParsedLinkToken {
  tenantId: string;
  tokenHash: string;
}

export function hashLinkToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function tenantIdToHex(tenantId: string): string | null {
  const hex = tenantId.replace(/-/g, '').toLowerCase();
  return /^[0-9a-f]{32}$/.test(hex) ? hex : null;
}

export function hexToTenantId(hex: string): string {
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

export function createLinkTokenValue(tenantId: string): string {
  const tenantHex = tenantIdToHex(tenantId);
  if (!tenantHex) {
    throw new Error('Telegram link tokens require a UUID tenant id');
  }
  const secret = randomBytes(SECRET_BYTES).toString('base64url');
  return `${PREFIX}${tenantHex}${secret}`;
}

export function parseLinkToken(value: string): ParsedLinkToken | null {
  if (!value.startsWith(PREFIX) || value.length < PREFIX.length + TENANT_HEX_LENGTH + 20) {
    return null;
  }

  const tenantHex = value.slice(PREFIX.length, PREFIX.length + TENANT_HEX_LENGTH);
  if (!/^[0-9a-f]{32}$/.test(tenantHex)) {
    return null;
  }

  return {
    tenantId: hexToTenantId(tenantHex),
    tokenHash: hashLinkToken(value),
  };
}
