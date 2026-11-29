import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseHandle } from '../../../src/infrastructure/database/connection.js';
import { migrate } from '../../../src/infrastructure/database/migrate.js';
import {
  createOwnerDatabase,
  databaseUrl,
  hasDatabase,
  migrationsDir,
  runMigrations,
  uniqueName,
} from '../helpers/services.js';

describe.skipIf(!hasDatabase)('PostgreSQL migrations', () => {
  let owner!: DatabaseHandle;

  beforeAll(async () => {
    owner = createOwnerDatabase();
    await runMigrations();
  });

  afterAll(async () => {
    await owner?.close();
  });

  it('records every migration with a matching checksum and is idempotent', async () => {
    const files = (await readdir(migrationsDir)).filter((file) => file.endsWith('.sql')).sort();
    const rows = await owner.sql<{ name: string; checksum: string }[]>`
      SELECT name, checksum FROM _migrations ORDER BY name
    `;

    for (const file of files) {
      const checksum = createHash('sha256')
        .update(await readFile(path.join(migrationsDir, file), 'utf8'))
        .digest('hex');
      const row = rows.find((entry) => entry.name === file);
      expect(row?.checksum).toBe(checksum);
    }

    const second = await migrate({ databaseUrl, migrationsDir });
    expect(second.applied).toEqual([]);
    expect(second.skipped.sort()).toEqual(files);
  });

  it('rolls back a failed migration and does not record it', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'otp-migrate-rollback-'));
    const suffix = uniqueName('rollback');
    const okFile = `9001_${suffix}_ok.sql`;
    const failFile = `9002_${suffix}_fail.sql`;
    const okTable = `${suffix}_ok`;
    const failTable = `${suffix}_fail`;

    await writeFile(path.join(dir, okFile), `CREATE TABLE ${okTable} (id integer);\n`);
    await writeFile(
      path.join(dir, failFile),
      `CREATE TABLE ${failTable} (id integer);\nSELECT 1 / 0;\n`,
    );

    try {
      await expect(migrate({ databaseUrl, migrationsDir: dir })).rejects.toThrow();

      const recorded = await owner.sql<{ name: string }[]>`
        SELECT name FROM _migrations WHERE name = ${okFile} OR name = ${failFile}
      `;
      expect(recorded.map((row) => row.name)).toEqual([okFile]);

      const ok = await owner.sql<{ name: string | null }[]>`
        SELECT to_regclass(${okTable}) AS name
      `;
      expect(ok[0]?.name).not.toBeNull();

      const failed = await owner.sql<{ name: string | null }[]>`
        SELECT to_regclass(${failTable}) AS name
      `;
      expect(failed[0]?.name).toBeNull();
    } finally {
      await owner.sql.unsafe(`DROP TABLE IF EXISTS ${okTable}`);
      await owner.sql`DELETE FROM _migrations WHERE name = ${okFile} OR name = ${failFile}`;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses to continue when an applied migration checksum changes', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'otp-migrate-checksum-'));
    const suffix = uniqueName('checksum');
    const file = `9003_${suffix}.sql`;
    const table = `${suffix}_table`;

    await writeFile(path.join(dir, file), `CREATE TABLE ${table} (id integer);\n`);

    try {
      await migrate({ databaseUrl, migrationsDir: dir });
      await writeFile(path.join(dir, file), `CREATE TABLE ${table} (id bigint);\n`);

      await expect(migrate({ databaseUrl, migrationsDir: dir })).rejects.toThrow(
        /checksum mismatch/i,
      );
    } finally {
      await owner.sql.unsafe(`DROP TABLE IF EXISTS ${table}`);
      await owner.sql`DELETE FROM _migrations WHERE name = ${file}`;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
