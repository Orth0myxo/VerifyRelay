import { randomBytes, randomUUID } from 'node:crypto';
import type { WebhookStore } from '../../infrastructure/database/interfaces/webhook-store.js';
import type { HttpClient } from '../../infrastructure/http/http-client.js';
import { badRequest, internal } from '../../shared/errors/index.js';
import type { PayloadCipher } from '../delivery/payload-cipher.js';
import { signWebhook } from './signature.js';
import type { CreateWebhookDeliveryResult, WebhookDelivery, WebhookEndpoint } from './types.js';
import { validateWebhookUrl } from './url-validator.js';

export interface OutboundWebhookServiceOptions {
  store: WebhookStore;
  cipher: PayloadCipher;
  http: HttpClient;
  now?: () => Date;
  newId?: () => string;
  maxAttempts?: number;
  retryBaseSeconds?: number;
  retryMaxSeconds?: number;
  timeoutMs?: number;
  allowInsecure?: boolean;
  allowedHosts?: readonly string[];
}

export interface CreateWebhookEndpointRequest {
  tenantId: string;
  url: string;
  description?: string;
  secret?: string;
}

export interface CreateWebhookEndpointResult {
  endpoint: WebhookEndpoint;
  secret: string;
}

export interface PublishWebhookEventInput {
  tenantId: string;
  type: string;
  key?: string;
  data: Record<string, unknown>;
}

export interface PublishWebhookEventResult {
  eventId: string;
  deliveries: CreateWebhookDeliveryResult[];
}

export interface WebhookProcessResult {
  deliveryId: string;
  status: WebhookDelivery['status'];
  attempts: number;
}

export class OutboundWebhookService {
  private readonly store: WebhookStore;
  private readonly cipher: PayloadCipher;
  private readonly http: HttpClient;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly maxAttempts: number;
  private readonly retryBaseSeconds: number;
  private readonly retryMaxSeconds: number;
  private readonly timeoutMs: number;
  private readonly allowInsecure: boolean;
  private readonly allowedHosts: readonly string[];

  constructor(options: OutboundWebhookServiceOptions) {
    this.store = options.store;
    this.cipher = options.cipher;
    this.http = options.http;
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? (() => randomUUID());
    this.maxAttempts = options.maxAttempts ?? 5;
    this.retryBaseSeconds = options.retryBaseSeconds ?? 30;
    this.retryMaxSeconds = options.retryMaxSeconds ?? 3600;
    this.timeoutMs = options.timeoutMs ?? 10_000;
    this.allowInsecure = options.allowInsecure ?? false;
    this.allowedHosts = options.allowedHosts ?? [];
  }

  async createEndpoint(input: CreateWebhookEndpointRequest): Promise<CreateWebhookEndpointResult> {
    const url = await validateWebhookUrl(input.url, {
      allowInsecure: this.allowInsecure,
      allowedHosts: this.allowedHosts,
    });
    const secret = input.secret ?? randomBytes(32).toString('base64url');
    if (secret.length < 16) {
      throw badRequest('Webhook signing secret must be at least 16 characters');
    }

    const endpoint = await this.store.createEndpoint({
      id: this.newId(),
      tenantId: input.tenantId,
      url: url.toString(),
      ...(input.description ? { description: input.description } : {}),
      secretCiphertext: this.cipher.encrypt(secret),
      now: this.now(),
    });

    return { endpoint, secret };
  }

  async listEndpoints(tenantId: string): Promise<WebhookEndpoint[]> {
    return this.store.listActiveEndpoints(tenantId);
  }

  async disableEndpoint(tenantId: string, endpointId: string): Promise<WebhookEndpoint | null> {
    return this.store.disableEndpoint(tenantId, endpointId, this.now());
  }

  async publish(input: PublishWebhookEventInput): Promise<PublishWebhookEventResult> {
    if (!input.type.trim()) {
      throw badRequest('Webhook event type is required');
    }

    const eventId = this.newId();
    const eventKey = input.key ?? eventId;
    const now = this.now();
    const payload = {
      id: eventId,
      type: input.type,
      createdAt: now.toISOString(),
      data: input.data,
    };

    const endpoints = await this.store.listActiveEndpoints(input.tenantId);
    const deliveries: CreateWebhookDeliveryResult[] = [];

    for (const endpoint of endpoints) {
      deliveries.push(
        await this.store.createDelivery({
          id: this.newId(),
          tenantId: input.tenantId,
          endpointId: endpoint.id,
          eventType: input.type,
          eventKey,
          payload,
          maxAttempts: this.maxAttempts,
          now,
        }),
      );
    }

    return { eventId, deliveries };
  }

