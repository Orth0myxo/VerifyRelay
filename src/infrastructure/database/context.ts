import { sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type { DatabaseHandle, DatabaseSchema } from './connection.js';

export type TenantDatabase = PostgresJsDatabase<DatabaseSchema>;

export async function withTenant<T>(
  handle: DatabaseHandle,
  tenantId: string,
  fn: (db: TenantDatabase) => Promise<T>,
): Promise<T> {
  return handle.db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    return fn(tx as unknown as TenantDatabase);
  });
}

export async function withApiKeyLookup<T>(
  handle: DatabaseHandle,
  keyId: string,
  fn: (db: TenantDatabase) => Promise<T>,
): Promise<T> {
  return handle.db.transaction(async (tx) => {
    await tx.execute(sql`select set_config('app.api_key_id', ${keyId}, true)`);
    return fn(tx as unknown as TenantDatabase);
  });
}
