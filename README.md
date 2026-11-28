# OTP Infrastructure

Independent, provider-agnostic, multi-channel OTP delivery and verification service.

Businesses integrate this service into their existing authentication systems through a
versioned REST API. The service owns OTP generation, secure verification, expiration,
delivery orchestration, retries, delivery tracking and abuse controls. It does not own the
customer's user database.

## Status

| Task    | Description                    | Status                        |
| ------- | ------------------------------ | ----------------------------- |
| TASK 00 | Architecture and specification | Complete                      |
| TASK 01 | Project foundation             | Complete                      |
| TASK 02 | Database and tenant foundation | Complete (PG runtime pending) |

See [Implementation.md](./Implementation.md) for the authoritative continuation log and
[docs/decisions](./docs/decisions) for architecture decision records.

## Scope (initial release)

- OTP generation and secure verification (SMS + Telegram).
- Multiple interchangeable SMS providers (Termii, Africa's Talking).
- Asynchronous delivery via Redis + BullMQ.
- Tenant isolation, API-key auth, rate limits, webhooks.
- Customer-owned database integration (Mode A) and optional managed storage (Mode B).
- Docker-based deployment (validated in CI, not on the development phone).

## Non-goals (initial release)

Identity management, social auth, password management, billing dashboards, mobile apps,
custom carrier gateways and analytics dashboards are explicitly out of scope.

## Documentation map

- Architecture: [docs/architecture/overview.md](./docs/architecture/overview.md)
- Data model: [docs/architecture/data-model.md](./docs/architecture/data-model.md)
- Decisions: [docs/decisions](./docs/decisions)
- API: `docs/api` (OpenAPI generated in TASK 10)
- Integration: `docs/integration`
- Deployment: `docs/deployment`
- Security: [docs/security/threat-model.md](./docs/security/threat-model.md)

## Development environment constraints

The primary development environment is a lightweight Android/proot Ubuntu host:

- Node.js 22 LTS, npm, git are available.
- PostgreSQL, Redis and Docker are **not** installed locally by default.
- Unit tests run locally. Integration tests require services supplied later.
- Container/Docker validation runs in **GitHub Actions**, not on the phone.

Do not make local Docker installation a prerequisite for development.
