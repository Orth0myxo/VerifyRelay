import type { DeliveryStore } from '../../infrastructure/database/interfaces/delivery-store.js';
import { notFound, unauthorized } from '../../shared/errors/index.js';
import type { DeliveryRecord, DeliveryState } from '../delivery/types.js';
import type { ProviderRegistry } from './registry.js';
import { InMemoryReplayGuard } from './replay-guard.js';
import type { ReplayGuard } from './replay-guard.js';
import type { ProviderWebhookRequest, ValidatedProviderEvent } from './types.js';

export interface ProviderWebhookServiceOptions {
  providers: ProviderRegistry;
  deliveries: DeliveryStore;
  now?: () => Date;
  replayGuard?: ReplayGuard;
  maxEventAgeSeconds?: number;
  replayTtlSeconds?: number;
}

export interface ProviderWebhookInput {
  tenantId: string;
  provider: string;
  request: ProviderWebhookRequest;
}

export interface ProviderWebhookResult {
  deliveryId: string;
  status: DeliveryState;
  changed: boolean;
}

export class ProviderWebhookService {
  private readonly providers: ProviderRegistry;
  private readonly deliveries: DeliveryStore;
  private readonly now: () => Date;
  private readonly replayGuard: ReplayGuard;
  private readonly maxEventAgeSeconds: number;
  private readonly replayTtlSeconds: number;

  constructor(options: ProviderWebhookServiceOptions) {
    this.providers = options.providers;
    this.deliveries = options.deliveries;
    this.now = options.now ?? (() => new Date());
    this.replayGuard = options.replayGuard ?? new InMemoryReplayGuard();
    this.maxEventAgeSeconds = options.maxEventAgeSeconds ?? 3600;
    this.replayTtlSeconds = options.replayTtlSeconds ?? 3600;
  }

  async handle(input: ProviderWebhookInput): Promise<ProviderWebhookResult> {
    const provider = this.providers.get(input.provider);
    if (!provider) {
      throw notFound('Provider not found');
    }

    const event = await provider.validateWebhook(input.request);
    if (!event) {
      throw unauthorized('Invalid provider webhook signature');
    }

    const delivery = await this.deliveries.findByProviderMessageId(
      input.tenantId,
      event.providerMessageId,
    );
    if (!delivery) {
      throw notFound('Delivery not found');
    }

    const now = this.now();
    const ageSeconds = (now.getTime() - event.occurredAt.getTime()) / 1000;
    if (ageSeconds > this.maxEventAgeSeconds) {
      throw unauthorized('Stale provider webhook');
    }

    const replayKey = [
      input.provider,
      event.providerMessageId,
      event.status,
      event.occurredAt.toISOString(),
    ].join(':');
    const replayed = await this.replayGuard.checkAndRemember(
      replayKey,
      new Date(now.getTime() + this.replayTtlSeconds * 1000),
      now,
    );
    if (replayed) {
      return { deliveryId: delivery.id, status: delivery.state, changed: false };
    }

    const changed = await this.applyEvent(delivery, event);

    const latest = (await this.deliveries.findById(input.tenantId, delivery.id)) ?? delivery;
    return { deliveryId: delivery.id, status: latest.state, changed };
  }

  private async applyEvent(
    delivery: DeliveryRecord,
    event: ValidatedProviderEvent,
  ): Promise<boolean> {
    const at = event.occurredAt ?? this.now();
    const tenantId = delivery.tenantId;
    const deliveryId = delivery.id;

    switch (event.status) {
      case 'accepted': {
        const accepted = await this.ensureAccepted(delivery, event, at);
        return accepted !== null;
      }
      case 'sent': {
        const accepted = await this.ensureAccepted(delivery, event, at);
        if (!accepted) {
          return false;
        }
        const sent = await this.deliveries.markSent(tenantId, deliveryId, at);
        return sent !== null;
      }
      case 'delivered': {
        const accepted = await this.ensureAccepted(delivery, event, at);
        if (!accepted) {
          return false;
        }
        const delivered = await this.deliveries.markDelivered(tenantId, deliveryId, at);
        return delivered !== null;
      }
      case 'failed': {
        const failed = await this.deliveries.markFailed(tenantId, deliveryId, {
          code: 'provider_failed',
          reason: 'Provider reported delivery failure',
          at,
        });
        return failed !== null;
      }
      case 'unknown': {
        if (delivery.state === 'queued') {
          await this.deliveries.markProcessing(tenantId, deliveryId, at);
        }
        const unknown = await this.deliveries.markUnknown(tenantId, deliveryId, {
          code: 'provider_unknown',
          reason: 'Provider reported an unknown status',
          at,
        });
        return unknown !== null;
      }
    }
  }

  private async ensureAccepted(
    delivery: DeliveryRecord,
    event: ValidatedProviderEvent,
    at: Date,
  ): Promise<DeliveryRecord | null> {
    if (
      delivery.state === 'accepted' ||
      delivery.state === 'sent' ||
      delivery.state === 'delivered'
    ) {
      return delivery;
    }

    if (delivery.state === 'queued') {
      await this.deliveries.markProcessing(delivery.tenantId, delivery.id, at);
    }

    return this.deliveries.markAccepted(delivery.tenantId, delivery.id, {
      providerMessageId: event.providerMessageId,
      providerResponse: event.response,
      at,
    });
  }
}
