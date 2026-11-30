# Railway deployment

Status: preparation only. This procedure has not been run against a live Railway project.
Railway does not consume the Compose file, and no Railway deployment or live infrastructure
validation is claimed.

## Configuration files

Do not add `railway.toml` or `railway.json`. Railway has deprecated Config as Code, new
services cannot opt into it, and one root file would apply the same start command and health
check to both the API and worker. Configure the two services in the Railway dashboard using
the settings below.

The repository must be deployed from a commit that contains:

- `migrations/0006_security_and_retention_hardening.sql`
- `deploy/postgres/runtime-role.sql`
- `deploy/railway/release.sh`
- the current API/worker health implementation

## Services

Create one Railway project with:

| Service    | Source                        | Public networking | Purpose                             |
| ---------- | ----------------------------- | ----------------- | ----------------------------------- |
| PostgreSQL | Railway PostgreSQL            | No                | Application database                |
| Redis      | Railway Redis                 | No                | BullMQ queue and rate limits        |
| API        | This repository, `Dockerfile` | Yes               | Fastify API and metrics             |
| Worker     | This repository, `Dockerfile` | No                | Delivery, outbox and retention jobs |

The API and worker use the same image. Do not run migrations or role provisioning from either
long-running service.

## API service settings

| Setting             | Value                    |
| ------------------- | ------------------------ |
| Builder             | Dockerfile               |
| Dockerfile path     | `Dockerfile`             |
| Root directory      | `/`                      |
| Start command       | `node dist/server.js`    |
| Healthcheck path    | `/v1/ready`              |
| Healthcheck timeout | `300` seconds            |
| Restart policy      | `ON_FAILURE`             |
| Replicas            | `1`                      |
| Public target port  | `3000` or Railway `PORT` |

Required API variables:

| Variable                        | Value / source                                                               |
| ------------------------------- | ---------------------------------------------------------------------------- |
| `NODE_ENV`                      | `production`                                                                 |
| `HOST`                          | `0.0.0.0`                                                                    |
| `PORT`                          | `3000`; Railway may inject its own value                                     |
| `DATABASE_URL`                  | `postgresql://otp_runtime:<runtime-password>@<PGHOST>:<PGPORT>/<PGDATABASE>` |
| `REDIS_URL`                     | Redis service `REDIS_URL`                                                    |
| `OTP_HASH_PEPPER`               | Secret, at least 16 characters                                               |
| `QUEUE_ENCRYPTION_KEY`          | Secret, 32 bytes base64/base64url or 64 hex                                  |
| `WEBHOOK_ENCRYPTION_KEY`        | Secret, same format; required for outbound webhooks                          |
| `WEBHOOK_ALLOW_INSECURE`        | `false`                                                                      |
| `METRICS_ENABLED`               | `false` unless metrics are restricted to an internal network                 |
| `TERMII_API_KEY`                | Secret, if Termii is enabled                                                 |
| `TERMII_SENDER_ID`              | Termii sender ID, if Termii is enabled                                       |
| `TERMII_WEBHOOK_SECRET`         | Secret, if Termii callbacks are enabled                                      |
| `AFRICASTALKING_API_KEY`        | Secret, if Africa's Talking is enabled                                       |
| `AFRICASTALKING_USERNAME`       | Africa's Talking username, if enabled                                        |
| `AFRICASTALKING_SENDER_ID`      | Optional Africa's Talking sender ID                                          |
| `AFRICASTALKING_WEBHOOK_SECRET` | Secret, if Africa's Talking callbacks are enabled                            |
| `TELEGRAM_BOT_TOKEN`            | Secret, if Telegram is enabled                                               |
| `TELEGRAM_BOT_USERNAME`         | Bot username without `@`, if Telegram is enabled                             |
| `TELEGRAM_WEBHOOK_SECRET`       | Secret, if Telegram callbacks are enabled                                    |

Use the PostgreSQL service's `PGHOST`, `PGPORT`, and `PGDATABASE` values to build the
runtime-role URL. URL-encode reserved characters in the password. Do not use the owner
`DATABASE_URL` for the API.

## Worker service settings

| Setting             | Value                 |
| ------------------- | --------------------- |
| Builder             | Dockerfile            |
| Dockerfile path     | `Dockerfile`          |
| Root directory      | `/`                   |
| Start command       | `node dist/worker.js` |
| Healthcheck path    | `/v1/ready`           |
| Healthcheck timeout | `300` seconds         |
| Restart policy      | `ON_FAILURE`          |
| Replicas            | `1`                   |
| Public networking   | Disabled              |

