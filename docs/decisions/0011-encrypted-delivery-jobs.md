# ADR 0011: Encrypted Delivery Jobs and Code Versioning

- Status: Accepted
- Date: 2026-11-28
- Task: TASK 04

## Context

OTP codes must never be persisted in plaintext, but asynchronous delivery requires the
plaintext code to reach a worker. Redis is durable enough to count as persistence, so a
plain queue payload would violate the security invariant. Separately, resend reuses the same
challenge id while replacing the code; a queued job for the previous code could otherwise be
delivered after the new code was issued.

## Decision

- Encrypt the **entire** delivery job payload with AES-256-GCM before it enters Redis. The
  32-byte key (`QUEUE_ENCRYPTION_KEY`) lives outside Redis and outside the database.
- The queue envelope keeps only `deliveryId`, `attempt` and the ciphertext. The authenticated
  payload repeats both values; the worker rejects mismatches.
- Add `code_version` to challenges and delivery records. A new challenge starts at version 1
  and every resend increments it. Jobs carry the version they were created for.
- A worker that sees a newer challenge version marks the delivery `expired` with
  `failure_code = code_superseded` instead of sending the stale code.
- Provider outcomes are classified as `accepted`, `transient_error`, `permanent_error` or
  `unknown`. Only transient errors retry (exponential backoff, bounded attempts). Ambiguous
  timeouts become `unknown` and go to the dead-letter queue; they are never auto-retried or
  failed over, because the provider may already have accepted the message.

## Consequences

Positive:

- Redis never holds plaintext codes or destinations.
- Superseded resend codes cannot be delivered.
- Ambiguous failures do not cause duplicate sends.

Negative:

- The worker needs the queue encryption key; losing or rotating it strands queued jobs.
- `unknown` deliveries need operator reconciliation.
- A stale job is terminal (`expired`) even though the provider was never called.

## Alternatives considered

- Plaintext queue payloads: rejected — violates the no-plaintext persistence invariant.
- Encrypt only the code: rejected — destination is also personal data.
- Cancel queued jobs on resend: rejected — queue-level cancellation races with workers;
  version checks are simpler and authoritative.
