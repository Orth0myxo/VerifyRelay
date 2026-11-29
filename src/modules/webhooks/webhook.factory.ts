import type { Env } from '../../config/env.js';
import {
  AesGcmPayloadCipher,
  parseQueueEncryptionKey,
} from '../../infrastructure/crypto/aes-gcm-payload-cipher.js';
import type { WebhookStore } from '../../infrastructure/database/interfaces/webhook-store.js';
import { FetchHttpClient } from '../../infrastructure/http/http-client.js';
import type { HttpClient } from '../../infrastructure/http/http-client.js';
import { OutboundWebhookService } from './webhook.service.js';

export interface OutboundWebhookFactoryOptions {
  store: WebhookStore;
  http?: HttpClient;
  timeoutMs?: number;
}

export function createOutboundWebhookService(
  env: Env,
  options: OutboundWebhookFactoryOptions,
): OutboundWebhookService | null {
  if (!env.WEBHOOK_ENCRYPTION_KEY) {
    return null;
  }

  const cipher = new AesGcmPayloadCipher(parseQueueEncryptionKey(env.WEBHOOK_ENCRYPTION_KEY));
  const allowedHosts = (env.WEBHOOK_ALLOWED_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);

  return new OutboundWebhookService({
    store: options.store,
    cipher,
    http: options.http ?? new FetchHttpClient(),
    allowInsecure: env.WEBHOOK_ALLOW_INSECURE === 'true',
    allowedHosts,
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
}
