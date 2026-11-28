import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from './app-error.js';
import { ErrorCodes } from './error-codes.js';
import type { ErrorEnvelope } from '../http/response.js';

function isValidationError(error: FastifyError): boolean {
  return Array.isArray(error.validation);
}

export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError, request: FastifyRequest, reply: FastifyReply) => {
    const requestId = request.id;

    if (error instanceof AppError) {
      if (error.statusCode >= 500) {
        request.log.error({ err: error, code: error.code, requestId }, 'request failed');
      } else {
        request.log.warn(
          { code: error.code, statusCode: error.statusCode, requestId },
          'request rejected',
        );
      }

      const body: ErrorEnvelope = {
        success: false,
        error: {
          code: error.code,
          message: error.statusCode >= 500 ? 'Internal server error' : error.message,
          ...(error.details !== undefined ? { details: error.details } : {}),
        },
        requestId,
      };

      return reply.status(error.statusCode).send(body);
    }

    if (isValidationError(error)) {
      request.log.warn({ requestId }, 'request validation failed');
      const body: ErrorEnvelope = {
        success: false,
        error: {
          code: ErrorCodes.VALIDATION_ERROR,
          message: 'Request validation failed',
          details: error.validation,
        },
        requestId,
      };
      return reply.status(400).send(body);
    }

    request.log.error({ err: error, requestId }, 'unhandled error');
    const body: ErrorEnvelope = {
      success: false,
      error: {
        code: ErrorCodes.INTERNAL_ERROR,
        message: 'Internal server error',
      },
      requestId,
    };
    return reply.status(500).send(body);
  });

  app.setNotFoundHandler((request, reply) => {
    const body: ErrorEnvelope = {
      success: false,
      error: {
        code: ErrorCodes.NOT_FOUND,
        message: 'Route not found',
      },
      requestId: request.id,
    };
    return reply.status(404).send(body);
  });
}
