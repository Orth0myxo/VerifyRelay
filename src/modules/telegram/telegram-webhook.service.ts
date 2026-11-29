import { timingSafeEqual } from 'node:crypto';
import { unauthorized } from '../../shared/errors/index.js';
import { headerValue } from '../providers/webhook-signature.js';
import type { TelegramBotClient } from './telegram-bot.client.js';
import type { TelegramLinkingService } from './telegram-linking.service.js';

export interface TelegramWebhookServiceOptions {
  secret: string;
  linking: TelegramLinkingService;
  bot?: Pick<TelegramBotClient, 'sendMessage'>;
}

export interface TelegramWebhookRequest {
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
}

export type TelegramWebhookResult =
  | { kind: 'ignored' }
  | { kind: 'invalid_token' }
  | { kind: 'linked'; tenantId: string; externalRef: string; chatId: string };

interface TelegramUpdate {
  message?: {
    text?: string;
    chat?: { id?: number | string; type?: string };
    from?: { id?: number | string; is_bot?: boolean };
  };
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function parseStartToken(text: string | undefined): string | null {
  if (!text) {
    return null;
  }
  const parts = text.trim().split(/\s+/);
  const command = parts[0];
  if (!command) {
    return null;
  }
  const baseCommand = command.split('@')[0];
  if (baseCommand !== '/start') {
    return null;
  }
  return parts[1] ?? null;
}

export class TelegramWebhookService {
  private readonly secret: string;
  private readonly linking: TelegramLinkingService;
  private readonly bot: Pick<TelegramBotClient, 'sendMessage'> | undefined;

  constructor(options: TelegramWebhookServiceOptions) {
    if (!options.secret.trim()) {
      throw new Error('Telegram webhook secret is required');
    }
    this.secret = options.secret;
    this.linking = options.linking;
    this.bot = options.bot;
  }

  async handle(request: TelegramWebhookRequest): Promise<TelegramWebhookResult> {
    const provided = headerValue(request.headers, 'x-telegram-bot-api-secret-token');
    if (!provided || !safeEqual(provided, this.secret)) {
      throw unauthorized('Invalid Telegram webhook secret');
    }

    const update = request.body as TelegramUpdate | null;
    const message = update?.message;
    const chatId = message?.chat?.id;
    if (chatId === undefined || chatId === null) {
      return { kind: 'ignored' };
    }
    if (message?.from?.is_bot) {
      return { kind: 'ignored' };
    }
    if (message?.chat?.type && message.chat.type !== 'private') {
      return { kind: 'ignored' };
    }

    const token = parseStartToken(message?.text);
    if (!token) {
      return { kind: 'ignored' };
    }

    const link = await this.linking.completeLink({ token, chatId: String(chatId) });
    if (!link) {
      return { kind: 'invalid_token' };
    }

    if (this.bot) {
      await this.bot
        .sendMessage(
          link.chatId,
          'Telegram linked successfully. You can now receive verification codes here.',
        )
        .catch(() => undefined);
    }

    return {
      kind: 'linked',
      tenantId: link.tenantId,
      externalRef: link.externalRef,
      chatId: link.chatId,
    };
  }
}
