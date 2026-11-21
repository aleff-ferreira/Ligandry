// @vitest-environment jsdom
// Scatter, the agreement section and the scatter model: units on the axes, a keyboard way through the dots, the pick
// that the page follows, the density grid above the dot limit, and the matrix that chooses the pair.
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unexplainedDisabledControls } from '../plan';
import { parseAggregates } from './aggregates';
import { EngineAgreement, hasEngineAgreement } from './EngineAgreement';
import { Scatter, type ScatterPoint } from './Scatter';
import { ScatterChart } from './ScatterChart';
import { DOT_LIMIT, densityGrid, extent, lineThroughCentroid, nearestPoint, neighbour, valueDecimals } from './scatterModel';

afterEach(cleanup);

const POINTS: ScatterPoint[] = [
  { id: 'a', label: 'benznidazole', x: 5, y: -8.4 },
  { id: 'b', label: 'nifurtimox', x: 4, y: -7.9 },
  { id: 'c', label: 'muscone', x: 14, y: -5.6 },
  { id: 'd', label: 'adamantane', x: 0, y: -4.1 },
];

describe('scatter model', () => {
  it('pads the extent and survives a single value', () => {
    expect(extent([0, 10])).toEqual([-0.6, 10.6]);
    expect(extent([3, 3])).toEqual([1.88, 4.12]);
    expect(extent([])).toEqual([0, 1]);
  });

  it('finds the nearest point within a 24 px target and none beyond it', () => {
    const pts = [{ id: 'p', sx: 100, sy: 100 }, { id: 'q', sx: 140, sy: 100 }];
    expect(nearestPoint(pts, 110, 100)!.id).toBe('p');
    expect(nearestPoint(pts, 118, 100, 24)!.id).toBe('p');
    expect(nearestPoint(pts, 125, 100, 24)!.id).toBe('q');
    expect(nearestPoint(pts, 200, 200)).toBeNull();
  });

  it('walks to the neighbour in the direction of the arrow', () => {
    const pts = [
      { id: 'a', sx: 0, sy: 0 },
      { id: 'b', sx: 50, sy: 5 },
      { id: 'c', sx: 0, sy: 60 },
    ];
    expect(neighbour(pts, pts[0]!, 'right').id).toBe('b');
    expect(neighbour(pts, pts[0]!, 'down').id).toBe('c');
    expect(neighbour(pts, pts[0]!, 'left').id).toBe('a');
    expect(neighbour(pts, pts[0]!, 'up').id).toBe('a');
  });

  it('prints a dot with the precision of the data, not of the ticks', () => {
    expect(valueDecimals([-8.4, -7.9, 5])).toBe(1);
    expect(valueDecimals([1, 2, 3])).toBe(0);
    expect(valueDecimals([0.125])).toBe(2);
  });

  it('bins the points and draws a reference line through their centroid', () => {
    const g = densityGrid([{ x: 0, y: 0 }, { x: 0.1, y: 0.1 }, { x: 10, y: 10 }], 0, 10, 0, 10, 5, 5);
    expect(g.max).toBe(2);
    expect(g.cells).toHaveLength(2);
    const line = lineThroughCentroid([{ x: 0, y: 0 }, { x: 10, y: 4 }], 0.5)!;
    expect(line.slope).toBe(0.5);
    expect(line.intercept).toBe(2 - 0.5 * 5);
    expect(lineThroughCentroid([], 1)).toBeNull();
  });
});

