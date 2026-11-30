# Integration quickstart

Status: TASK 10. The API routes below are implemented; live provider delivery still requires
credentials and public callback URLs.

## Authentication

Send the tenant API key as a bearer token or `X-API-Key`:

```bash
curl -X POST http://localhost:3000/v1/otp/request \
  -H "Authorization: Bearer otp_live_xxx" \
  -H "Content-Type: application/json" \
  -d '{"channel":"sms","destination":"+2348000000000","externalRef":"user-42"}'
```

Scopes: `otp:request`, `otp:verify`, `otp:resend`, `otp:status`, `telegram:link`, `admin`.
Default keys receive the first four.

## Request an OTP

```json
{
  "channel": "sms",
  "destination": "+2348000000000",
  "externalRef": "user-42",
  "provider": "termii"
}
```

`provider` is optional; tenant configuration selects the provider. For Telegram, omit
`destination` and pass the `externalRef` that was linked through the bot.

Response (201):

```json
{
  "success": true,
  "data": {
    "challengeId": "ch_...",
    "channel": "sms",
    "destination": "+*********0000",
    "status": "pending",
    "expiresAt": "2026-01-01T00:05:00.000Z",
    "delivery": { "id": "...", "state": "queued", "provider": "termii" }
  },
  "requestId": "..."
}
```

The OTP code is never returned. The destination is masked; the full value remains only in
storage and delivery payloads. Delivery is asynchronous.

## Verify

```json
{ "challengeId": "ch_...", "code": "123456" }
```

`POST /v1/otp/verify` returns `200` with a business status: `verified`, `invalid`
(with `attemptsRemaining`), `expired`, `locked`, `invalidated`, `already_verified` or
`not_found`. The verified response contains only the challenge id and verification time.

## Status

```text
GET /v1/otp/:challengeId/status
```

Requires scope `otp:status`. Returns the challenge status and the latest delivery state,
provider, attempt, timestamps and failure code. It never returns the full destination, OTP
code, hash, provider message id or failure reason. A challenge with no delivery record
returns `delivery: null`; unknown or cross-tenant challenge ids return `404`.

## Resend

```json
{ "challengeId": "ch_..." }
```

Requires the configured cooldown. A resend rotates the code and `codeVersion`; stale queued
jobs are suppressed. The provider from the latest delivery is reused when it is still
configured, so an explicit request-time provider is preserved; otherwise tenant
primary/fallback selection applies.

## Telegram linking

1. `POST /v1/telegram/links` with `{ "externalRef": "user-42" }` and scope `telegram:link`.
2. Send the returned `deepLink` to the user.
3. The user starts the bot; Telegram calls `POST /v1/webhooks/telegram` with
   `X-Telegram-Bot-Api-Secret-Token`.
4. Request an OTP with `channel: "telegram"` and the same `externalRef`.
5. `DELETE /v1/telegram/links/:externalRef` revokes the link.

## Provider callbacks

Configure the provider to call:

```text
POST /v1/webhooks/providers/<termii|africastalking>?tenantId=<tenant-uuid>
```

The provider signature header is verified against the configured secret. The raw JSON body
is used for the HMAC. Stale events (older than one hour) and replays are rejected or
reported as unchanged.

## Outbound webhooks

Create an endpoint with scope `admin`:

```json
{ "url": "https://customer.example/otp-events", "description": "prod" }
```

The response includes the signing secret once. Delivery transitions publish
`otp.delivery.queued`, `otp.delivery.accepted`, `otp.delivery.sent`,
`otp.delivery.delivered`, `otp.delivery.failed`, `otp.delivery.expired` and
`otp.delivery.unknown` events through the durable outbox. The service sends:

- `X-OTP-Event-Id`
- `X-OTP-Event-Type`
- `X-OTP-Timestamp`
- `X-OTP-Signature: t=<unix>,v1=<hex HMAC-SHA256>`

The HMAC input is `${timestamp}.${rawBody}`. Reject timestamps outside a 300-second window.
Delivery retries 408/429/5xx and network failures with exponential backoff; other 4xx fail.

## Errors

All errors use:

```json
{
  "success": false,
  "error": { "code": "VALIDATION_ERROR", "message": "...", "details": {} },
  "requestId": "..."
}
```

Codes: `VALIDATION_ERROR`, `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`,
`RATE_LIMITED`, `INTERNAL_ERROR`.