  async processDue(tenantId: string, limit = 20): Promise<WebhookProcessResult[]> {
    const now = this.now();
    const deliveries = await this.store.claimDue(tenantId, now, limit);
    const results: WebhookProcessResult[] = [];

    for (const delivery of deliveries) {
      const updated = await this.dispatch(delivery);
      results.push({
        deliveryId: delivery.id,
        status: updated?.status ?? delivery.status,
        attempts: updated?.attempts ?? delivery.attempts,
      });
    }

    return results;
  }

  private async dispatch(delivery: WebhookDelivery): Promise<WebhookDelivery | null> {
    const endpoint = await this.store.findEndpoint(delivery.tenantId, delivery.endpointId);
    if (!endpoint || endpoint.status !== 'active') {
      return this.store.markFailed(
        delivery.tenantId,
        delivery.id,
        'endpoint_unavailable',
        this.now(),
      );
    }

    let url: URL;
    let secret: string;
    try {
      url = await validateWebhookUrl(endpoint.url, {
        allowInsecure: this.allowInsecure,
        allowedHosts: this.allowedHosts,
      });
      secret = this.cipher.decrypt(endpoint.secretCiphertext);
    } catch (error) {
      return this.store.markFailed(
        delivery.tenantId,
        delivery.id,
        error instanceof Error ? error.message : 'invalid_endpoint',
        this.now(),
      );
    }

    const timestamp = Math.floor(this.now().getTime() / 1000);
    const rawBody = JSON.stringify(delivery.payload);
    const signature = signWebhook(secret, timestamp, rawBody);

    let status: number;
    let retryAfterSeconds: number | undefined;
    try {
      const response = await this.http.request({
        method: 'POST',
        url: url.toString(),
        headers: {
          'content-type': 'application/json',
          'user-agent': 'otp-infrastructure-webhook/1',
          'x-otp-event-id': String(delivery.payload.id ?? delivery.id),
          'x-otp-event-type': delivery.eventType,
          'x-otp-signature': signature,
          'x-otp-timestamp': String(timestamp),
        },
        body: rawBody,
        timeoutMs: this.timeoutMs,
        redirect: 'manual',
      });
      status = response.status;
      retryAfterSeconds = this.parseRetryAfter(response.headers['retry-after']);
    } catch (error) {
      return this.retryOrFail(
        delivery,
        error instanceof Error ? error.message : 'network_error',
        undefined,
      );
    }

    if (status >= 200 && status < 300) {
      return this.store.markDelivered(delivery.tenantId, delivery.id, this.now());
    }

    if (status === 408 || status === 429 || status >= 500) {
      return this.retryOrFail(delivery, `http_${status}`, retryAfterSeconds);
    }

    return this.store.markFailed(delivery.tenantId, delivery.id, `http_${status}`, this.now());
  }

  private async retryOrFail(
    delivery: WebhookDelivery,
    error: string,
    retryAfterSeconds: number | undefined,
  ): Promise<WebhookDelivery | null> {
    if (delivery.attempts >= delivery.maxAttempts) {
      return this.store.markFailed(delivery.tenantId, delivery.id, error, this.now());
    }

    const delaySeconds =
      retryAfterSeconds ??
      Math.min(
        this.retryBaseSeconds * 2 ** Math.max(0, delivery.attempts - 1),
        this.retryMaxSeconds,
      );
    const nextAttemptAt = new Date(this.now().getTime() + delaySeconds * 1000);

    return this.store.scheduleRetry(delivery.tenantId, delivery.id, {
      nextAttemptAt,
      error,
      at: this.now(),
    });
  }

  private parseRetryAfter(value: string | undefined): number | undefined {
    if (!value) {
      return undefined;
    }
    const seconds = Number(value);
    if (Number.isInteger(seconds) && seconds > 0) {
      return Math.min(seconds, this.retryMaxSeconds);
    }
    const date = Date.parse(value);
    if (Number.isNaN(date)) {
      return undefined;
    }
    return Math.min(
      this.retryMaxSeconds,
      Math.max(1, Math.ceil((date - this.now().getTime()) / 1000)),
    );
  }

  async getDelivery(tenantId: string, deliveryId: string): Promise<WebhookDelivery | null> {
    const delivery = await this.store.findDelivery(tenantId, deliveryId);
    if (!delivery) {
      return null;
    }
    return delivery;
  }

  async requireEndpoint(tenantId: string, endpointId: string): Promise<WebhookEndpoint> {
    const endpoint = await this.store.findEndpoint(tenantId, endpointId);
    if (!endpoint) {
      throw internal('Webhook endpoint not found');
    }
    return endpoint;
  }
}
