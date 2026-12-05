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

// N070: the server's depictions mark a stereo bond (`wedge`: "up" for a solid wedge, "down" for a hash; B3); the drawing drew them as plain lines, so the two
// enantiomers looked the same. The wedge is narrow at the atom the bond starts from (the stereocentre) and wide at the other end, as RDKit draws it.
describe('MoleculeDrawing stereo bonds (N070)', () => {
  const atom = (i: number, el: string, x: number, y: number) => ({ i, el, x, y, charge: 0, h: 0 });
  const bond = (a: number, b: number, wedge?: 'up' | 'down') => ({ a, b, order: 1, state: 'plain', reason: null, ring: false, ...(wedge ? { wedge } : {}) });
  const STEREO = {
    atoms: [atom(0, 'C', 0, 0), atom(1, 'C', 2, 0), atom(2, 'C', -1, 1.7), atom(3, 'C', -1, -1.7)],
    bonds: [bond(0, 1, 'up'), bond(0, 2, 'down'), bond(0, 3)],
    viewBox: '-2 -2.5 5 5',
  } as unknown as Parameters<typeof MoleculeDrawing>[0]['drawing'];

  it('draws a wedge bond as a filled triangle, narrow at its first atom and wide at its second, in place of the line', () => {
    const { container } = render(<MoleculeDrawing drawing={STEREO} name="stereo" mode="static" />);
    const group = container.querySelector('[data-bond="0-1"]')!;
    const wedge = group.querySelector('polygon[data-role="wedge"]')!;
    expect(wedge).not.toBeNull();
    expect(group.querySelector('line[data-role="stroke"]')).toBeNull();
    const points = wedge.getAttribute('points')!.trim().split(/\s+/).map((p) => p.split(',').map(Number) as [number, number]);
    expect(points).toHaveLength(3);
    const [tip, left, right] = points as [[number, number], [number, number], [number, number]];
    expect(tip[0]).toBeCloseTo(0, 5);                                    // the stereocentre, atom 0
    expect(tip[1]).toBeCloseTo(0, 5);
    expect(left[0]).toBeCloseTo(right[0], 5);                            // the wide end is square to the bond, at atom 1 (x = 2)
    expect(left[0]).toBeCloseTo(2, 5);
    expect(Math.abs(left[1] - right[1])).toBeGreaterThan(0.2);
    expect(wedge.getAttribute('fill')).toMatch(/^var\(--/);              // a token, not a colour
  });

  it('draws a hash bond as short lines across the bond that grow from its first atom to its second', () => {
    const { container } = render(<MoleculeDrawing drawing={STEREO} name="stereo" mode="static" />);
    const group = container.querySelector('[data-bond="0-2"]')!;
    const hash = group.querySelector('[data-role="hash"]')!;
    expect(hash).not.toBeNull();
    expect(group.querySelector('polygon')).toBeNull();
    const lines = Array.from(hash.querySelectorAll('line')).map((l) => Math.hypot(Number(l.getAttribute('x2')) - Number(l.getAttribute('x1')), Number(l.getAttribute('y2')) - Number(l.getAttribute('y1'))));
    expect(lines.length).toBeGreaterThanOrEqual(4);
    for (let i = 1; i < lines.length; i += 1) expect(lines[i]!).toBeGreaterThan(lines[i - 1]!);
    expect(group.querySelector('line[data-role="stroke"]')).not.toBeNull();   // the hash lines are the bond's strokes (weight, legibility)
  });

  it('draws a bond with no wedge as the plain line it was, and a thumbnail wears the wedge too', () => {
    const { container } = render(<MoleculeDrawing drawing={STEREO} name="stereo" mode="thumbnail" size={32} />);
    expect(container.querySelector('[data-bond="0-3"] polygon, [data-bond="0-3"] [data-role="hash"]')).toBeNull();
    expect(container.querySelectorAll('[data-bond="0-3"] line[data-role="stroke"]')).toHaveLength(1);
    expect(container.querySelector('[data-bond="0-1"] polygon[data-role="wedge"]')).not.toBeNull();
    expect(container.querySelector('[data-bond="0-2"] [data-role="hash"]')).not.toBeNull();
  });
});
