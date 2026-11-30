import { describe, expect, it } from 'vitest';
import { TelegramProvider } from '../../../../src/modules/telegram/telegram.provider.js';
import { FakeHttpClient, jsonResponse } from '../../../helpers/fake-http-client.js';

function buildProvider(http: FakeHttpClient, webhookSecret = 'tg-secret'): TelegramProvider {
  return new TelegramProvider({
    botToken: '123:abc',
    http,
    webhookSecret,
    timeoutMs: 1000,
  });
}

const sendRequest = {
  channel: 'telegram' as const,
  destination: '123456789',
  code: '112233',
  challengeId: 'challenge-1',
  tenantId: 'tenant-1',
  deliveryId: 'delivery-1',
  idempotencyKey: 'idem-1',
};

describe('TelegramProvider', () => {
  it('sends an OTP to a numeric chat id', async () => {
    const http = new FakeHttpClient(jsonResponse(200, { ok: true, result: { message_id: 42 } }));
    const provider = buildProvider(http);

    const result = await provider.sendMessage(sendRequest);

    expect(result).toMatchObject({ outcome: 'accepted', providerMessageId: '42' });
    expect(http.requests[0]?.url).toBe('https://api.telegram.org/bot123:abc/sendMessage');
    const body = JSON.parse(http.requests[0]?.body ?? '{}') as Record<string, unknown>;
    expect(body.chat_id).toBe('123456789');
    expect(String(body.text)).toContain('112233');
  });

  it('persists only safe metadata from an accepted response', async () => {
    const http = new FakeHttpClient(
      jsonResponse(200, {
        ok: true,
        result: {
          message_id: 42,
          date: 1710000000,
          text: 'Your OTP is 112233',
          chat: { id: 123456789, first_name: 'Ada', username: 'ada' },
          from: { id: 987654321, username: 'bot' },
        },
        description: 'sent to 123456789',
      }),
    );
    const result = await buildProvider(http).sendMessage(sendRequest);

    expect(result).toMatchObject({
      outcome: 'accepted',
      providerMessageId: '42',
      response: { ok: true, result: { message_id: 42, date: 1710000000 } },
    });
    expect(JSON.stringify(result)).not.toContain('112233');
    expect(JSON.stringify(result)).not.toContain('123456789');
    expect(JSON.stringify(result)).not.toContain('Ada');
    expect(JSON.stringify(result)).not.toContain('987654321');
  });

  it('does not expose Telegram response bodies in failures', async () => {
    const http = new FakeHttpClient(
      jsonResponse(502, {
        ok: false,
        description: 'failed for chat 123456789 with text 112233',
      }),
    );
    const result = await buildProvider(http).sendMessage(sendRequest);

    expect(result).toMatchObject({
      outcome: 'transient_error',
      code: 'telegram_http_502',
      message: 'Telegram request failed',
    });
    expect(JSON.stringify(result)).not.toContain('112233');
    expect(JSON.stringify(result)).not.toContain('123456789');
  });

  it('rejects non-Telegram channels and non-numeric chat ids', async () => {
    const http = new FakeHttpClient();
    const provider = buildProvider(http);

    await expect(provider.sendMessage({ ...sendRequest, channel: 'sms' })).resolves.toMatchObject({
      outcome: 'permanent_error',
      code: 'unsupported_channel',
    });
    await expect(
      provider.sendMessage({ ...sendRequest, destination: '@username' }),
    ).resolves.toMatchObject({ outcome: 'permanent_error', code: 'telegram_invalid_chat_id' });
  });

  it('classifies blocked bots as permanent errors', async () => {
    const http = new FakeHttpClient(
      jsonResponse(403, { ok: false, error_code: 403, description: 'Forbidden: bot was blocked' }),
    );
    const result = await buildProvider(http).sendMessage(sendRequest);

    expect(result).toMatchObject({ outcome: 'permanent_error', code: 'telegram_403' });
  });

  it('classifies rate limits as transient and preserves retry_after', async () => {
    const http = new FakeHttpClient(
      jsonResponse(429, {
        ok: false,
        error_code: 429,
        description: 'Too Many Requests',
        parameters: { retry_after: 12 },
      }),
    );
    const result = await buildProvider(http).sendMessage(sendRequest);

    expect(result).toMatchObject({
      outcome: 'transient_error',
      code: 'telegram_rate_limited',
      retryAfterSeconds: 12,
    });
  });

  it('classifies 5xx and network failures', async () => {
    const serverError = new FakeHttpClient(jsonResponse(502, { ok: false }));
    await expect(buildProvider(serverError).sendMessage(sendRequest)).resolves.toMatchObject({
      outcome: 'transient_error',
      code: 'telegram_http_502',
    });

    const network = new FakeHttpClient(new Error('ECONNRESET'));
    await expect(buildProvider(network).sendMessage(sendRequest)).resolves.toMatchObject({
      outcome: 'unknown',
      code: 'telegram_network_error',
    });
  });

  it('reports status as unknown because Telegram has no delivery receipts', async () => {
    await expect(buildProvider(new FakeHttpClient()).getMessageStatus('42')).resolves.toEqual({
      status: 'unknown',
    });
  });

  it('validates the webhook secret token', async () => {
    const provider = buildProvider(new FakeHttpClient());
    await expect(
      provider.validateWebhook({
        headers: { 'x-telegram-bot-api-secret-token': 'tg-secret' },
        body: {},
      }),
    ).resolves.toBeNull();
    await expect(
      provider.validateWebhook({
        headers: { 'x-telegram-bot-api-secret-token': 'wrong' },
        body: {},
      }),
    ).resolves.toBeNull();
  });
});
