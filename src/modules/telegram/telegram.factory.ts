import type { Env } from '../../config/env.js';
import type { TelegramLinkStore } from '../../infrastructure/database/interfaces/telegram-link-store.js';
import { FetchHttpClient } from '../../infrastructure/http/http-client.js';
import type { HttpClient } from '../../infrastructure/http/http-client.js';
import type { RateLimiter } from '../otp/rate-limiter.js';
import { TelegramBotClient } from './telegram-bot.client.js';
import { TelegramLinkingService } from './telegram-linking.service.js';
import { TelegramProvider } from './telegram.provider.js';
import { TelegramWebhookService } from './telegram-webhook.service.js';

export interface TelegramFactoryOptions {
  http?: HttpClient;
  timeoutMs?: number;
}

export function createTelegramProvider(
  env: Env,
  options: TelegramFactoryOptions = {},
): TelegramProvider | null {
  if (!env.TELEGRAM_BOT_TOKEN) {
    return null;
  }

  return new TelegramProvider({
    botToken: env.TELEGRAM_BOT_TOKEN,
    ...(env.TELEGRAM_BASE_URL ? { baseUrl: env.TELEGRAM_BASE_URL } : {}),
    ...(env.TELEGRAM_WEBHOOK_SECRET ? { webhookSecret: env.TELEGRAM_WEBHOOK_SECRET } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    http: options.http ?? new FetchHttpClient(),
  });
}

export interface TelegramServicesOptions extends TelegramFactoryOptions {
  store: TelegramLinkStore;
  rateLimiter: RateLimiter;
  now?: () => Date;
}

export interface TelegramServices {
  provider: TelegramProvider;
  bot: TelegramBotClient;
  linking: TelegramLinkingService;
  webhook: TelegramWebhookService | null;
}

export function createTelegramServices(
  env: Env,
  options: TelegramServicesOptions,
): TelegramServices | null {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_BOT_USERNAME) {
    return null;
  }

  const http = options.http ?? new FetchHttpClient();
  const bot = new TelegramBotClient({
    token: env.TELEGRAM_BOT_TOKEN,
    ...(env.TELEGRAM_BASE_URL ? { baseUrl: env.TELEGRAM_BASE_URL } : {}),
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    http,
  });
  const provider = createTelegramProvider(env, {
    http,
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
  if (!provider) {
    return null;
  }

  const linking = new TelegramLinkingService({
    store: options.store,
    botUsername: env.TELEGRAM_BOT_USERNAME,
    rateLimiter: options.rateLimiter,
    ...(options.now ? { now: options.now } : {}),
  });

  const webhook = env.TELEGRAM_WEBHOOK_SECRET
    ? new TelegramWebhookService({
        secret: env.TELEGRAM_WEBHOOK_SECRET,
        linking,
        bot,
      })
    : null;

  return { provider, bot, linking, webhook };
}
