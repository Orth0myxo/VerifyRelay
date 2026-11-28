import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import postgres from 'postgres';

export interface MigrateOptions {
  databaseUrl: string;
  migrationsDir?: string;
  log?: (message: string) => void;
}

export interface MigrateResult {
  applied: string[];
  skipped: string[];
}

export async function migrate(options: MigrateOptions): Promise<MigrateResult> {
  const migrationsDir = options.migrationsDir ?? path.resolve(process.cwd(), 'migrations');
  const log = options.log ?? ((message: string) => process.stdout.write(`${message}\n`));

  const sql = postgres(options.databaseUrl, { max: 1, onnotice: () => undefined });
  const applied: string[] = [];
  const skipped: string[] = [];

  try {
    await sql`
      CREATE TABLE IF NOT EXISTS _migrations (
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `;

    const files = (await readdir(migrationsDir)).filter((file) => file.endsWith('.sql')).sort();

    for (const file of files) {
      const contents = await readFile(path.join(migrationsDir, file), 'utf8');
      const checksum = createHash('sha256').update(contents).digest('hex');

      const existing = await sql<{ checksum: string }[]>`
        SELECT checksum FROM _migrations WHERE name = ${file}
      `;

      if (existing.length > 0) {
        if (existing[0]?.checksum !== checksum) {
          throw new Error(`Migration ${file} checksum mismatch; refusing to continue`);
        }
        skipped.push(file);
        continue;
      }

      await sql.begin(async (tx) => {
        await tx.unsafe(contents);
        await tx`INSERT INTO _migrations (name, checksum) VALUES (${file}, ${checksum})`;
      });

      applied.push(file);
      log(`applied ${file}`);
    }
  } finally {
    await sql.end({ timeout: 5 });
  }

  return { applied, skipped };
}
