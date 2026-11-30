import { request as httpRequest, type RequestOptions } from 'node:http';
import { request as httpsRequest, type RequestOptions as HttpsRequestOptions } from 'node:https';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type {
  HttpClient,
  HttpRequest,
  HttpResponse,
} from '../../infrastructure/http/http-client.js';
import { isPrivateAddress } from './url-validator.js';

const DEFAULT_MAX_RESPONSE_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 10_000;

export interface WebhookAddress {
  address: string;
  family: number;
}

export type WebhookAddressResolver = (hostname: string) => Promise<WebhookAddress[]>;

export interface WebhookTarget {
  hostname: string;
  address: string;
  family: number;
}

export interface SafeWebhookHttpClientOptions {
  resolver?: WebhookAddressResolver;
  maxResponseBytes?: number;
}

const defaultResolver: WebhookAddressResolver = async (hostname) => {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => ({ address: record.address, family: record.family }));
};

export async function resolveWebhookTarget(
  hostname: string,
  resolver: WebhookAddressResolver = defaultResolver,
): Promise<WebhookTarget> {
  let addresses: WebhookAddress[];
  try {
    addresses = await resolver(hostname);
  } catch {
    throw new Error('Webhook URL host could not be resolved');
  }

  if (addresses.length === 0) {
    throw new Error('Webhook URL host could not be resolved');
  }
  if (addresses.some((record) => isPrivateAddress(record.address))) {
    throw new Error('Webhook URL must not resolve to a private address');
  }

  const selected = addresses[0];
  if (!selected) {
    throw new Error('Webhook URL host could not be resolved');
  }

  return { hostname, address: selected.address, family: selected.family };
}

async function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Webhook request timed out')), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

export function createPinnedLookup(target: WebhookTarget): RequestOptions['lookup'] {
  const lookupTarget = (
    _hostname: string,
    options: { family?: number; hints?: number; all?: boolean },
    callback: (
      error: NodeJS.ErrnoException | null,
      address: string | WebhookAddress[],
      family?: number,
    ) => void,
  ): void => {
    if (options.all) {
      callback(null, [{ address: target.address, family: target.family }]);
      return;
    }
    callback(null, target.address, target.family);
  };

  return lookupTarget as unknown as RequestOptions['lookup'];
}

export class SafeWebhookHttpClient implements HttpClient {
  private readonly resolver: WebhookAddressResolver;
  private readonly maxResponseBytes: number;

  constructor(options: SafeWebhookHttpClientOptions = {}) {
    this.resolver = options.resolver ?? defaultResolver;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  }

  async request(input: HttpRequest): Promise<HttpResponse> {
    const url = new URL(input.url);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      throw new Error('Webhook URL must use HTTP or HTTPS');
    }

    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const isHttps = url.protocol === 'https:';
    const maxBytes = input.maxResponseBytes ?? this.maxResponseBytes;
    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const startedAt = Date.now();
    const target = await withTimeout(this.resolveTarget(hostname), timeoutMs);
    const remainingMs = Math.max(1, timeoutMs - (Date.now() - startedAt));

    const options: HttpsRequestOptions = {
      method: input.method,
      hostname,
      port: url.port ? Number(url.port) : undefined,
      path: `${url.pathname}${url.search}`,
      headers: input.headers,
      lookup: createPinnedLookup(target),
      family: target.family,
    };
    if (isHttps && !isIP(hostname)) {
      options.servername = hostname;
    }

    return await new Promise<HttpResponse>((resolve, reject) => {
      let settled = false;
      const fail = (error: Error): void => {
        if (settled) {
          return;
        }
        settled = true;
        reject(error);
      };

      const request = (isHttps ? httpsRequest : httpRequest)(options, (response) => {
        const declaredLength = Number(response.headers['content-length'] ?? '');
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
          response.destroy();
          fail(new Error(`HTTP response body exceeds ${maxBytes} bytes`));
          return;
        }

        const chunks: Buffer[] = [];
        let received = 0;

        response.on('data', (chunk: Buffer) => {
          if (settled) {
            return;
          }
          received += chunk.length;
          if (received > maxBytes) {
            response.destroy();
            fail(new Error(`HTTP response body exceeds ${maxBytes} bytes`));
            return;
          }
          chunks.push(chunk);
        });

        response.on('end', () => {
          if (settled) {
            return;
          }
          settled = true;
          const headers: Record<string, string> = {};
          for (const [key, value] of Object.entries(response.headers)) {
            if (Array.isArray(value)) {
              headers[key] = value.join(', ');
            } else if (value !== undefined) {
              headers[key] = value;
            }
          }
          resolve({
            status: response.statusCode ?? 0,
            headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });

        response.on('aborted', () => {
          fail(new Error('Webhook response failed'));
        });

        response.on('error', () => {
          fail(new Error('Webhook response failed'));
        });
      });

      request.setTimeout(remainingMs, () => {
        fail(new Error('Webhook request timed out'));
        request.destroy();
      });
      request.on('error', () => {
        fail(new Error('Webhook request failed'));
      });

      if (input.body !== undefined) {
        request.write(input.body);
      }
      request.end();
    });
  }

  private async resolveTarget(hostname: string): Promise<WebhookTarget> {
    const family = isIP(hostname);
    if (family === 4 || family === 6) {
      if (isPrivateAddress(hostname)) {
        throw new Error('Webhook URL must not target a private address');
      }
      return { hostname, address: hostname, family };
    }

    return resolveWebhookTarget(hostname, this.resolver);
  }
}
