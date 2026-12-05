import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  PocketDiagram2D,
  buildPocketNodes,
  resolveSvgTokens,
  type PocketContact,
} from './PocketDiagram2D';

const SAMPLE_CONTACTS: PocketContact[] = [
  { residue: 'GLU A 18', atoms: 'OE1 — N3', distance_A: 2.84, interaction: 'hbond' },
  { residue: 'GLU A 18', atoms: 'OE2 — C4', distance_A: 3.42, interaction: 'proximity' },
  { residue: 'TYR A 110', atoms: 'CZ — C7', distance_A: 3.65, interaction: 'pi_stacking' },
  { residue: 'LEU A 53', atoms: 'CD1 — C9', distance_A: 3.78, interaction: 'hydrophobic' },
];

describe('PocketDiagram2D', () => {
  it('groups atom pairs by residue, preserves highest-priority interaction, and prioritizes conserved residues', () => {
    const conserved = new Set(['TYR A 110']);
    const nodes = buildPocketNodes(SAMPLE_CONTACTS, conserved);
    expect(nodes).toHaveLength(3);
    expect(nodes[0]?.residue).toBe('TYR A 110');
    expect(nodes[0]?.conserved).toBe(true);
    const glu = nodes.find((n) => n.residue === 'GLU A 18');
    expect(glu?.minDistance).toBe(2.84);
    expect(glu?.interaction).toBe('hbond');
    expect(glu?.atomPairs).toBe(2);
  });

  it('renders accessible SVG diagram, hydrophobic arc, and triggers residue filter callback', () => {
    const onSelect = vi.fn();
    const { container } = render(
      <PocketDiagram2D
        ligandName="benznidazole"
        contacts={SAMPLE_CONTACTS}
        conservedResidues={new Set(['GLU A 18'])}
        selectedResidue={null}
        onSelectResidue={onSelect}
      />,
    );
    expect(screen.getByRole('img', { name: /benznidazole: 3 pocket residues/i })).toBeTruthy();
    expect(container.querySelector('[data-hydrophobic-arc="LEU A 53"]')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'GLU 18 (A)' }));
    expect(onSelect).toHaveBeenCalledWith('GLU A 18');
  });

  it('resolves CSS custom properties to print-ready light palette tokens for standalone SVG export', () => {
    const out = resolveSvgTokens('<svg><rect fill="var(--bg-1)" stroke="var(--ink-1)"/></svg>');
    expect(out).not.toContain('var(--');
  });
});

// F241: the spoke is drawn in the style of the interaction, so its label is the distance of THAT contact. A residue also keeps its closest contact of any
// kind (for the layout) and its steric clash, which used to be hidden behind any stronger interaction of the same residue.
const MIXED: PocketContact[] = [
  { residue: 'ASP A 12', atoms: 'OD1 — N1', distance_A: 3.1, interaction: 'hbond' },
  { residue: 'ASP A 12', atoms: 'CG — C2', distance_A: 2.4, interaction: 'proximity' },
  { residue: 'GLU A 5', atoms: 'OE1 — O2', distance_A: 2.9, interaction: 'hbond' },
  { residue: 'GLU A 5', atoms: 'CD — C3', distance_A: 1.9, interaction: 'steric_clash' },
];
const labelsOf = (container: HTMLElement, residue: string) => Array.from(container.querySelectorAll(`[data-diagram-spoke="${residue}"] text`)).map((t) => t.textContent);

