import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';

describe('GET /v1/ready with probes', () => {
  it('returns 503 and not_ready when a probe fails', async () => {
    const app = createApp({
      readinessProbes: [{ name: 'database', check: async () => false }],
    });

    const response = await app.inject({ method: 'GET', url: '/v1/ready' });

    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({
      success: true,
      data: { status: 'not_ready', checks: [{ name: 'database', status: 'down' }] },
    });

    await app.close();
  });

  it('returns 200 and ready when all probes pass', async () => {
    const app = createApp({
      readinessProbes: [{ name: 'database', check: async () => true }],
    });

    const response = await app.inject({ method: 'GET', url: '/v1/ready' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      success: true,
      data: { status: 'ready', checks: [{ name: 'database', status: 'up' }] },
    });

    await app.close();
  });
});
