// The profile chart, the contact map, the bar list and the docking landscape: what each draws, the words that go with it, and the table of the same numbers every chart owes.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { DockingLandscape as Landscape } from '../api';
import { BarList } from './BarList';
import { ContactMap } from './ContactMap';
import { DockingLandscape } from './DockingLandscape';
import { landscapeFunnel, lowestEnergy, nearestPoint, rmsdExtent, spreadMarkers } from './dockingModel';
import { ProfileChart } from './ProfileChart';
import { quantile } from '../lib';
import { HELD_FRACTION, classify, contactGrid, countContacts, indexAt, indexTicks, ssRuns, stretchesAbove, type ContactPair } from './profileModel';

afterEach(cleanup);

describe('profile model', () => {
  it('puts a tick on about one position in a label width, from the first, at a round step', () => {
    expect(indexTicks(0, 400)).toEqual([]);
    expect(indexTicks(1, 400)).toEqual([0]);
    const ticks = indexTicks(76, 500);
    expect(ticks[0]).toBe(0);
    expect(ticks.length).toBeLessThanOrEqual(10);
    expect(ticks.every((t, i) => i === 0 || t - ticks[i - 1]! === ticks[1]! - ticks[0]!)).toBe(true);
  });

  it('turns a secondary-structure string into runs, with everything that is not a helix or a strand as coil', () => {
    expect(ssRuns(['C', 'C', 'H', 'H', 'H', 'E', null, 'X'])).toEqual([
      { from: 0, to: 1, kind: 'C' },
      { from: 2, to: 4, kind: 'H' },
      { from: 5, to: 5, kind: 'E' },
      { from: 6, to: 7, kind: 'C' },
    ]);
  });

  it('finds the stretches at or above a cut, merging runs across a gap of the given size', () => {
    const v = [0.5, 3, 3, 0.4, 3, 0.4, 0.4, 3, null];
    expect(stretchesAbove(v, 2, 1)).toEqual([{ from: 1, to: 4 }, { from: 7, to: 7 }]);
    expect(stretchesAbove(v, 2, 0)).toEqual([{ from: 1, to: 2 }, { from: 4, to: 4 }, { from: 7, to: 7 }]);
  });

  it('reads a quantile between neighbours, and nothing from nothing', () => {
    expect(quantile([1, 2, 3, 4, null], 0.5)).toBe(2.5);
    expect(quantile([5], 0.9)).toBe(5);
    expect(quantile([null, null], 0.5)).toBeNull();
  });

  it('puts a pixel on the nearest position, never outside the axis', () => {
    expect(indexAt(50, 50, 100, 11)).toBe(0);
    expect(indexAt(150, 50, 100, 11)).toBe(10);
    expect(indexAt(1000, 50, 100, 11)).toBe(10);
    expect(indexAt(-5, 50, 100, 11)).toBe(0);
    expect(indexAt(60, 50, 0, 11)).toBe(0);
  });

  it('classes a contact the input had as kept or lost by how many models hold it, and one it did not have as gained', () => {
    expect(classify([0, 5, 1, 1])).toBe('kept');
    expect(classify([0, 5, HELD_FRACTION, 1])).toBe('kept');
    expect(classify([0, 5, 0.2, 1])).toBe('lost');
    expect(classify([0, 5, 0.9, 0])).toBe('gained');
  });

  it('counts the contacts of the input, those kept, lost and gained', () => {
    const pairs: ContactPair[] = [[0, 5, 1, 1], [0, 6, 0.1, 1], [1, 7, 0.8, 0], [2, 9, 0.2, 0]];
    expect(countContacts(pairs)).toEqual({ native: 2, kept: 1, lost: 1, gained: 1 });
  });

  it('groups positions into a grid of at most the side asked, and a cell says the worst thing that is in it', () => {
    const pairs: ContactPair[] = [[0, 10, 1, 1], [1, 11, 0.1, 1], [2, 12, 0.9, 0]];
    const small = contactGrid(pairs, 20, 20);
    expect(small.size).toBe(20);
    expect(small.per).toBe(1);
    expect(small.cells).toHaveLength(3);
    const grouped = contactGrid(pairs, 20, 5);
    expect(grouped.per).toBe(4);
    expect(grouped.size).toBe(5);
    const cell = grouped.cells.find((c) => c.col === 0 && c.row === 2)!;
    expect(cell.pairs).toBe(2);
    expect(cell.kind).toBe('lost');
    expect(cell.frequency).toBe(1);
  });
});

const points = Array.from({ length: 12 }, (_, i) => ({ label: `A${i + 1}`, name: 'ALA', value: i === 6 ? 4.2 : 0.8 + (i % 3) * 0.1, ss: i < 4 ? 'H' : i < 8 ? 'E' : 'C' }));

