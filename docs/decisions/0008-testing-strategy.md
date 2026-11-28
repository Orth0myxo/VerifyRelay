# ADR 0008: Testing Strategy and Deferred Integration Services

- Status: Accepted
- Date: 2026-11-28
- Task: TASK 00

## Context

The development host is a lightweight phone environment without PostgreSQL, Redis or
Docker. The product requires strong security and failure testing, but local resource use
must stay low.

## Decision

- **Unit tests (local, mandatory):** OTP generation/hashing/verification, expiry, resend,
  rate limiting, tenant isolation logic, provider normalization, retry classification.
- **Integration tests (deferred):** API+DB, API+Redis, queue+workers, provider adapters,
  Telegram, webhooks, customer storage adapter. Run when services are supplied (local
  install or remote URLs) — never block unit development.
- **Failure simulations:** delayed SMS, timeout, rejection, duplicate webhook, Redis/PG
  outage, expired/incorrect OTP, excessive resend, blocked bot, duplicate jobs. Implemented
  via a development-only simulator adapter with configurable delay/failure.
- **Provider tests:** Africa's Talking sandbox where suitable; Termii live tests only with
  explicit budget approval (₦5,000 cap). Mocked HTTP for adapter unit tests.
- **Container tests:** GitHub Actions from TASK 10.
- Storage interfaces enable in-memory/fake adapters for unit tests without PostgreSQL.

## Consequences

Positive:

- Fast, low-resource local feedback.
- No premature service installation.
- Clear separation between simulated and real delivery.

Negative:

- Some defects surface only in integration/CI.
- Must not mistake sandbox/simulator success for real delivery (see Definition of Done).

## Alternatives considered

- Testcontainers: rejected — requires Docker on the phone.
- Requiring local PG/Redis from day one: rejected — violates lightweight constraint.
