// How a NumberField reads what was typed (UX_SPEC 8.13: the U+2212 minus and grouping separators are accepted, nothing else is guessed).
//
// The interface prints numbers with a point (en-US), but the people who use it type what their own keyboard layout gives them: 0,375 in Brazil,
// Germany or France. A reader that drops every comma turns 0,375 into 375 and 2,5 into 25: valid numbers, in range, written to the draft and the
// sealed record as chosen. So nothing is dropped; each comma and each space is read by a rule that has only one answer, or the text is refused:
//
//   a comma that cannot be a thousands separator is the decimal mark     0,375  1,5  12,34  1234,5
//   a comma that could be either is refused, naming both readings        1,234  12,345  (1.234 or 1234?)
//   a separator is a thousands separator only in exact groups of three,
//   after one to three digits that do not start with zero                1,234,567  1,234.5  1.234,5  1 234,5
//   anything else with a comma or a space inside is not a number         1,2,3  1 5  12,34,56
//
// A point stays a decimal mark (the interface's own), so 1.234 is 1.234. An exponent is read after a plain mantissa: 1e-3, 2.5E4.

export type NumberReading =
  /** Nothing to read yet: no text, or only a sign or a separator. */
  | { kind: 'empty' }
  /** A number; `reformatted` says that a comma or a grouping space had to be interpreted to get it, so the field can show how it was read. */
  | { kind: 'value'; value: number; reformatted: boolean }
  /** One comma between a group of one to three digits and exactly three more (1,234): a decimal comma or a thousands separator. Both readings, signed. */
  | { kind: 'ambiguous'; decimal: number; whole: number }
  /** Not a number. */
  | { kind: 'bad' };

const BAD: NumberReading = { kind: 'bad' };
/** One to three digits, then groups of exactly three, each preceded by the separator; the first digit is not zero (a thousands group never starts a number with 0). */
const COMMA_GROUPED = /^[1-9]\d{0,2}(?:,\d{3})+$/;
const DOT_GROUPED = /^[1-9]\d{0,2}(?:\.\d{3})+$/;
/** A space (also the no-break and narrow no-break spaces some locales print) between exact groups of three, optionally followed by a decimal mark and digits. */
const SPACE_GROUPED = /^\d{1,3}(?:\s\d{3})+(?:[.,]\d*)?$/;

const count = (text: string, mark: string): number => text.split(mark).length - 1;
const finite = (value: number): number | null => (Number.isFinite(value) ? (value === 0 ? 0 : value) : null);

export function readNumber(text: string): NumberReading {
  const signed = /^([+-]?)([\s\S]*)$/.exec(text.trim().replace(/−/g, '-'));
  const sign = signed?.[1] === '-' ? -1 : 1;
  let body = signed?.[2] ?? '';
  if (body === '' || body === '.' || body === ',') return { kind: 'empty' };

  // An exponent (1e-3, 2.5E4), the way a very small or very large setting is written: a plain mantissa (digits and one point) and a whole-number exponent.
  // A comma or a space is read only in a number without one; `1e` and `1e-` are not finished and are not numbers yet.
  const scientific = /^(\d+\.?\d*|\.\d+)[eE]([+-]?\d+)$/.exec(body);
  if (scientific) {
    const n = finite(sign * Number(`${scientific[1]}e${scientific[2]}`));
    return n === null ? BAD : { kind: 'value', value: n, reformatted: false };
  }

  let reformatted = false;
  if (/\s/.test(body)) {
    if (!SPACE_GROUPED.test(body)) return BAD;
    body = body.replace(/\s/g, '');
    reformatted = true;
  }
  if (!/^[\d.,]+$/.test(body)) return BAD;

  const commas = count(body, ',');
  const dots = count(body, '.');
  const value = (digits: string, comma: boolean): NumberReading => {
    const n = finite(sign * Number(digits));
    return n === null ? BAD : { kind: 'value', value: n, reformatted: reformatted || comma };
  };

  if (commas === 0) {
    // Digits, optionally with one point: 5  5.  .5  1.5 (the interface's own notation).
    return dots <= 1 ? value(body, false) : BAD;
  }

  if (dots === 0) {
    if (commas === 1) {
      const [head = '', tail = ''] = body.split(',');
      // 1,234 and 12,345: a decimal comma or a thousands separator, and no way to tell which. 0,375 is a decimal comma: a thousands group never starts with 0.
      if (tail.length === 3 && /^[1-9]\d{0,2}$/.test(head)) {
        const decimal = finite(sign * Number(`${head}.${tail}`));
        const whole = finite(sign * Number(head + tail));
        return decimal === null || whole === null ? BAD : { kind: 'ambiguous', decimal, whole };
      }
      return value(`${head || '0'}.${tail}`, true);
    }
    // 1,234,567: two or more commas can only be thousands separators, and only in exact groups.
    return COMMA_GROUPED.test(body) ? value(body.replace(/,/g, ''), true) : BAD;
  }

  // Both marks (1,234.5  1.234,5): the last one is the decimal mark, the other must group the part before it in exact threes.
  const decimalMark = body.lastIndexOf('.') > body.lastIndexOf(',') ? '.' : ',';
  const groupMark = decimalMark === '.' ? ',' : '.';
  const at = body.lastIndexOf(decimalMark);
  const whole = body.slice(0, at);
  const fraction = body.slice(at + 1);
  if (whole.includes(decimalMark) || !(groupMark === ',' ? COMMA_GROUPED : DOT_GROUPED).test(whole) || !/^\d*$/.test(fraction)) return BAD;
  return value(`${whole.split(groupMark).join('')}.${fraction || '0'}`, true);
}

/** Typed text as a number: `null` for nothing yet, `NaN` for text that is not a number or is ambiguous (see `readNumber` for the reason). */
export function parseNumberText(text: string): number | null {
  const reading = readNumber(text);
  if (reading.kind === 'empty') return null;
  return reading.kind === 'value' ? reading.value : Number.NaN;
}
