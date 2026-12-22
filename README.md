# VerifyRelay

VerifyRelay is a REST API for applications that send and verify one-time passwords by SMS or Telegram.

Your application keeps its user accounts and sessions. VerifyRelay generates each code, tracks delivery attempts, limits retries and checks the submitted code before it expires.

**Status:** Working. The API can run locally without a messaging account. Live delivery requires provider configuration.

## Features

- Request, resend and verify codes, and look up challenge status.
- Route SMS through Termii or Africa's Talking and link Telegram accounts.
- Track provider events and notify client applications through webhooks.
- Separate tenants, limit attempts and queue delivery jobs.

## What is in this repository

```text
src/server.ts       Fastify API entry point
src/worker.ts       Background delivery worker
src/modules/        OTP, providers, Telegram, webhooks and monitoring
migrations/         PostgreSQL schema changes
tests/              Unit and integration suites
docs/               API contract, architecture and deployment guides
```

## Quick start

**Requirements:** Git, Node.js 22 or later, npm, OpenSSL and a POSIX shell.

```bash
git clone https://github.com/Orth0myxo/VerifyRelay.git
cd VerifyRelay
npm ci
npm run build
export HOST=127.0.0.1
export OTP_HASH_PEPPER="$(openssl rand -hex 32)"
export QUEUE_ENCRYPTION_KEY="$(openssl rand -hex 32)"
npm start
```

The API listens on port 3000. This example generates temporary settings for a local health check. Keep production values stable and outside source control.

## Configuration

| Variable | Required | Purpose |
|---|---|---|
| `OTP_HASH_PEPPER` | Yes | Protects stored OTP hashes. Minimum 16 characters. |
| `QUEUE_ENCRYPTION_KEY` | Yes | Encrypts queued payloads. Use 32 random bytes encoded as hex or Base64. |
| `DATABASE_URL` | For persistent storage | Connects to PostgreSQL. |
| `REDIS_URL` | For Redis queues | Connects the API and worker to Redis. |
| `WEBHOOK_ENCRYPTION_KEY` | For outbound webhook secrets | Protects webhook signing material. |

See [.env.example](.env.example) for provider settings and the [Docker guide](docs/deployment/docker.md) for the full stack.

## Usage

In a second terminal, check the API process.

```bash
curl -fsS http://127.0.0.1:3000/v1/health
```

Look for `data.status` equal to `ok`. Use the [integration guide](docs/integration/quickstart.md) and [OpenAPI contract](docs/api/openapi.yaml) to issue an authenticated challenge and verify a response.

## How it works

The API checks the tenant and request, creates a challenge and queues delivery. The worker contacts the provider. Provider events update delivery records. The verification endpoint checks the submitted code against the stored challenge.

See [delivery orchestration](docs/architecture/delivery-orchestration.md), [SMS providers](docs/architecture/providers.md), [Telegram linking](docs/architecture/telegram.md) and [outbound webhooks](docs/architecture/webhooks.md) for channel details.

## Testing and reproducing results

```bash
npm test
```

The unit suite reports results in the terminal. The [integration test guide](docs/testing/deferred-integration-tests.md) covers PostgreSQL, Redis and container checks. See the [implementation log](Implementation.md) for prior validation.

## Limitations

- In-memory state disappears when the process stops. A healthy API alone does not confirm SMS or Telegram delivery.
- Live provider delivery and public callbacks were not exercised in this local check.
- Review the [threat model](docs/security/threat-model.md), [retention policy](docs/security/retention.md) and [monitoring guide](docs/operations/monitoring.md) before deployment.

## Author

[Orth0myxo](https://github.com/Orth0myxo)
