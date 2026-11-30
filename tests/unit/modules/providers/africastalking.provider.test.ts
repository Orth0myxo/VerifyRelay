import { describe, expect, it } from 'vitest';
import { computeWebhookSignature } from '../../../../src/modules/providers/webhook-signature.js';
import { AfricasTalkingProvider } from '../../../../src/modules/providers/africastalking.provider.js';
import { FakeHttpClient, jsonResponse } from '../../../helpers/fake-http-client.js';

function buildProvider(http: FakeHttpClient, webhookSecret = 'at-secret'): AfricasTalkingProvider {
  return new AfricasTalkingProvider({
    apiKey: 'test-api-key',
    username: 'otp-service',
    senderId: 'OTPSVC',
    http,
    webhookSecret,
    timeoutMs: 1000,
  });
}

const sendRequest = {
  channel: 'sms' as const,
  destination: '+254701234567',
  code: '654321',
  challengeId: 'challenge-1',
  tenantId: 'tenant-1',
  deliveryId: 'delivery-1',
  idempotencyKey: 'idem-1',
};

describe('AfricasTalkingProvider', () => {
  it('sends an SMS using form encoding and returns the message id', async () => {
    const http = new FakeHttpClient(
      jsonResponse(201, {
        SMSMessageData: {
          Message: 'Sent to 1/1 Total Cost: KES 0.8000',
          Recipients: [{ status: 'Success', messageId: 'ATXid_1', number: '+254701234567' }],
        },
      }),
    );
    const provider = buildProvider(http);

    const result = await provider.sendMessage(sendRequest);

    expect(result).toMatchObject({ outcome: 'accepted', providerMessageId: 'ATXid_1' });
    expect(http.requests[0]?.url).toBe('https://api.africastalking.com/version1/messaging');
    expect(http.requests[0]?.headers?.apiKey).toBe('test-api-key');
    const form = new URLSearchParams(http.requests[0]?.body ?? '');
    expect(form.get('username')).toBe('otp-service');
    expect(form.get('to')).toBe('+254701234567');
    expect(form.get('from')).toBe('OTPSVC');
    expect(form.get('message')).toContain('654321');
  });

  it('classifies 5xx and 429 responses as transient errors', async () => {
    for (const status of [429, 500, 502]) {
      const http = new FakeHttpClient(jsonResponse(status, { message: 'try later' }));
      const result = await buildProvider(http).sendMessage(sendRequest);
      expect(result).toMatchObject({
        outcome: 'transient_error',
        code: `africastalking_http_${status}`,
      });
    }
  });

  it('classifies a rejected recipient as a permanent error', async () => {
    const http = new FakeHttpClient(
      jsonResponse(201, {
        SMSMessageData: {
          Message: 'Invalid phone number',
          Recipients: [{ status: 'Invalid', number: '+254701234567' }],
        },
      }),
    );
    const result = await buildProvider(http).sendMessage(sendRequest);

    expect(result).toMatchObject({
      outcome: 'permanent_error',
      code: 'africastalking_invalid',
    });
  });

  it('does not expose provider response bodies in HTTP failures', async () => {
    const http = new FakeHttpClient(
      jsonResponse(500, { message: 'failed for +254701234567 with code 654321' }),
    );
    const result = await buildProvider(http).sendMessage(sendRequest);

    expect(result).toMatchObject({
      outcome: 'transient_error',
      code: 'africastalking_http_500',
      message: 'Provider request failed with HTTP 500',
    });
    expect(JSON.stringify(result)).not.toContain('254701234567');
    expect(JSON.stringify(result)).not.toContain('654321');
  });

  it('does not expose provider response bodies for rejected recipients', async () => {
    const http = new FakeHttpClient(
      jsonResponse(201, {
        SMSMessageData: {
          Message: 'failed for +254701234567 with code 654321',
          Recipients: [{ status: 'Invalid', number: '+254701234567' }],
        },
      }),
    );
    const result = await buildProvider(http).sendMessage(sendRequest);

    expect(result).toMatchObject({
      outcome: 'permanent_error',
      code: 'africastalking_invalid',
      message: 'Africa\u2019s Talking rejected the message',
    });
    expect(JSON.stringify(result)).not.toContain('254701234567');
    expect(JSON.stringify(result)).not.toContain('654321');
  });

  it('classifies network errors as unknown', async () => {
    const http = new FakeHttpClient(new Error('ETIMEDOUT'));
    const result = await buildProvider(http).sendMessage(sendRequest);

    expect(result).toMatchObject({ outcome: 'unknown', code: 'africastalking_network_error' });
  });

  it('rejects non-SMS channels', async () => {
    const http = new FakeHttpClient();
    const result = await buildProvider(http).sendMessage({
      ...sendRequest,
      channel: 'telegram',
    });

    expect(result).toMatchObject({ outcome: 'permanent_error', code: 'unsupported_channel' });
  });

  it('maps status lookups', async () => {
    const http = new FakeHttpClient(
      jsonResponse(200, {
        SMSMessageData: {
          Message: 'Status',
          Recipients: [{ status: 'Success', messageId: 'ATXid_1' }],
        },
      }),
    );
    const result = await buildProvider(http).getMessageStatus('ATXid_1');

    expect(result.status).toBe('delivered');
    expect(http.requests[0]?.url).toContain('/version1/messaging?');
    expect(http.requests[0]?.url).toContain('messageId=ATXid_1');
  });

  it('validates webhook signatures and normalizes delivery events', async () => {
    const http = new FakeHttpClient();
    const provider = buildProvider(http);
    const body = { messageId: 'ATXid_1', status: 'Success', date: '2026-01-02T03:04:05.000Z' };
    const rawBody = JSON.stringify(body);

    const event = await provider.validateWebhook({
      headers: {
        'x-africastalking-signature': computeWebhookSignature('at-secret', rawBody),
      },
      body,
      rawBody,
    });

    expect(event).toMatchObject({
      providerMessageId: 'ATXid_1',
      status: 'delivered',
      occurredAt: new Date('2026-01-02T03:04:05.000Z'),
    });
  });

  it('rejects invalid webhook signatures', async () => {
    const http = new FakeHttpClient();
    const provider = buildProvider(http);
    const body = { messageId: 'ATXid_1', status: 'Success' };

    await expect(
      provider.validateWebhook({
        headers: { 'x-africastalking-signature': 'not-a-signature' },
        body,
        rawBody: JSON.stringify(body),
      }),
    ).resolves.toBeNull();
  });
});