describe('ProfileChart', () => {
  const chart = () => render(<ProfileChart title="Fluctuation of each residue" summary="12 residues." valueName="Fluctuation" unit="Å" points={points} bands={[{ from: 5, to: 7, label: 'Most mobile' }]} reference={{ value: 0.9, label: 'median 0.90 Å' }} />);

  it('draws the line, the strip of the secondary structure, the band and the reference, and says what it shows', () => {
    const { container } = chart();
    expect(container.querySelector('[data-profile] path[stroke="var(--ink-1)"]')).toBeTruthy();
    expect(container.querySelectorAll('[data-ss="H"]').length).toBe(1);
    expect(container.querySelectorAll('[data-ss="E"]').length).toBe(1);
    expect(container.querySelector('[data-profile-band]')).toBeTruthy();
    expect(screen.getByText('12 residues.')).toBeTruthy();
    expect(screen.getByRole('group', { name: /Fluctuation for each of 12 positions/ })).toBeTruthy();
  });

  it('reads each residue to the keyboard: an arrow moves the cursor and the live line says which residue and how far it moves', () => {
    const { container } = chart();
    const svg = container.querySelector('svg[data-profile]') as SVGSVGElement;
    fireEvent.focus(svg);
    fireEvent.keyDown(svg, { key: 'ArrowRight' });
    fireEvent.keyDown(svg, { key: 'ArrowRight', shiftKey: true });
    expect(container.querySelector('[data-profile-cursor]')?.getAttribute('data-profile-cursor')).toBe('11');
    expect(container.querySelector('[data-profile-readout]')?.textContent).toContain('A12 ALA');
    fireEvent.keyDown(svg, { key: 'Home' });
    expect(container.querySelector('[data-profile-readout]')?.textContent).toContain('A1 ALA');
  });

  it('has its numbers as a table: every residue with its secondary structure and value', () => {
    chart();
    fireEvent.click(screen.getByRole('radio', { name: 'Table' }));
    const table = screen.getByRole('table', { name: 'Fluctuation of each residue' });
    expect(within(table).getAllByRole('row')).toHaveLength(13);
    expect(within(table).getByText('4.20')).toBeTruthy();
    expect(within(table).getAllByText('helix').length).toBe(4);
  });
});