describe('Scatter', () => {
  it('prints the unit in the axis titles and the reference line with its words', () => {
    const { container } = render(
      <Scatter points={POINTS} x={{ label: 'Free bonds' }} y={{ label: 'Score', unit: 'kcal/mol', hint: 'lower is better' }} ariaLabel="Score against free bonds" reference={{ slope: 0.3, label: '0.30 kcal/mol per free bond' }} identity />,
    );
    expect(screen.getByText('Score (kcal/mol)')).toBeDefined();
    expect(screen.getByText('lower is better')).toBeDefined();
    expect(screen.getByText('Free bonds')).toBeDefined();
    expect(container.querySelector('[data-reference-label]')!.textContent).toBe('0.30 kcal/mol per free bond');
    expect(container.querySelector('[data-identity]')).not.toBeNull();
    expect(container.querySelectorAll('[data-point]')).toHaveLength(4);
  });

  it('walks between dots with the arrow keys, shows every number, and picks with Enter and clears with Escape', () => {
    const onSelect = vi.fn();
    const { container } = render(<Scatter points={POINTS} x={{ label: 'Free bonds' }} y={{ label: 'Score', unit: 'kcal/mol' }} ariaLabel="Score against free bonds" onSelect={onSelect} />);
    const listbox = screen.getByRole('listbox', { name: 'Score against free bonds' });
    fireEvent.focus(listbox);
    // The leftmost dot first: adamantane, 0 free bonds.
    expect(container.querySelector('[data-scatter-tip]')!.textContent).toMatch(/adamantane/);
    expect(container.querySelector('[data-scatter-tip]')!.textContent).toMatch(/Score: −4\.1 kcal\/mol/);
    fireEvent.keyDown(listbox, { key: 'End' });
    expect(container.querySelector('[data-scatter-tip]')!.textContent).toMatch(/muscone/);
    fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(onSelect).toHaveBeenLastCalledWith('c');
    expect(screen.getAllByRole('option')).toHaveLength(4);
    expect(screen.getByRole('option', { name: /muscone: 14 , −5\.6 kcal\/mol|muscone/ })).toBeDefined();
  });

  it('marks the pick and says its name on the chart', () => {
    const { container } = render(<Scatter points={POINTS} x={{ label: 'Free bonds' }} y={{ label: 'Score', unit: 'kcal/mol' }} ariaLabel="s" selectedId="a" onSelect={vi.fn()} />);
    expect(container.querySelector('[data-point-ring="a"]')).not.toBeNull();
    expect(container.querySelector('[data-selected-label]')!.textContent).toBe('benznidazole');
    expect(screen.getByRole('option', { name: /benznidazole/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('uses whole-number ticks for ranks', () => {
    const { container } = render(
      <Scatter points={[{ id: '1', x: 1, y: 2 }, { id: '2', x: 2, y: 1 }, { id: '3', x: 3, y: 3 }]} x={{ label: 'Rank in A', unit: '1 = best', integer: true }} y={{ label: 'Rank in B', unit: '1 = best', integer: true }} ariaLabel="ranks" neutral identity />,
    );
    const ticks = [...container.querySelectorAll('text')].map((t) => t.textContent).filter((t) => /^\d(\.\d)?$/.test(t ?? ''));
    expect(ticks.every((t) => !t!.includes('.'))).toBe(true);
  });

  it('draws a density grid, not dots, above the dot limit, and says so', () => {
    const many = Array.from({ length: DOT_LIMIT + 5 }, (_, i) => ({ id: String(i), x: i % 50, y: (i * 7) % 50 }));
    const { container } = render(<Scatter points={many} x={{ label: 'x' }} y={{ label: 'y' }} ariaLabel="many" />);
    expect(container.querySelectorAll('[data-point]')).toHaveLength(0);
    expect(container.querySelectorAll('[data-density-count]').length).toBeGreaterThan(0);
    expect(screen.getByText(/drawn as a density grid/)).toBeDefined();
    expect(screen.queryByRole('listbox')).toBeNull();
  });
});

describe('ScatterChart', () => {
  it('has a table twin with units in the headers, and the pick marks its row', () => {
    const { container } = render(<ScatterChart title="Score against free bonds" summary="4 molecules." nameColumn="Molecule" points={POINTS} x={{ label: 'Free bonds' }} y={{ label: 'Score', unit: 'kcal/mol' }} selectedId="b" decimals={{ x: 0, y: 1 }} />);
    expect(unexplainedDisabledControls(container)).toEqual([]);
    fireEvent.click(screen.getByRole('radio', { name: 'Table' }));
    const table = screen.getByRole('table', { name: 'Score against free bonds' });
    expect(within(table).getByRole('columnheader', { name: 'Score (kcal/mol)' })).toBeDefined();
    expect(container.querySelector('tr[data-selected="true"]')!.textContent).toMatch(/nifurtimox/);
  });
});

describe('EngineAgreement', () => {
  const doc = parseAggregates({
    engines: ['autodock-gpu', 'gnina', 'vina-gpu'],
    matrix: { engines: ['autodock-gpu', 'gnina', 'vina-gpu'], spearman: [[1, 0.8, -0.5], [0.8, 1, null], [-0.5, null, 1]], n: [[9, 6, 5], [6, 8, 2], [5, 2, 7]] },
    agreement: [
      { x: 'autodock-gpu', y: 'gnina', n: 3, spearman: 0.8, rank_points: [[1, 2], [2, 1], [3, 3]], names: ['a', 'b', 'c'], bins2d: null },
      { x: 'autodock-gpu', y: 'vina-gpu', n: 3, spearman: -0.5, rank_points: [[1, 1], [2, 3], [3, 2]], names: ['a', 'b', 'c'], bins2d: null },
    ],
    overlap: {
      n: 20,
      sets: { 'autodock-gpu&gnina&vina-gpu': 2, 'autodock-gpu&gnina': 5, 'autodock-gpu': 3, gnina: 3 },
      members: { 'autodock-gpu&gnina&vina-gpu': ['m1', 'm2'], 'autodock-gpu&gnina': ['a', 'b', 'c', 'd', 'e'], 'autodock-gpu': ['f', 'g', 'h'], gnina: ['i', 'j', 'k'] },
    },
  })!;

  it('prints a value in every cell, with words for a screen reader and n/a where nothing can be said', () => {
    const { container } = render(<EngineAgreement doc={doc} />);
    const cells = [...container.querySelectorAll('[data-rho]')];
    expect(cells.length).toBe(4);
    expect(screen.getByRole('button', { name: 'AutoDock-GPU against GNINA: Spearman 0.80 over 6 molecules' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'GNINA against Vina-GPU: too few shared molecules for a correlation' }).textContent).toBe('n/a');
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('shows the scatter of the first pair with its Spearman and count, and switches when another cell is picked', () => {
    render(<EngineAgreement doc={doc} />);
    expect(screen.getByRole('heading', { name: 'GNINA against AutoDock-GPU' })).toBeDefined();
    expect(screen.getByText('Spearman 0.80 · 3 molecules')).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: /AutoDock-GPU against Vina-GPU/ }));
    expect(screen.getByRole('heading', { name: 'Vina-GPU against AutoDock-GPU' })).toBeDefined();
    expect(screen.getByText('Rank in Vina-GPU (1 = best)')).toBeDefined();
    expect(screen.getByText('Spearman −0.50 · 3 molecules')).toBeDefined();
  });

  it('picks a molecule by name when the server sent names', () => {
    const onSelect = vi.fn();
    const { container } = render(<EngineAgreement doc={doc} onSelectLigand={onSelect} />);
    const listbox = screen.getByRole('listbox');
    fireEvent.focus(listbox);
    fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith('a');
    expect(container.querySelector('[data-no-names]')).toBeNull();
  });

  it('says plainly that dots cannot be matched when the server sent no names, and picks nothing', () => {
    const noNames = parseAggregates({ ...{ engines: ['a', 'b'] }, agreement: [{ x: 'a', y: 'b', n: 3, spearman: 0.5, rank_points: [[1, 2], [2, 1], [3, 3]], names: null, bins2d: null }] })!;
    const onSelect = vi.fn();
    const { container } = render(<EngineAgreement doc={noNames} onSelectLigand={onSelect} />);
    expect(container.querySelector('[data-no-names]')!.textContent).toMatch(/sent no molecule names with the dots/);
    const listbox = screen.getByRole('listbox');
    fireEvent.focus(listbox);
    fireEvent.keyDown(listbox, { key: 'Enter' });
    expect(onSelect).not.toHaveBeenCalled();
    expect(screen.getAllByRole('option')[0]!.getAttribute('aria-label')).toMatch(/^#1:/);
  });

  it('lists in a table which molecules each combination of engines put in its best N, in words', () => {
    render(<EngineAgreement doc={doc} />);
    const tables = screen.getAllByRole('radio', { name: 'Table' });
    fireEvent.click(tables[tables.length - 1]!);
    const table = screen.getByRole('table', { name: 'Which molecules do the engines both like?' });
    expect(within(table).getByRole('rowheader', { name: 'in all 3' })).toBeDefined();
    const both = within(table).getByRole('rowheader', { name: 'AutoDock-GPU + GNINA' }).closest('tr')!;
    expect(both.textContent).toMatch(/5/);
    expect(both.textContent).toMatch(/a, b, c, d, e/);
    expect(within(table).getByRole('rowheader', { name: 'GNINA only' })).toBeDefined();
  });

  it('has nothing to compare for one engine', () => {
    expect(hasEngineAgreement(doc)).toBe(true);
    const one = parseAggregates({ engines: ['autodock-gpu'], matrix: { engines: ['autodock-gpu'], spearman: [[1]], n: [[6]] }, agreement: [], overlap: { n: 3, sets: { 'autodock-gpu': 3 }, members: { 'autodock-gpu': ['a', 'b', 'c'] } } })!;
    expect(hasEngineAgreement(one)).toBe(false);
  });

  it('says so when the server sent counts but no names for the overlap', () => {
    const counts = parseAggregates({ overlap: { n: 20, sets: { a: 3, 'a&b': 2, b: 1 }, members: null } })!;
    render(<EngineAgreement doc={counts} />);
    const tables = screen.getAllByRole('radio', { name: 'Table' });
    fireEvent.click(tables[tables.length - 1]!);
    expect(screen.getByText('The server sent no molecule names for these groups, only how many each holds.')).toBeDefined();
  });
});
