import type { HttpClient } from '../../infrastructure/http/http-client.js';
import { parseJsonBody } from '../../infrastructure/http/http-client.js';
import {
  classifyHttpFailure,
  errorMessage,
  providerHttpFailureMessage,
  sanitizeProviderCode,
} from './http-errors.js';
import { formatOtpMessage } from './message.js';
import type {
  Provider,
  ProviderMessageStatus,
  ProviderSendRequest,
  ProviderSendResult,
  ProviderStatusResult,
  ProviderWebhookRequest,
  ValidatedProviderEvent,
} from './types.js';
import { redactProviderResponse } from './redaction.js';
import { headerValue, verifyWebhookSignature } from './webhook-signature.js';

export interface TermiiProviderOptions {
  apiKey: string;
  senderId?: string;
  baseUrl?: string;
  http: HttpClient;
  webhookSecret?: string;
  webhookSignatureHeader?: string;
  timeoutMs?: number;
}

interface TermiiSendResponse {
  message_id?: string | number;
  message?: string;
  code?: string;
  balance?: number;
}

interface TermiiStatusResponse {
  status?: string;
  message_status?: string;
  message_id?: string | number;
}

function mapTermiiStatus(raw: string | undefined): ProviderMessageStatus {
  const status = (raw ?? '').toLowerCase();

  if (status.includes('deliver')) {
    return 'delivered';
  }
  if (status.includes('fail') || status.includes('reject') || status.includes('expired')) {
    return 'failed';
  }
  if (status.includes('sent') || status.includes('success')) {
    return 'sent';
  }
  if (
    status.includes('accept') ||
    status.includes('queued') ||
    status.includes('pending') ||
    status.includes('submit')
  ) {
    return 'accepted';
  }

  return 'unknown';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

export class TermiiProvider implements Provider {
  readonly name = 'termii';
  private readonly options: TermiiProviderOptions;

  constructor(options: TermiiProviderOptions) {
    if (!options.apiKey.trim()) {
      throw new Error('Termii API key is required');
    }
    this.options = options;
  }

  async sendMessage(request: ProviderSendRequest): Promise<ProviderSendResult> {
    if (request.channel !== 'sms') {
      return {
        outcome: 'permanent_error',
        code: 'unsupported_channel',
        message: 'Termii only supports SMS',
      };
    }
    if (!this.options.senderId) {
      return {
        outcome: 'permanent_error',
        code: 'sender_not_configured',
        message: 'Termii sender id is not configured',
      };
    }

    const baseUrl = this.options.baseUrl ?? 'https://api.ng.termii.com';

    try {
      const response = await this.options.http.request({
        method: 'POST',
        url: `${baseUrl}/api/sms/send`,
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          to: request.destination,
          from: this.options.senderId,
          sms: formatOtpMessage(request.code),
          type: 'plain',
          channel: 'generic',
          api_key: this.options.apiKey,
        }),
        timeoutMs: this.options.timeoutMs,
      });

      if (response.status < 200 || response.status >= 300) {
        return classifyHttpFailure(
          response.status,
          `termii_http_${response.status}`,
          providerHttpFailureMessage(response.status),
        );
      }

      const body = asRecord(parseJsonBody(response.body)) as TermiiSendResponse | null;
      if (!body) {
        return {
          outcome: 'permanent_error',
          code: 'termii_invalid_response',
          message: 'Termii returned a non-JSON response',
        };
      }

      if (body.message_id !== undefined && body.message_id !== null) {
        return {
          outcome: 'accepted',
          providerMessageId: String(body.message_id),
          response: redactProviderResponse(body),
        };
      }

      return {
        outcome: 'permanent_error',
        code: `termii_${sanitizeProviderCode(body.code, 'rejected')}`,
        message: 'Termii rejected the message',
      };
    } catch (error) {
      return {
        outcome: 'unknown',
        code: 'termii_network_error',
        message: errorMessage(error),
      };
    }
  }

  async getMessageStatus(providerMessageId: string): Promise<ProviderStatusResult> {
    const baseUrl = this.options.baseUrl ?? 'https://api.ng.termii.com';

    try {
      const response = await this.options.http.request({
        method: 'GET',
        url: `${baseUrl}/api/sms/${encodeURIComponent(providerMessageId)}?api_key=${encodeURIComponent(this.options.apiKey)}`,
        headers: { accept: 'application/json' },
        timeoutMs: this.options.timeoutMs,
      });

      if (response.status < 200 || response.status >= 300) {
        return { status: 'unknown' };
      }

      const body = asRecord(parseJsonBody(response.body)) as TermiiStatusResponse | null;
      return { status: mapTermiiStatus(body?.status ?? body?.message_status), response: body };
    } catch {
      return { status: 'unknown' };
    }
  }

  async validateWebhook(request: ProviderWebhookRequest): Promise<ValidatedProviderEvent | null> {
    if (!this.options.webhookSecret) {
      return null;
    }

    const rawBody = request.rawBody ?? JSON.stringify(request.body);
    const header = this.options.webhookSignatureHeader ?? 'x-termii-signature';
    const signature = headerValue(request.headers, header);

    if (!verifyWebhookSignature(this.options.webhookSecret, rawBody, signature)) {
      return null;
    }

    const body = asRecord(request.body);
    if (!body) {
      return null;
    }

    const messageId = body.message_id ?? body.messageId ?? body.id;
    if (messageId === undefined || messageId === null) {
      return null;
    }

    const occurredAtRaw = body.created_at ?? body.date ?? body.timestamp;
    const occurredAt =
      typeof occurredAtRaw === 'string' && !Number.isNaN(Date.parse(occurredAtRaw))
        ? new Date(occurredAtRaw)
        : new Date();

    return {
      providerMessageId: String(messageId),
      status: mapTermiiStatus(
        typeof body.status === 'string' ? body.status : (body.message_status as string | undefined),
      ),
      occurredAt,
      response: redactProviderResponse(body),
    };
  }

  normalizeResponse(raw: unknown): ProviderSendResult {
    const body = asRecord(raw) as TermiiSendResponse | null;
    if (body?.message_id !== undefined && body.message_id !== null) {
      return {
        outcome: 'accepted',
        providerMessageId: String(body.message_id),
        response: redactProviderResponse(body),
      };
    }

    return {
      outcome: 'unknown',
      code: 'termii_unrecognized_response',
      message: 'Unrecognized Termii response',
    };
  }
}
