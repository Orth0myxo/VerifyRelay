import { describe, expect, it } from 'vitest';
import { FetchHttpClient } from '../../../../src/infrastructure/http/http-client.js';

function fetchReturning(response: Response): typeof fetch {
  return (async () => response) as typeof fetch;
}

describe('FetchHttpClient response limits', () => {
  it('reads a response below the limit', async () => {
    const client = new FetchHttpClient(fetchReturning(new Response('hello')), 10);

    await expect(
      client.request({ method: 'GET', url: 'https://example.com' }),
    ).resolves.toMatchObject({ status: 200, body: 'hello' });
  });

  it('rejects a declared content length above the limit', async () => {
    const response = new Response('hello', { headers: { 'content-length': '100' } });
    const client = new FetchHttpClient(fetchReturning(response), 10);

    await expect(client.request({ method: 'GET', url: 'https://example.com' })).rejects.toThrow(
      /exceeds 10 bytes/,
    );
  });

  it('cancels a streamed response that grows past the limit', async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('hello'));
        controller.enqueue(new TextEncoder().encode(' world'));
      },
      cancel() {
        cancelled = true;
      },
    });
    const response = new Response(stream);
    const client = new FetchHttpClient(fetchReturning(response), 6);

    await expect(client.request({ method: 'GET', url: 'https://example.com' })).rejects.toThrow(
      /exceeds 6 bytes/,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(cancelled).toBe(true);
  });

  it('allows a per-request limit to override the default', async () => {
    const client = new FetchHttpClient(fetchReturning(new Response('hello')), 2);

    await expect(
      client.request({ method: 'GET', url: 'https://example.com', maxResponseBytes: 10 }),
    ).resolves.toMatchObject({ body: 'hello' });
  });
});