describe('ContactMap', () => {
  const labels = Array.from({ length: 30 }, (_, i) => `A${i + 1}`);
  const pairs: ContactPair[] = [[0, 10, 1, 1], [1, 12, 0.1, 1], [2, 20, 0.9, 0], [3, 15, 0.7, 1]];
  const map = () => render(<ContactMap title="Residue contacts" summary="Contacts of the input structure: 3." labels={labels} pairs={pairs} models={10} />);

  it('draws a cell for each pair as kept, lost or gained, with a mark in the upper triangle for each contact of the input', () => {
    const { container } = map();
    expect([...container.querySelectorAll('[data-contact]')].map((g) => g.getAttribute('data-contact')).sort()).toEqual(['gained', 'kept', 'kept', 'lost']);
    expect(container.querySelectorAll('[data-contact="lost"] rect[fill="none"]').length).toBe(1);
    expect(container.querySelectorAll('[data-contact="gained"] circle').length).toBe(1);
  });

  it('shows only what is asked for', () => {
    const { container } = map();
    fireEvent.click(screen.getByRole('radio', { name: 'Lost' }));
    expect(container.querySelectorAll('[data-contact]')).toHaveLength(1);
    fireEvent.click(screen.getByRole('radio', { name: 'Gained' }));
    expect(container.querySelectorAll('[data-contact="gained"]')).toHaveLength(1);
  });

  it('reads a contact to the keyboard and lists every pair in a table with the lost ones first', () => {
    const { container } = map();
    const svg = container.querySelector('svg[data-contact-map]') as SVGSVGElement;
    fireEvent.focus(svg);
    fireEvent.keyDown(svg, { key: 'ArrowDown' });
    expect(container.querySelector('[data-contact-cursor]')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Table' }));
    const rows = within(screen.getByRole('table', { name: 'Residue contacts' })).getAllByRole('row');
    expect(rows).toHaveLength(5);
    expect(rows[1]!.textContent).toContain('lost');
  });
});

describe('BarList', () => {
  it('draws a bar for each row from zero, prints the number at its end and has the same rows as a table', () => {
    const { container } = render(
      <BarList title="Hot spots" summary="3 residues." labelName="Receptor residue" valueName="Models" full={1} rows={[{ id: 'A45', label: 'A45', value: 0.8, display: '80%' }, { id: 'A46', label: 'A46', value: 0.2, display: '20%' }]} />,
    );
    expect(container.querySelectorAll('[data-bar]')).toHaveLength(2);
    expect(screen.getByText('80%')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Table' }));
    expect(within(screen.getByRole('table', { name: 'Hot spots' })).getAllByRole('row')).toHaveLength(3);
  });

  it('says there is nothing to list instead of drawing an empty chart', () => {
    render(<BarList title="Hot spots" summary="None." labelName="Residue" valueName="Models" rows={[]} empty="No receptor residue touches the peptide." />);
    expect(screen.getByText('No receptor residue touches the peptide.')).toBeTruthy();
  });
});

describe('docking model', () => {
  const landscape: Landscape = {
    snapshots: 2500,
    replicas: 10,
    unit: 'CABS interaction energy, lower is tighter',
    points: [[1.1, -60, 1], [2.4, -58, 2], [9.5, -40, 3], [30, -5, 4], [4.2, -57, 5]],
    best: { energy: -60, peptide_rmsd_A: 1.1 },
    funnel: { lowest: 100, within_3A: 0.74, within_5A: 0.89, median_rmsd_A: 2.1 },
    energy_range: [-60, 3],
    models: [{ n: 1, peptide_rmsd_A: 0, energy: -60 }, { n: 2, peptide_rmsd_A: 0, energy: -60 }, { n: 3, peptide_rmsd_A: 30, energy: -5 }],
  };

  it('turns the funnel into counts of the lowest-energy snapshots', () => {
    expect(landscapeFunnel(landscape.funnel)).toEqual({ lowest: 100, within3: 74, within5: 89 });
  });

  it('finds the lowest-energy snapshots, in order, and the widest RMSD on the chart', () => {
    expect(lowestEnergy(landscape.points, 3)).toEqual([0, 1, 4]);
    expect(lowestEnergy(landscape.points, 0)).toEqual([]);
    expect(rmsdExtent(landscape)).toBe(30);
  });

  it('pushes markers that sit at the same place apart, and leaves a marker alone when nothing is near', () => {
    const placed = spreadMarkers([{ n: 1, x: 100, y: 100 }, { n: 2, x: 100, y: 100 }, { n: 3, x: 400, y: 50 }], 20);
    expect(placed[0]).toEqual({ n: 1, x: 100, y: 100 });
    expect(Math.hypot(placed[1]!.x - 100, placed[1]!.y - 100)).toBeGreaterThanOrEqual(20);
    expect(placed[2]).toEqual({ n: 3, x: 400, y: 50 });
  });

  it('finds the point nearest to a pixel within reach', () => {
    const screenPoints = [[10, 10], [50, 50]] as const;
    expect(nearestPoint(screenPoints, 48, 52, 6)).toBe(1);
    expect(nearestPoint(screenPoints, 30, 30, 6)).toBeNull();
  });

  it('draws the landscape: the lowest snapshots darker, the numbered models, the best snapshot, the band, and the unit in words', () => {
    const { container } = render(<DockingLandscape landscape={landscape} />);
    expect(container.querySelectorAll('[data-lowest]')).toHaveLength(5);
    expect([...container.querySelectorAll('[data-landscape-model]')].map((g) => g.getAttribute('data-landscape-model'))).toEqual(['1', '2', '3']);
    expect(container.querySelector('[data-landscape-best]')).toBeTruthy();
    expect(container.querySelector('[data-landscape-band]')).toBeTruthy();
    expect(screen.getByText(/Of the 100 lowest-energy snapshots, 74 are within 3 Å/)).toBeTruthy();
    expect(screen.getByText(/own units \(CABS interaction energy, lower is tighter\), not kcal\/mol/)).toBeTruthy();
  });

  it('lets a model be picked by clicking its marker and walked to with the arrow keys', () => {
    const picked: number[] = [];
    const { container } = render(<DockingLandscape landscape={landscape} onSelect={(n) => picked.push(n)} />);
    fireEvent.click(container.querySelector('[data-landscape-model="3"]') as Element);
    const svg = container.querySelector('svg[data-landscape]') as SVGSVGElement;
    fireEvent.focus(svg);
    fireEvent.keyDown(svg, { key: 'ArrowRight' });
    fireEvent.keyDown(svg, { key: 'Enter' });
    expect(picked).toEqual([3, 1]);
    expect(container.querySelector('[data-landscape-readout]')?.textContent).toContain('Model 1');
  });

  it('has its numbers as a table: the funnel, the models and the lowest-energy snapshots', () => {
    render(<DockingLandscape landscape={landscape} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Table' }));
    expect(screen.getByRole('table', { name: 'The funnel' })).toBeTruthy();
    expect(screen.getByRole('table', { name: 'The models' })).toBeTruthy();
    expect(within(screen.getByRole('table', { name: /lowest-energy snapshots/ })).getAllByRole('row')).toHaveLength(6);
  });
});
