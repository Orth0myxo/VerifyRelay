import pino from 'pino';
import type { Logger, LoggerOptions } from 'pino';

export interface CreateLoggerOptions {
  level: string;
  serviceName: string;
  serviceVersion: string;
  pretty?: boolean;
}

const redactPaths = [
  'req.headers.authorization',
  'req.headers["x-api-key"]',
  'req.headers["x-provider-key"]',
  'res.headers["set-cookie"]',
  '*.apiKey',
  '*.api_key',
  '*.otp',
  '*.code',
  '*.password',
  '*.token',
  '*.secret',
  '*.pepper',
];

export function createLogger(options: CreateLoggerOptions): Logger {
  const base: LoggerOptions = {
    level: options.level,
    base: {
      service: options.serviceName,
      version: options.serviceVersion,
    },
    redact: {
      paths: redactPaths,
      censor: '[REDACTED]',
    },
  };

  if (options.pretty) {
    return pino({
      ...base,
      transport: {
        target: 'pino-pretty',
        options: {
          colorize: true,
          translateTime: 'SYS:standard',
          ignore: 'pid,hostname',
        },
      },
    });
  }

  return pino(base);
}
