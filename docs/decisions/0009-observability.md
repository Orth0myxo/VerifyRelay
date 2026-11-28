# ADR 0009: Observability

- Status: Accepted
- Date: 2026-11-28
- Task: TASK 00

## Context

The reference problem is latency: OTPs arriving after expiry. Operators must be able to
localize delay to the application, the queue or the provider, and must never leak secrets
or OTPs into logs.

## Decision

- Structured JSON logs with **Pino**, including request ID, tenant ID (non-secret), route,
  status and duration.
- Redaction of `authorization`, API keys, OTP codes, provider tokens and webhook secrets.
- Delivery records capture timestamps at each stage: request, queue insert, processing,
  provider request, provider acceptance, delivery (when reported).
- Health endpoints: `/v1/health` (liveness) and `/v1/ready` (readiness).
- OpenTelemetry metrics and traces added in TASK 08 (delivery latency, queue depth,
  provider error rates, verification outcomes).
- Failed deliveries are persisted with normalized failure reasons.

## Consequences

Positive:

- Latency can be attributed to a specific stage.
- No sensitive data in logs by default.
- Metrics integrate with standard observability backends.

Negative:

- Redaction paths must be maintained as new sensitive fields appear.
- OTel adds dependencies; deferred to keep TASK 01 lightweight.

## Alternatives considered

- Unstructured console logging: rejected — not operable.
- Logging full provider payloads: rejected — leaks personal data and credentials.
