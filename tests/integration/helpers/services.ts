import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import type { DatabaseHandle } from '../../../src/infrastructure/database/connection.js';
import { createDatabase } from '../../../src/infrastructure/database/connection.js';
import { migrate } from '../../../src/infrastructure/database/migrate.js';
import * as schema from '../../../src/infrastructure/database/schema.js';

export const databaseUrl = (process.env.DATABASE_URL ?? '').trim();
export const redisUrl = (process.env.REDIS_URL ?? '').trim();
export const hasDatabase = databaseUrl.length > 0;
export const hasRedis = redisUrl.length > 0;
export const migrationsDir = path.resolve(process.cwd(), 'migrations');

export function uniqueName(prefix: string): string {
  return `${prefix}_${Date.now()}_${randomBytes(4).toString('hex')}`;
}

export function uniqueSlug(prefix: string): string {
  return `${prefix}-${Date.now()}-${randomBytes(4).toString('hex')}`;
}

export async function runMigrations(): Promise<void> {
  await migrate({ databaseUrl, migrationsDir });
}

export interface RlsContext {
  role: string;
  handle: DatabaseHandle;
}

async function createRoleScopedDatabase(role: string): Promise<DatabaseHandle> {
  const sql = postgres(databaseUrl, {
    max: 1,
    idle_timeout: 0,
    connect_timeout: 10,
    onnotice: () => undefined,
  });

  try {
    await sql.unsafe(`SET ROLE "${role}"`);
  } catch (error) {
    await sql.end({ timeout: 5 }).catch(() => undefined);
    throw error;
  }

  return {
    sql,
    db: drizzle(sql, { schema }),
    async ping(): Promise<boolean> {
      try {
        await sql`select 1`;
        return true;
      } catch {
        return false;
      }
    },
    async close(): Promise<void> {
      await sql.end({ timeout: 5 });
    },
  };
}

export async function createRlsContext(owner: DatabaseHandle): Promise<RlsContext> {
  const role = uniqueName('otp_rls').toLowerCase();

  try {
    await owner.sql.unsafe(`CREATE ROLE "${role}" NOLOGIN`);
  } catch (error) {
    throw new Error(
      'RLS integration tests require a database user that can CREATE ROLE (the CI postgres user is a superuser)',
      { cause: error },
    );
  }

  try {
    await owner.sql.unsafe(`GRANT USAGE ON SCHEMA public TO "${role}"`);
    await owner.sql.unsafe(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO "${role}"`,
    );
    await owner.sql.unsafe(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO "${role}"`);
  } catch (error) {
    await owner.sql.unsafe(`DROP ROLE IF EXISTS "${role}"`).catch(() => undefined);
    throw error;
  }

  try {
    return { role, handle: await createRoleScopedDatabase(role) };
  } catch (error) {
    await owner.sql.unsafe(`DROP ROLE IF EXISTS "${role}"`).catch(() => undefined);
    throw error;
  }
}

export async function dropRlsContext(
  owner: DatabaseHandle,
  context: RlsContext | undefined,
): Promise<void> {
  if (!context) {
    return;
  }

  try {
    await context.handle.close();
  } finally {
    await owner.sql.unsafe(`DROP OWNED BY "${context.role}"`).catch(() => undefined);
    await owner.sql.unsafe(`DROP ROLE IF EXISTS "${context.role}"`).catch(() => undefined);
  }
}

export async function deleteTenants(
  owner: DatabaseHandle,
  tenantIds: readonly string[],
): Promise<void> {
  for (const tenantId of tenantIds) {
    if (tenantId.length > 0) {
      await owner.sql`DELETE FROM tenants WHERE id = ${tenantId}`;
    }
  }
}

export function createOwnerDatabase(): DatabaseHandle {
  return createDatabase(databaseUrl);
}

export function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function waitFor<T>(
  check: () => Promise<T | null | undefined | false>,
  options: { timeoutMs?: number; intervalMs?: number } = {},
): Promise<T> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const intervalMs = options.intervalMs ?? 100;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const result = await check();
    if (result) {
      return result;
    }
    await sleep(intervalMs);
  }

  throw new Error('Timed out waiting for integration condition');
}
