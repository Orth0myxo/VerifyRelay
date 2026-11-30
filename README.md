# OTP Infrastructure

Independent, provider-agnostic, multi-channel OTP delivery and verification service.

Businesses integrate this service into their existing authentication systems through a
versioned REST API. The service owns OTP generation, secure verification, expiration,
delivery orchestration, retries, delivery tracking and abuse controls. It does not own the
customer's user database.

## Status

| Task    | Description                        | Status                                |
| ------- | ---------------------------------- | ------------------------------------- |
| TASK 00 | Architecture and specification     | Complete                              |
| TASK 01 | Project foundation                 | Complete                              |
| TASK 02 | Database and tenant foundation     | Complete (PG integration green)       |
| TASK 03 | Core OTP engine                    | Complete (PG integration green)       |
| TASK 04 | Queue and delivery orchestration   | Complete (Redis/PG integration green) |
| TASK 05 | SMS provider integrations          | Complete (no live SMS)                |
| TASK 06 | Telegram integration               | Complete (no live bot)                |
| TASK 07 | External integration and webhooks  | Complete (no live endpoint)           |
| TASK 08 | Security and monitoring            | Complete                              |
| TASK 09 | Docker and deployment              | Complete (CI green)                   |
| TASK 10 | Integration documentation          | Complete                              |
| TASK 11 | Final testing and audit            | Complete (live integration deferred)  |
| TASK 12 | CI integration and container tests | Complete (CI run green)               |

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
- OTP engine: [docs/architecture/otp-engine.md](./docs/architecture/otp-engine.md)
- Delivery orchestration: [docs/architecture/delivery-orchestration.md](./docs/architecture/delivery-orchestration.md)
- SMS providers: [docs/architecture/providers.md](./docs/architecture/providers.md)
- Telegram: [docs/architecture/telegram.md](./docs/architecture/telegram.md)
- Outbound webhooks: [docs/architecture/webhooks.md](./docs/architecture/webhooks.md)
- Monitoring: [docs/operations/monitoring.md](./docs/operations/monitoring.md)
- Deployment: [docs/deployment/docker.md](./docs/deployment/docker.md)
- Railway deployment: [docs/deployment/railway.md](./docs/deployment/railway.md)
- Integration quickstart: [docs/integration/quickstart.md](./docs/integration/quickstart.md)
- OpenAPI: [docs/api/openapi.yaml](./docs/api/openapi.yaml)
- Deferred integration tests: [docs/testing/deferred-integration-tests.md](./docs/testing/deferred-integration-tests.md)
- Retention and secret rotation: [docs/security/retention.md](./docs/security/retention.md)
- Data model: [docs/architecture/data-model.md](./docs/architecture/data-model.md)
- Decisions: [docs/decisions](./docs/decisions)
- Security: [docs/security/threat-model.md](./docs/security/threat-model.md)

## Development environment constraints

The primary development environment is a lightweight Android/proot Ubuntu host:

- Node.js 22 LTS, npm, git are available.
- PostgreSQL, Redis and Docker are **not** installed locally by default.
- Unit tests run locally. Integration tests run in GitHub Actions with PostgreSQL/Redis and
  skip locally unless those services are supplied.
- Container/Docker validation runs in **GitHub Actions**, not on the phone.

Do not make local Docker installation a prerequisite for development.
