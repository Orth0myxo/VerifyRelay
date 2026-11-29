# Data retention, deletion and secret rotation

Status: defaults defined in TASK 08 and executed by the worker in TASK 09. The job runs
every `RETENTION_INTERVAL_SECONDS` (default 3600) through security-definer SQL functions.

## Retention defaults

| Data                                  | Default                                             |
| ------------------------------------- | --------------------------------------------------- |
| OTP challenges (terminal states)      | 30 days after `expires_at` / terminal update        |
| Delivery records                      | 90 days after terminal state                        |
| Webhook deliveries (delivered/failed) | 30 days                                             |
| Webhook endpoints                     | Until disabled/deleted by the tenant                |
| Telegram link tokens                  | 24 hours after expiry or use                        |
| Revoked/expired Telegram links        | 90 days                                             |
| API keys                              | Retained until revoked; revoked keys kept for audit |
| Application logs                      | 30 days (deployment-defined)                        |

Plaintext OTPs are never stored, so retention applies to keyed hashes, destinations, provider
message IDs and delivery metadata only. Destinations are personal data; keep windows as short
as operations allow and make them configurable per deployment.

## Deletion workflow

1. **Tenant deletion:** delete the `tenants` row; `ON DELETE CASCADE` removes configs, keys,
   challenges, deliveries, Telegram links/tokens and webhook rows.
2. **Data-subject deletion:** delete challenges and deliveries by
   `(tenant_id, external_ref)` / destination, plus Telegram links for that reference. Do this
   in one transaction per tenant.
3. **Expired artifacts:** a scheduled job deletes terminal challenges, terminal deliveries,
   old webhook deliveries and expired/used Telegram link tokens in bounded batches.
4. **Backups:** deletion must propagate to backups on the documented backup retention
   schedule. Document that schedule before production.

There is no public deletion endpoint. Use operator SQL or extend the admin API if a
self-service deletion workflow is required. The worker handles scheduled expiry cleanup.

## Secret rotation

| Secret                   | Rotation impact                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------- |
| `OTP_HASH_PEPPER`        | Outstanding challenges become unverifiable; rotate during a drain window              |
| `QUEUE_ENCRYPTION_KEY`   | Queued delivery jobs become undecryptable; drain the queue first                      |
| `WEBHOOK_ENCRYPTION_KEY` | Stored endpoint secrets become undecryptable; re-create endpoints or re-encrypt first |
| Provider API keys        | Update env/secret manager and restart; no data migration                              |
| Telegram bot token       | Update env and re-register the webhook                                                |
| Webhook endpoint secret  | Create a new endpoint with the new secret; old rows keep the old secret               |
| Tenant API keys          | Issue a new key, migrate clients, revoke the old key                                  |

Keep all keys outside the database and out of logs. `.env.example` contains placeholders
only.
