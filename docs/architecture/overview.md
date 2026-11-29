# Architecture Overview

## 1. Context

The service is an independent OTP delivery and verification infrastructure. Customer
applications keep their own user records, sessions and authorization logic. They call this
service to issue and verify one-time passwords over SMS or Telegram.

```
Client applications (web, Android, iOS, backend, third-party)
        |
        v
Fastify API (/v1)  ->  Auth + Tenant management
        |
        v
OTP Engine (generate, hash, expire, verify, resend, attempt limits)
        |
        v
Delivery Orchestration (channel + provider selection, idempotency)
        |
        v
BullMQ queue (Redis)  ->  Worker
        |
        v
Provider adapters (Termii, Africa's Talking, Telegram, future)
        |
        v
External networks (SMS gateways, Telegram Bot API)
        |
        v
Provider webhooks -> API -> Delivery status updates
```

The OTP engine never calls a provider directly. Delivery is asynchronous; the API returns
as soon as a challenge is created and a delivery job is enqueued.

## 2. Deployment shape

A modular monolith packaged as **one container image** with two entrypoints:

- `api` — Fastify HTTP server.
- `worker` — BullMQ consumers and scheduled jobs.

Both share the same modules and configuration. Scaling is horizontal: run more `api` or
`worker` replicas. Internal module boundaries allow later extraction into services without
rewriting business logic.

## 3. Module boundaries

| Module         | Responsibility                                                              | Must not                       |
| -------------- | --------------------------------------------------------------------------- | ------------------------------ |
| API            | HTTP, validation, auth middleware, response envelope, versioning, OpenAPI   | Contain OTP business rules     |
| Auth / Tenants | API keys, tenant identification, config, quotas, permissions                | Handle OTP codes               |
| OTP Engine     | Generation, hashing, challenges, expiration, verification, resend, attempts | Call providers directly        |
| Delivery       | Channel/provider selection, queueing, retries, state machine, idempotency   | Generate or verify OTPs        |
| Providers      | `sendMessage`, `getMessageStatus`, `validateWebhook`, `normalizeResponse`   | Leak provider details upward   |
| Telegram       | Bot client, linking workflow, chat-ID storage, delivery errors              | Trust usernames as ownership   |
| Webhooks       | Provider + outbound customer webhooks, verification, replay protection      | Contain business rules         |
| Database       | Connections, storage adapters, migrations, transactions                     | Leak SQL into business modules |
| Monitoring     | Logs, metrics, traces, health checks                                        | Store sensitive payloads       |

## 4. Core data flow

1. `POST /v1/otp/request` authenticates the tenant, validates input and rate limits.
2. OTP engine generates a code, computes expiry at generation time, stores only a keyed
   hash, and returns a `challengeId`.
3. Delivery orchestration selects channel/provider and enqueues one idempotent job.
4. Worker sends via the provider adapter and records timestamps and normalized status.
5. Provider webhooks update delivery state idempotently.
6. `POST /v1/otp/verify` checks challenge validity, expiry, attempts and hash in constant
   time, then invalidates the challenge on success.

## 5. Delivery state machine

```
queued -> processing -> accepted -> sent -> delivered
                    \-> failed
                    \-> unknown
expired (terminal, set when validity window ends before delivery)
```

Rules:

- `accepted` means the provider accepted the request, **not** that the message was delivered.
- Only `delivered` (with a delivery receipt where supported) counts as delivered.
- Permanent errors do not retry. Transient errors retry with exponential backoff up to a
  configured limit, then move to the dead-letter queue.
- A timeout is ambiguous: never auto-failover to another provider, because the first
  provider may already have accepted the message.

## 6. Database independence

Two integration modes:

- **Mode A — customer-owned database (default).** Customer users remain in the customer's
  database. This service stores only challenge and delivery data required to issue and
  verify OTPs. Integration is API + signed webhooks; direct DB access is never mandatory.
- **Mode B — managed storage.** The service uses its own PostgreSQL for tenants,
  challenges, deliveries, Telegram links, provider metadata and usage records.

A storage abstraction (`ChallengeStore`, `DeliveryStore`, `TenantStore`,
`TelegramLinkStore`) isolates business logic from the persistence implementation. The
initial adapter is PostgreSQL.

## 7. Security invariants

- OTP plaintext is never logged, returned or persisted; only a keyed hash is stored.
- The hashing pepper lives outside the database (environment or secrets manager).
- API keys are stored hashed and shown once; keys support revocation and rotation.
- Every tenant-owned row includes `tenant_id`; repository access is tenant-scoped and
  PostgreSQL RLS provides defense-in-depth.
- Verification uses constant-time comparison and enforces expiry at verification time.
- Provider and outbound webhooks are authenticated, replay-protected and idempotent.
- Telegram ownership is proven through a single-use, short-lived linking token; usernames
  alone are never trusted.
- Personal data is minimized; retention is configurable.

## 8. Observability

- Structured JSON logs via Pino with redaction of authorization headers, API keys and OTPs.
- Every request carries a request ID echoed in responses.
- Delivery records capture request, queue-insert, processing, provider-request,
  provider-acceptance and delivery timestamps to localize delays.
- Prometheus metrics are exposed at `/v1/metrics`; OTel exporter/tracing is deferred.

## 9. Environment constraints

The development host is a lightweight phone environment. PostgreSQL, Redis and Docker are
not required locally. Unit tests run locally; integration tests run when services are
supplied; container validation runs in GitHub Actions. See ADR 0006 and 0008.
