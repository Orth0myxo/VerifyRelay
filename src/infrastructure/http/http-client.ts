export interface HttpRequest {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  redirect?: 'follow' | 'manual';
  maxResponseBytes?: number;
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface HttpClient {
  request(input: HttpRequest): Promise<HttpResponse>;
}

const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000;

export class FetchHttpClient implements HttpClient {
  private readonly fetchImpl: typeof fetch;
  private readonly maxResponseBytes: number;

  constructor(fetchImpl: typeof fetch = fetch, maxResponseBytes = DEFAULT_MAX_RESPONSE_BYTES) {
    this.fetchImpl = fetchImpl;
    this.maxResponseBytes = maxResponseBytes;
  }

  async request(input: HttpRequest): Promise<HttpResponse> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), input.timeoutMs ?? 10_000);

    try {
      const response = await this.fetchImpl(input.url, {
        method: input.method,
        headers: input.headers,
        body: input.body,
        signal: controller.signal,
        redirect: input.redirect ?? 'follow',
      });

      const maxBytes = input.maxResponseBytes ?? this.maxResponseBytes;
      const declaredLength = Number(response.headers.get('content-length') ?? '');
      if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
        throw new Error(`HTTP response body exceeds ${maxBytes} bytes`);
      }

      const body = await readBody(response, maxBytes);
      return {
        status: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        body,
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}

async function readBody(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) {
    return '';
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let received = 0;
  let body = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      received += value.byteLength;
      if (received > maxBytes) {
        await reader.cancel();
        throw new Error(`HTTP response body exceeds ${maxBytes} bytes`);
      }
      body += decoder.decode(value, { stream: true });
    }
    body += decoder.decode();
    return body;
  } finally {
    reader.releaseLock();
  }
}

export function parseJsonBody(body: string): unknown {
  if (body.trim() === '') {
    return null;
  }
  try {
    return JSON.parse(body) as unknown;
  } catch {
    return null;
  }
}
