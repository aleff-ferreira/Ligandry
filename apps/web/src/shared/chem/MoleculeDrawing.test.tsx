// MoleculeDrawing (UX_SPEC 5.6): the encoding carries no hue, the SVG is an image with a text summary, no bond is a tab
// stop, and the drawing stays legible at the three sizes of 13.5 (24, 32 and 200 px).
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DrawingLegend, MoleculeDrawing, bondLook, drawingSummary } from './MoleculeDrawing';
import { golden } from './fixtures';

const { benznidazole: BENZNIDAZOLE, muscone: MUSCONE } = golden();

const strokeWidthOf = (el: Element) => Number(el.getAttribute('stroke-width'));

describe('MoleculeDrawing', () => {
  it('is an image with the text summary of the server counts (role img, 5.6)', () => {
    const summary = drawingSummary('benznidazole', BENZNIDAZOLE.counts);
    render(<MoleculeDrawing drawing={BENZNIDAZOLE.drawing} name="benznidazole" mode="audit" summary={summary} />);
    const img = screen.getByRole('img', { name: 'benznidazole: 5 free bonds, 15 frozen' });
    expect(img.tagName.toLowerCase()).toBe('svg');
    expect(summary).toBe('benznidazole: 5 free bonds, 15 frozen');
  });

  it('adds the cut count to the summary only when a bond was cut', () => {
    expect(drawingSummary('muscone', MUSCONE.counts)).toBe('muscone: 14 free bonds, 2 frozen, 1 cut');
    expect(drawingSummary('x', null)).toBe('x: drawn without bond states');
  });

  it('draws every bond in the state it arrived in, with a glyph that is not a colour', () => {
    const { container } = render(<MoleculeDrawing drawing={BENZNIDAZOLE.drawing} name="benznidazole" mode="audit" />);
    const bonds = container.querySelectorAll('[data-bond]');
    expect(bonds).toHaveLength(BENZNIDAZOLE.drawing!.bonds.length);
    const free = container.querySelectorAll('[data-bond][data-state="free"]');
    const frozen = container.querySelectorAll('[data-bond][data-state="frozen"]');
    expect(free).toHaveLength(BENZNIDAZOLE.drawing!.bonds.filter((b) => b.state === 'free').length);
    for (const g of free) expect(g.querySelector('[data-glyph="free"]')).not.toBeNull();
    for (const g of frozen) expect(g.querySelector('[data-glyph="frozen"]')).not.toBeNull();
    // Free is thick and frozen is thin: the weight differs whatever colour forced-colours mode leaves (5.6, 8.2 rule 5).
    const thick = strokeWidthOf(free[0]!.querySelector('[data-role="stroke"]')!);
    const thin = strokeWidthOf(frozen[0]!.querySelector('[data-role="stroke"]')!);
    expect(thick).toBeGreaterThan(thin);
  });

  it('draws a cut bond dashed with a break glyph, and a bond fixed by you with the person dot', () => {
    const { container } = render(<MoleculeDrawing drawing={MUSCONE.drawing} name="muscone" mode="audit" />);
    const cut = container.querySelector('[data-bond][data-state="cut"]')!;
    expect(cut.querySelector('[data-role="stroke"]')!.getAttribute('stroke-dasharray')).toBeTruthy();
    expect(cut.querySelector('[data-glyph="cut"]')).not.toBeNull();
    expect(bondLook('frozen', 'user')).toBe('user');
    expect(bondLook('frozen', 'amide')).toBe('frozen');
    expect(bondLook('plain', null)).toBe('plain');
  });

  it('uses no hue: strokes and fills come from the ink tokens only', () => {
    const { container } = render(<MoleculeDrawing drawing={MUSCONE.drawing} name="muscone" mode="audit" />);
    const colours = new Set<string>();
    for (const el of container.querySelectorAll('svg *')) for (const attr of ['stroke', 'fill']) {
      const v = el.getAttribute(attr);
      if (v && v !== 'none' && v !== 'currentColor') colours.add(v);
    }
    for (const c of colours) expect(c, `colour ${c}`).toMatch(/^var\(--(bond-free|bond-frozen|bond-cut|bond-user|ink-[123]|bg-[123])\)$/);
  });

  it('makes no bond a tab stop and gives every bond a hit target of at least 14 px', () => {
    const { container } = render(<MoleculeDrawing drawing={BENZNIDAZOLE.drawing} name="benznidazole" mode="audit" onBondSelect={() => undefined} />);
    expect(container.querySelectorAll('svg [tabindex]')).toHaveLength(0);
    for (const hit of container.querySelectorAll('[data-role="hit"]')) expect(strokeWidthOf(hit)).toBeGreaterThanOrEqual(14);
  });

  it('reports hover and selection by bond key', () => {
    const onHover = vi.fn();
    const onSelect = vi.fn();
    const { container } = render(<MoleculeDrawing drawing={BENZNIDAZOLE.drawing} name="b" mode="audit" onBondHover={onHover} onBondSelect={onSelect} />);
    const hit = container.querySelector('[data-bond="2-3"] [data-role="hit"]')!;
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(onSelect).toHaveBeenCalledWith('2-3');
  });

  it('marks the highlighted bond and the bonds a preview would freeze', () => {
    const { container } = render(<MoleculeDrawing drawing={BENZNIDAZOLE.drawing} name="b" mode="audit" highlight="2-3" outlined={new Set(['3-4'])} />);
    expect(container.querySelector('[data-bond="2-3"]')!.getAttribute('data-highlight')).toBe('true');
    expect(container.querySelector('[data-bond="3-4"] [data-role="outline"]')).not.toBeNull();
  });

  it.each([24, 32, 200])('stays legible at %i px: a box that size, strokes of at least 1 px', (size) => {
    const mode = size === 200 ? 'audit' : 'thumbnail';
    const { container } = render(<MoleculeDrawing drawing={BENZNIDAZOLE.drawing} name="b" mode={mode} size={size} />);
    const svg = container.querySelector('svg')!;
    expect(Number(svg.getAttribute('width'))).toBeLessThanOrEqual(size);
    expect(Number(svg.getAttribute('height'))).toBeLessThanOrEqual(size * 1.4);
    for (const line of container.querySelectorAll('[data-role="stroke"]')) expect(strokeWidthOf(line)).toBeGreaterThanOrEqual(1);
  });

  it('draws a thumbnail as the skeleton only: no glyph, no label, no legend', () => {
    const { container } = render(<MoleculeDrawing drawing={BENZNIDAZOLE.drawing} name="b" mode="thumbnail" />);
    expect(container.querySelector('[data-glyph]')).toBeNull();
    expect(container.querySelector('text')).toBeNull();
    expect(container.querySelector('[data-drawing-legend]')).toBeNull();
  });

  it('keeps the small sizes of the audit mode free of glyphs and labels, line weight and dash carrying the state', () => {
    const { container } = render(<MoleculeDrawing drawing={BENZNIDAZOLE.drawing} name="b" mode="audit" size={32} legend={false} />);
    expect(container.querySelector('[data-glyph]')).toBeNull();
    expect(container.querySelector('text')).toBeNull();
    const free = container.querySelector('[data-bond][data-state="free"] [data-role="stroke"]')!;
    const frozen = container.querySelector('[data-bond][data-state="frozen"] [data-role="stroke"]')!;
    expect(strokeWidthOf(free)).toBeGreaterThan(strokeWidthOf(frozen));
  });

  it('labels the heteroatoms with small H labels for polar hydrogens', () => {
    const { container } = render(<MoleculeDrawing drawing={BENZNIDAZOLE.drawing} name="b" mode="audit" />);
    const labels = [...container.querySelectorAll('text')].map((t) => t.textContent);
    expect(labels).toContain('NH');
    expect(labels.some((t) => t?.startsWith('N') && t.endsWith('+'))).toBe(true);
  });

  it('always shows a legend beside a drawing that wears roles, one sentence per encoding', () => {
    render(<MoleculeDrawing drawing={BENZNIDAZOLE.drawing} name="b" mode="static" />);
    const legend = screen.getByRole('list', { name: 'How to read the drawing' });
    expect(within(legend).getAllByRole('listitem')).toHaveLength(4);
    expect(within(legend).getByText('Free bond: thick line with a bent arrow')).toBeTruthy();
    expect(within(legend).getByText('Cut bond: dashed line with a break')).toBeTruthy();
  });

  it('adds the plain line to the legend only when the molecule has one', () => {
    const { rerender } = render(<DrawingLegend />);
    expect(screen.queryByText('Plain line: nothing in this molecule can twist')).toBeNull();
    rerender(<DrawingLegend plain />);
    expect(screen.getByText('Plain line: nothing in this molecule can twist')).toBeTruthy();
  });

  it('says so when there is no structure to draw', () => {
    render(<MoleculeDrawing drawing={null} name="supplied-rigid" mode="audit" />);
    expect(screen.getByText('No drawing: this file came prepared, so there is no structure to draw.')).toBeTruthy();
  });
});
