// CABS-flex and the approval screens (UX_SPEC 8.13): the estimate card in every state a job can be priced in, the strip of numbers an operator reads first, the confirmation of a
// held request, and the charts of a study (the profile of each residue, the contact map, the hot spots and the docking landscape, with and without a funnel). Numbers are
// fixtures, never results.
import { BarList, ContactMap, DockingLandscape, ProfileChart, type ContactPair } from '../../src/shared/study-charts';
import type { DockingLandscape as Landscape, JobEstimateDoc } from '../../src/shared/api';
import { SentForApproval, type Submission } from '../../src/shared/approval';
import { EstimateCard, EstimateStrip } from '../../src/shared/estimate';
import type { GalleryEntry } from '../registry';

const stage = (id: string, label: string, seconds: number, resource = 'cpu', threads = 1, vram?: number) => ({ id, label, seconds, resource, threads, ...(vram ? { vram_mib: vram } : {}) });
const FLEX: JobEstimateDoc = {
  kind: 'cabs.flex',
  title: 'Protein flexibility',
  summary: '76 residues, 250 snapshots',
  seconds: { low: 88, typical: 126, high: 182 },
  evidence: 'calibrated',
  stages: [stage('setup', 'Reading the structure', 2), stage('build', 'Preparing the simulation engine', 3), stage('sampling', 'Sampling conformations', 35), stage('cluster', 'Selecting representative models', 5), stage('reconstruct', 'Rebuilding all atoms', 80, 'cpu', 4), stage('analyse', 'Analysing the ensemble', 1)],
  hardware: { gpu: { needed: false, device: null, vram_mib: null, gpu_seconds: 0 }, cpu: { threads: 4, core_seconds: 370 }, memory_mib: 548, disk_mib: 9 },
  cost: { gpu_hours: 0, cpu_core_hours: 0.1028, energy_kwh: 0.00093, money: null },
  notes: ['Fitted to runs on AMD Ryzen Threadripper 3970X. The simulation uses one core and the rebuild up to 4; there is no GPU.'],
  warnings: [],
};
const SCREEN: JobEstimateDoc = {
  kind: 'screen',
  title: 'Screen',
  summary: '12,000 molecules with AutoDock-GPU and GNINA',
  seconds: { low: 1900, typical: 2900, high: 4300 },
  evidence: 'estimated',
  stages: [stage('prepare', 'Preparing the molecules and the target', 70, 'cpu', 8), stage('autodock-gpu', 'AutoDock-GPU: docking 12,000 molecules', 540, 'gpu', 1, 900), stage('gnina', 'GNINA: docking 12,000 molecules', 2290, 'gpu', 1, 1100)],
  hardware: { gpu: { needed: true, device: 'NVIDIA GeForce RTX 4090', vram_mib: 1100, gpu_seconds: 2830 }, cpu: { threads: 8, core_seconds: 560 }, memory_mib: 7300, disk_mib: 2200 },
  cost: { gpu_hours: 0.786, cpu_core_hours: 0.156, energy_kwh: 0.2379, money: { amount: 2.17, currency: 'BRL', basis: '0.85 per kWh + 2.5 per GPU hour' } },
  notes: ['From the engines\' own estimates for this molecule set and the memory each engine holds on the GPU.'],
  warnings: ['The card would be held for about 47 min.'],
  parts: [{ kind: 'autodock-gpu', title: 'AutoDock-GPU', seconds: { low: 400, typical: 540, high: 800 } }, { kind: 'gnina', title: 'GNINA', seconds: { low: 1600, typical: 2290, high: 3400 } }],
};
const HELD: Submission = {
  id: 'a3c1d8e4-1f20-4b6a-9d3e-6c0e5a7b1001', kind: 'cabs.flex', title: 'Protein flexibility: Ubiquitin', summary: FLEX.summary, state: 'pending', created_at: '2026-12-17T10:00:00Z', decided_at: null, decided_by: null, note: null,
  estimate: FLEX, result: null, error: null, limits: null, queue: { position: 2, ahead_seconds: 840 },
};

const labels = Array.from({ length: 40 }, (_, i) => `A${i + 1}`);
const PROFILE = labels.map((label, i) => ({ label, name: 'ALA', value: i > 30 ? 3 + Math.sin(i) : 0.6 + 0.2 * Math.sin(i / 2) + (i === 14 ? 1.6 : 0), ss: i < 6 ? 'E' : i < 18 ? 'H' : i < 24 ? 'E' : 'C' }));
const PAIRS: ContactPair[] = [];
for (let i = 0; i < 36; i += 1) for (const gap of [4, 5, 9, 14]) if (i + gap < 40 && (i * 7 + gap) % 3 !== 0) PAIRS.push([i, i + gap, ((i * 13 + gap) % 10) / 10, i % 4 === 0 ? 0 : 1]);
const FUNNEL: Landscape = {
  snapshots: 2500,
  replicas: 10,
  unit: 'CABS interaction energy, lower is tighter',
  points: Array.from({ length: 600 }, (_, i) => {
    const t = (i * 0.61803398875) % 1;
    const rmsd = i % 7 === 0 ? 2 + 30 * t : Math.abs(0.8 + 14 * t * t);
    return [Math.round(rmsd * 100) / 100, Math.round((-62 + rmsd * 1.9 + 8 * ((i * 7919) % 100) / 100) * 100) / 100, (i % 10) + 1] as [number, number, number];
  }),
  best: { energy: -62.4, peptide_rmsd_A: 0.9 },
  funnel: { lowest: 100, within_3A: 0.74, within_5A: 0.89, median_rmsd_A: 1.8 },
  energy_range: [-62.4, 12],
  models: [{ n: 1, peptide_rmsd_A: 0, energy: -62.4 }, { n: 2, peptide_rmsd_A: 1.2, energy: -60.1 }, { n: 3, peptide_rmsd_A: 1.3, energy: -59.8 }, { n: 4, peptide_rmsd_A: 6.4, energy: -48 }, { n: 5, peptide_rmsd_A: 14.2, energy: -33 }],
};
const SCATTERED: Landscape = { ...FUNNEL, funnel: { lowest: 100, within_3A: 0, within_5A: 0, median_rmsd_A: 23.1 }, best: { energy: -78.2, peptide_rmsd_A: 23.4 }, models: FUNNEL.models.map((m, i) => ({ ...m, peptide_rmsd_A: i === 0 ? 0 : 20 + i * 2, energy: -40 - i * 3 })) };

