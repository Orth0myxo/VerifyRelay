import { describe, expect, it } from 'vitest';
import { InMemoryTelegramLinkStore } from '../../../../src/infrastructure/database/adapters/in-memory/telegram-link.store.js';
import { InMemoryRateLimiter } from '../../../../src/modules/otp/rate-limiter.js';
import { hashLinkToken } from '../../../../src/modules/telegram/link-token.js';
import { TelegramLinkingService } from '../../../../src/modules/telegram/telegram-linking.service.js';

const tenantId = '11111111-2222-4333-8444-555555555555';
const now = new Date('2026-01-01T00:00:00.000Z');

function buildService(
  overrides: Partial<ConstructorParameters<typeof TelegramLinkingService>[0]> = {},
) {
  return new TelegramLinkingService({
    store: new InMemoryTelegramLinkStore(),
    botUsername: '@OtpBot',
    rateLimiter: new InMemoryRateLimiter(),
    now: () => now,
    ttlSeconds: 600,
    ...overrides,
  });
}

describe('TelegramLinkingService', () => {
  it('creates a short-lived token and deep link', async () => {
    const store = new InMemoryTelegramLinkStore();
    const service = buildService({ store });
    const result = await service.createLinkToken({ tenantId, externalRef: 'user-1' });

    expect(result.deepLink).toBe(`https://t.me/OtpBot?start=${result.token}`);
    expect(result.expiresAt).toEqual(new Date(now.getTime() + 600_000));
    const link = await service.completeLink({ token: result.token, chatId: '12345' });
    expect(link).toMatchObject({
      tenantId,
      externalRef: 'user-1',
      chatId: '12345',
      status: 'active',
    });
  });

  it('consumes a token exactly once', async () => {
    const service = buildService();
    const { token } = await service.createLinkToken({ tenantId, externalRef: 'user-1' });

    await expect(service.completeLink({ token, chatId: '12345' })).resolves.toMatchObject({
      chatId: '12345',
    });
    await expect(service.completeLink({ token, chatId: '12345' })).resolves.toBeNull();
  });

  it('rejects expired tokens', async () => {
    const store = new InMemoryTelegramLinkStore();
    const service = buildService({ store, ttlSeconds: 0 });
    const { token } = await service.createLinkToken({ tenantId, externalRef: 'user-1' });

    await expect(service.completeLink({ token, chatId: '12345' })).resolves.toBeNull();
  });

  it('rejects tampered tokens', async () => {
    const service = buildService();
    const { token } = await service.createLinkToken({ tenantId, externalRef: 'user-1' });
    const tampered = `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`;

    await expect(service.completeLink({ token: tampered, chatId: '12345' })).resolves.toBeNull();
  });

  it('rejects a chat id already linked to another reference', async () => {
    const store = new InMemoryTelegramLinkStore();
    const service = buildService({ store });
    const first = await service.createLinkToken({ tenantId, externalRef: 'user-1' });
    await service.completeLink({ token: first.token, chatId: '12345' });

    const second = await service.createLinkToken({ tenantId, externalRef: 'user-2' });
    await expect(
      service.completeLink({ token: second.token, chatId: '12345' }),
    ).resolves.toBeNull();
  });

  it('allows a revoked chat id to be linked to another reference', async () => {
    const store = new InMemoryTelegramLinkStore();
    const service = buildService({ store });
    const first = await service.createLinkToken({ tenantId, externalRef: 'user-1' });
    await service.completeLink({ token: first.token, chatId: '12345' });
    await service.revokeLink(tenantId, 'user-1');

    const second = await service.createLinkToken({ tenantId, externalRef: 'user-2' });
    await expect(
      service.completeLink({ token: second.token, chatId: '12345' }),
    ).resolves.toMatchObject({ externalRef: 'user-2', chatId: '12345', status: 'active' });
    await expect(service.resolveChatId(tenantId, 'user-2')).resolves.toBe('12345');
  });

  it('revokes and resolves links', async () => {
    const service = buildService();
    const { token } = await service.createLinkToken({ tenantId, externalRef: 'user-1' });
    await service.completeLink({ token, chatId: '12345' });

    await expect(service.resolveChatId(tenantId, 'user-1')).resolves.toBe('12345');
    await expect(service.revokeLink(tenantId, 'user-1')).resolves.toMatchObject({
      status: 'revoked',
    });
    await expect(service.resolveChatId(tenantId, 'user-1')).resolves.toBeNull();
  });

  it('rate limits token creation', async () => {
    const service = buildService({ tokenLimit: 1, tokenWindowSeconds: 60 });

    await service.createLinkToken({ tenantId, externalRef: 'user-1' });
    await expect(
      service.createLinkToken({ tenantId, externalRef: 'user-1' }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED', statusCode: 429 });
  });

  it('rejects invalid chat ids and malformed tokens', async () => {
    const service = buildService();
    await expect(service.completeLink({ token: 'bad', chatId: '12345' })).resolves.toBeNull();
    await expect(
      service.completeLink({ token: 'bad', chatId: 'not-a-chat' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('requires an active link before resolving a chat id', async () => {
    const service = buildService();
    await expect(service.requireChatId(tenantId, 'missing')).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      statusCode: 400,
    });
  });
});

describe('hashLinkToken', () => {
  it('is deterministic and does not store the token itself', () => {
    const token = 'tlsecret';
    expect(hashLinkToken(token)).toBe(hashLinkToken(token));
    expect(hashLinkToken(token)).toHaveLength(64);
  });
});
