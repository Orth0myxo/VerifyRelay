export interface ReadinessProbe {
  name: string;
  check: () => Promise<boolean>;
}

export interface ReadinessResult {
  name: string;
  status: 'up' | 'down';
}

export async function runReadinessProbes(
  probes: readonly ReadinessProbe[],
): Promise<ReadinessResult[]> {
  return Promise.all(
    probes.map(async (probe) => {
      let up = false;
      try {
        up = await probe.check();
      } catch {
        up = false;
      }
      return { name: probe.name, status: up ? 'up' : 'down' };
    }),
  );
}