describe('PocketDiagram2D distances and clashes', () => {
  it('keeps the distance of the contact that defines the interaction, and the closest contact of any kind apart', () => {
    const nodes = buildPocketNodes(MIXED);
    const asp = nodes.find((n) => n.residue === 'ASP A 12');
    expect(asp).toMatchObject({ interaction: 'hbond', distance: 3.1, minDistance: 2.4, clash: null });
    const glu = nodes.find((n) => n.residue === 'GLU A 5');
    expect(glu).toMatchObject({ interaction: 'hbond', distance: 2.9, minDistance: 1.9, clash: 1.9 });
  });

  it('labels an H-bond spoke with the H-bond distance, never with a closer contact of another kind', () => {
    const { container } = render(<PocketDiagram2D ligandName="L" contacts={MIXED} />);
    expect(labelsOf(container, 'ASP A 12')).toEqual(['3.10 Å']);
    expect(labelsOf(container, 'GLU A 5')).toEqual(['2.90 Å']);
    // The number under the residue name is the same distance: one residue, one meaning.
    const aspNode = Array.from(container.querySelectorAll('[data-diagram-residue="ASP A 12"] text')).map((t) => t.textContent);
    expect(aspNode).toContain('3.10 Å');
    expect(aspNode).not.toContain('2.40 Å');
  });

  it('draws a steric clash that sits behind a stronger interaction of the same residue, with its own distance, and lists the kind in the legend', () => {
    const { container } = render(<PocketDiagram2D ligandName="L" contacts={MIXED} />);
    const marker = container.querySelector('[data-diagram-clash="GLU A 5"]');
    expect(marker).not.toBeNull();
    expect(marker?.querySelector('title')?.textContent).toBe('Steric clash: 1.90 Å');
    expect(container.querySelector('[data-diagram-clash="ASP A 12"]')).toBeNull();
    expect(screen.getByText('Steric clash')).not.toBeNull();
  });

  it('draws no extra marker when the clash is itself the interaction shown, and labels it with the clash distance', () => {
    const { container } = render(
      <PocketDiagram2D
        ligandName="L"
        contacts={[
          { residue: 'LYS A 9', atoms: 'NZ — O1', distance_A: 1.8, interaction: 'steric_clash' },
          { residue: 'LYS A 9', atoms: 'CE — C1', distance_A: 3.5, interaction: 'hydrophobic' },
        ]}
      />,
    );
    expect(container.querySelector('[data-diagram-clash]')).toBeNull();
    expect(labelsOf(container, 'LYS A 9')).toEqual(['1.80 Å']);
  });

  it('says how many residues it shows when the pocket has more than the diagram holds, in its accessible name and in words', () => {
    const many: PocketContact[] = Array.from({ length: 20 }, (_unused, i) => ({ residue: `LEU A ${100 + i}`, atoms: 'CD1 — C1', distance_A: 3.5 + i * 0.01, interaction: 'hydrophobic' }));
    const { container } = render(<PocketDiagram2D ligandName="L" contacts={many} />);
    expect(container.querySelectorAll('[data-diagram-residue]')).toHaveLength(14);
    expect(screen.getByRole('img', { name: 'L: showing 14 of 20 pocket residues within cutoff (0 directional contacts)' })).not.toBeNull();
    expect(container.querySelector('[data-diagram-truncated]')?.textContent).toBe('Showing 14 of 20 pocket residues: strongest interactions first, then closest.');
  });

  // N032: the server types a contact between a receptor metal and a donor as `metal_coordination` (B6); the diagram used to read it as a proximity.
  it('N032: draws a metal coordination as its own kind, the strongest a residue can have, with its words, its distance and a glyph', () => {
    const contacts: PocketContact[] = [
      { residue: 'ZN A 301', atoms: 'ZN — O17', distance_A: 2.1, interaction: 'metal_coordination' },
      { residue: 'ZN A 301', atoms: 'ZN — N3', distance_A: 2.0, interaction: 'hbond' },
      { residue: 'GLU A 18', atoms: 'OE1 — N3', distance_A: 2.84, interaction: 'salt_bridge' },
    ];
    const nodes = buildPocketNodes(contacts);
    expect(nodes.find((n) => n.residue === 'ZN A 301')).toMatchObject({ interaction: 'metal_coordination', distance: 2.1 });
    const { container } = render(<PocketDiagram2D ligandName="L" contacts={contacts} />);
    expect(screen.getByText('Metal coordination')).not.toBeNull();
    expect(screen.queryByText('Proximity')).toBeNull();
    expect(labelsOf(container, 'ZN A 301')).toEqual(['2.10 Å']);
    expect(container.querySelector('[data-diagram-spoke="ZN A 301"] [data-diagram-glyph="metal_coordination"]')).not.toBeNull();
    // it is a directional contact: it counts among them in the figure's name
    expect(screen.getByRole('img', { name: 'L: 2 pocket residues within cutoff (2 directional contacts)' })).not.toBeNull();
  });

  it('says nothing about truncation when every residue is drawn', () => {
    const { container } = render(<PocketDiagram2D ligandName="L" contacts={MIXED} />);
    expect(container.querySelector('[data-diagram-truncated]')).toBeNull();
    expect(screen.getByRole('img', { name: 'L: 2 pocket residues within cutoff (2 directional contacts)' })).not.toBeNull();
  });

  it('keeps the strongest interactions when it has to cut: a far salt bridge outranks near hydrophobic contacts, conserved residues stay first', () => {
    const contacts: PocketContact[] = [
      ...Array.from({ length: 15 }, (_unused, i) => ({ residue: `LEU A ${100 + i}`, atoms: 'CD1 — C1', distance_A: 3.4 + i * 0.01, interaction: 'hydrophobic' })),
      { residue: 'ARG A 7', atoms: 'NH1 — O1', distance_A: 4.9, interaction: 'salt_bridge' },
      { residue: 'GLY A 1', atoms: 'CA — C2', distance_A: 5, interaction: 'proximity' },
    ];
    const nodes = buildPocketNodes(contacts, new Set(['GLY A 1']));
    expect(nodes).toHaveLength(14);
    expect(nodes[0]?.residue).toBe('GLY A 1');
    expect(nodes[1]?.residue).toBe('ARG A 7');
    expect(nodes.map((n) => n.residue)).not.toContain('LEU A 114');
  });
});

