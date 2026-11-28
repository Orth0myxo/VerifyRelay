# ADR 0004: Storage Abstraction and Database Independence

- Status: Accepted
- Date: 2026-11-28
- Task: TASK 00

## Context

Customers must not migrate their user databases. The service must work with its own managed
PostgreSQL and support customer-controlled integration without coupling OTP logic to SQL.

## Decision

Define storage interfaces consumed by business modules:

- `ChallengeStore`: create/find/update/invalidate challenge.
- `DeliveryStore`: record delivery, get delivery status, update state.
- `TenantStore`: tenant config, API keys, provider config, usage.
- `TelegramLinkStore`: save/resolve chat links and linking tokens.

The initial adapter is PostgreSQL (Drizzle ORM). Business modules import interfaces only;
concrete adapters are wired at composition roots. Additional adapters can be added without
changing the OTP engine.

**Integration modes:**

- **Mode A (default):** customer keeps users; this service stores only challenges and
  delivery data required to issue/verify OTPs, integrated via REST + signed webhooks. Direct
  access to customer DB credentials is never required.
- **Mode B:** the service's own PostgreSQL stores tenant, challenge, delivery, Telegram and
  usage data with strict logical isolation.

Note: even in Mode A the service needs a store for challenges it issues; "customer-owned
database" refers to customer user data, not to eliminating challenge persistence.

## Consequences

Positive:

- Provider/database independence is structural, not aspirational.
- Tests can use in-memory or simulated stores without PostgreSQL.

Negative:

- Interfaces must stay minimal to avoid leaking SQL-shaped assumptions.
- Transactional guarantees vary by adapter; the interface documents required atomicity
  (especially challenge invalidation on verification).

## Alternatives considered

- Direct Drizzle calls in business modules: rejected — couples logic to PostgreSQL.
- ORM-agnostic query builder: rejected — unnecessary abstraction; interfaces suffice.
