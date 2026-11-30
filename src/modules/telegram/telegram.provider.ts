import { timingSafeEqual } from 'node:crypto';
import type { HttpClient } from '../../infrastructure/http/http-client.js';
import { formatOtpMessage } from '../providers/message.js';
import type {
  Provider,
  ProviderSendRequest,
  ProviderSendResult,
  ProviderStatusResult,
  ProviderWebhookRequest,
  ValidatedProviderEvent,
} from '../providers/types.js';
import { headerValue } from '../providers/webhook-signature.js';
import { TelegramBotClient } from './telegram-bot.client.js';

export interface TelegramProviderOptions {
  botToken: string;
  baseUrl?: string;
  http: HttpClient;
  webhookSecret?: string;
  timeoutMs?: number;
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

export class TelegramProvider implements Provider {
  readonly name = 'telegram';
  private readonly client: TelegramBotClient;
  private readonly options: TelegramProviderOptions;

  constructor(options: TelegramProviderOptions) {
    this.options = options;
    this.client = new TelegramBotClient({
      token: options.botToken,
      ...(options.baseUrl ? { baseUrl: options.baseUrl } : {}),
      http: options.http,
      ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
    });
  }

  async sendMessage(request: ProviderSendRequest): Promise<ProviderSendResult> {
    if (request.channel !== 'telegram') {
      return {
        outcome: 'permanent_error',
        code: 'unsupported_channel',
        message: 'Telegram provider only supports Telegram delivery',
      };
    }

    if (!/^-?\d{1,20}$/.test(request.destination)) {
      return {
        outcome: 'permanent_error',
        code: 'telegram_invalid_chat_id',
        message: 'Telegram delivery requires a numeric chat id from the linking flow',
      };
    }

    return this.client.sendMessage(request.destination, formatOtpMessage(request.code));
  }

  async getMessageStatus(_providerMessageId: string): Promise<ProviderStatusResult> {
    return { status: 'unknown' };
  }

  async validateWebhook(request: ProviderWebhookRequest): Promise<ValidatedProviderEvent | null> {
    if (!this.options.webhookSecret) {
      return null;
    }

    const provided = headerValue(request.headers, 'x-telegram-bot-api-secret-token');
    if (!provided || !safeEqual(provided, this.options.webhookSecret)) {
      return null;
    }

    return null;
  }

  normalizeResponse(raw: unknown): ProviderSendResult {
    const body = raw as { ok?: boolean; result?: { message_id?: number } } | null;
    if (body?.ok === true && body.result?.message_id !== undefined) {
      return {
        outcome: 'accepted',
        providerMessageId: String(body.result.message_id),
        response: { ok: true, result: { message_id: body.result.message_id } },
      };
    }

    return {
      outcome: 'unknown',
      code: 'telegram_unrecognized_response',
      message: 'Unrecognized Telegram response',
    };
  }
}
