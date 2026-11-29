import { ErrorCodes } from './error-codes.js';
import type { ErrorCode } from './error-codes.js';

export interface AppErrorOptions {
  details?: unknown;
  cause?: unknown;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly statusCode: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, statusCode: number, options: AppErrorOptions = {}) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.code = code;
    this.statusCode = statusCode;
    if (options.details !== undefined) {
      this.details = options.details;
    }
  }
}

export function badRequest(message: string, details?: unknown): AppError {
  return new AppError(ErrorCodes.VALIDATION_ERROR, message, 400, { details });
}

export function unauthorized(message = 'Authentication required'): AppError {
  return new AppError(ErrorCodes.UNAUTHORIZED, message, 401);
}

export function forbidden(message = 'Access denied'): AppError {
  return new AppError(ErrorCodes.FORBIDDEN, message, 403);
}

export function notFound(message = 'Resource not found'): AppError {
  return new AppError(ErrorCodes.NOT_FOUND, message, 404);
}

export function conflict(message: string): AppError {
  return new AppError(ErrorCodes.CONFLICT, message, 409);
}

export function rateLimited(message = 'Too many requests', details?: unknown): AppError {
  return new AppError(ErrorCodes.RATE_LIMITED, message, 429, { details });
}

export function internal(message = 'Internal server error', cause?: unknown): AppError {
  return new AppError(ErrorCodes.INTERNAL_ERROR, message, 500, { cause });
}
