import { describe, expect, it } from 'vitest';
import { computeWebhookSignature } from '../../../../src/modules/providers/webhook-signature.js';
import { TermiiProvider } from '../../../../src/modules/providers/termii.provider.js';
import { FakeHttpClient, jsonResponse } from '../../../helpers/fake-http-client.js';

function buildProvider(http: FakeHttpClient, webhookSecret = 'termii-secret'): TermiiProvider {
  return new TermiiProvider({
    apiKey: 'test-api-key',
    senderId: 'OTP',
    http,
    webhookSecret,
    timeoutMs: 1000,
  });
}

const sendRequest = {
  channel: 'sms' as const,
  destination: '+2348012345678',
  code: '123456',
  challengeId: 'challenge-1',
  tenantId: 'tenant-1',
  deliveryId: 'delivery-1',
  idempotencyKey: 'idem-1',
};

describe('TermiiProvider', () => {
  it('sends an SMS and returns the provider message id', async () => {
    const http = new FakeHttpClient(jsonResponse(200, { message_id: 'termii-1' }));
    const provider = buildProvider(http);

    const result = await provider.sendMessage(sendRequest);

    expect(result).toMatchObject({ outcome: 'accepted', providerMessageId: 'termii-1' });
    expect(http.requests).toHaveLength(1);
    expect(http.requests[0]?.url).toBe('https://api.ng.termii.com/api/sms/send');
    expect(http.requests[0]?.headers?.['content-type']).toBe('application/json');
    const body = JSON.parse(http.requests[0]?.body ?? '{}') as Record<string, unknown>;
    expect(body).toMatchObject({
      to: '+2348012345678',
      from: 'OTP',
      type: 'plain',
      channel: 'generic',
      api_key: 'test-api-key',
    });
    expect(String(body.sms)).toContain('123456');
  });

  it('classifies 4xx responses as permanent errors', async () => {
    const http = new FakeHttpClient(jsonResponse(400, { message: 'bad request' }));
    const result = await buildProvider(http).sendMessage(sendRequest);

    expect(result).toMatchObject({ outcome: 'permanent_error', code: 'termii_http_400' });
  });

  it.each([429, 500, 503])('classifies %i responses as transient errors', async (status) => {
    const http = new FakeHttpClient(jsonResponse(status, { message: 'try later' }));
    const result = await buildProvider(http).sendMessage(sendRequest);

    expect(result).toMatchObject({
      outcome: 'transient_error',
      code: `termii_http_${status}`,
    });
  });

  it('does not expose provider response bodies in HTTP failures', async () => {
    const http = new FakeHttpClient(
      jsonResponse(400, { message: 'failed for +2348012345678 with code 123456' }),
    );
    const result = await buildProvider(http).sendMessage(sendRequest);

    expect(result).toMatchObject({
      outcome: 'permanent_error',
      code: 'termii_http_400',
      message: 'Provider request failed with HTTP 400',
    });
    expect(JSON.stringify(result)).not.toContain('2348012345678');
    expect(JSON.stringify(result)).not.toContain('123456');
  });

  it('does not expose provider response bodies for rejected messages', async () => {
    const http = new FakeHttpClient(
      jsonResponse(200, {
        code: 'invalid_phone',
        message: 'failed for +2348012345678 with code 123456',
      }),
    );
    const result = await buildProvider(http).sendMessage(sendRequest);

    expect(result).toMatchObject({
      outcome: 'permanent_error',
      code: 'termii_invalid_phone',
      message: 'Termii rejected the message',
    });
    expect(JSON.stringify(result)).not.toContain('2348012345678');
    expect(JSON.stringify(result)).not.toContain('123456');
  });

  it('classifies network errors as unknown to avoid unsafe failover', async () => {
    const http = new FakeHttpClient(new Error('socket hang up'));
    const result = await buildProvider(http).sendMessage(sendRequest);

    expect(result).toMatchObject({ outcome: 'unknown', code: 'termii_network_error' });
  });

  it('rejects non-SMS channels and missing sender ids', async () => {
    const http = new FakeHttpClient();
    const provider = buildProvider(http);

    await expect(
      provider.sendMessage({ ...sendRequest, channel: 'telegram' }),
    ).resolves.toMatchObject({ outcome: 'permanent_error', code: 'unsupported_channel' });

    const noSender = new TermiiProvider({ apiKey: 'key', http });
    await expect(noSender.sendMessage(sendRequest)).resolves.toMatchObject({
      outcome: 'permanent_error',
      code: 'sender_not_configured',
    });
  });

  it('treats a 2xx response without a message id as rejected', async () => {
    const http = new FakeHttpClient(jsonResponse(200, { code: 'invalid_phone', message: 'bad' }));
    const result = await buildProvider(http).sendMessage(sendRequest);

    expect(result).toMatchObject({
      outcome: 'permanent_error',
      code: 'termii_invalid_phone',
    });
  });

  it('maps status lookups', async () => {
    const http = new FakeHttpClient(jsonResponse(200, { status: 'DELIVERED' }));
    const result = await buildProvider(http).getMessageStatus('termii-1');

    expect(result.status).toBe('delivered');
    expect(http.requests[0]?.url).toContain('/api/sms/termii-1?api_key=test-api-key');
  });

  it('validates webhook signatures and normalizes delivery events', async () => {
    const http = new FakeHttpClient();
    const provider = buildProvider(http);
    const body = { message_id: 'termii-1', status: 'Delivered' };
    const rawBody = JSON.stringify(body);

    const event = await provider.validateWebhook({
      headers: { 'x-termii-signature': computeWebhookSignature('termii-secret', rawBody) },
      body,
      rawBody,
    });

    expect(event).toMatchObject({ providerMessageId: 'termii-1', status: 'delivered' });
  });

  it('rejects invalid or missing webhook signatures', async () => {
    const http = new FakeHttpClient();
    const provider = buildProvider(http);
    const body = { message_id: 'termii-1', status: 'Delivered' };

    await expect(
      provider.validateWebhook({
        headers: { 'x-termii-signature': 'deadbeef' },
        body,
        rawBody: JSON.stringify(body),
      }),
    ).resolves.toBeNull();

    await expect(
      provider.validateWebhook({ headers: {}, body, rawBody: JSON.stringify(body) }),
    ).resolves.toBeNull();
  });

  it('does not validate webhooks when no secret is configured', async () => {
    const http = new FakeHttpClient();
    const provider = new TermiiProvider({ apiKey: 'key', senderId: 'OTP', http });
    const body = { message_id: 'termii-1', status: 'Delivered' };

    await expect(
      provider.validateWebhook({
        headers: { 'x-termii-signature': computeWebhookSignature('secret', JSON.stringify(body)) },
        body,
        rawBody: JSON.stringify(body),
      }),
    ).resolves.toBeNull();
  });
});
