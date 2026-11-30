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

export interface AfricasTalkingProviderOptions {
  apiKey: string;
  username: string;
  senderId?: string;
  baseUrl?: string;
  http: HttpClient;
  webhookSecret?: string;
  webhookSignatureHeader?: string;
  timeoutMs?: number;
}

interface AfricasTalkingRecipient {
  status?: string;
  messageId?: string;
  number?: string;
  cost?: string;
}

interface AfricasTalkingSendResponse {
  SMSMessageData?: {
    Message?: string;
    Recipients?: AfricasTalkingRecipient[];
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

function mapAfricasTalkingStatus(raw: string | undefined): ProviderMessageStatus {
  const status = (raw ?? '').toLowerCase();

  if (status.includes('deliver') || status === 'success') {
    return 'delivered';
  }
  if (status.includes('fail') || status.includes('reject')) {
    return 'failed';
  }
  if (status.includes('sent')) {
    return 'sent';
  }
  if (
    status.includes('submit') ||
    status.includes('buffer') ||
    status.includes('queue') ||
    status.includes('accept') ||
    status.includes('pending')
  ) {
    return 'accepted';
  }

  return 'unknown';
}

function isSuccessStatus(status: string | undefined): boolean {
  if (!status) {
    return false;
  }
  return ['success', 'sent', 'queued', 'submitted', 'buffered'].includes(status.toLowerCase());
}

export class AfricasTalkingProvider implements Provider {
  readonly name = 'africastalking';
  private readonly options: AfricasTalkingProviderOptions;

  constructor(options: AfricasTalkingProviderOptions) {
    if (!options.apiKey.trim()) {
      throw new Error('Africa\u2019s Talking API key is required');
    }
    if (!options.username.trim()) {
      throw new Error('Africa\u2019s Talking username is required');
    }
    this.options = options;
  }

  async sendMessage(request: ProviderSendRequest): Promise<ProviderSendResult> {
    if (request.channel !== 'sms') {
      return {
        outcome: 'permanent_error',
        code: 'unsupported_channel',
        message: 'Africa\u2019s Talking only supports SMS',
      };
    }

    const baseUrl = this.options.baseUrl ?? 'https://api.africastalking.com';
    const form = new URLSearchParams({
      username: this.options.username,
      to: request.destination,
      message: formatOtpMessage(request.code),
    });
    if (this.options.senderId) {
      form.set('from', this.options.senderId);
    }

    try {
      const response = await this.options.http.request({
        method: 'POST',
        url: `${baseUrl}/version1/messaging`,
        headers: {
          apiKey: this.options.apiKey,
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body: form.toString(),
        timeoutMs: this.options.timeoutMs,
      });

      if (response.status < 200 || response.status >= 300) {
        return classifyHttpFailure(
          response.status,
          `africastalking_http_${response.status}`,
          providerHttpFailureMessage(response.status),
        );
      }

      const body = parseJsonBody(response.body) as AfricasTalkingSendResponse | null;
      const recipient = body?.SMSMessageData?.Recipients?.[0];

      if (recipient?.messageId && isSuccessStatus(recipient.status)) {
        return {
          outcome: 'accepted',
          providerMessageId: recipient.messageId,
          response: redactProviderResponse(body),
        };
      }

      return {
        outcome: 'permanent_error',
        code: `africastalking_${sanitizeProviderCode(recipient?.status, 'rejected')}`,
        message: 'Africa\u2019s Talking rejected the message',
      };
    } catch (error) {
      return {
        outcome: 'unknown',
        code: 'africastalking_network_error',
        message: errorMessage(error),
      };
    }
  }

  async getMessageStatus(providerMessageId: string): Promise<ProviderStatusResult> {
    const baseUrl = this.options.baseUrl ?? 'https://api.africastalking.com';
    const query = new URLSearchParams({
      username: this.options.username,
      messageId: providerMessageId,
    });

    try {
      const response = await this.options.http.request({
        method: 'GET',
        url: `${baseUrl}/version1/messaging?${query.toString()}`,
        headers: { apiKey: this.options.apiKey, accept: 'application/json' },
        timeoutMs: this.options.timeoutMs,
      });

      if (response.status < 200 || response.status >= 300) {
        return { status: 'unknown' };
      }

      const body = parseJsonBody(response.body) as AfricasTalkingSendResponse | null;
      const recipient = body?.SMSMessageData?.Recipients?.[0];
      return { status: mapAfricasTalkingStatus(recipient?.status), response: body };
    } catch {
      return { status: 'unknown' };
    }
  }

  async validateWebhook(request: ProviderWebhookRequest): Promise<ValidatedProviderEvent | null> {
    if (!this.options.webhookSecret) {
      return null;
    }

    const rawBody = request.rawBody ?? JSON.stringify(request.body);
    const header = this.options.webhookSignatureHeader ?? 'x-africastalking-signature';
    const signature = headerValue(request.headers, header);

    if (!verifyWebhookSignature(this.options.webhookSecret, rawBody, signature)) {
      return null;
    }

    const body = asRecord(request.body);
    if (!body) {
      return null;
    }

    const messageId = body.messageId ?? body.message_id ?? body.id;
    if (messageId === undefined || messageId === null) {
      return null;
    }

    const occurredAtRaw = body.date ?? body.created_at ?? body.timestamp;
    const occurredAt =
      typeof occurredAtRaw === 'string' && !Number.isNaN(Date.parse(occurredAtRaw))
        ? new Date(occurredAtRaw)
        : new Date();

    return {
      providerMessageId: String(messageId),
      status: mapAfricasTalkingStatus(
        typeof body.status === 'string' ? body.status : (body.deliveryStatus as string | undefined),
      ),
      occurredAt,
      response: redactProviderResponse(body),
    };
  }

  normalizeResponse(raw: unknown): ProviderSendResult {
    const body = raw as AfricasTalkingSendResponse | null;
    const recipient = body?.SMSMessageData?.Recipients?.[0];

    if (recipient?.messageId && isSuccessStatus(recipient.status)) {
      return {
        outcome: 'accepted',
        providerMessageId: recipient.messageId,
        response: redactProviderResponse(body),
      };
    }

    return {
      outcome: 'unknown',
      code: 'africastalking_unrecognized_response',
      message: 'Unrecognized Africa\u2019s Talking response',
    };
  }
}