export const cabs: GalleryEntry[] = [
  {
    id: 'EstimateCard',
    group: 'Data',
    owner: 'M3',
    notes: 'What a job would take: the time as a range with the evidence behind it, the stages with their numbers, the hardware in four tiles, the cost (money only where it was priced, "not priced" otherwise) and the warnings, first.',
    states: [
      { name: 'cpu-only-not-priced', node: <EstimateCard estimate={FLEX} /> },
      { name: 'gpu-priced-with-warning', node: <EstimateCard estimate={SCREEN} /> },
      { name: 'compact', node: <div className="max-w-sm"><EstimateCard estimate={FLEX} variant="compact" heading="What this study would take" /></div> },
      { name: 'behind-a-queue-resources-first', node: <EstimateCard estimate={SCREEN} emphasis="resources" queue={{ ahead_seconds: 5400, position: 3 }} /> },
      { name: 'measured', node: <EstimateCard estimate={{ ...FLEX, evidence: 'measured', warnings: [], notes: [] }} /> },
    ],
  },
  {
    id: 'EstimateStrip',
    group: 'Data',
    owner: 'M3',
    notes: 'The numbers an operator reads first, in one row: time and its evidence, the GPU and its memory, cores, memory, disk, energy and money.',
    states: [
      { name: 'gpu-priced', node: <EstimateStrip estimate={SCREEN} /> },
      { name: 'cpu-only-not-priced', node: <EstimateStrip estimate={FLEX} /> },
    ],
  },
  {
    id: 'SentForApproval',
    group: 'Feedback',
    owner: 'M3',
    notes: 'The answer to a request that waits for the operator: not a toast, because nothing has started. The submission, what it would take, and the way to My submissions.',
    states: [{ name: 'waiting-behind-one-job', node: <SentForApproval submission={HELD} onShowSubmissions={() => undefined} onBack={() => undefined} backLabel="Prepare another study" /> }],
  },
  {
    id: 'ProfileChart',
    group: 'Data',
    owner: 'M3',
    notes: 'One value for each residue along the chain: a line with a labelled axis, the secondary structure under it, a band over the stretches that stand out, a dashed reference, a cursor for the pointer and the arrow keys, and the same numbers as a table.',
    states: [
      { name: 'fluctuation-with-structure', node: <ProfileChart title="Fluctuation of each residue" summary="40 residues. The median fluctuation is 0.72 Å and the largest is 4.0 Å. One stretch stands out." valueName="Fluctuation" unit="Å" points={PROFILE} bands={[{ from: 31, to: 39, label: 'Most mobile' }]} reference={{ value: 0.72, label: 'median 0.72 Å' }} /> },
      { name: 'peptide-without-structure', node: <ProfileChart title="Fluctuation of each residue" summary="10 residues." valueName="Fluctuation" unit="Å" points={PROFILE.slice(0, 10).map((p) => ({ ...p, ss: null }))} /> },
    ],
  },
  {
    id: 'ContactMap',
    group: 'Data',
    owner: 'M3',
    notes: 'Which residues touch which across an ensemble, against the input: the lower triangle is how often, the upper marks the input contacts; lost contacts are outlined, gained ones carry a dot (shape, not hue).',
    states: [
      { name: 'ensemble-against-input', node: <ContactMap title="Residue contacts" summary="Contacts of the input structure: 96. Lost in most of the 10 models: 31. New and held in most: 12." labels={labels} pairs={PAIRS} models={10} /> },
    ],
  },
  {
    id: 'BarList',
    group: 'Data',
    owner: 'M3',
    notes: 'A short ranked list as bars from zero with the number at the end of each, and the same rows as a table.',
    states: [
      { name: 'hot-spots', node: <BarList title="Hot spots" summary="Receptor residues that touch the peptide in at least one of the 10 models: 6. A44 does so in the most." rows={[['A44', 0.9], ['A8', 0.7], ['A70', 0.5], ['A68', 0.4], ['A42', 0.2], ['A47', 0.1]].map(([label, v]) => ({ id: label as string, label: label as string, value: v as number, display: `${Math.round((v as number) * 100)}%` }))} full={1} labelName="Receptor residue" valueName="Models" selectedId="A44" /> },
      { name: 'empty', node: <BarList title="Hot spots" summary="None." rows={[]} labelName="Receptor residue" valueName="Models" empty="No receptor residue touches the peptide." /> },
    ],
  },
  {
    id: 'DockingLandscape',
    group: 'Data',
    owner: 'M3',
    notes: 'Every snapshot of a docking by how far its peptide is from the top model and what it scored (CABS-flex\'s own energy unit, said in words): the lowest are darker, the models are numbered, 3 Å is shaded.',
    states: [
      { name: 'funnel', node: <DockingLandscape landscape={FUNNEL} selectedModel={2} onSelect={() => undefined} /> },
      { name: 'no-funnel-several-poses', node: <DockingLandscape landscape={SCATTERED} /> },
    ],
  },
];
