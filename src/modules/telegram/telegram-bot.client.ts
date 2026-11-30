import type { HttpClient } from '../../infrastructure/http/http-client.js';
import { parseJsonBody } from '../../infrastructure/http/http-client.js';
import { errorMessage } from '../providers/http-errors.js';
import type { ProviderSendResult } from '../providers/types.js';

export interface TelegramBotClientOptions {
  token: string;
  baseUrl?: string;
  http: HttpClient;
  timeoutMs?: number;
}

interface TelegramApiResponse {
  ok?: boolean;
  result?: { message_id?: number; date?: number };
  description?: string;
  error_code?: number;
  parameters?: { retry_after?: number };
}

function safeTelegramResponse(body: TelegramApiResponse): unknown {
  const messageId = body.result?.message_id;
  if (messageId === undefined) {
    return { ok: true };
  }
  return {
    ok: true,
    result: {
      message_id: messageId,
      ...(typeof body.result?.date === 'number' ? { date: body.result.date } : {}),
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

export class TelegramBotClient {
  private readonly options: TelegramBotClientOptions;

  constructor(options: TelegramBotClientOptions) {
    if (!options.token.trim()) {
      throw new Error('Telegram bot token is required');
    }
    this.options = options;
  }

  async sendMessage(chatId: string, text: string): Promise<ProviderSendResult> {
    const baseUrl = this.options.baseUrl ?? 'https://api.telegram.org';

    try {
      const response = await this.options.http.request({
        method: 'POST',
        url: `${baseUrl}/bot${this.options.token}/sendMessage`,
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          disable_web_page_preview: true,
        }),
        timeoutMs: this.options.timeoutMs,
      });

      const body = asRecord(parseJsonBody(response.body)) as TelegramApiResponse | null;
      const errorCode = body?.error_code ?? response.status;

      if (errorCode === 429 || response.status === 429) {
        return {
          outcome: 'transient_error',
          code: 'telegram_rate_limited',
          message: 'Telegram rate limit exceeded',
          ...(body?.parameters?.retry_after !== undefined
            ? { retryAfterSeconds: body.parameters.retry_after }
            : {}),
        };
      }

      if (response.status >= 500) {
        return {
          outcome: 'transient_error',
          code: `telegram_http_${response.status}`,
          message: 'Telegram request failed',
        };
      }

      if (body?.ok === true && body.result?.message_id !== undefined) {
        return {
          outcome: 'accepted',
          providerMessageId: String(body.result.message_id),
          response: safeTelegramResponse(body),
        };
      }

      if (response.status >= 400 || body?.ok === false) {
        return {
          outcome: 'permanent_error',
          code: `telegram_${errorCode}`,
          message: 'Telegram rejected the message',
        };
      }

      return {
        outcome: 'permanent_error',
        code: 'telegram_invalid_response',
        message: 'Telegram returned an unrecognized response',
      };
    } catch (error) {
      return {
        outcome: 'unknown',
        code: 'telegram_network_error',
        message: errorMessage(error),
      };
    }
  }
}
