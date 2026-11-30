import type { ReadinessProbe } from './readiness.js';

export interface DatabaseDependency {
  ping(): Promise<boolean>;
}

export interface RedisDependency {
  ping(): Promise<string>;
}

export interface DependencyProbeOptions {
  database?: DatabaseDependency;
  redis?: RedisDependency;
  required: boolean;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 2000;

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error('readiness probe timed out')), timeoutMs);
      timer.unref();
    }),
  ]).finally(() => {
    if (timer) {
      clearTimeout(timer);
    }
  });
}

export function createDependencyProbes(options: DependencyProbeOptions): ReadinessProbe[] {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  return [
    {
      name: 'database',
      check: async () => {
        if (!options.database) {
          return !options.required;
        }
        try {
          return await withTimeout(options.database.ping(), timeoutMs);
        } catch {
          return false;
        }
      },
    },
    {
      name: 'redis',
      check: async () => {
        if (!options.redis) {
          return !options.required;
        }
        try {
          return (await withTimeout(options.redis.ping(), timeoutMs)) === 'PONG';
        } catch {
          return false;
        }
      },
    },
  ];
}
