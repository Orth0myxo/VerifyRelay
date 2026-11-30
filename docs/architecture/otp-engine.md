# OTP Engine

The OTP engine is the channel-agnostic core of the service. It generates codes, stores only
keyed hashes, enforces policy, and owns the challenge lifecycle. It never calls SMS or
Telegram providers; delivery is a separate concern (TASK 04 onward).

## Components

| Component             | Location                                                    | Responsibility                                            |
| --------------------- | ----------------------------------------------------------- | --------------------------------------------------------- |
| `generateOtp`         | `src/modules/otp/generate.ts`                               | Cryptographically secure numeric code (4–10 digits)       |
| `generateChallengeId` | `src/modules/otp/challenge-id.ts`                           | 128-bit opaque `ch_…` identifier                          |
| `hashing`             | `src/modules/otp/hashing.ts`                                | HMAC-SHA256 over `challengeId:code`, constant-time verify |
| `ChallengeStore`      | `src/infrastructure/database/interfaces/challenge-store.ts` | Persistence contract for challenges                       |
| `OtpService`          | `src/modules/otp/otp.service.ts`                            | Request, resend and verify use cases                      |
| `RateLimiter`         | `src/modules/otp/rate-limiter.ts`                           | Request/resend throttling contract                        |

Adapters: `InMemoryChallengeStore` (unit tests) and `PostgresChallengeStore` (runtime).
The in-memory rate limiter is per-process and intended for tests and single-process
deployments; TASK 04 adds the Redis-backed limiter.

## Policy

Policies come from tenant configuration via `toOtpPolicy()`:

- `otpLength` — 4–10 digits.
- `ttlSeconds` — 60–3600; expiry is computed at generation.
- `maxAttempts` — 1–20 wrong attempts before the challenge is locked.
- `resendCooldownSeconds` — minimum delay between sends for one challenge.
- `maxResends` — 0–20 resends before the challenge must be restarted.

## Lifecycle

```
pending ──verify ok──▶ verified
   │
   ├──wrong code (attempts < max)──▶ pending
   ├──wrong code (attempts = max)──▶ locked
   ├──ttl elapsed──────────────────▶ expired
   └──new request for recipient────▶ invalidated
```

Only a `pending`, unexpired challenge can be verified. A successful verification is final;
the same code cannot be reused. Wrong codes increment attempts and lock at the limit.

## Request flow

1. Validate input with Zod.
2. Consume per-destination and per-tenant rate limits.
3. Invalidate prior pending challenges for the same recipient (`externalRef` when present,
   otherwise `destination`) so only one code is active.
4. Generate challenge id and code, compute the HMAC, and persist the challenge.
5. Return the challenge plus the plaintext code to the caller for immediate delivery.

The plaintext code must never be logged or persisted. The delivery layer receives it,
enqueues a message, and drops it after the provider call.

## Resend flow

- Reuses the existing challenge id; the old code becomes invalid immediately.
- Requires `resendCooldownSeconds` since `lastResentAt` (or `createdAt` for the first
  resend).
- Enforces `maxResends` and a per-challenge rate limit.
- Replaces the hash, resets attempts to zero, extends expiry, increments `resendCount`, and
  increments `codeVersion`.

Because the challenge id is reused, delivery of a superseded code must be suppressed by the
delivery layer. TASK 04 records `codeVersion` on both the challenge and the delivery job; a
worker that sees a newer version marks the old delivery `expired` / `code_superseded`.

## Verification flow

- Unknown challenge or wrong tenant → `not_found` (no existence leak).
- `verified` → `already_verified`; `invalidated` → `invalidated`; `locked` → `locked`.
- Expired challenge → marked `expired`, result `expired`.
- Wrong code → attempts incremented; `invalid` with `attemptsRemaining`, or `locked`.
- Correct code → marked `verified`; result includes the verified challenge.

Cross-tenant access is prevented twice: the store filters by `tenant_id`, and PostgreSQL RLS
enforces the same boundary.

## Rate limits

| Key                 | Default      | Purpose                            |
| ------------------- | ------------ | ---------------------------------- |
| request-destination | 5 / 5 min    | Protect a single phone/chat target |
| request-tenant      | 60 / 5 min   | Protect a tenant from abuse        |
| resend-challenge    | 5 / 5 min    | Bound resend amplification         |
| Redis (TASK 04)     | configurable | Shared across API instances        |

`RedisRateLimiter` implements the same contract with an atomic `INCR` + `PEXPIRE` Lua script.
It is typechecked but not yet exercised against a live Redis instance.

Keys are derived by hashing the identifier with SHA-256 so phone numbers and chat ids are not
used verbatim in cache keys.

## Security invariants

- Only HMAC-SHA256 hashes are stored; the pepper is external (environment secret).
- Pepper must be at least 16 characters; the service refuses to start otherwise.
- Codes are compared in constant time.
- Challenge ids are 128-bit random, not sequential.
- Plaintext codes never enter logs, responses or the database.
- Verification enforces expiry and attempt limits server-side.

## HTTP routes

`src/modules/otp/otp.routes.ts` wires `POST /v1/otp/request`, `POST /v1/otp/resend`,
`GET /v1/otp/:challengeId/status` and `POST /v1/otp/verify`. The routes resolve the tenant
policy, select a provider, enqueue delivery and never return the plaintext code. Request and
resend responses mask the destination; status exposes the challenge status and latest
delivery metadata without the destination or hashes. Resend reuses the latest delivery
provider when it is still configured. The verified response exposes only the challenge id and
timestamp, not the stored hash.

## Deferred

- `PostgresChallengeStore` is typechecked and unit-tested through the interface but has not
  run against a live PostgreSQL instance.
- Request invalidation and challenge creation are separate store calls, so a crash between
  them can leave the recipient without an active challenge. The API layer should wrap the
  operation in a single transaction when it is added.
- The engine returns the plaintext code to its caller; delivery orchestration encrypts it into
  the queue payload. The code is never persisted in plaintext.
- The Redis rate limiter has no live integration test yet.
