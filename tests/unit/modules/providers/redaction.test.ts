import { describe, expect, it } from 'vitest';
import { redactProviderResponse } from '../../../../src/modules/providers/redaction.js';

describe('redactProviderResponse', () => {
  it('replaces sensitive keys recursively', () => {
    const redacted = redactProviderResponse({
      to: '+15551234567',
      message: 'sent',
      recipients: [{ number: '+15557654321', status: 'success' }],
      nested: { phoneNumber: '+15550000000', ok: true },
    });

    expect(redacted).toEqual({
      to: '[redacted]',
      message: 'sent',
      recipients: [{ number: '[redacted]', status: 'success' }],
      nested: { phoneNumber: '[redacted]', ok: true },
    });
  });

  it('redacts Telegram message and sender fields', () => {
    const redacted = redactProviderResponse({
      ok: true,
      result: {
        message_id: 42,
        text: 'Your OTP is 112233',
        chat: { id: 123456789, first_name: 'Ada', username: 'ada' },
        from: { id: 987654321, username: 'bot' },
      },
      caption: '112233',
      sms: 'Your OTP is 112233',
      otp: '112233',
      sender: 'Ada',
      user: 'ada',
      chat_id: 123456789,
      first_name: 'Ada',
      last_name: 'Lovelace',
    });

    expect(redacted).toEqual({
      ok: true,
      result: {
        message_id: 42,
        text: '[redacted]',
        chat: '[redacted]',
        from: '[redacted]',
      },
      caption: '[redacted]',
      sms: '[redacted]',
      otp: '[redacted]',
      sender: '[redacted]',
      user: '[redacted]',
      chat_id: '[redacted]',
      first_name: '[redacted]',
      last_name: '[redacted]',
    });
  });

  it('leaves primitives and arrays without objects unchanged', () => {
    expect(redactProviderResponse('text')).toBe('text');
    expect(redactProviderResponse(42)).toBe(42);
    expect(redactProviderResponse([1, 'two', null])).toEqual([1, 'two', null]);
    expect(redactProviderResponse(null)).toBeNull();
  });
});
