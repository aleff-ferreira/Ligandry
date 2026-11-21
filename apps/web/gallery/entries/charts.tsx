// Charts (UX_SPEC 8.10): the score landscape, the scatter, the engine agreement section, the funnel and the sparkline,
// each in the states a reader meets them in. Every chart has its table twin and a sentence, so each cell also shows
// the table view of its frame. Numbers are fixtures, never results.
import { EngineAgreement, Funnel, Scatter, ScoreLandscape, Sparkline, parseAggregates, type LandscapeSeries, type ScatterPoint } from '../../src/shared/charts';
import type { GalleryEntry } from '../registry';

const AD: LandscapeSeries = {
  engine: 'autodock-gpu',
  scoreName: 'Estimated free energy of binding',
  edges: [-10, -9.5, -9, -8.5, -8, -7.5, -7, -6.5, -6, -5.5, -5, -4.5, -4],
  counts: [2, 5, 9, 14, 18, 22, 15, 11, 7, 4, 2, 1],
  unit: 'kcal/mol',
  direction: 'lower_better',
  control: -8.2,
  controlBand: { low: -8.7, high: -7.7 },
};
const GN: LandscapeSeries = {
  engine: 'gnina',
  scoreName: 'CNNaffinity',
  edges: [3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7],
  counts: [3, 9, 21, 30, 24, 14, 6, 2],
  unit: '',
  direction: 'higher_better',
  control: 5.4,
};

const FREE_BONDS: ScatterPoint[] = Array.from({ length: 28 }, (_, i) => {
  const free = (i * 5) % 14;
  return { id: `mol-${i + 1}`, label: `molecule-${i + 1}`, x: free, y: -9 + free * 0.3 + (((i * 37) % 17) - 8) * 0.18 };
});

const DENSE: ScatterPoint[] = Array.from({ length: 2600 }, (_, i) => ({ id: String(i), x: ((i * 7919) % 1000) / 10, y: ((i * 104729) % 1000) / 10 }));

const NAMES = FREE_BONDS.map((q) => q.label ?? q.id);
const PAIR = { x: 'autodock-gpu', y: 'gnina', n: NAMES.length, spearman: 0.72, rank_points: NAMES.map((_q, i) => [i + 1, ((i * 11) % NAMES.length) + 1]), bins2d: null };
const SHAPE = {
  engines: ['autodock-gpu', 'gnina', 'vina-gpu'],
  matrix: { engines: ['autodock-gpu', 'gnina', 'vina-gpu'], spearman: [[1, 0.72, 0.91], [0.72, 1, 0.55], [0.91, 0.55, 1]], n: [[128, 120, 126], [120, 122, 118], [126, 118, 127]] },
  overlap: {
    n: 20,
    sets: { 'autodock-gpu&gnina&vina-gpu': 9, 'autodock-gpu&vina-gpu': 6, 'autodock-gpu&gnina': 2, gnina: 4, 'autodock-gpu': 3 },
    members: {
      'autodock-gpu&gnina&vina-gpu': NAMES.slice(0, 9),
      'autodock-gpu&vina-gpu': NAMES.slice(9, 15),
      'autodock-gpu&gnina': NAMES.slice(15, 17),
      gnina: NAMES.slice(17, 21),
      'autodock-gpu': NAMES.slice(21, 24),
    },
  },
};
const AGREEMENT = parseAggregates({ ...SHAPE, agreement: [{ ...PAIR, names: NAMES }] })!;
// A server that sends the numbers but no names: the dots are a picture, and the chart says so.
const AGREEMENT_NO_NAMES = parseAggregates({ ...SHAPE, agreement: [{ ...PAIR, names: null }], overlap: { n: 20, sets: SHAPE.overlap.sets, members: null } })!;

const noop = () => undefined;

export const charts: GalleryEntry[] = [
  {
    id: 'ScoreLandscape',
    group: 'Data',
    owner: 'M3',
    notes: 'The score distribution of every engine in its own lane and its own scale, with units, the control as a labelled line, a brush on the first lane, a live count and the typed range as its accessible twin.',
    states: [
      { name: 'two-engines', node: <ScoreLandscape series={[AD, GN]} onApplyRange={noop} /> },
      { name: 'one-engine-brushed', node: <ScoreLandscape series={[AD]} range={{ min: -9, max: -7 }} onApplyRange={noop} countInRange={() => ({ count: 62, total: 110 })} /> },
      { name: 'control-off-scale', node: <ScoreLandscape series={[{ ...AD, control: 0, controlBand: null }]} onApplyRange={noop} /> },
      { name: 'empty', node: <ScoreLandscape series={[{ ...AD, counts: AD.counts.map(() => 0) }]} /> },
    ],
  },
  {
    id: 'Scatter',
    group: 'Data',
    owner: 'M3',
    notes: 'One engine against two named axes, units in the titles, a 24 px target, keyboard walking, a pick the page follows; a density grid above the dot limit.',
    states: [
      { name: 'free-bonds-with-reference', node: <Scatter points={FREE_BONDS} x={{ label: 'Free bonds', integer: true }} y={{ label: 'Score', unit: 'kcal/mol', hint: 'lower is better' }} engine="autodock-gpu" reference={{ slope: 0.3, label: '0.30 kcal/mol per free bond' }} ariaLabel="Score against free bonds" onSelect={noop} /> },
      { name: 'picked', node: <Scatter points={FREE_BONDS} x={{ label: 'Free bonds', integer: true }} y={{ label: 'Score', unit: 'kcal/mol', hint: 'lower is better' }} engine="gnina" selectedId="mol-8" ariaLabel="Score against free bonds" onSelect={noop} /> },
      { name: 'density', node: <Scatter points={DENSE} x={{ label: 'x' }} y={{ label: 'y' }} ariaLabel="A dense cloud" /> },
    ],
  },
  {
    id: 'EngineAgreement',
    group: 'Data',
    owner: 'M3',
    notes: 'Do the engines agree: the Spearman matrix with a value in every cell, the picked pair as rank against rank with the identity line, and the overlap of every engine\'s best N.',
    states: [
      { name: 'three-engines', node: <EngineAgreement doc={AGREEMENT} /> },
      { name: 'no-names-from-the-server', node: <EngineAgreement doc={AGREEMENT_NO_NAMES} /> },
    ],
  },
  {
    id: 'Funnel',
    group: 'Data',
    owner: 'M3',
    notes: 'Where the molecules of a screen are: counted tiles and one proportional bar; every segment is also a word and a number.',
    states: [
      { name: 'finished-with-problems', node: <Funnel counts={{ input: 12, prepared: 11, docked: 10, failed: 1, skipped: 1 }} /> },
      { name: 'running', node: <Funnel counts={{ input: 1200, prepared: 1180, docked: 410, failed: 3, skipped: 20 }} /> },
    ],
  },
  {
    id: 'Sparkline',
    group: 'Data',
    owner: 'M3',
    notes: 'The last minute of one live number; it glides one step per sample and stands still under reduced motion. The number is always printed beside it.',
    states: [
      { name: 'rising', node: <Sparkline values={[0.2, 0.25, 0.3, 0.28, 0.35, 0.4, 0.43, 0.47, 0.52, 0.5, 0.56, 0.6]} capacity={12} label="AutoDock-GPU speed" unit="molecules per second" live /> },
      { name: 'flat', node: <Sparkline values={[0.4, 0.4, 0.4, 0.4]} capacity={12} label="GNINA speed" unit="molecules per second" /> },
      { name: 'one-sample-draws-nothing', node: <Sparkline values={[0.4]} label="x" /> },
    ],
  },
];
