# Docker deployment

Status: authored in TASK 09. Docker is not installed on the primary development host, so
the image and Compose stack are validated in GitHub Actions, not locally.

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
#   POSTGRES_PASSWORD=<strong password>

docker compose up -d --build
docker compose exec api node dist/cli/bootstrap.js acme "Acme"
curl http://127.0.0.1:3000/v1/health
curl http://127.0.0.1:3000/v1/ready
```

`bootstrap` prints the tenant id and the plaintext API key once. Store the key securely; it
is not recoverable. Use it as `Authorization: Bearer <key>`.

Generate keys with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

## Services

| Service    | Purpose                                                |
| ---------- | ------------------------------------------------------ |
| `postgres` | PostgreSQL 16 with a named volume                      |
| `redis`    | Redis 7 with AOF persistence                           |
| `migrate`  | One-shot migration runner; gates api/worker            |
| `api`      | Fastify HTTP API and metrics                           |
| `worker`   | BullMQ delivery consumer, webhook outbox and retention |

`api` and `worker` share the same image and environment. Scale either horizontally; the
queue and database are the shared state. The provider replay guard is in-process, so
multi-instance deployments need a shared replay store before relying on callback replay
protection.

## Environment

Required by the API and worker:

- `DATABASE_URL`, `REDIS_URL`
- `OTP_HASH_PEPPER`
- `QUEUE_ENCRYPTION_KEY`
- `WEBHOOK_ENCRYPTION_KEY`

Provider variables are optional. Without them the API starts but OTP requests fail with a
clear "provider is not configured" error. `METRICS_ENABLED=false` removes `/v1/metrics`.

## Operational notes

- Run migrations before starting a new image. Compose does this with the `migrate` service.
- The API health check is `/v1/health`; readiness is `/v1/ready` and includes the database.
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
for `/v1/ready`, checks `/v1/health` and `/v1/metrics`, and bootstraps a tenant.

Not validated locally because Docker is unavailable:

- image build and layer cache
- Compose startup, migrations and health checks
- live PostgreSQL/Redis adapter behavior
- worker consumption against Redis

## Later validation requirements

- A host or CI runner with Docker Engine 24+ and Compose v2.
- PostgreSQL 16 reachable by the runtime role, with migrations applied as the owner.
- Redis 7 reachable by API and worker.
- Real provider credentials only for live delivery tests; not required for container smoke.
