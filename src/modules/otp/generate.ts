import { randomInt } from 'node:crypto';

export const MIN_OTP_LENGTH = 4;
export const MAX_OTP_LENGTH = 10;
export const DEFAULT_OTP_LENGTH = 6;

export function generateOtp(length: number = DEFAULT_OTP_LENGTH): string {
  if (!Number.isInteger(length) || length < MIN_OTP_LENGTH || length > MAX_OTP_LENGTH) {
    throw new RangeError(
      `OTP length must be an integer between ${MIN_OTP_LENGTH} and ${MAX_OTP_LENGTH}`,
    );
  }

  const upperBound = 10 ** length;
  return randomInt(0, upperBound).toString().padStart(length, '0');
}
