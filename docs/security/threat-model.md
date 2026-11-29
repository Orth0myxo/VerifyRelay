# Security Threat Model (Initial)

This is a living document. It captures the initial threat surface and the controls the
architecture must provide. Detailed audits occur in TASK 08.

## Assets

- OTP plaintext (transient; must never be stored or logged).
- OTP hashes and the hashing pepper.
- Tenant API keys and their hashes.
- Provider credentials (Termii, Africa's Talking, Telegram bot token).
- Phone numbers and Telegram chat IDs (personal data).
- Challenge and delivery records.
- Customer webhook signing secrets.

## Trust boundaries

1. Client application → public API (untrusted input).
2. API → Redis queue (internal, still validated).
3. Worker → external providers (third-party, untrusted responses).
4. Providers → webhook endpoints (untrusted, must be authenticated).
5. Service → customer webhook endpoints (outbound, signed).
6. Tenant → tenant (must never cross).

## Threats and controls

| Threat                        | Control                                                                                  |
| ----------------------------- | ---------------------------------------------------------------------------------------- |
| OTP brute force               | Attempt limits, per-account/destination/IP rate limits, short expiry, temporary blocking |
| OTP interception in DB        | Store keyed HMAC only; pepper outside DB; constant-time compare                          |
| OTP interception in queue     | AES-256-GCM encrypted job payloads; key outside Redis; destination also encrypted        |
| Stale resend delivery         | `codeVersion` on challenge/job; worker suppresses superseded codes                       |
| OTP leakage via logs          | Redaction; never log codes or provider payload secrets                                   |
| API key theft                 | Hash at rest, show once, revoke/rotate, scoped permissions                               |
| Cross-tenant access           | `tenant_id` scoping in repositories + PostgreSQL RLS                                     |
| Replay of provider webhook    | Signature verification, event-ID dedupe, timestamp window                                |
| Forged outbound webhook       | HMAC signature with per-tenant secret                                                    |
| Duplicate SMS / double charge | Idempotency keys; no auto-failover on ambiguous timeout                                  |
| Telegram impersonation        | Single-use expiring deep-link token; chat ID only; never trust username                  |
| Provider credential leak      | Env/secrets manager only; never committed; `.env.example` placeholders                   |
| Enumeration of challenges     | Opaque 128-bit IDs; uniform error responses                                              |
| Queue flooding / abuse        | Tenant quotas, rate limits, idempotent enqueue                                           |
| Sensitive data retention      | Minimize PII; configurable retention; avoid message bodies                               |
| Webhook SSRF (customer URLs)  | HTTPS-only, private-IP/DNS checks, no redirects, optional allowlist (TASK 07)            |
| Dependency compromise         | Lockfile, pinned versions, CI audit in TASK 10                                           |

## Non-negotiable invariants

- Plaintext OTPs never appear in logs, API responses, errors or the database.
- API secrets and provider credentials never appear in responses or logs.
- A successful verification invalidates the challenge; codes are single-use.
- Expiry is computed at generation and enforced at verification; delivery delay never
  extends validity.
- Provider acceptance is never reported as delivery.

## Open items

- Confirm Termii and Africa's Talking webhook signature mechanisms from official docs.
- Outbound webhook URL validation, retry policy and the stuck-delivery reaper are implemented
  (TASK 07/09); a network egress policy remains a deployment concern.
- Retention defaults and deletion/rotation procedures are defined in
  [retention.md](./retention.md); the worker runs the scheduled cleanup.
