# Monitoring and operational signals

Status: implemented in TASK 08. Metrics are in-process and exposed in Prometheus text
format. No external collector, dashboard or OpenTelemetry exporter is configured yet.

## Endpoints

| Endpoint      | Purpose                                              | Auth |
| ------------- | ---------------------------------------------------- | ---- |
| `/v1/health`  | Liveness; process is running                         | None |
| `/v1/ready`   | Readiness; database and Redis probes when configured | None |
| `/v1/metrics` | Prometheus text exposition                           | None |

The worker exposes `/v1/health` and `/v1/ready` on `WORKER_HEALTH_PORT` (default `3001`).
Worker readiness also requires the worker startup to complete. In production, missing
`DATABASE_URL` or `REDIS_URL` makes readiness fail rather than silently using in-memory
fallbacks.

`/v1/metrics` is disabled with `METRICS_ENABLED=false`. It is unauthenticated by design and
must be reachable only from the internal network, a sidecar or a reverse proxy that enforces
access control. Do not expose it on the public API listener without a network policy.

## HTTP metrics

| Metric                          | Type      | Labels                      |
| ------------------------------- | --------- | --------------------------- |
| `http_requests_total`           | counter   | `method`, `route`, `status` |
| `http_request_duration_seconds` | histogram | `method`, `route`           |

`route` uses the registered route template, not the raw URL, to bound cardinality. Unmatched
requests use `route="unmatched"`.

## Security headers

Every response receives:

- `x-content-type-options: nosniff`
- `x-frame-options: DENY`
- `referrer-policy: no-referrer`
- `cache-control: no-store`
- `x-request-id`

## Alert starting points

- `/v1/ready` non-200 for more than 2 minutes.
- `http_requests_total{status=~"5.."}` rate above baseline.
- `http_request_duration_seconds` p95 above the latency budget.
- Delivery `unknown` or `failed` growth (once delivery metrics are wired).
- Outbound webhook `failed` rows and oldest `pending` age.
- Provider 429/5xx rates and queue depth (once the worker composition root lands).

## Delivery/provider metrics still to wire

ADR 0009 calls for delivery latency, queue depth, provider error rate and verification
outcomes. The metric registry is ready and the composition root exists, but `OtpService`,
`DeliveryService` and the worker are not instrumented yet. Add counters/histograms at the
service boundaries:

- `otp_requests_total{channel,outcome}`
- `otp_verifications_total{outcome}`
- `delivery_attempts_total{provider,channel,outcome}`
- `delivery_latency_seconds{stage}`
- `queue_depth{queue}`

## Deviation from ADR 0009

The ADR named OpenTelemetry. TASK 08 implements a dependency-free Prometheus registry and
endpoint instead, to keep the development host light. An OTel SDK/exporter can be added in
deployment work; the metric names above are chosen to map cleanly.
