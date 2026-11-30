import { describe, expect, it } from 'vitest';
import { createDependencyProbes } from '../../../../src/modules/monitoring/dependency-probes.js';
import { runReadinessProbes } from '../../../../src/modules/monitoring/readiness.js';

describe('createDependencyProbes', () => {
  it('reports missing dependencies as up when they are not required', async () => {
    const results = await runReadinessProbes(createDependencyProbes({ required: false }));

    expect(results).toEqual([
      { name: 'database', status: 'up' },
      { name: 'redis', status: 'up' },
    ]);
  });

  it('reports missing dependencies as down when they are required', async () => {
    const results = await runReadinessProbes(createDependencyProbes({ required: true }));

    expect(results).toEqual([
      { name: 'database', status: 'down' },
      { name: 'redis', status: 'down' },
    ]);
  });

  it('uses configured dependency checks', async () => {
    const results = await runReadinessProbes(
      createDependencyProbes({
        required: true,
        database: { ping: async () => true },
        redis: { ping: async () => 'PONG' },
      }),
    );

    expect(results).toEqual([
      { name: 'database', status: 'up' },
      { name: 'redis', status: 'up' },
    ]);
  });

  it('reports failed or hanging dependency checks as down', async () => {
    const results = await runReadinessProbes(
      createDependencyProbes({
        required: true,
        timeoutMs: 1,
        database: { ping: async () => false },
        redis: { ping: () => new Promise(() => undefined) },
      }),
    );

    expect(results).toEqual([
      { name: 'database', status: 'down' },
      { name: 'redis', status: 'down' },
    ]);
  });
});
