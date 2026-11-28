import 'dotenv/config';
import { loadEnv } from '../../config/env.js';
import { migrate } from './migrate.js';

async function main(): Promise<void> {
  const env = loadEnv();

  if (!env.DATABASE_URL) {
    process.stderr.write('DATABASE_URL is required to run migrations\n');
    process.exitCode = 1;
    return;
  }

  try {
    const result = await migrate({ databaseUrl: env.DATABASE_URL });
    process.stdout.write(
      `migrations complete: ${result.applied.length} applied, ${result.skipped.length} already applied\n`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    process.stderr.write(`migration failed: ${message}\n`);
    process.exitCode = 1;
  }
}

void main();
