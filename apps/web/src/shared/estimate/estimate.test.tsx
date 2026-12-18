// The estimate card and its strip: every state the card can be in (the three kinds of evidence, a job with and without a GPU, priced and not priced, with warnings and a
// queue), and the pure arithmetic under the bars.
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { JobEstimateDoc } from '../api';
import { TooltipProvider } from '../ui';
import { EstimateCard } from './EstimateCard';
import { EstimateStrip } from './EstimateStrip';
import { barEnd, gpuNeeded, hoursText, isEstimate, moneyText, percentAlong, sliceOpacity, stageSlices } from './model';

afterEach(cleanup);

it('preserves small nonzero values in core and GPU hours', () => {
  expect(hoursText(0)).toBe('0.00');
  expect(hoursText(0.001)).toBe('< 0.01');
  expect(hoursText(0.01)).toBe('0.01');
});

const stage = (id: string, seconds: number, resource = 'cpu', threads = 1) => ({ id, label: id.toUpperCase(), seconds, resource, threads });
const cabs = (): JobEstimateDoc => ({
  kind: 'cabs.flex',
  title: 'Protein flexibility',
  summary: '76 residues, 250 snapshots',
  seconds: { low: 88, typical: 126, high: 182 },
  evidence: 'calibrated',
  stages: [stage('setup', 2), stage('build', 3), stage('sampling', 35), stage('cluster', 5), stage('reconstruct', 80, 'cpu', 4), stage('analyse', 1)],
  hardware: { gpu: { needed: false, device: null, vram_mib: null, gpu_seconds: 0 }, cpu: { threads: 4, core_seconds: 370 }, memory_mib: 548, disk_mib: 9 },
  cost: { gpu_hours: 0, cpu_core_hours: 0.1028, energy_kwh: 0.00093, money: null },
  notes: ['Fitted to runs on one machine.'],
  warnings: [],
});
const screenJob = (): JobEstimateDoc => ({
  ...cabs(),
  kind: 'screen',
  title: 'Screen',
  summary: '1,204 molecules with AutoDock-GPU and GNINA',
  evidence: 'estimated',
  stages: [stage('prepare', 70, 'cpu', 8), { ...stage('autodock-gpu', 540, 'gpu'), vram_mib: 900 }, { ...stage('gnina', 2300, 'gpu'), vram_mib: 1100 }],
  hardware: { gpu: { needed: true, device: 'NVIDIA GeForce RTX 4090', vram_mib: 1100, gpu_seconds: 2840 }, cpu: { threads: 8, core_seconds: 560 }, memory_mib: 7300, disk_mib: 2200 },
  cost: { gpu_hours: 0.789, cpu_core_hours: 0.156, energy_kwh: 0.2394, money: { amount: 2.18, currency: 'BRL', basis: '0.85 per kWh + 2.5 per GPU hour' } },
  warnings: ['The card would be held for about 1 h.'],
  parts: [
    { kind: 'autodock-gpu', title: 'AutoDock-GPU', seconds: { low: 400, typical: 540, high: 800 } },
    { kind: 'gnina', title: 'GNINA', seconds: { low: 1600, typical: 2300, high: 3400 } },
  ],
});
const show = (ui: React.ReactElement) => render(<TooltipProvider>{ui}</TooltipProvider>);
/** Numbers and their units are joined by a no-break space; a test reads them as a person does. */
const plain = (text: string | null | undefined): string => (text ?? '').replace(/\u00a0/g, ' ');

describe('the arithmetic under the card', () => {
  it('gives each stage its share of the typical time, in the order they run', () => {
    const slices = stageSlices(cabs().stages);
    expect(slices.map((s) => s.stage.id)).toEqual(['setup', 'build', 'sampling', 'cluster', 'reconstruct', 'analyse']);
    expect(slices.reduce((n, s) => n + s.share, 0)).toBeCloseTo(1, 6);
    expect(slices[4]!.share).toBeGreaterThan(slices[2]!.share);
  });

  it('keeps a stage of no length as a step with no share, and a card with no time at all as shares of zero', () => {
    expect(stageSlices([stage('a', 0), stage('b', 10)]).map((s) => s.share)).toEqual([0, 1]);
    expect(stageSlices([stage('a', 0)]).map((s) => s.share)).toEqual([0]);
  });

  it('darkens the first stage most, never lighter than a third, and clamps a position on the bar', () => {
    expect(sliceOpacity(0, 6)).toBe(1);
    expect(sliceOpacity(5, 6)).toBeCloseTo(0.32, 2);
    expect(sliceOpacity(0, 1)).toBe(1);
    expect(percentAlong(5, 10)).toBe(50);
    expect(percentAlong(50, 10)).toBe(100);
    expect(percentAlong(-3, 10)).toBe(0);
    expect(percentAlong(3, 0)).toBe(0);
    expect(barEnd({ low: 1, typical: 2, high: 10 })).toBeGreaterThan(10);
  });

  it('prints a sum as itself, and a sum under a cent as less than a cent, never as zero', () => {
    expect(moneyText({ amount: 21.35, currency: 'BRL' })).toBe('21.35 BRL');
    expect(moneyText({ amount: 0.0006, currency: 'BRL' })).toBe('< 0.01 BRL');
    expect(moneyText({ amount: 0, currency: 'BRL' })).toBe('0.00 BRL');
    expect(moneyText({ amount: 2.5 })).toBe('2.50');
  });

  it('knows an estimate when it sees one, and whether it needs the GPU', () => {
    expect(isEstimate(cabs())).toBe(true);
    expect(isEstimate({ title: 'x' })).toBe(false);
    expect(isEstimate(null)).toBe(false);
    expect(gpuNeeded(cabs())).toBe(false);
    expect(gpuNeeded(screenJob())).toBe(true);
  });
});

