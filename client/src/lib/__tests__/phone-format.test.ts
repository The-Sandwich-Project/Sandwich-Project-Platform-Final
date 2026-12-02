import { describe, it, expect } from '@jest/globals';
import { formatPhoneDisplay } from '../phone-format';

describe('formatPhoneDisplay', () => {
  it.each([
    ['4045551234', '(404) 555-1234'],
    ['404-555-1234', '(404) 555-1234'],
    ['404.555.1234', '(404) 555-1234'],
    ['(404)555-1234', '(404) 555-1234'],
    ['+14045551234', '(404) 555-1234'],
    ['1 404 555 1234', '(404) 555-1234'],
    ['404-555-1234 x12', '(404) 555-1234 x12'],
    ['404-555-1234 ext. 7', '(404) 555-1234 x7'],
  ])('formats %s', (input, expected) => {
    expect(formatPhoneDisplay(input)).toBe(expected);
  });

  it.each([
    ['+44 20 7946 0958'],
    ['+45 32 12 34 56'],
    ['+4532123456'],
    ['555-1234'],
    ['404-555-1234 or 678-555-9876'],
    ['call office'],
  ])('leaves %s unchanged', (input) => {
    expect(formatPhoneDisplay(input)).toBe(input);
  });

  it('returns empty string for missing values', () => {
    expect(formatPhoneDisplay(null)).toBe('');
    expect(formatPhoneDisplay(undefined)).toBe('');
    expect(formatPhoneDisplay('  ')).toBe('');
  });
});
