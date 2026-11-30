# Docker deployment

Status: authored in TASK 09. Docker is not installed on the primary development host, so
the image and Compose stack are validated in GitHub Actions, not locally.

For Railway service settings, release ordering and manual steps, see
[railway.md](./railway.md).

## Image

One multi-stage image serves both entrypoints:

- API: `node dist/server.js` (default command)
- Worker: `node dist/worker.js`
- Migrations: `node dist/infrastructure/database/migrate-cli.js`
- Bootstrap: `node dist/cli/bootstrap.js <slug> [name]`

The runtime image runs as the non-root `node` user and contains only production
dependencies, `dist/` and `migrations/`.

## Quick start

```bash
cp .env.example .env
# Fill DATABASE_URL only if running outside Compose; Compose injects it.
# Generate and set:
#   OTP_HASH_PEPPER=<at least 16 chars>
#   QUEUE_ENCRYPTION_KEY=<base64url 32 bytes>
#   WEBHOOK_ENCRYPTION_KEY=<base64url 32 bytes>
#   POSTGRES_PASSWORD=<strong owner password>
#   POSTGRES_RUNTIME_PASSWORD=<strong API runtime password>
#   POSTGRES_WORKER_PASSWORD=<strong worker password>

docker compose up -d --build
docker compose run --rm --no-deps migrate node dist/cli/bootstrap.js acme "Acme"
curl http://127.0.0.1:3000/v1/health
curl http://127.0.0.1:3000/v1/ready
```

`bootstrap` prints the tenant id and the plaintext API key once. Store the key securely; it
is not recoverable. Use it as `Authorization: Bearer <key>`. Run bootstrap as the database
owner (the `migrate` service), not through the API container; the API uses the non-owner
runtime role and RLS would block tenant creation.

Generate keys with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

## Services

| Service        | Purpose                                                                |
| -------------- | ---------------------------------------------------------------------- |
| `postgres`     | PostgreSQL 16 with a named volume                                      |
| `redis`        | Redis 7 with AOF persistence                                           |
| `migrate`      | One-shot owner migration runner; gates runtime-role                    |
| `runtime-role` | One-shot non-owner API/worker roles and grants; gates api/worker       |
| `api`          | Fastify HTTP API and metrics; non-owner API runtime DB role            |
| `worker`       | BullMQ delivery consumer, webhook outbox and retention; worker DB role |

The worker exposes `/v1/health` and `/v1/ready` on `WORKER_HEALTH_PORT` (default `3001`) for
deployment health checks. The worker health listener is internal; do not publish it.

`api` and `worker` share the same image but use separate non-owner roles. The API connects
with `POSTGRES_RUNTIME_USER`; the worker connects with `POSTGRES_WORKER_USER`. Only the
worker role may execute the cross-tenant maintenance helpers. Neither role is the owner.
The provider replay guard is in-process, so multi-instance deployments need a shared replay
store before relying on callback replay protection.

## Environment

Required by the API and worker:

- `DATABASE_URL` (API runtime role or worker role, depending on entrypoint), `REDIS_URL`
- `OTP_HASH_PEPPER`
- `QUEUE_ENCRYPTION_KEY`
- `WEBHOOK_ENCRYPTION_KEY`

The worker health listener uses `WORKER_HEALTH_PORT` (default `3001`). Keep it separate from
the API `PORT`.

The Compose owner (`POSTGRES_USER`) runs migrations, runtime-role provisioning and
bootstrap. `POSTGRES_RUNTIME_USER` / `POSTGRES_RUNTIME_PASSWORD` define the API role and
`POSTGRES_WORKER_USER` / `POSTGRES_WORKER_PASSWORD` define the worker role. Do not grant
either role `BYPASSRLS` or membership in the owner. Use URL-safe passwords or percent-encode
reserved characters, because Compose interpolates both passwords into `DATABASE_URL`.

Provider variables are optional. Without them the API starts but OTP requests fail with a
clear "provider is not configured" error. `METRICS_ENABLED=false` removes `/v1/metrics`.

## Operational notes

- Run migrations before starting a new image. Compose does this with the `migrate` service.
- Apply every migration before running `deploy/postgres/runtime-role.sql` (or the Compose
  `runtime-role` service). Migration 0006 revokes `PUBLIC` execute on the RLS helper
  functions; provisioning grants execute back only to the runtime and worker roles. After
  provisioning, verify the API role can execute `app_current_tenant_id()` but not
  `app_delete_terminal_challenges(...)`, and that the worker role can execute the
  maintenance helper.
- The API liveness check is `/v1/health`; readiness is `/v1/ready` and includes the database
  and Redis when configured. In production, missing `DATABASE_URL` or `REDIS_URL` makes
  readiness fail.
- The worker liveness and readiness checks are `/v1/health` and `/v1/ready` on
  `WORKER_HEALTH_PORT`; readiness includes the database, Redis and worker startup state.
- Expose `/v1/metrics` only on an internal network.
- Terminate TLS at a reverse proxy and forward `X-Forwarded-*` if you add one. The API does
  not terminate TLS.
- Back up the PostgreSQL volume and the encryption keys. Losing `QUEUE_ENCRYPTION_KEY`
  strands queued jobs; losing `WEBHOOK_ENCRYPTION_KEY` disables stored webhook endpoints.
- Retention runs in the worker every `RETENTION_INTERVAL_SECONDS` (default 3600) using the
  defaults in `docs/security/retention.md`.
- The outbound webhook outbox is polled every `WEBHOOK_WORKER_INTERVAL_SECONDS` (default 10).

## What CI validates

`.github/workflows/ci.yml` runs format, lint, typecheck, unit tests, build, audit, then
builds the image and boots the full Compose stack with throwaway PostgreSQL/Redis. It waits
for API `/v1/ready`, checks API `/v1/health` and `/v1/metrics`, waits for worker `/v1/ready`,
verifies the API uses the runtime role, checks the API runtime role cannot read `_migrations`
or execute a maintenance helper, checks the worker role can execute a maintenance helper, and
bootstraps a tenant as the owner.

Not validated locally because Docker is unavailable:

- image build and layer cache
- Compose startup, migrations, runtime-role provisioning and health checks
- live PostgreSQL/Redis adapter behavior
- worker consumption against Redis

## Later validation requirements

- A host or CI runner with Docker Engine 24+ and Compose v2.
- PostgreSQL 16 reachable by the runtime role, with migrations and role provisioning
  applied as the owner.
- Redis 7 reachable by API and worker.
- Real provider credentials only for live delivery tests; not required for container smoke.
