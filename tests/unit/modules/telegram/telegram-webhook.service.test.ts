import { describe, expect, it } from 'vitest';
import { InMemoryTelegramLinkStore } from '../../../../src/infrastructure/database/adapters/in-memory/telegram-link.store.js';
import { InMemoryRateLimiter } from '../../../../src/modules/otp/rate-limiter.js';
import type { ProviderSendResult } from '../../../../src/modules/providers/types.js';
import { TelegramLinkingService } from '../../../../src/modules/telegram/telegram-linking.service.js';
import { TelegramWebhookService } from '../../../../src/modules/telegram/telegram-webhook.service.js';

const tenantId = '11111111-2222-4333-8444-555555555555';
const now = new Date('2026-01-01T00:00:00.000Z');

function build() {
  const linking = new TelegramLinkingService({
    store: new InMemoryTelegramLinkStore(),
    botUsername: 'OtpBot',
    rateLimiter: new InMemoryRateLimiter(),
    now: () => now,
  });
  const sent: Array<{ chatId: string; text: string }> = [];
  const bot = {
    sendMessage: async (chatId: string, text: string): Promise<ProviderSendResult> => {
      sent.push({ chatId, text });
      return { outcome: 'accepted', providerMessageId: '1' };
    },
  };
  const webhook = new TelegramWebhookService({ secret: 'hook-secret', linking, bot });
  return { linking, webhook, sent };
}

function update(text: string, chatId = 12345, type = 'private') {
  return {
    update_id: 1,
    message: { text, chat: { id: chatId, type }, from: { id: 1, is_bot: false } },
  };
}

describe('TelegramWebhookService', () => {
  it('links a chat from a valid /start token', async () => {
    const { linking, webhook, sent } = build();
    const { token } = await linking.createLinkToken({ tenantId, externalRef: 'user-1' });

    const result = await webhook.handle({
      headers: { 'x-telegram-bot-api-secret-token': 'hook-secret' },
      body: update(`/start ${token}`),
    });

    expect(result).toEqual({
      kind: 'linked',
      tenantId,
      externalRef: 'user-1',
      chatId: '12345',
    });
    expect(sent[0]?.chatId).toBe('12345');
    expect(sent[0]?.text).toContain('linked successfully');
  });

  it('rejects a wrong webhook secret', async () => {
    const { webhook } = build();
    await expect(
      webhook.handle({
        headers: { 'x-telegram-bot-api-secret-token': 'wrong' },
        body: update('/start token'),
      }),
    ).rejects.toMatchObject({ code: 'UNAUTHORIZED', statusCode: 401 });
  });

  it('ignores non-start updates, group chats and bot messages', async () => {
    const { webhook } = build();
    const headers = { 'x-telegram-bot-api-secret-token': 'hook-secret' };

    await expect(webhook.handle({ headers, body: update('hello') })).resolves.toEqual({
      kind: 'ignored',
    });
    await expect(
      webhook.handle({ headers, body: update('/start token', 12345, 'group') }),
    ).resolves.toEqual({ kind: 'ignored' });
    await expect(
      webhook.handle({
        headers,
        body: {
          message: {
            text: '/start token',
            chat: { id: 1, type: 'private' },
            from: { is_bot: true },
          },
        },
      }),
    ).resolves.toEqual({ kind: 'ignored' });
    await expect(webhook.handle({ headers, body: {} })).resolves.toEqual({ kind: 'ignored' });
  });

  it('returns invalid_token for unknown or reused tokens', async () => {
    const { linking, webhook } = build();
    const headers = { 'x-telegram-bot-api-secret-token': 'hook-secret' };
    const { token } = await linking.createLinkToken({ tenantId, externalRef: 'user-1' });

    await expect(webhook.handle({ headers, body: update('/start not-a-token') })).resolves.toEqual({
      kind: 'invalid_token',
    });

    await expect(
      webhook.handle({ headers, body: update(`/start ${token}`) }),
    ).resolves.toMatchObject({ kind: 'linked' });
    await expect(webhook.handle({ headers, body: update(`/start ${token}`) })).resolves.toEqual({
      kind: 'invalid_token',
    });
  });

  it('still links when the confirmation message fails', async () => {
    const linking = new TelegramLinkingService({
      store: new InMemoryTelegramLinkStore(),
      botUsername: 'OtpBot',
      rateLimiter: new InMemoryRateLimiter(),
      now: () => now,
    });
    const webhook = new TelegramWebhookService({
      secret: 'hook-secret',
      linking,
      bot: {
        sendMessage: async () => {
          throw new Error('network down');
        },
      },
    });
    const { token } = await linking.createLinkToken({ tenantId, externalRef: 'user-1' });

    await expect(
      webhook.handle({
        headers: { 'x-telegram-bot-api-secret-token': 'hook-secret' },
        body: update(`/start ${token}`),
      }),
    ).resolves.toMatchObject({ kind: 'linked' });
  });
});
