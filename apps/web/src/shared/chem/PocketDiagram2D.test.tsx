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