// H7 (d): the interactions were stroked in the colours of three engines (salt bridge `--eng-ad`, hydrogen bond `--eng-gn`, pi stacking `--eng-vg`). An engine colour means that engine
// wherever it is drawn (UX_SPEC 8.1: colour is reserved for engine identity, status, selection, labelled data encodings and the brand), and a pocket residue's contact is not an engine's.
// The kinds stay apart by what the figure always said they must differ by, never hue alone: the dash and the glyph (L12). (N108 did the same for the rank comparison chart, with --ink-2.)
describe('PocketDiagram2D colour', () => {
  const EVERY_KIND: PocketContact[] = [
    { residue: 'ZN A 301', atoms: 'ZN — N1', distance_A: 2.1, interaction: 'metal_coordination' },
    { residue: 'ARG A 7', atoms: 'NH1 — O1', distance_A: 3.0, interaction: 'salt_bridge' },
    { residue: 'ASP A 12', atoms: 'OD1 — N1', distance_A: 2.9, interaction: 'hbond' },
    { residue: 'TYR A 110', atoms: 'CZ — C7', distance_A: 3.6, interaction: 'pi_stacking' },
    { residue: 'LEU A 53', atoms: 'CD1 — C9', distance_A: 3.8, interaction: 'hydrophobic' },
    { residue: 'PHE A 9', atoms: 'BR — O3', distance_A: 3.3, interaction: 'halogen_bond' },
    { residue: 'GLY A 2', atoms: 'CA — C4', distance_A: 1.9, interaction: 'steric_clash' },
    { residue: 'SER A 4', atoms: 'CB — C5', distance_A: 4.1, interaction: 'proximity' },
  ];
  const spokes = (container: HTMLElement) => [...container.querySelectorAll('[data-diagram-spoke] line')];

  it('strokes no interaction in the colour of an engine', () => {
    const { container } = render(<PocketDiagram2D ligandName="L" contacts={EVERY_KIND} />);
    expect(spokes(container).length).toBeGreaterThanOrEqual(7);
    expect(container.innerHTML).not.toMatch(/--eng-|--color-(ad|gn|vg|b2|db)/);
  });

  it('still tells the directional interactions apart without colour: each has its own dash', () => {
    const { container } = render(<PocketDiagram2D ligandName="L" contacts={EVERY_KIND} />);
    const dash = (residue: string) => container.querySelector(`[data-diagram-spoke="${residue}"] line`)?.getAttribute('stroke-dasharray');
    const dashes = ['ARG A 7', 'ASP A 12', 'TYR A 110'].map(dash);
    expect(new Set(dashes).size).toBe(3);
    for (const d of dashes) expect(d).toBeTruthy();
    expect(container.querySelector('[data-diagram-spoke="ARG A 7"] line')?.getAttribute('stroke')).toBe('var(--ink-2)');
  });
});
