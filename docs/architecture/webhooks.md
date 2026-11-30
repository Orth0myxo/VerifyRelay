# External integration and outbound webhooks

Status: implemented in TASK 07. No live customer endpoint has been called; tests use an
in-memory store and a fake HTTP client.

## Mode A: no direct database access

Mode A keeps customer user data in the customer's database. This service stores only the
challenge and delivery data it needs, and integrates through:

- the versioned REST API (`POST /v1/otp/request` and resend), and
- signed outbound webhooks for challenge/delivery events.

The service never asks for or uses customer database credentials. [ADR 0004](../decisions/0004-storage-abstraction.md)
remains the source of truth for storage modes.

## Endpoint registration

`OutboundWebhookService.createEndpoint`:

1. Validates the URL (see SSRF controls below).
2. Generates a 32-byte base64url signing secret unless one is supplied (minimum 16 chars).
3. Encrypts the secret with AES-256-GCM using `WEBHOOK_ENCRYPTION_KEY`.
4. Stores the endpoint and returns the plaintext secret **once**.

Secrets are never returned by list operations and are decrypted only in the dispatcher.
`disableEndpoint` stops future fan-out; existing outbox rows for a disabled endpoint fail
closed.

## Durable outbox

Publishing an event fans out one `webhook_deliveries` row per active endpoint:

- `(tenant_id, endpoint_id, event_key)` is unique, so retries of the same application event
  do not create duplicate deliveries.
- The payload envelope is `{ id, type, createdAt, data }`. Callers must not put OTP
  plaintext, API keys or provider credentials in `data`.
- `claimDue` is tenant-scoped and marks rows `delivering` with `FOR UPDATE SKIP LOCKED`, so
  two workers cannot claim the same row.
- States: `pending` → `delivering` → `delivered` or `failed`; transient failures return to
  `pending` with a future `next_attempt_at`.

## Delivery and retries

| Response                    | Action                                        |
| --------------------------- | --------------------------------------------- |
| 2xx                         | `delivered`                                   |
| 408, 429, 5xx               | Retry with backoff / `Retry-After`            |
| 3xx                         | Permanent failure; redirects are not followed |
| Other 4xx                   | Permanent failure                             |
| Timeout, DNS/socket failure | Retry with backoff                            |

- Default budget: 5 attempts.
- Backoff: 30 s, 60 s, 120 s, 240 s, capped at 1 hour.
- A valid `Retry-After` (seconds or HTTP date) takes precedence.
- Attempts are counted when a row is claimed, so a crash after claiming still consumes the
  attempt. A stale `delivering` row is requeued by the worker after 10 minutes.

## Signature

Headers:

```
X-OTP-Event-Id: <event id>
X-OTP-Event-Type: <event type>
X-OTP-Timestamp: <unix seconds>
X-OTP-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256>
```

The HMAC input is `${timestamp}.${rawBody}` using the endpoint's secret. Receivers should:

1. Read the raw request body before JSON parsing.
2. Recompute the HMAC and compare in constant time.
3. Reject timestamps outside a small window (the reference verifier uses 300 seconds).
4. Deduplicate on `X-OTP-Event-Id`.

`verifyWebhookSignature` is provided for tests and reference implementations.

## SSRF controls

`validateWebhookUrl` runs at registration **and again before every attempt** (DNS can
change):

- HTTPS only, unless `WEBHOOK_ALLOW_INSECURE=true` for local development.
- No URL credentials.
- Default port only (443, or 80 in insecure mode).
- Rejects `localhost`, `.localhost`, `.local`, `.internal`, metadata hostnames, loopback,
  private, link-local, CGNAT, documentation and multicast addresses.
- Resolves the hostname and rejects if **any** address is private; resolution failures are
  rejected.
- `SafeWebhookHttpClient` pins the validated address through Node's `lookup` callback, so
  the socket connects to the same address that was checked. This closes the DNS rebinding
  gap between validation and connection.
- Optional `WEBHOOK_ALLOWED_HOSTS` comma-separated allowlist (exact host or subdomain).
- Redirects are not followed (`redirect: 'manual'`), preventing redirect-based SSRF.

A network egress policy is still recommended in production.

## Configuration

| Variable                 | Purpose                                                |
| ------------------------ | ------------------------------------------------------ |
| `WEBHOOK_ENCRYPTION_KEY` | AES-256-GCM key for endpoint signing secrets; required |
| `WEBHOOK_ALLOWED_HOSTS`  | Optional comma-separated host allowlist                |
| `WEBHOOK_ALLOW_INSECURE` | `true` allows HTTP webhook URLs; development only      |

`createOutboundWebhookService(env, { store, http })` returns `null` when no encryption key
is configured.

## Data

| Table                | Purpose                                             |
| -------------------- | --------------------------------------------------- |
| `webhook_endpoints`  | Tenant URL, encrypted secret, active/disabled state |
| `webhook_deliveries` | Durable outbox rows, attempts and next attempt time |

Both tables are tenant-scoped and protected by RLS in
`migrations/0004_outbound_webhooks.sql`.

## Status and remaining gaps

- Endpoint registration is exposed at `POST/GET /v1/webhooks/endpoints` and
  `DELETE /v1/webhooks/endpoints/:id` (scope `admin`).
- `src/worker.ts` polls the outbox for due deliveries and requeues stale `delivering` rows.
- Postgres `WebhookStore` is typechecked only, like the other Postgres adapters.
- No event type registry or schema validation per event type yet.
- Secret rotation currently requires creating a new endpoint (the old secret is not
  versioned).
- `DeliveryService` and `ProviderWebhookService` publish delivery lifecycle events through
  a `DeliveryEventPublisher`; the composition root binds it to `OutboundWebhookService`.
  Event types are `otp.delivery.<state>` for queued, accepted, sent, delivered, failed,
  expired and unknown. Event keys are `delivery:<deliveryId>:<state>`, and payloads carry
  only delivery/challenge ids, channel, provider, state, attempt, optional failure code and
  timestamp.
- Outbox retention is implemented by the worker retention job; the reaper resets stale
  `delivering` rows after 10 minutes.
