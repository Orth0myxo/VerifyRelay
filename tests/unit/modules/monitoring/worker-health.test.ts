import { describe, expect, it } from 'vitest';
import { createWorkerHealthApp } from '../../../../src/modules/monitoring/worker-health.js';

describe('worker health app', () => {
  it('serves worker liveness and readiness without API routes', async () => {
    const app = createWorkerHealthApp({
      serviceName: 'otp-infrastructure-worker',
      serviceVersion: '0.1.0',
      probes: [{ name: 'worker', check: async () => true }],
    });

    const health = await app.inject({ method: 'GET', url: '/v1/health' });
    const ready = await app.inject({ method: 'GET', url: '/v1/ready' });
    const apiRoute = await app.inject({ method: 'GET', url: '/v1/otp/request' });

    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({
      success: true,
      data: { status: 'ok', service: 'otp-infrastructure-worker', version: '0.1.0' },
    });
    expect(ready.statusCode).toBe(200);
    expect(ready.json()).toMatchObject({
      success: true,
      data: { status: 'ready', checks: [{ name: 'worker', status: 'up' }] },
    });
    expect(apiRoute.statusCode).toBe(404);

    await app.close();
  });

  it('returns 503 when the worker is not ready', async () => {
    const app = createWorkerHealthApp({
      serviceName: 'otp-infrastructure-worker',
      serviceVersion: '0.1.0',
      probes: [{ name: 'worker', check: async () => false }],
    });

    const response = await app.inject({ method: 'GET', url: '/v1/ready' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      success: true,
      data: { status: 'not_ready', checks: [{ name: 'worker', status: 'down' }] },
    });

    await app.close();
  });
});
