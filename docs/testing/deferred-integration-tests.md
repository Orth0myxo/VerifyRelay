# Deferred integration tests

Integration tests are implemented under `tests/integration/` and require PostgreSQL 16+,
Redis 7+, or Docker when run locally. They skip when the required environment variables are
absent. GitHub Actions supplies those services and the suite passes there; live provider,
Telegram and public callback tests remain deferred until credentials and approved endpoints
exist.

## Automated coverage

The CI workflow (`.github/workflows/ci.yml`) runs three sequential jobs:

1. `verify`: format, lint, typecheck, unit tests, build and production dependency audit.
2. `integration`: PostgreSQL 16 and Redis 7 service containers, generated throwaway secrets,
   `npm run db:migrate`, then `npm run test:integration`.
3. `container`: Compose configuration assertions, image build, stack startup, API
   readiness/health/metrics, worker readiness, runtime-role restrictions, non-root check,
   credential-redacted bootstrap smoke check, and teardown.

CI never uses real provider credentials, sends no real SMS/Telegram messages and does not
deploy the service. The container job binds the API to `127.0.0.1:3000`.

The prior workflow run `46289713000` on `main` passed all three jobs: 231/231 unit tests,
24/24 integration tests, and the Docker/Compose container validation. The current workflow
also checks worker readiness and runtime-role restrictions.

## Commands once services exist

```bash
export OWNER_DATABASE_URL=postgres://otp:otp@localhost:5432/otp
export DATABASE_URL=postgres://otp_runtime:runtime-password@localhost:5432/otp
export REDIS_URL=redis://localhost:6379
export OTP_HASH_PEPPER='replace-with-at-least-16-characters'
export QUEUE_ENCRYPTION_KEY='<base64url 32 bytes>'
export WEBHOOK_ENCRYPTION_KEY='<base64url 32 bytes>'
DATABASE_URL="$OWNER_DATABASE_URL" npm run db:migrate
# Provision otp_runtime and otp_worker as the owner before starting either process.
psql "$OWNER_DATABASE_URL" -v runtime_user=otp_runtime -v runtime_password="$RUNTIME_PASSWORD" \
  -v worker_user=otp_worker -v worker_password="$WORKER_PASSWORD" -v db=otp \
  -f deploy/postgres/runtime-role.sql
npm run test:unit
DATABASE_URL="$OWNER_DATABASE_URL" npm run test:integration
docker compose up -d --build
```

The integration tests call `runMigrations()` themselves, but running `npm run db:migrate`
first matches the CI path and makes failures easier to diagnose. Set `RUNTIME_PASSWORD`,
`WORKER_PASSWORD` and the Compose `POSTGRES_*` variables before starting the stack.

## Matrix

| Area                      | Coverage                                                                                                                                               | Why deferred locally  | Requirements                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- | ---------------------------------------------------------------------------------------------- |
| Migrations and RLS        | `tests/integration/database/migrations.test.ts`, `rls.test.ts`: checksums, failed-migration rollback, cross-tenant reads, write denial, API-key lookup | No PostgreSQL         | PostgreSQL 16+, owner role for migrations, non-owner runtime role                              |
| Runtime-role restrictions | CI `container` job: API role cannot execute maintenance helpers, worker role can, and neither owns database objects                                    | No PostgreSQL         | PostgreSQL 16+, `deploy/postgres/runtime-role.sql` applied as the owner                        |
| Postgres stores           | `tests/integration/database/stores.test.ts`: tenant, API key, challenge, delivery, Telegram, webhook and maintenance adapters                          | No PostgreSQL         | Migrations applied; owner connection for setup                                                 |
| Retention functions       | `tests/integration/database/retention.test.ts`: terminal-row deletes, pending retention, stale webhook lease requeue, due-tenant lookup                | No PostgreSQL         | PostgreSQL 16+, migration `0005`, fixture rows                                                 |
| Redis rate limiter        | `tests/integration/redis/rate-limiter.test.ts`: limits, concurrent atomicity, shared counters, window reset                                            | No Redis              | Redis 7+, `REDIS_URL`                                                                          |
| BullMQ queue/worker       | `tests/integration/redis/bullmq.test.ts`: enqueue, process, delayed retry, job-id deduplication, dead-letter                                           | No Redis              | Redis 7+, `REDIS_URL`, PostgreSQL for delivery records                                         |
| API + database + Redis    | `tests/integration/api/otp-flow.test.ts`: request, worker acceptance, verify, destination rate limit, cross-tenant isolation                           | No PostgreSQL/Redis   | `DATABASE_URL`, `REDIS_URL`, encryption keys, fake provider                                    |
| Container build           | CI `container` job: multi-stage image builds and runs as non-root                                                                                      | No Docker             | Docker Engine 24+, Compose v2                                                                  |
| Compose stack             | CI `container` job: PostgreSQL/Redis health, migration gate, runtime-role provisioning, API and worker readiness, health/metrics/bootstrap smoke       | No Docker             | Same as above; throwaway secrets                                                               |
| Termii send               | Success, 429/5xx retry, 4xx permanent, timeout `unknown`                                                                                               | No account            | `TERMII_API_KEY`, `TERMII_SENDER_ID`, sandbox/live approval                                    |
| Termii callback           | Signature accept/reject, stale event, duplicate event                                                                                                  | No account/public URL | `TERMII_WEBHOOK_SECRET`, public HTTPS callback URL                                             |
| Africa's Talking send     | Success, retry/permanent classification, timeout                                                                                                       | No account            | `AFRICASTALKING_API_KEY`, `AFRICASTALKING_USERNAME`, sandbox                                   |
| Africa's Talking callback | Signature accept/reject, stale/duplicate event                                                                                                         | No account/public URL | `AFRICASTALKING_WEBHOOK_SECRET`, public HTTPS callback URL                                     |
| Telegram linking          | `/start` deep link, single-use token, chat conflict, revoke                                                                                            | No bot                | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET`, public HTTPS webhook |
| Telegram delivery         | OTP send to linked chat, blocked bot, 429 `retry_after`                                                                                                | No bot                | Same bot plus a real private chat                                                              |
| Outbound webhook          | Endpoint create, signature, 2xx, 408/429/5xx retry, 4xx permanent, SSRF blocks                                                                         | No receiver           | Public HTTPS receiver, `WEBHOOK_ENCRYPTION_KEY`, optional allowlist                            |
| Webhook outbox            | Due claim, stale `delivering` requeue, fan-out idempotency                                                                                             | No PostgreSQL/worker  | PostgreSQL 16+, Redis 7+, worker                                                               |
| Full end-to-end           | Request OTP, receive SMS/Telegram, verify, receive outbound webhook                                                                                    | No providers/Docker   | All above plus a real destination and callback receiver                                        |

## Known gaps

- The Compose stack runs the API and worker as non-owner runtime roles. Migrations and
  bootstrap run as the owner; RLS integration tests use separate roles via `SET ROLE`.
- Cross-tenant OTP verification returns HTTP `200` with `data.status: "not_found"` because the
  route returns business outcomes in the success envelope. It does not return `404`.
- The provider replay guard is in-memory per process. Multi-instance deployments need a shared
  store for cross-instance replay protection.
- Local execution of PostgreSQL, Redis and Docker remains unavailable; CI supplies those
  services and has passed. Re-run the workflow after future integration changes.
- Sandbox or simulated delivery is never proof of real-world delivery.
