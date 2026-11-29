# SMS provider integrations

Status: implemented in TASK 05. Real provider accounts are not configured on the
development host, so every test uses a fake HTTP client.

## Contract

All SMS adapters implement `Provider` from
[`src/modules/providers/types.ts`](../../src/modules/providers/types.ts):

| Method              | Purpose                                                   |
| ------------------- | --------------------------------------------------------- |
| `sendMessage`       | Submit one OTP SMS; never throws for provider failures    |
| `getMessageStatus`  | Poll the provider for a status snapshot                   |
| `validateWebhook`   | Verify an inbound callback and normalize it into an event |
| `normalizeResponse` | Convert a stored raw provider response into a send result |

The OTP engine never calls a provider. `DeliveryService` resolves a provider by name and
invokes it from the worker.

## Implemented adapters

| Provider         | Name             | Send endpoint                  | Auth                    |
| ---------------- | ---------------- | ------------------------------ | ----------------------- |
| Termii           | `termii`         | `POST /api/sms/send`           | `api_key` in JSON body  |
| Africa's Talking | `africastalking` | `POST /version1/messaging`     | `apiKey` request header |
| Telegram         | `telegram`       | `POST /bot<token>/sendMessage` | Bot token in URL        |

Telegram linking, chat-ID storage and webhook handling are documented separately in
[telegram.md](./telegram.md). Telegram has no delivery receipts, so `getMessageStatus`
returns `unknown`.

Both SMS adapters send a fixed, non-branded message template containing only the OTP and a
warning not to share it. No adapter logs the OTP, destination or credentials.

## Error classification

| Condition                          | Outcome           | Retry?                             |
| ---------------------------------- | ----------------- | ---------------------------------- |
| HTTP 408, 429 or 5xx               | `transient_error` | Yes, with backoff                  |
| Other HTTP 4xx                     | `permanent_error` | No                                 |
| Provider rejected the message      | `permanent_error` | No                                 |
| Timeout, socket reset, DNS failure | `unknown`         | **No automatic retry or failover** |

The last rule implements [ADR 0005](../decisions/0005-provider-idempotency.md): an
ambiguous timeout may still have delivered the SMS. Retrying or switching providers could
send a second OTP. The delivery is marked `unknown` for manual reconciliation.

## Selection

`selectSmsProviderName` applies tenant configuration:

1. `smsEnabled=false` disables SMS.
2. An explicit provider is used only if it is registered.
3. Otherwise the configured `primaryProvider` is used.
4. `secondaryProvider` is used only when `fallbackEnabled=true` and the primary is not
   registered.

Selection is deterministic and happens before enqueueing, so the provider name is persisted
on the delivery record. There is no runtime failover after a send attempt.

## Webhooks and status reconciliation

`ProviderWebhookService`:

1. Resolves the provider from a `ProviderRegistry`.
2. Calls `validateWebhook`; a missing/invalid signature returns HTTP 401 semantics.
3. Looks up the delivery by `(tenantId, providerMessageId)`.
4. Applies idempotent state transitions:
   `accepted` → `sent` → `delivered`, or `failed`/`unknown`.
5. Returns the latest delivery state and whether anything changed.

Duplicate callbacks are safe: terminal states reject backwards transitions, so a repeated
`delivered` event reports `changed=false`.

### Signature assumptions (must be confirmed against live provider docs)

- Termii: HMAC-SHA256 over the raw request body, hex or base64, header
  `x-termii-signature` by default (`TERMII_WEBHOOK_SECRET`).
- Africa's Talking: HMAC-SHA256 over the raw request body, hex or base64, header
  `x-africastalking-signature` by default (`AFRICASTALKING_WEBHOOK_SECRET`).
- Both header names are configurable on the adapter.
- If a provider does not support HMAC callbacks, terminate TLS and add an IP allowlist or
  shared-secret header at the edge before enabling its webhook. Do not accept unsigned
  callbacks.
- Replay protection uses a timestamp window plus a replay guard in
  message-id matching. A timestamp window and event-id dedupe cache belong to TASK 08.

## Configuration

| Variable                        | Required for               |
| ------------------------------- | -------------------------- |
| `TERMII_API_KEY`                | Termii send                |
| `TERMII_SENDER_ID`              | Termii send                |
| `TERMII_WEBHOOK_SECRET`         | Termii callbacks           |
| `TERMII_BASE_URL`               | Sandbox/mock override      |
| `AFRICASTALKING_API_KEY`        | Africa's Talking send      |
| `AFRICASTALKING_USERNAME`       | Africa's Talking send      |
| `AFRICASTALKING_SENDER_ID`      | Sender ID (optional)       |
| `AFRICASTALKING_WEBHOOK_SECRET` | Africa's Talking callbacks |
| `AFRICASTALKING_BASE_URL`       | Sandbox/mock override      |

`createProviderRegistry(env, { http, timeoutMs })` builds the registry from these values.
Only providers with complete credentials are registered.

## HTTP route

Provider callbacks are exposed at:

```text
POST /v1/webhooks/providers/<termii|africastalking>?tenantId=<tenant-uuid>
```

The raw JSON body is used for the HMAC. The route is unauthenticated apart from the provider
signature; `tenantId` scopes the delivery lookup.

## Not yet done

- No live provider account, sandbox send or delivery receipt has been exercised.
- Postgres `findByProviderMessageId` is typechecked only, like the rest of the Postgres
  adapter.
- The replay guard is in-memory per process. Outbound
  customer webhooks are implemented in TASK 07; see [webhooks.md](./webhooks.md).
