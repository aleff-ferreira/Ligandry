// The signed counts and decimals of the flexibility pages: a minus sign only where a digit remains (F246). -0.04 at one decimal is 0.0, not −0.0.
import { describe, expect, it } from 'vitest';
import { MINUS } from '../lib';
import { signed, signedDecimal } from './reasons';

describe('signed', () => {
  it('writes + and U+2212 in front of a count, and nothing in front of zero', () => {
    expect(signed(8)).toBe('+8');
    expect(signed(-5)).toBe(`${MINUS}5`);
    expect(signed(0)).toBe('0');
    expect(signed(1204)).toBe('+1,204');
  });
  it('does not sign a count that rounds to zero', () => {
    expect(signed(-0.4)).toBe('0');
    expect(signed(0.4)).toBe('0');
    expect(signed(0.5)).toBe('+1');
    expect(signed(-0.5)).toBe(`${MINUS}1`);
  });
});

describe('signedDecimal', () => {
  it('writes + and U+2212 in front of a decimal', () => {
    expect(signedDecimal(2.4, 1)).toBe('+2.4');
    expect(signedDecimal(-1.2, 1)).toBe(`${MINUS}1.2`);
    expect(signedDecimal(0, 1)).toBe('0.0');
  });
  it('does not sign a decimal that rounds to zero: -0.04 at one decimal is 0.0', () => {
    expect(signedDecimal(-0.04, 1)).toBe('0.0');
    expect(signedDecimal(0.04, 1)).toBe('0.0');
    expect(signedDecimal(-0.04, 2)).toBe(`${MINUS}0.04`);
    expect(signedDecimal(0.05, 1)).toBe('+0.1');
  });
});
