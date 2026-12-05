// The way a NumberField reads typed text (F239). The interface prints numbers with a point (en-US) but the people who use it type what their own
// keyboard layout gives them: 0,375 in Brazil, Germany and France. The old reader dropped every comma and glued the digits together, so
// 0,375 became 375 and 2,5 became 25, valid numbers that no message ever questioned. Rules, none of them a guess:
//   a comma that cannot be a thousands separator is the decimal mark (0,375  1,5  12,34  1234,5);
//   a comma that could be either (1,234  12,345) is refused, and the message names both readings;
//   a separator is a thousands separator only in exact groups of three after one to three digits (1,234,567  1,234.5  1.234,5  1 234,5);
//   anything else with a comma or a space inside is not a number.
// The odd characters are written with their code points: the glyph check (HT16) reads every character of src/**.
import { describe, expect, it } from 'vitest';
import { parseNumberText, readNumber } from './numberText';

const MINUS = String.fromCharCode(0x2212);
const NO_BREAK_SPACE = String.fromCharCode(0xa0);
const NARROW_NO_BREAK_SPACE = String.fromCharCode(0x202f);
const ARABIC_INDIC_THREE = String.fromCharCode(0x663);

const value = (text: string) => parseNumberText(text);

describe('plain numbers', () => {
  it('reads digits with an optional sign, the true minus and a point', () => {
    expect(value('5')).toBe(5);
    expect(value('-5')).toBe(-5);
    expect(value(`${MINUS}5`)).toBe(-5);
    expect(value('+5')).toBe(5);
    expect(value('  5  ')).toBe(5);
    expect(value('007')).toBe(7);
    expect(value('1.5')).toBe(1.5);
    expect(value('0.375')).toBe(0.375);
    expect(value('1.234')).toBe(1.234);
    expect(value('-0.5')).toBe(-0.5);
    expect(value(`${MINUS}1.25`)).toBe(-1.25);
  });

  it('accepts what a person has typed so far: a point at the end, a point at the start', () => {
    expect(value('5.')).toBe(5);
    expect(value('-5.')).toBe(-5);
    expect(value('.5')).toBe(0.5);
    expect(value('-.5')).toBe(-0.5);
  });

  it('calls nothing a number, and not an error, while there is nothing but a sign or a separator', () => {
    for (const text of ['', '   ', '-', MINUS, '+', '.', ',', '-.', '-,']) expect(value(text)).toBeNull();
  });

  it('refuses text that is not a number', () => {
    for (const text of ['abc', '1a', 'a1', '1-2', '--5', '5-', '+-5', '1.2.3', '..5', '1e', 'Infinity', 'NaN', '0x10', ARABIC_INDIC_THREE, '1/2', '5%']) {
      expect(Number.isNaN(value(text) as number), text).toBe(true);
    }
  });

  it('does not turn minus zero into a number that prints as 0 and compares unequal to 0', () => {
    expect(Object.is(value('-0'), 0)).toBe(true);
    expect(Object.is(value('-0,0'), 0)).toBe(true);
  });
});

describe('a decimal comma', () => {
  it.each([
    ['0,375', 0.375],
    ['1,5', 1.5],
    ['2,5', 2.5],
    ['12,34', 12.34],
    ['1,2345', 1.2345],
    ['1234,5', 1234.5],
    ['1234,567', 1234.567],
    ['0,5', 0.5],
    [',5', 0.5],
    ['5,', 5],
    ['-0,5', -0.5],
    [`${MINUS}1,5`, -1.5],
    ['+1,5', 1.5],
  ])('is the decimal mark when it cannot be a thousands separator: %s -> %s', (text, expected) => {
    expect(value(text)).toBe(expected);
    const reading = readNumber(text);
    expect(reading.kind).toBe('value');
    if (reading.kind === 'value') expect(reading.reformatted).toBe(true);
  });

  it('is not marked as reformatted when the text has no comma and no grouping space', () => {
    const reading = readNumber('0.375');
    expect(reading.kind === 'value' && reading.reformatted).toBe(false);
  });
});

describe('a comma that could be either', () => {
  it.each([
    ['1,234', 1.234, 1234],
    ['12,345', 12.345, 12345],
    ['123,456', 123.456, 123456],
    ['999,999', 999.999, 999999],
    ['-1,234', -1.234, -1234],
    [`${MINUS}2,500`, -2.5, -2500],
    ['1,000', 1, 1000],
  ])('is refused, and both readings are named: %s is %s or %s', (text, decimal, whole) => {
    expect(Number.isNaN(value(text) as number)).toBe(true);
    expect(readNumber(text)).toEqual({ kind: 'ambiguous', decimal, whole });
  });

  it('is not ambiguous when a leading zero rules out thousands: 0,375 is 0.375', () => {
    expect(value('0,375')).toBe(0.375);
    expect(value('0,500')).toBe(0.5);
  });
});

describe('thousands separators in exact groups of three', () => {
  it.each([
    ['1,234,567', 1234567],
    ['12,345,678', 12345678],
    ['123,456,789', 123456789],
    ['1,234,567.89', 1234567.89],
    ['1,234.5', 1234.5],
    ['12,345.678', 12345.678],
    ['1,234.', 1234],
    ['1.234,5', 1234.5],
    ['1.234.567,89', 1234567.89],
    ['12.345,678', 12345.678],
    ['1 234', 1234],
    ['12 345 678', 12345678],
    ['1 234,5', 1234.5],
    ['1 234.5', 1234.5],
    [`1${NO_BREAK_SPACE}234`, 1234],
    [`1${NARROW_NO_BREAK_SPACE}234,5`, 1234.5],
    ['-1,234,567', -1234567],
    [`${MINUS}1.234,5`, -1234.5],
  ])('%s is %s', (text, expected) => {
    expect(value(text)).toBe(expected);
  });

  it('refuses groups that are not exact, a group that starts with zero, and a separator of one kind after the other', () => {
    for (const text of ['1,2,3', '12,34,56', '1,23,456', '1,234,56', '1234,567,890', '0,234,567', '1,234.567,8', '1.5,5', '1,234,567,', '1.234.567', '1 5', '12 34', '1  234', '1 2 3', '1 ,5', '1, 5', '1 234 56', ',,5', '1,,5']) {
      expect(Number.isNaN(value(text) as number), text).toBe(true);
      expect(readNumber(text).kind, text).toBe('bad');
    }
  });
});

// F251: a very small or very large setting is written with an exponent. It was refused ("Enter a number") after the draft had already taken the digits before the e.
describe('an exponent', () => {
  it.each([
    ['1e3', 1000],
    ['1E3', 1000],
    ['2.5e-3', 0.0025],
    ['-1e-7', -1e-7],
    [`${MINUS}2e2`, -200],
    ['1e+2', 100],
    ['.5e1', 5],
    ['5.e1', 50],
    ['0e0', 0],
    ['1e1', 10],
  ])('reads %s as %s', (text, expected) => {
    expect(value(text)).toBe(expected);
    const reading = readNumber(text);
    expect(reading.kind === 'value' && reading.reformatted).toBe(false);
  });

  it('refuses an exponent that is not finished or not a whole number, a mantissa with a comma or a space, and one that overflows', () => {
    for (const text of ['1e', '1e-', '1e+', 'e5', '1e1.5', '1,5e3', '1 000e3', '1e5e5', '1e400', '--1e3', '1ee3']) {
      expect(Number.isNaN(value(text) as number), text).toBe(true);
    }
  });
});

describe('a number that cannot be represented', () => {
  it('is refused', () => {
    expect(Number.isNaN(value('9'.repeat(400)) as number)).toBe(true);
  });
});
