import type { Env } from '../../config/env.js';
import { FetchHttpClient } from '../../infrastructure/http/http-client.js';
import type { HttpClient } from '../../infrastructure/http/http-client.js';
import { AfricasTalkingProvider } from './africastalking.provider.js';
import { ProviderRegistry } from './registry.js';
import { TermiiProvider } from './termii.provider.js';

export interface ProviderFactoryOptions {
  http?: HttpClient;
  timeoutMs?: number;
}

export function createProviderRegistry(
  env: Env,
  options: ProviderFactoryOptions = {},
): ProviderRegistry {
  const http = options.http ?? new FetchHttpClient();
  const providers = [];

  if (env.TERMII_API_KEY) {
    providers.push(
      new TermiiProvider({
        apiKey: env.TERMII_API_KEY,
        ...(env.TERMII_SENDER_ID ? { senderId: env.TERMII_SENDER_ID } : {}),
        ...(env.TERMII_BASE_URL ? { baseUrl: env.TERMII_BASE_URL } : {}),
        ...(env.TERMII_WEBHOOK_SECRET ? { webhookSecret: env.TERMII_WEBHOOK_SECRET } : {}),
        ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
        http,
      }),
    );
  }

  if (env.AFRICASTALKING_API_KEY && env.AFRICASTALKING_USERNAME) {
    providers.push(
      new AfricasTalkingProvider({
        apiKey: env.AFRICASTALKING_API_KEY,
        username: env.AFRICASTALKING_USERNAME,
        ...(env.AFRICASTALKING_SENDER_ID ? { senderId: env.AFRICASTALKING_SENDER_ID } : {}),
        ...(env.AFRICASTALKING_BASE_URL ? { baseUrl: env.AFRICASTALKING_BASE_URL } : {}),
        ...(env.AFRICASTALKING_WEBHOOK_SECRET
          ? { webhookSecret: env.AFRICASTALKING_WEBHOOK_SECRET }
          : {}),
        ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
        http,
      }),
    );
  }

  return new ProviderRegistry(providers);
}
