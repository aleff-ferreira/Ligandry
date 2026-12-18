import { describe, expect, it } from 'vitest';
import forbidden from '../../../test/lint-fixtures/forbidden.json';
import './domains/all';
import { catalogue, copy, copyCode, glossary } from './index';

describe('message catalogue loader (UX_SPEC 9.4)', () => {
  it('interpolates placeholders and chooses plural forms', () => {
    expect(copy('ui.home.rule.2.title', { component: 'GNINA', percent: '43%' })).toBe('Installing GNINA: 43%');
    expect(copy('ui.topbar.needs_you', { count: 1 })).toBe('1 needs you');
    expect(copy('ui.topbar.needs_you', { count: 2 })).toBe('2 need you');
  });
  it('resolves server codes by domain and field', () => {
    expect(copyCode('install', 'S47', 'title')).toBe('Your disk is full');
    expect(copyCode('install', 'NOPE', 'title', undefined, 'fallback')).toBe('fallback');
  });
  it('lists the 66 glossary terms of Appendix A.5, the 9 that the settings pages explain in their labels and the 6 that the CABS-flex pages explain', () => {
    const ids = glossary().map((t) => t.id);
    expect(ids).toHaveLength(81);
    for (const id of ['rmsf', 'annealing', 'replicas', 'ensemble', 'radius_of_gyration', 'native_contacts']) expect(ids).toContain(id);
    // The nine added by the settings pattern (UX_SPEC 4.4: a label explains its own term, in one plain sentence).
    for (const id of ['padding', 'ph', 'hydrogens', 'nrun', 'heuristics', 'lsmet', 'nev', 'cnn_scoring', 'autobox_add']) expect(ids).toContain(id);
  });
  it('contains no forbidden copy (1.3): no exclamation marks, no forbidden phrases, no emoji, no previous interface name', () => {
    // The phrases themselves live in test/lint-fixtures/forbidden.json so this file passes the same scan (HT02).
    const previousName = forbidden.previous_interface;
    const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    // An entry is a string, a plural object, or the fixes of a code (`{id, label, kind}` rows): flatten to strings.
    const strings = (value: unknown): string[] =>
      typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
    for (const [id, entry] of Object.entries(catalogue)) {
      for (const text of strings(entry)) {
        expect(text, id).not.toMatch(/!/);
        for (const phrase of forbidden.copy) expect(text, id).not.toContain(phrase);
        for (const flag of forbidden.converter_flags) expect(text, id).not.toContain(flag);
        expect(text, id).not.toMatch(emoji);
        expect(text, id).not.toContain(previousName);
        expect(text, id).not.toContain(previousName.replace('_', ' '));
        // "Rigid" as a label names the mode only as "Rigid body (your choice)"; lowercase prose may say "held rigid".
        for (const m of text.matchAll(/Rigid\b/g)) {
          expect(text.slice(m.index), id).toMatch(/^Rigid body \(your choice\)|^RIGID BODY \(your choice\)/i);
        }
      }
    }
  });
});
