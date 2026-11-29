export function deliveryIdempotencyKey(challengeId: string, codeVersion: number): string {
  return `otp:${challengeId}:v${codeVersion}`;
}
