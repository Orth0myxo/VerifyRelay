# ADR 0005: Provider Abstraction, Idempotency and No Auto-Failover

- Status: Accepted
- Date: 2026-11-28
- Task: TASK 00

## Context

The reference incident included delayed SMS and a Telegram delivery error. Retrying or
failing over blindly can duplicate messages and double-charge customers. Provider APIs
differ in payloads, error semantics and delivery receipts.

## Decision

Every provider adapter implements one internal contract:

- `sendMessage(request): Promise<SendResult>`
- `getMessageStatus(providerMessageId): Promise<DeliveryStatus>`
- `validateWebhook(request): Promise<ValidatedEvent | null>`
- `normalizeResponse(raw): NormalizedResult`

Rules:

- The OTP engine never imports a provider adapter; delivery orchestration calls the
  interface.
- Every send carries an idempotency key derived from `challengeId` + attempt number.
- Provider message IDs are persisted for status reconciliation.
- **No automatic failover on timeout or ambiguous failure.** A timeout may mean the
  provider already accepted the message. Failover only on a definitive permanent rejection
  and only under an explicit, documented policy.
- Transient errors retry with exponential backoff up to a maximum, then dead-letter.
- Permanent errors do not retry.
- Provider selection supports primary/secondary/explicit priority and health status.

## Consequences

Positive:

- Prevents duplicate OTP SMS and double billing.
- Adding Twilio or another provider does not touch the OTP engine.
- Clear separation between acceptance and delivery.

Negative:

- Some failures require operator reconciliation instead of automatic recovery.
- Adapters must carefully classify transient vs permanent errors.

## Alternatives considered

- Automatic provider failover: rejected — duplicate delivery and billing risk.
- Provider-specific logic in orchestration: rejected — violates provider independence.
