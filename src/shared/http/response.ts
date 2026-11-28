export interface SuccessEnvelope<T> {
  success: true;
  data: T;
  requestId: string;
}

export interface ErrorEnvelope {
  success: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
  requestId: string;
}

export type ApiEnvelope<T> = SuccessEnvelope<T> | ErrorEnvelope;

export function success<T>(data: T, requestId: string): SuccessEnvelope<T> {
  return { success: true, data, requestId };
}

export function failure(
  code: string,
  message: string,
  requestId: string,
  details?: unknown,
): ErrorEnvelope {
  return {
    success: false,
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
    requestId,
  };
}
