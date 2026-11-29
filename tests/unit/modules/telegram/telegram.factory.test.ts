import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../../../src/config/env.js';
import { InMemoryTelegramLinkStore } from '../../../../src/infrastructure/database/adapters/in-memory/telegram-link.store.js';
import { InMemoryRateLimiter } from '../../../../src/modules/otp/rate-limiter.js';
import {
  createTelegramProvider,
  createTelegramServices,
} from '../../../../src/modules/telegram/telegram.factory.js';
import { FakeHttpClient } from '../../../helpers/fake-http-client.js';

const baseOptions = {
  store: new InMemoryTelegramLinkStore(),
  rateLimiter: new InMemoryRateLimiter(),
  http: new FakeHttpClient(),
};

describe('Telegram factories', () => {
  it('does not create a provider without a bot token', () => {
    expect(createTelegramProvider(loadEnv({}))).toBeNull();
  });

  it('creates a provider from the bot token', () => {
    const provider = createTelegramProvider(loadEnv({ TELEGRAM_BOT_TOKEN: '123:abc' }), {
      http: new FakeHttpClient(),
    });
    expect(provider?.name).toBe('telegram');
  });

  it('requires a bot username to create linking services', () => {
    expect(
      createTelegramServices(loadEnv({ TELEGRAM_BOT_TOKEN: '123:abc' }), baseOptions),
    ).toBeNull();
  });

  it('creates linking services and an optional webhook', () => {
    const withoutWebhook = createTelegramServices(
      loadEnv({ TELEGRAM_BOT_TOKEN: '123:abc', TELEGRAM_BOT_USERNAME: 'OtpBot' }),
      baseOptions,
    );
    expect(withoutWebhook?.provider.name).toBe('telegram');
    expect(withoutWebhook?.webhook).toBeNull();

    const withWebhook = createTelegramServices(
      loadEnv({
        TELEGRAM_BOT_TOKEN: '123:abc',
        TELEGRAM_BOT_USERNAME: 'OtpBot',
        TELEGRAM_WEBHOOK_SECRET: 'secret',
      }),
      baseOptions,
    );
    expect(withWebhook?.webhook).not.toBeNull();
  });
});
