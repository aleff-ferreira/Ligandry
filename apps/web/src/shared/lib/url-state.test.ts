import { describe, expect, it } from 'vitest';
import { z } from './zod';
import { csvList, decodeFilters, decodeSearch, encodeFilters, encodeSearch, type Filter } from './url-state';

const schema = z.object({
  q: z.string().default(''),
  sort: z.enum(['rank', 'name']).default('rank'),
  cols: csvList.default(['rank', 'name']),
  f: z.string().default(''),
});

describe('url-state (UX_SPEC 2.4)', () => {
  it('round-trips filters through the DSL', () => {
    const text = 'adg.dg<=-7;fb:0..31;status=done';
    const { filters, ignored } = decodeFilters(text);
    expect(ignored).toBe(0);
    expect(encodeFilters(filters)).toBe(text);
  });
  it('ignores filters it does not know, keeps the rest, and counts them', () => {
    const { filters, ignored } = decodeFilters('fb:0..31;??nonsense;bad field<=1');
    expect(filters).toHaveLength(1);
    expect(ignored).toBe(2);
  });
  it('decodes totally: a bad key degrades to its default without discarding the others', () => {
    const { value, ignored } = decodeSearch(schema, { v: '1', q: 'benz', sort: 'size', cols: 'rank,name,adg.dg', stray: '1' });
    expect(value.q).toBe('benz');
    expect(value.sort).toBe('rank');
    expect(value.cols).toEqual(['rank', 'name', 'adg.dg']);
    expect(ignored).toEqual(['sort', 'stray']);
  });
  it('treats a different version as stale and ignores every key', () => {
    const { value, ignored } = decodeSearch(schema, { v: '0', q: 'x', sort: 'name' });
    expect(value.q).toBe('');
    expect(ignored).toEqual(['q', 'sort']);
  });
  it('encodes with the version prefix and without defaults', () => {
    expect(encodeSearch(schema, { q: 'benz', sort: 'rank', cols: ['rank', 'name'] })).toEqual({ v: '1', q: 'benz' });
  });
});

// F250: decoding is total only if what was encoded can be decoded. A text filter with ';' in it was cut in two on reload (the second half counted as a filter this
// version does not know), a bound that String() writes with an exponent (1e-7) failed the number pattern and dropped the whole filter, and a value that
// begins with '=' after '<' read back as '<='. A reloaded or shared results URL then showed a wider set than the filter described, with an untrue notice.
const roundTrip = (filters: Filter[]) => {
  const text = encodeFilters(filters);
  return { text, ...decodeFilters(text) };
};

describe('url-state filters survive a round trip', () => {
  it('keeps a text value that contains the separator', () => {
    const filters: Filter[] = [{ field: 'name', op: '~', value: 'a;b' }];
    const back = roundTrip(filters);
    expect(back.text).toBe('name~a%3Bb');
    expect(back.filters).toEqual(filters);
    expect(back.ignored).toBe(0);
  });

  it('keeps the escape character itself, and a value that looks like an escape', () => {
    for (const value of ['100%', '%3B', '%25', 'a%3Bb;c', '%']) {
      const filters: Filter[] = [{ field: 'name', op: '=', value }];
      expect(roundTrip(filters).filters).toEqual(filters);
    }
  });

  it('keeps a value that begins with = after < or >, which would read back as <= or >=', () => {
    for (const op of ['<', '>', '=', '~'] as const) {
      const filters: Filter[] = [{ field: 'dg', op, value: '=5' }];
      const back = roundTrip(filters);
      expect(back.filters).toEqual(filters);
      expect(back.ignored).toBe(0);
    }
  });

  it('keeps the other characters of the DSL inside a value: colon, tilde, angle brackets, dots, spaces', () => {
    for (const value of ['a:b', 'a~b', 'a<b>c', '1..2', 'x:1..2', ' padded ', `caf${String.fromCharCode(0xe9)}`, 'a=b']) {
      const filters: Filter[] = [{ field: 'name', op: '~', value }];
      expect(roundTrip(filters).filters).toEqual(filters);
    }
  });

  it('keeps a range bound that is written with an exponent', () => {
    const filters: Filter[] = [
      { field: 'dg', min: 1e-7, max: null },
      { field: 'ki', min: null, max: 1.5e21 },
      { field: 'x', min: -2.5e-10, max: 3e5 },
      { field: 'y', min: -9, max: -6.5 },
    ];
    const back = roundTrip(filters);
    expect(back.filters).toEqual(filters);
    expect(back.ignored).toBe(0);
  });

  it('still reads the URLs of the old format the same way', () => {
    expect(decodeFilters('adg.dg<=-7;fb:0..31;status=done;mw:..500;x:1e-7..').filters).toEqual([
      { field: 'adg.dg', op: '<=', value: '-7' },
      { field: 'fb', min: 0, max: 31 },
      { field: 'status', op: '=', value: 'done' },
      { field: 'mw', min: null, max: 500 },
      { field: 'x', min: 1e-7, max: null },
    ]);
    // A hand-written value with a bare ';' is still two parts, and the part that is not a filter is counted, not guessed.
    const cut = decodeFilters('name~a;b');
    expect(cut.filters).toEqual([{ field: 'name', op: '~', value: 'a' }]);
    expect(cut.ignored).toBe(1);
    expect(decodeFilters('dg:1e..').ignored).toBe(1);
    expect(decodeFilters('dg:..2e-').ignored).toBe(1);
  });

  it('decodes what it encodes for any filter: 600 generated lists, seeded', () => {
    let seed = 20261205;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const pick = <T,>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
    const fields = ['dg', 'adg.dg', 'name', 'fb', 'status', 'x_1', 'GN.cnn'] as const;
    const ops = ['<=', '>=', '<', '>', '=', '~'] as const;
    // Non-ASCII characters by code point: the glyph check (HT16) reads every character of src/**.
    const accent = String.fromCharCode(0xe9);
    const cjk = String.fromCharCode(0x4e2d);
    const pool = ['a', 'Z', '7', ' ', ';', '%', '=', '<', '>', '~', ':', '.', '..', '-', '+', 'e', accent, cjk, '3B', '%3B', '\n'];
    const number = (): number => {
      const kind = Math.floor(next() * 5);
      const mantissa = Math.round((next() - 0.5) * 2000) / 10;
      let n: number;
      if (kind === 0) n = Math.round(mantissa);
      else if (kind === 1) n = mantissa;
      else if (kind === 2) n = mantissa * 10 ** -Math.floor(next() * 12);
      else if (kind === 3) n = mantissa * 10 ** Math.floor(next() * 24);
      else n = Number(`${Math.floor(next() * 9) + 1}e-${Math.floor(next() * 20)}`);
      return n + 0; // not minus zero, which prints as 0 and compares unequal to it
    };
    for (let i = 0; i < 600; i += 1) {
      const filters: Filter[] = [];
      for (let n = Math.floor(next() * 4) + 1; n > 0; n -= 1) {
        if (next() < 0.4) {
          const open = Math.floor(next() * 4);
          filters.push({ field: pick(fields), min: open === 1 || open === 3 ? null : number(), max: open === 2 || open === 3 ? null : number() });
        } else {
          let value = '';
          for (let k = Math.floor(next() * 6) + 1; k > 0; k -= 1) value += pick(pool);
          filters.push({ field: pick(fields), op: pick(ops), value });
        }
      }
      const back = roundTrip(filters);
      expect(back.ignored, encodeFilters(filters)).toBe(0);
      expect(back.filters, encodeFilters(filters)).toEqual(filters);
    }
  });
});
