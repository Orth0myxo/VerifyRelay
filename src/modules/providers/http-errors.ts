import type { ProviderSendResult } from './types.js';

export function classifyHttpFailure(
  status: number,
  code: string,
  message: string,
): ProviderSendResult {
  if (status === 408 || status === 429 || status >= 500) {
    return { outcome: 'transient_error', code, message };
  }
  if (status >= 400) {
    return { outcome: 'permanent_error', code, message };
  }
  return { outcome: 'unknown', code, message };
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Provider request failed';
}

export function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}
