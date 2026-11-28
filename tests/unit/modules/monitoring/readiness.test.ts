import { describe, expect, it } from 'vitest';
import { runReadinessProbes } from '../../../../src/modules/monitoring/readiness.js';

describe('runReadinessProbes', () => {
  it('reports up and down and treats thrown checks as down', async () => {
    const results = await runReadinessProbes([
      { name: 'database', check: async () => true },
      { name: 'redis', check: async () => false },
      {
        name: 'queue',
        check: async () => {
          throw new Error('unavailable');
        },
      },
    ]);

    expect(results).toEqual([
      { name: 'database', status: 'up' },
      { name: 'redis', status: 'down' },
      { name: 'queue', status: 'down' },
    ]);
  });

  it('returns an empty list when there are no probes', async () => {
    await expect(runReadinessProbes([])).resolves.toEqual([]);
  });
});
