import 'dotenv/config';
import { loadEnv } from '../config/env.js';
import { createContainer } from '../composition/container.js';
import { TenantService } from '../modules/tenants/tenant.service.js';

const env = loadEnv();
const container = createContainer(env);

const slug = process.argv[2];

async function main(): Promise<void> {
  if (!slug) {
    throw new Error('Usage: npm run bootstrap -- <tenant-slug> [display name]');
  }

  const tenants = new TenantService({
    tenants: container.stores.tenants,
    apiKeys: container.stores.apiKeys,
  });

  const created = await tenants.createTenant({ slug, name: process.argv[3] ?? slug });
  const issued = await tenants.issueApiKey(created.tenant.id, {
    name: 'bootstrap',
    scopes: ['otp:request', 'otp:verify', 'otp:resend', 'otp:status', 'telegram:link', 'admin'],
  });

  process.stdout.write(
    `${JSON.stringify(
      {
        tenantId: created.tenant.id,
        slug: created.tenant.slug,
        apiKey: issued.plaintext,
        keyId: issued.record.keyId,
      },
      null,
      2,
    )}\n`,
  );
}

main()
  .catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await container.close();
  });
