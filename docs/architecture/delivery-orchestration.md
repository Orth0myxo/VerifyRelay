# Delivery Orchestration

Delivery is asynchronous and provider-agnostic. The OTP engine returns a challenge and a
plaintext code; orchestration encrypts the code into a job, records the delivery, and a
worker sends it through a provider adapter.

## Components

| Component                    | Location                                                    | Responsibility                                  |
| ---------------------------- | ----------------------------------------------------------- | ----------------------------------------------- |
| `DeliveryService`            | `src/modules/delivery/delivery.service.ts`                  | Enqueue, process, retry, suppress stale codes   |
| `DeliveryStore`              | `src/infrastructure/database/interfaces/delivery-store.ts`  | Delivery record and state transitions           |
| `DeliveryQueue`              | `src/modules/delivery/queue.ts`                             | Queue contract (enqueue, dead-letter)           |
| `InMemoryDeliveryQueue`      | `src/infrastructure/queue/in-memory/`                       | Deterministic unit-test queue                   |
| `BullMQDeliveryQueue`        | `src/infrastructure/queue/bullmq/bullmq-delivery.queue.ts`  | Redis/BullMQ adapter (typechecked only for now) |
| `createBullMQDeliveryWorker` | `src/infrastructure/queue/bullmq/bullmq-delivery.worker.ts` | BullMQ consumer wrapper                         |
| `Provider`                   | `src/modules/providers/types.ts`                            | Provider contract from ADR 0005                 |
| `AesGcmPayloadCipher`        | `src/infrastructure/crypto/aes-gcm-payload-cipher.ts`       | Encrypts job payloads before they enter Redis   |

Adapters: `InMemoryDeliveryStore` for tests; `PostgresDeliveryStore` for runtime (not yet
executed against a live database).

## Flow

1. OTP request/resend creates a challenge with `codeVersion`.
2. `enqueueOtpDelivery` derives an idempotency key from `challengeId + codeVersion`, creates a
   `queued` delivery record, and enqueues an encrypted job.
3. The worker decrypts the job, checks the tenant, challenge status, expiry and code version.
4. The worker calls the provider with the idempotency key and records the outcome.
5. Transient errors schedule a retry with exponential backoff; permanent and ambiguous
   failures stop and are dead-lettered.
6. Durable state transitions publish signed `otp.delivery.<state>` events to the outbound
   webhook outbox when `OutboundWebhookService` is configured.

## State machine

```
queued -> processing -> accepted -> sent -> delivered
                    \-> failed
                    \-> unknown
                    \-> expired
processing -> queued        (retry)
unknown -> delivered/failed (reconciliation)
```

- `accepted` means the provider accepted the request, not that the message was delivered.
- Only `delivered` (with a receipt where supported) counts as delivered.
- `expired` is used for superseded codes, expired codes and challenges that are no longer
  pending.
- `unknown` is for ambiguous timeouts and provider exceptions. It is dead-lettered and never
  retried automatically.

## Retry policy

- `maxAttempts` defaults to 3.
- Delay is `base * 2^(attempt - 1)`, capped by `retryMaxSeconds`; defaults are 30s base and
  900s cap. A provider `retryAfterSeconds` overrides the computed delay.
- Retries reuse the delivery record and its idempotency key; only `attempt` changes.
- Exhausted retries become `failed` with `retry_exhausted`.

## Idempotency and superseded codes

- `idempotencyKey = otp:<challengeId>:v<codeVersion>`.
- A duplicate enqueue for the same version returns the existing record.
- Resend increments `codeVersion`, so it gets a new delivery record and key.
- A worker processing an older version marks the delivery `expired` /
  `code_superseded` and does not call the provider.

## Queue payload encryption

The job envelope contains only `deliveryId`, `attempt` and the AES-256-GCM ciphertext.
Plaintext code and destination exist only inside the authenticated ciphertext and in worker
memory. The key comes from `QUEUE_ENCRYPTION_KEY` (32 bytes as base64/base64url or 64 hex
characters) and must be shared by API and worker. Rotating it strands queued jobs.

## Outbound events

`DeliveryService` and `ProviderWebhookService` emit events for `queued`, `accepted`,
`sent`, `delivered`, `failed`, `expired` and `unknown`. The event key is
`delivery:<deliveryId>:<state>`, so the outbox deduplicates repeated notifications. Payloads
contain ids, channel, provider, state, attempt, optional failure code and timestamp; they do
not contain the destination, OTP code, hashes or provider failure reason. Publication errors
are isolated from delivery processing.

## Security notes

- Delivery records never store the code or destination.
- Worker logs must not include decrypted payloads.
- Cross-tenant jobs fail with `delivery_not_found`; the store and RLS both scope by tenant.
- Provider acceptance is not delivery.

## Runtime wiring

`src/composition/container.ts` builds the stores, queue, provider registry and services.
`src/server.ts` exposes the API; `src/worker.ts` runs the BullMQ delivery consumer, the
outbound webhook outbox poll and the retention job. Provider callbacks are exposed at
`POST /v1/webhooks/providers/:provider?tenantId=...`. Delivery enqueueing happens inside the
OTP request/resend routes; there is no standalone enqueue endpoint.

## Deferred

- Redis/BullMQ adapters are typechecked only; no live Redis is available on the development
  host.
- `PostgresDeliveryStore` and migration `0003` have not run against PostgreSQL.
- TASK 05 adds Termii and Africa's Talking; TASK 06 adds Telegram. No live provider is
  configured on this host.
