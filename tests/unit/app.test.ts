import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { AppError } from '../../src/shared/errors/app-error.js';
import { ErrorCodes } from '../../src/shared/errors/error-codes.js';

let app: FastifyInstance | undefined;

function buildApp(): FastifyInstance {
  app = createApp({ serviceName: 'test-service', serviceVersion: '9.9.9' });
  return app;
}

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('GET /v1/health', () => {
  it('returns a success envelope and a request id header', async () => {
    const server = buildApp();

    const response = await server.inject({ method: 'GET', url: '/v1/health' });
    const body = response.json();

    expect(response.statusCode).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.status).toBe('ok');
    expect(body.data.service).toBe('test-service');
    expect(body.data.version).toBe('9.9.9');
    expect(typeof body.requestId).toBe('string');
    expect(response.headers['x-request-id']).toBe(body.requestId);
    expect(response.headers['cache-control']).toBe('no-store');
  });

  it('honours an incoming request id', async () => {
    const server = buildApp();

    const response = await server.inject({
      method: 'GET',
      url: '/v1/health',
      headers: { 'x-request-id': 'req-123' },
    });

    expect(response.json().requestId).toBe('req-123');
    expect(response.headers['x-request-id']).toBe('req-123');
  });
});

describe('GET /v1/ready', () => {
  it('reports readiness', async () => {
    const server = buildApp();

    const response = await server.inject({ method: 'GET', url: '/v1/ready' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ success: true, data: { status: 'ready' } });
  });
});

describe('error handling', () => {
  it('returns a 404 envelope for unknown routes', async () => {
    const server = buildApp();

    const response = await server.inject({ method: 'GET', url: '/v1/does-not-exist' });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({
      success: false,
      error: { code: 'NOT_FOUND' },
    });
  });

  it('maps AppError to its status and code', async () => {
    const server = buildApp();
    server.get('/v1/boom', async () => {
      throw new AppError(ErrorCodes.RATE_LIMITED, 'slow down', 429);
    });

    const response = await server.inject({ method: 'GET', url: '/v1/boom' });

    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({
      success: false,
      error: { code: 'RATE_LIMITED', message: 'slow down' },
    });
  });

  it('hides internal error details from clients', async () => {
    const server = buildApp();
    server.get('/v1/kaboom', async () => {
      throw new Error('secret internal detail');
    });

    const response = await server.inject({ method: 'GET', url: '/v1/kaboom' });
    const body = response.json();

    expect(response.statusCode).toBe(500);
    expect(body.error.code).toBe('INTERNAL_ERROR');
    expect(body.error.message).toBe('Internal server error');
    expect(JSON.stringify(body)).not.toContain('secret internal detail');
  });

  it('never leaks stack traces in error envelopes', async () => {
    const server = buildApp();
    server.get('/v1/kaboom-stack', async () => {
      throw new Error('boom');
    });

    const response = await server.inject({ method: 'GET', url: '/v1/kaboom-stack' });

    expect(response.body).not.toContain('at ');
    expect(response.body).not.toContain('stack');
  });
});
