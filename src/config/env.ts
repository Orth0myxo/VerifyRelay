import { z } from 'zod';

const logLevels = ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'] as const;

const optionalNonEmptyString = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(1).optional(),
);

const optionalUrl = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().url().optional(),
);

const optionalPepper = z.preprocess(
  (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
  z.string().min(16).optional(),
);

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().min(1).default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  WORKER_HEALTH_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  LOG_LEVEL: z.enum(logLevels).default('info'),
  SERVICE_NAME: z.string().min(1).default('otp-infrastructure'),
  SERVICE_VERSION: z.string().min(1).default('0.1.0'),
  METRICS_ENABLED: z.enum(['true', 'false']).default('true'),
  DATABASE_URL: optionalUrl,
  REDIS_URL: optionalUrl,
  OTP_HASH_PEPPER: optionalPepper,
  QUEUE_ENCRYPTION_KEY: optionalNonEmptyString,
  WEBHOOK_ENCRYPTION_KEY: optionalNonEmptyString,
  WEBHOOK_ALLOWED_HOSTS: optionalNonEmptyString,
  WEBHOOK_ALLOW_INSECURE: z.enum(['true', 'false']).default('false'),
  TERMII_API_KEY: optionalNonEmptyString,
  TERMII_SENDER_ID: optionalNonEmptyString,
  TERMII_BASE_URL: optionalUrl,
  TERMII_WEBHOOK_SECRET: optionalNonEmptyString,
  AFRICASTALKING_API_KEY: optionalNonEmptyString,
  AFRICASTALKING_USERNAME: optionalNonEmptyString,
  AFRICASTALKING_SENDER_ID: optionalNonEmptyString,
  AFRICASTALKING_BASE_URL: optionalUrl,
  AFRICASTALKING_WEBHOOK_SECRET: optionalNonEmptyString,
  TELEGRAM_BOT_TOKEN: optionalNonEmptyString,
  TELEGRAM_BOT_USERNAME: optionalNonEmptyString,
  TELEGRAM_BASE_URL: optionalUrl,
  TELEGRAM_WEBHOOK_SECRET: optionalNonEmptyString,
});

export type Env = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EnvValidationError';
  }
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(source);

  if (!result.success) {
    const details = result.error.issues
      .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('; ');
    throw new EnvValidationError(`Invalid environment configuration: ${details}`);
  }

  return result.data;
}
