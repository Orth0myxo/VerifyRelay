import type {
  CreateWebhookDeliveryInput,
  CreateWebhookDeliveryResult,
  CreateWebhookEndpointInput,
  ScheduleWebhookRetryInput,
  WebhookDelivery,
  WebhookEndpoint,
} from '../../../modules/webhooks/types.js';

export interface WebhookStore {
  createEndpoint(input: CreateWebhookEndpointInput): Promise<WebhookEndpoint>;
  findEndpoint(tenantId: string, endpointId: string): Promise<WebhookEndpoint | null>;
  listActiveEndpoints(tenantId: string): Promise<WebhookEndpoint[]>;
  disableEndpoint(tenantId: string, endpointId: string, at: Date): Promise<WebhookEndpoint | null>;

  createDelivery(input: CreateWebhookDeliveryInput): Promise<CreateWebhookDeliveryResult>;
  listDueTenantIds(now: Date, limit: number): Promise<string[]>;
  findDelivery(tenantId: string, deliveryId: string): Promise<WebhookDelivery | null>;
  claimDue(tenantId: string, now: Date, limit: number): Promise<WebhookDelivery[]>;
  markDelivered(tenantId: string, deliveryId: string, at: Date): Promise<WebhookDelivery | null>;
  scheduleRetry(
    tenantId: string,
    deliveryId: string,
    input: ScheduleWebhookRetryInput,
  ): Promise<WebhookDelivery | null>;
  markFailed(
    tenantId: string,
    deliveryId: string,
    error: string,
    at: Date,
  ): Promise<WebhookDelivery | null>;
}
