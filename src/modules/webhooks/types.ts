export type WebhookEndpointStatus = 'active' | 'disabled';

export type WebhookDeliveryStatus = 'pending' | 'delivering' | 'delivered' | 'failed';

export interface WebhookEndpoint {
  id: string;
  tenantId: string;
  url: string;
  description: string | null;
  secretCiphertext: string;
  status: WebhookEndpointStatus;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateWebhookEndpointInput {
  id: string;
  tenantId: string;
  url: string;
  description?: string;
  secretCiphertext: string;
  now: Date;
}

export interface WebhookDelivery {
  id: string;
  tenantId: string;
  endpointId: string;
  eventType: string;
  eventKey: string;
  payload: Record<string, unknown>;
  status: WebhookDeliveryStatus;
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: Date;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
  deliveredAt: Date | null;
}

export interface CreateWebhookDeliveryInput {
  id: string;
  tenantId: string;
  endpointId: string;
  eventType: string;
  eventKey: string;
  payload: Record<string, unknown>;
  maxAttempts: number;
  now: Date;
}

export interface CreateWebhookDeliveryResult {
  delivery: WebhookDelivery;
  created: boolean;
}

export interface ScheduleWebhookRetryInput {
  nextAttemptAt: Date;
  error: string;
  at: Date;
}
