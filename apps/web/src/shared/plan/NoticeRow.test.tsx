// F330: a notice about molecules names them. The server sends `ligands` (the first names, at most fifty) and `count` (how many molecules the notice groups); a person answers
// a notice about molecules by seeing which ones.
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fixMeta } from './hooks';
import { NoticeRow } from './NoticeRow';
import { planFixtures as f } from './index';

const row = (extra: Record<string, unknown>) => render(<ul><NoticeRow notice={f.notice('X-HIGH-TORSIONS', 'heads_up', '41 molecules have 16+ free bonds', extra as never)} /></ul>);

describe('NoticeRow: the molecules a notice is about', () => {
  it('names up to five of them, and counts the rest from the notice\'s own count', () => {
    const { container } = row({ ligands: ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'], count: 41 });
    expect(container.querySelector('[data-notice-ligands]')?.textContent).toBe('Molecules: m1, m2, m3, m4, m5 and 36 more');
  });

  it('names all of them when there are five or fewer', () => {
    const { container } = row({ ligands: ['sc74020_init', 'other'], count: 2 });
    expect(container.querySelector('[data-notice-ligands]')?.textContent).toBe('Molecules: sc74020_init, other');
  });

  it('counts at least the names it was given when the count is missing or smaller', () => {
    const { container } = row({ ligands: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] });
    expect(container.querySelector('[data-notice-ligands]')?.textContent).toBe('Molecules: a, b, c, d, e and 3 more');
  });

  it('says nothing about molecules for a notice that names none', () => {
    const { container } = row({});
    expect(container.querySelector('[data-notice-ligands]')).toBeNull();
    expect(screen.getByText('41 molecules have 16+ free bonds')).toBeTruthy();
  });
});

describe('fixMeta: an applied fix is a settings edit that Undo can name', () => {
  it('is named in the fix\'s own words, per fix, and knows the part of the draft it edits', () => {
    expect(fixMeta({ id: 'retype_na', label: 'Retype 2 nitrogens to N', patch: [{ op: 'add', path: '/molecules/retype_rule', value: 'recommended' }] })).toEqual({ label: 'Retype 2 nitrogens to N', setting: 'fix:retype_na', step: 'molecules' });
    expect(fixMeta({ id: 'heur', label: 'Switch the automatic budget off', patch: [{ op: 'replace', path: '/engines/0/params/heuristics', value: false }] })).toMatchObject({ step: 'engines', setting: 'fix:heur' });
    // A patch that is not in a step's part of the draft carries no step.
    expect(fixMeta({ id: 'x', label: 'X', patch: [{ op: 'add', path: '/decisions/x', value: 1 }] })).toEqual({ label: 'X', setting: 'fix:x' });
    expect(fixMeta({ id: 'y', label: 'Y' })).toEqual({ label: 'Y', setting: 'fix:y' });
  });
});
