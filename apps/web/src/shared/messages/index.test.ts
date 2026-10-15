import { describe, expect, it } from 'vitest';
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
  it('lists the 66 glossary terms of Appendix A.5', () => {
    expect(glossary()).toHaveLength(66);
  });
  it('contains no forbidden copy (1.3): no exclamation marks, no Oops, no Are you sure, no emoji, no previous interface name', () => {
    const previousName = ['VS', 'UI'].join('_');
    const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    for (const [id, entry] of Object.entries(catalogue)) {
      const texts = typeof entry === 'string' ? [entry] : Object.values(entry);
      for (const text of texts) {
        expect(text, id).not.toMatch(/!/);
        expect(text, id).not.toMatch(/\bOops\b/);
        expect(text, id).not.toMatch(/Are you sure/);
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
