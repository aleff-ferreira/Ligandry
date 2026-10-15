import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { csvList, decodeFilters, decodeSearch, encodeFilters, encodeSearch } from './url-state';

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
