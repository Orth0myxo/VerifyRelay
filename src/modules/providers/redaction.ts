const SENSITIVE_KEYS = new Set([
  'number',
  'to',
  'phone',
  'phone_number',
  'phoneNumber',
  'phonenumber',
  'msisdn',
  'destination',
  'mobile',
  'recipient_number',
  'recipientNumber',
  'text',
  'caption',
  'sms',
  'otp',
  'chat',
  'chat_id',
  'chatId',
  'from',
  'sender',
  'user',
  'username',
  'first_name',
  'last_name',
]);

function redactValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactValue);
  }
  if (value && typeof value === 'object') {
    return redactProviderResponse(value);
  }
  return value;
}

export function redactProviderResponse(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactProviderResponse);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }

  const source = value as Record<string, unknown>;
  const redacted: Record<string, unknown> = {};

  for (const [key, entry] of Object.entries(source)) {
    if (SENSITIVE_KEYS.has(key)) {
      redacted[key] = '[redacted]';
      continue;
    }
    redacted[key] = redactValue(entry);
  }

  return redacted;
}
