import { describe, expect, it } from 'vitest';
import {
  createLinkTokenValue,
  hashLinkToken,
  parseLinkToken,
  tenantIdToHex,
} from '../../../../src/modules/telegram/link-token.js';

const tenantId = '11111111-2222-4333-8444-555555555555';

describe('Telegram link tokens', () => {
  it('round-trips the tenant id and stays within Telegram start limits', () => {
    const token = createLinkTokenValue(tenantId);
    const parsed = parseLinkToken(token);

    expect(token.length).toBeLessThanOrEqual(64);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(parsed?.tenantId).toBe(tenantId);
    expect(parsed?.tokenHash).toBe(hashLinkToken(token));
  });

  it('generates unique secrets', () => {
    expect(createLinkTokenValue(tenantId)).not.toBe(createLinkTokenValue(tenantId));
  });

  it('rejects malformed tokens', () => {
    expect(parseLinkToken('')).toBeNull();
    expect(parseLinkToken('nope')).toBeNull();
    expect(parseLinkToken(`tl${'z'.repeat(32)}${'a'.repeat(24)}`)).toBeNull();
    expect(parseLinkToken(`tl${tenantIdToHex(tenantId)}short`)).toBeNull();
  });

  it('rejects non-UUID tenant ids', () => {
    expect(() => createLinkTokenValue('tenant-1')).toThrow(/UUID/);
  });
});
