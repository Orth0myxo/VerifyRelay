import { describe, expect, it } from 'vitest';
import { createApp } from '../../../../src/app.js';
import { MetricsRegistry } from '../../../../src/infrastructure/metrics/metrics.js';

describe('MetricsRegistry', () => {
  it('renders counters and histograms in Prometheus format', () => {
    const metrics = new MetricsRegistry([0.1, 1]);
    metrics.increment('http_requests_total', { method: 'GET', route: '/v1/health', status: 200 });
    metrics.increment('http_requests_total', { method: 'GET', route: '/v1/health', status: 200 });
    metrics.observe('http_request_duration_seconds', 0.05, { method: 'GET', route: '/v1/health' });

    const output = metrics.render();

    expect(output).toContain('# TYPE http_requests_total counter');
    expect(output).toContain('http_requests_total{method="GET",route="/v1/health",status="200"} 2');
    expect(output).toContain('# TYPE http_request_duration_seconds histogram');
    expect(output).toContain(
      'http_request_duration_seconds_bucket{method="GET",route="/v1/health",le="0.1"} 1',
    );
    expect(output).toContain(
      'http_request_duration_seconds_bucket{method="GET",route="/v1/health",le="+Inf"} 1',
    );
    expect(output).toContain(
      'http_request_duration_seconds_count{method="GET",route="/v1/health"} 1',
    );
    expect(output).toContain(
      'http_request_duration_seconds_sum{method="GET",route="/v1/health"} 0.05',
    );
  });

  it('renders empty output safely', () => {
    expect(new MetricsRegistry().render()).toBe('\n');
  });
});

describe('metrics endpoint', () => {
  it('serves Prometheus metrics and records request metrics', async () => {
    const metrics = new MetricsRegistry();
    const app = createApp({ metrics });

    await app.inject({ method: 'GET', url: '/v1/health' });
    const response = await app.inject({ method: 'GET', url: '/v1/metrics' });

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/plain');
    expect(response.body).toContain('http_requests_total');
    expect(response.body).toContain('route="/v1/health"');
    await app.close();
  });

  it('can disable the metrics endpoint', async () => {
    const app = createApp({ metricsEnabled: false });
    const response = await app.inject({ method: 'GET', url: '/v1/metrics' });

    expect(response.statusCode).toBe(404);
    await app.close();
  });

  it('adds security headers to responses', async () => {
    const app = createApp();
    const response = await app.inject({ method: 'GET', url: '/v1/health' });

    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['x-frame-options']).toBe('DENY');
    expect(response.headers['referrer-policy']).toBe('no-referrer');
    expect(response.headers['cache-control']).toBe('no-store');
    await app.close();
  });
});