describe('EstimateCard', () => {
  it('says how long, how it was found, where the time goes and what it would hold, for a CPU-only study', () => {
    const { container } = show(<EstimateCard estimate={cabs()} />);
    expect(screen.getByRole('heading', { name: 'Protein flexibility' })).toBeTruthy();
    expect(plain(container.querySelector('[data-estimate-typical]')?.textContent)).toBe('2 min 6 s');
    expect(screen.getByRole('button', { name: /Calibrated/ })).toBeTruthy();
    const tiles = [...container.querySelectorAll('[data-estimate-tile]')].map((t) => t.getAttribute('data-estimate-tile'));
    expect(tiles).toEqual(['gpu', 'cpu', 'memory', 'disk']);
    expect(within(container.querySelector('[data-estimate-tile="gpu"]') as HTMLElement).getByText('Not used')).toBeTruthy();
    expect(plain(container.querySelector('[data-estimate-stages] [role="img"]')?.getAttribute('aria-label'))).toContain('SAMPLING: 35 s');
    expect(screen.getByText('Fitted to runs on one machine.')).toBeTruthy();
  });

  it('says plainly that nothing is priced when no money figure came with it, and never prints a zero', () => {
    const { container } = show(<EstimateCard estimate={cabs()} />);
    const cost = container.querySelector('[data-estimate-cost]') as HTMLElement;
    expect(cost.getAttribute('data-priced')).toBe('no');
    expect(within(cost).getByText('Not priced')).toBeTruthy();
    expect(cost.textContent).toContain('No prices are set');
  });

  it('shows the money and what it was added up from when the owner priced things', () => {
    const { container } = show(<EstimateCard estimate={screenJob()} />);
    const cost = container.querySelector('[data-estimate-cost]') as HTMLElement;
    expect(cost.getAttribute('data-priced')).toBe('yes');
    expect(cost.textContent).toContain('2.18 BRL');
    expect(cost.textContent).toContain('0.85 per kWh + 2.5 per GPU hour');
    expect(cost.textContent).not.toContain('Not priced');
  });

  it('names the GPU, how much of its memory the job holds and for how long, and lists the engines it is made of', () => {
    const { container } = show(<EstimateCard estimate={screenJob()} />);
    const gpu = container.querySelector('[data-estimate-tile="gpu"]') as HTMLElement;
    expect(gpu.textContent).toContain('NVIDIA GeForce RTX 4090');
    expect(plain(gpu.textContent)).toMatch(/1\.1 GB of GPU memory/);
    expect(container.querySelector('[data-resource="gpu"]')).toBeTruthy();
    const parts = container.querySelector('[data-estimate-parts]') as HTMLElement;
    expect(within(parts).getByText('AutoDock-GPU')).toBeTruthy();
    expect(within(parts).getByText('GNINA')).toBeTruthy();
  });

  it('puts the warnings before the numbers: a person reads them first', () => {
    const { container } = show(<EstimateCard estimate={screenJob()} />);
    const warning = screen.getByText('The card would be held for about 1 h.');
    const time = container.querySelector('[data-estimate-time]') as HTMLElement;
    expect(warning.compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('says when a job could start and end behind the queue, and draws the hardware first when that is what is being decided on', () => {
    const { container } = show(<EstimateCard estimate={cabs()} queue={{ ahead_seconds: 600, position: 3 }} emphasis="resources" />);
    expect(plain(container.querySelector('[data-estimate-queue]')?.textContent)).toContain('10 min');
    const hardware = container.querySelector('[data-estimate-hardware]') as HTMLElement;
    const time = container.querySelector('[data-estimate-time]') as HTMLElement;
    expect(hardware.compareDocumentPosition(time) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('wears each kind of evidence as a word and reads an unknown one as an estimate', () => {
    for (const [evidence, word] of [['measured', 'Measured'], ['calibrated', 'Calibrated'], ['estimated', 'Estimated']] as const) {
      const { unmount } = show(<EstimateCard estimate={{ ...cabs(), evidence }} />);
      expect(screen.getByRole('button', { name: new RegExp(word) })).toBeTruthy();
      unmount();
    }
    show(<EstimateCard estimate={{ ...cabs(), evidence: 'guessed' as never }} />);
    expect(screen.getByRole('button', { name: /Estimated/ })).toBeTruthy();
  });
});

describe('EstimateStrip', () => {
  it('has a cell for the time, the GPU, the cores, memory, disk, energy and money, each with its legend', () => {
    const { container } = show(<EstimateStrip estimate={screenJob()} />);
    expect([...container.querySelectorAll('[data-estimate-cell]')].map((c) => c.getAttribute('data-estimate-cell'))).toEqual(['time', 'gpu', 'cpu', 'memory', 'disk', 'energy', 'money']);
    expect(container.querySelector('[data-estimate-cell="time"]')?.textContent).toContain('Estimated');
    expect(container.querySelector('[data-estimate-cell="money"]')?.textContent).toContain('2.18 BRL');
  });

  it('says no GPU and not priced when there is neither', () => {
    const { container } = show(<EstimateStrip estimate={cabs()} />);
    expect(container.querySelector('[data-estimate-cell="gpu"]')?.textContent).toContain('Not used');
    expect(container.querySelector('[data-estimate-cell="money"]')?.textContent).toContain('Not priced');
  });
});
