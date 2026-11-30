import { describe, expect, it } from 'vitest';
import { loadEnv } from '../../../src/config/env.js';

describe('loadEnv', () => {
  it('applies defaults for an empty environment', () => {
    const env = loadEnv({});

    expect(env.NODE_ENV).toBe('development');
    expect(env.HOST).toBe('0.0.0.0');
    expect(env.PORT).toBe(3000);
    expect(env.WORKER_HEALTH_PORT).toBe(3001);
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.SERVICE_NAME).toBe('otp-infrastructure');
    expect(env.SERVICE_VERSION).toBe('0.1.0');
    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.REDIS_URL).toBeUndefined();
  });

  it('coerces and validates the port', () => {
    expect(loadEnv({ PORT: '8080' }).PORT).toBe(8080);
    expect(loadEnv({ WORKER_HEALTH_PORT: '8081' }).WORKER_HEALTH_PORT).toBe(8081);
  });

  it('rejects an out-of-range port', () => {
    expect(() => loadEnv({ PORT: '0' })).toThrow(/Invalid environment configuration/);
    expect(() => loadEnv({ PORT: '70000' })).toThrow(/Invalid environment configuration/);
    expect(() => loadEnv({ PORT: 'abc' })).toThrow(/Invalid environment configuration/);
    expect(() => loadEnv({ WORKER_HEALTH_PORT: '0' })).toThrow(/Invalid environment configuration/);
  });

  it('rejects an unknown log level', () => {
    expect(() => loadEnv({ LOG_LEVEL: 'verbose' })).toThrow(/Invalid environment configuration/);
  });

  it('treats empty optional values as undefined', () => {
    const env = loadEnv({ DATABASE_URL: '', REDIS_URL: '   ', OTP_HASH_PEPPER: '' });

    expect(env.DATABASE_URL).toBeUndefined();
    expect(env.REDIS_URL).toBeUndefined();
    expect(env.OTP_HASH_PEPPER).toBeUndefined();
  });

  it('accepts valid optional values', () => {
    const env = loadEnv({
      DATABASE_URL: 'postgres://user:pass@localhost:5432/otp',
      REDIS_URL: 'redis://localhost:6379',
      OTP_HASH_PEPPER: 'x'.repeat(32),
    });

    expect(env.DATABASE_URL).toBe('postgres://user:pass@localhost:5432/otp');
    expect(env.REDIS_URL).toBe('redis://localhost:6379');
    expect(env.OTP_HASH_PEPPER).toHaveLength(32);
  });

  it('rejects an invalid database url', () => {
    expect(() => loadEnv({ DATABASE_URL: 'not-a-url' })).toThrow(
      /Invalid environment configuration/,
    );
  });

  it('rejects a too-short otp pepper', () => {
    expect(() => loadEnv({ OTP_HASH_PEPPER: 'short' })).toThrow(
      /Invalid environment configuration/,
    );
  });
});
