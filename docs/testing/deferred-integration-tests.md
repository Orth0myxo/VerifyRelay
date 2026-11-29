# Deferred integration tests

These tests are implemented or specified but cannot run on the lightweight development host
because PostgreSQL, Redis, Docker, public HTTPS callbacks or provider credentials are absent.
They must run before production sign-off. Unit tests and static checks already pass locally.

## Matrix

| Area                      | Test to run                                                                                                                               | Why deferred          | Exact requirements                                                                             |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------- | ---------------------------------------------------------------------------------------------- |
| Migrations and RLS        | Apply `0001`–`0005`, then verify every tenant table rejects cross-tenant reads and that `api_keys_lookup` works                           | No PostgreSQL         | PostgreSQL 16+, owner role for migrations, non-owner runtime role                              |
| Postgres stores           | Exercise `PostgresTenantStore`, `ApiKeyStore`, `ChallengeStore`, `DeliveryStore`, `TelegramLinkStore`, `WebhookStore`, `MaintenanceStore` | No PostgreSQL         | Same database, migrations applied, RLS runtime role                                            |
| Retention functions       | Insert terminal rows older than the cutoffs, run the worker retention job, confirm deletes and stale-lease requeue                        | No PostgreSQL         | PostgreSQL 16+, migration `0005`, a terminal delivery/challenge fixture                        |
| Redis rate limiter        | Concurrent `INCR`/`PEXPIRE` behavior and window reset                                                                                     | No Redis              | Redis 7+, `REDIS_URL`                                                                          |
| BullMQ queue/worker       | Enqueue, process, retry, dead-letter and delayed retry                                                                                    | No Redis              | Redis 7+, `REDIS_URL`, worker process                                                          |
| API + database            | OTP request/verify/resend through HTTP with Postgres stores                                                                               | No PostgreSQL         | `DATABASE_URL`, `OTP_HASH_PEPPER`, `QUEUE_ENCRYPTION_KEY`, a configured provider               |
| API + Redis               | Same flow with `RedisRateLimiter` and `BullMQDeliveryQueue`                                                                               | No Redis              | `REDIS_URL`, worker running                                                                    |
| Termii send               | Success, 429/5xx retry, 4xx permanent, timeout `unknown`                                                                                  | No account            | `TERMII_API_KEY`, `TERMII_SENDER_ID`, sandbox/live approval                                    |
| Termii callback           | Signature accept/reject, stale event, duplicate event                                                                                     | No account/public URL | `TERMII_WEBHOOK_SECRET`, public HTTPS callback URL                                             |
| Africa's Talking send     | Success, retry/permanent classification, timeout                                                                                          | No account            | `AFRICASTALKING_API_KEY`, `AFRICASTALKING_USERNAME`, sandbox                                   |
| Africa's Talking callback | Signature accept/reject, stale/duplicate event                                                                                            | No account/public URL | `AFRICASTALKING_WEBHOOK_SECRET`, public HTTPS callback URL                                     |
| Telegram linking          | `/start` deep link, single-use token, chat conflict, revoke                                                                               | No bot                | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME`, `TELEGRAM_WEBHOOK_SECRET`, public HTTPS webhook |
| Telegram delivery         | OTP send to linked chat, blocked bot, 429 `retry_after`                                                                                   | No bot                | Same bot plus a real private chat                                                              |
| Outbound webhook          | Endpoint create, signature, 2xx, 408/429/5xx retry, 4xx permanent, SSRF blocks                                                            | No receiver           | Public HTTPS receiver, `WEBHOOK_ENCRYPTION_KEY`, optional allowlist                            |
| Webhook outbox            | Due claim, stale `delivering` requeue, fan-out idempotency                                                                                | No PostgreSQL/worker  | PostgreSQL 16+, Redis 7+, worker                                                               |
| Container build           | Multi-stage image builds and runs as non-root                                                                                             | No Docker             | Docker Engine 24+, Compose v2                                                                  |
| Compose stack             | PostgreSQL/Redis health, migration gate, API readiness, worker startup                                                                    | No Docker             | Same; CI workflow covers this                                                                  |
| Full end-to-end           | Request OTP, receive SMS/Telegram, verify, receive outbound webhook                                                                       | No providers/Docker   | All above plus a real destination and callback receiver                                        |

## Commands once services exist

```bash
export DATABASE_URL=postgres://otp:otp@localhost:5432/otp
export REDIS_URL=redis://localhost:6379
export OTP_HASH_PEPPER='replace-with-32-bytes'
export QUEUE_ENCRYPTION_KEY='<base64url 32 bytes>'
export WEBHOOK_ENCRYPTION_KEY='<base64url 32 bytes>'
npm run db:migrate
npm run dev
npm run worker
npm test
docker compose up -d --build
```

Integration tests should be added under `tests/integration/` with an explicit skip when the
required environment variables are absent. Do not present sandbox or simulated delivery as
proof of real delivery.
