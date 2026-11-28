import { describe, expect, it } from 'vitest';
import {
  AppError,
  badRequest,
  conflict,
  forbidden,
  internal,
  notFound,
  rateLimited,
  unauthorized,
} from '../../../src/shared/errors/index.js';
import { ErrorCodes } from '../../../src/shared/errors/error-codes.js';

describe('AppError', () => {
  it('captures code, status, message and details', () => {
    const error = new AppError(ErrorCodes.CONFLICT, 'already exists', 409, {
      details: { field: 'phone' },
    });

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('AppError');
    expect(error.code).toBe('CONFLICT');
    expect(error.statusCode).toBe(409);
    expect(error.message).toBe('already exists');
    expect(error.details).toEqual({ field: 'phone' });
  });

  it('preserves an underlying cause', () => {
    const cause = new Error('root cause');
    const error = internal('failed', cause);

    expect(error.cause).toBe(cause);
  });

  it('builds standard HTTP errors', () => {
    expect(badRequest('bad input').statusCode).toBe(400);
    expect(badRequest('bad input').code).toBe('VALIDATION_ERROR');
    expect(unauthorized().statusCode).toBe(401);
    expect(forbidden().statusCode).toBe(403);
    expect(notFound().statusCode).toBe(404);
    expect(conflict('duplicate').statusCode).toBe(409);
    expect(rateLimited().statusCode).toBe(429);
    expect(internal().statusCode).toBe(500);
  });

  it('uses sensible default messages', () => {
    expect(unauthorized().message).toBe('Authentication required');
    expect(forbidden().message).toBe('Access denied');
    expect(notFound().message).toBe('Resource not found');
    expect(rateLimited().message).toBe('Too many requests');
    expect(internal().message).toBe('Internal server error');
  });
});
