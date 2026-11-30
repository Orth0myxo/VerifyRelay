import { describe, expect, it } from 'vitest';
import { maskDestination } from '../../../../src/modules/otp/masking.js';

describe('maskDestination', () => {
  it('keeps only the last four characters for long destinations', () => {
    expect(maskDestination('+2348000000000')).toBe('+*********0000');
    expect(maskDestination('+2348000000000')).not.toContain('234800000');
  });

  it('always hides at least one character', () => {
    expect(maskDestination('1234')).toBe('*234');
    expect(maskDestination('123')).toBe('*23');
    expect(maskDestination('1')).toBe('*');
    expect(maskDestination('+1234')).toBe('+*234');
  });

  it('handles Telegram chat ids and empty values', () => {
    expect(maskDestination('123456789')).toBe('*****6789');
    expect(maskDestination('')).toBe('');
    expect(maskDestination('+')).toBe('+*');
  });
});