Required worker variables:

| Variable                          | Value / source                                                             |
| --------------------------------- | -------------------------------------------------------------------------- |
| `NODE_ENV`                        | `production`                                                               |
| `HOST`                            | `0.0.0.0`                                                                  |
| `PORT`                            | `3001`; Railway uses this for the healthcheck port                         |
| `WORKER_HEALTH_PORT`              | `3001`; must match `PORT`                                                  |
| `DATABASE_URL`                    | `postgresql://otp_worker:<worker-password>@<PGHOST>:<PGPORT>/<PGDATABASE>` |
| `REDIS_URL`                       | Same Redis service as the API                                              |
| `OTP_HASH_PEPPER`                 | Same secret as the API                                                     |
| `QUEUE_ENCRYPTION_KEY`            | Same secret as the API                                                     |
| `WEBHOOK_ENCRYPTION_KEY`          | Same secret as the API; required for outbound webhooks                     |
| `WEBHOOK_ALLOW_INSECURE`          | `false`                                                                    |
| `WORKER_CONCURRENCY`              | Optional, default `5`                                                      |
| `WEBHOOK_WORKER_INTERVAL_SECONDS` | Optional, default `10`                                                     |
| `RETENTION_INTERVAL_SECONDS`      | Optional, default `3600`                                                   |
| Provider variables                | Same provider credentials as the API                                       |

The worker exposes `/v1/health` and `/v1/ready` on `WORKER_HEALTH_PORT`. Readiness includes
the database, Redis, and the worker startup state. It does not expose the API routes.

## Release procedure

Run this before deploying a new API or worker image. Do not run it from the API or worker
start commands.

Prerequisites:

- Build output from the exact commit being released (`npm ci && npm run build`).
- `psql` available.
- Owner database access from the release runner.
- `deploy/postgres/runtime-role.sql` present.
- A current database backup.

Required release variables:

```bash
export OWNER_DATABASE_URL='postgresql://<owner>:<password>@<host>:<port>/<database>'
export PGDATABASE='<database>'
export POSTGRES_RUNTIME_USER='otp_runtime'
export POSTGRES_RUNTIME_PASSWORD='<runtime-password>'
export POSTGRES_WORKER_USER='otp_worker'
export POSTGRES_WORKER_PASSWORD='<worker-password>'
export CONFIRM_RELEASE='yes'
```

Run:

```bash
./deploy/railway/release.sh
```

The script applies migrations with the owner URL, then provisions the runtime and worker roles
with the owner connection. It refuses to run without `CONFIRM_RELEASE=yes`, `psql`, build
output, and the runtime-role SQL file. It does not bootstrap a tenant and does not print
secrets.

If the release runner cannot reach the private Railway network, run the same procedure from a
temporary Railway shell or job that has `psql` and the repository files. Do not add a
permanent migration service.

## First-tenant bootstrap

Run once as the owner after migrations and role provisioning:

```bash
DATABASE_URL="$OWNER_DATABASE_URL" \
  node dist/cli/bootstrap.js <tenant-slug> "<Display Name>"
```

Store the printed API key securely; it is shown once. Do not run bootstrap with the runtime
role.

## Deployment order

1. Build the release commit.
2. Back up PostgreSQL.
3. Run `deploy/railway/release.sh` with owner access.
4. Bootstrap the first tenant as the owner, if required.
5. Deploy the API service.
6. Wait for `GET /v1/ready` to return `200`.
7. Deploy the worker service.
8. Wait for the worker health check on `GET /v1/ready` to return `200`.

Railway has no automatic cross-service release ordering. The release step must complete before
either long-running service starts. Migrations are forward-only; do not edit an applied
migration because the runner rejects checksum changes.

## Verification

After deployment:

```bash
curl --fail https://<api-domain>/v1/health
curl --fail https://<api-domain>/v1/ready
```

Confirm:

- API `/v1/ready` is `200` and reports database and Redis `up`.
- Worker logs show `delivery worker started` and its health check is `200`.
- API uses `otp_runtime`; worker uses `otp_worker`.
- Neither role is the owner, has `BYPASSRLS`, or can execute the other role's maintenance
  helpers.
- `/v1/metrics` is not publicly exposed.

## Remaining manual steps

- Create the Railway project and PostgreSQL/Redis services.
- Create the API and worker services from this repository and apply the settings above.
- Add the secrets as Railway variables; never commit them.
- Provide owner network access for the release procedure.
- Run the release procedure and bootstrap.
- Verify the health endpoints and database roles.
- Run the deferred integration tests before production sign-off.
