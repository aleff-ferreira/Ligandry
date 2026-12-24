// The chemistry components of the flexibility model (UX_SPEC 5.6, 5.7, 5.10, owner W7): MoleculeDrawing, BondList,
// FlexBadge, FlexHeadline, RigidAcknowledgement, FreezeAssistant and the audit panel of the per-molecule drawer. The
// documents are the golden molecules of 5.12 (benznidazole 5, muscone 14 with TORSDOF 0, the 15-mer 62 over the limit).
import { useState } from 'react';
import {
  BondList,
  DrawingLegend,
  FlexAuditPanel,
  FlexBadge,
  FlexHeadline,
  FreezeAssistantPanel,
  golden,
  MoleculeDrawing,
  PocketDiagram2D,
  RigidAcknowledgement,
  summaries,
  drawingSummary,
  peptideWhatIf,
  type Drawing,
  type PocketContact,
  type PocketGeometry,
} from '../../src/shared/chem';
import { copy } from '../../src/shared/messages';
import { Button } from '../../src/shared/ui';
import type { GalleryEntry } from '../registry';

const GOLDEN = golden();

// A phenol with an amino group, laid in its plane (angstroms, y down), and the three residues that touch it.
const MAP_CONTACTS: PocketContact[] = [
  { residue: 'B:SER14', atoms: 'OG · O1', distance_A: 3.0, interaction: 'proximity' },
  { residue: 'B:LEU17', atoms: 'CD1 · C2', distance_A: 3.6, interaction: 'proximity' },
  { residue: 'B:TYR110', atoms: 'OH · N1', distance_A: 2.75, interaction: 'proximity' },
];
const MAP_GEOMETRY: PocketGeometry = {
  atoms: [
    ...Array.from({ length: 6 }, (_, k) => ({ x: 1.4 * Math.cos((k * Math.PI) / 3), y: 1.4 * Math.sin((k * Math.PI) / 3), element: 'C' })),
    { x: 2.76, y: 0, element: 'O' },
    { x: -2.76, y: 0, element: 'N' },
  ],
  bonds: [
    { a: 0, b: 1, order: 2 }, { a: 1, b: 2, order: 1 }, { a: 2, b: 3, order: 2 }, { a: 3, b: 4, order: 1 }, { a: 4, b: 5, order: 2 }, { a: 5, b: 0, order: 1 },
    { a: 0, b: 6, order: 1 }, { a: 3, b: 7, order: 1 },
  ],
  residues: { 'B:SER14': { atom: 6, angle: 0 }, 'B:LEU17': { atom: 1, angle: -1.9 }, 'B:TYR110': { atom: 7, angle: Math.PI } },
};
const SUMMARIES = summaries();
const bnz = GOLDEN.benznidazole;
const mus = GOLDEN.muscone;
const pep = GOLDEN.peptide15mer;

const byYou: Drawing = {
  ...(bnz.drawing as Drawing),
  bonds: (bnz.drawing as Drawing).bonds.map((b) => (b.a === 13 && b.b === 14 ? { ...b, state: 'frozen' as const, reason: 'user' as const } : b)),
};

const hexagon: Drawing = {
  atoms: Array.from({ length: 6 }, (_, k) => ({ i: k + 1, el: 'C', x: 40 + 20 * Math.cos((k * Math.PI) / 3), y: 40 + 20 * Math.sin((k * Math.PI) / 3), charge: 0, h: 0 })),
  bonds: Array.from({ length: 6 }, (_, k) => ({ a: k + 1, b: ((k + 1) % 6) + 1, order: 1 as const, state: 'plain' as const, reason: null })),
  viewBox: '5 5 70 70',
};

const noop = () => undefined;
const whatIf = async (body: { freeze?: readonly unknown[] }) => peptideWhatIf(body.freeze ?? []);
const previewRule = async () => ({ matches: { bonds: 412, molecules: 188 }, noop_molecules: 0, free_delta: { total: -1316, by_molecule_min: -7, by_molecule_max: -1 }, over_limit_change: {}, sample: [], valid_smarts: true, error: null, seconds: 0.1 });

function AckDemo() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>{copy('flex.mode.rigid.title')}</Button>
      <RigidAcknowledgement open={open} onOpenChange={setOpen} molecules={6} onAcknowledge={noop} />
    </>
  );
}

const headline = [
  { text: '6 molecules', status: 'default' as const, ref: { step: 'molecules' as const, field: 'count' } },
  { text: ': all free to bend (median 5 free bonds, longest 6). 0 rigid bodies. ', status: null, ref: null },
  { text: '3 need your decision', status: 'decision' as const, ref: { step: 'flexibility' as const, field: 'decisions' } },
  { text: '.', status: null, ref: null },
];

export const chem: GalleryEntry[] = [
  {
    id: 'MoleculeDrawing',
    group: 'Data',
    owner: 'W7',
    notes: 'A molecule drawn from server 2D coordinates. Thick line and bent arrow = free, thin line and bar = frozen, dashed and break = cut, a dot beside the bar = fixed by you. No hue (L12); legible at 24, 32 and 200 px; the list is the keyboard interface.',
    states: [
      { name: 'audit', node: <MoleculeDrawing drawing={bnz.drawing} name="benznidazole" mode="audit" summary={drawingSummary('benznidazole', bnz.counts)} /> },
      { name: 'ring-cut', node: <MoleculeDrawing drawing={mus.drawing} name="muscone" mode="audit" summary={drawingSummary('muscone', mus.counts)} /> },
      { name: 'fixed-by-you', node: <MoleculeDrawing drawing={byYou} name="benznidazole" mode="audit" summary={drawingSummary('benznidazole', bnz.counts)} legend={false} /> },
      { name: 'highlighted-bond', node: <MoleculeDrawing drawing={bnz.drawing} name="benznidazole" mode="audit" highlight="2-3" highlightLabel="C2-C3" legend={false} /> },
      { name: 'freeze-preview', node: <MoleculeDrawing drawing={bnz.drawing} name="benznidazole" mode="audit" outlined={new Set(['2-12'])} legend={false} /> },
      { name: 'static', node: <MoleculeDrawing drawing={bnz.drawing} name="benznidazole" mode="static" summary={drawingSummary('benznidazole', bnz.counts)} /> },
      { name: 'plain-nothing-twists', node: <MoleculeDrawing drawing={hexagon} name="adamantane" mode="audit" size={120} /> },
      { name: 'size-24', node: <MoleculeDrawing drawing={bnz.drawing} name="benznidazole" mode="thumbnail" size={24} /> },
      { name: 'size-32', node: <MoleculeDrawing drawing={bnz.drawing} name="benznidazole" mode="thumbnail" size={32} /> },
      { name: 'size-200', node: <MoleculeDrawing drawing={bnz.drawing} name="benznidazole" mode="audit" size={200} legend={false} /> },
      { name: 'no-drawing', node: <MoleculeDrawing drawing={null} name="supplied-rigid" mode="audit" /> },
      { name: 'legend', node: <DrawingLegend plain /> },
    ],
  },
  {
    id: 'BondList',
    group: 'Data',
    owner: 'W7',
    notes: 'The keyboard and screen-reader twin of the drawing: every bond, its state, the reason in words, the remedy. Terminal bonds are collapsed and counted; one tab stop, arrows move; read-only on a finished screen.',
    states: [
      { name: 'benznidazole', node: <BondList name="benznidazole" bonds={bnz.bonds} counts={bnz.counts} perBond={0.2983} canFreezeBond onChange={noop} /> },
      { name: 'muscone-cut-ring', node: <BondList name="muscone" bonds={mus.bonds} counts={mus.counts} canFreezeBond onChange={noop} /> },
      { name: 'no-freeze-hook', node: <BondList name="benznidazole" bonds={bnz.bonds.slice(0, 6)} canFreezeBond={false} onChange={noop} /> },
      { name: 'read-only', node: <BondList name="benznidazole" bonds={bnz.bonds.slice(0, 6)} readOnly /> },
      { name: 'picking', node: <BondList name="peptide-15mer" bonds={pep.bonds.slice(0, 5)} canFreezeBond pick={{ picked: new Set(['1-2']), onToggle: noop }} /> },
    ],
  },
  {
    id: 'FlexBadge',
    group: 'Data',
    owner: 'W7',
    notes: 'What travels with a score (FX-9): the labels of 5.10, a shape beside each word, `estimated` for a count an engine does not report, and the flags that never leave.',
    states: [
      { name: 'free-bonds', node: <FlexBadge summary={SUMMARIES.flexible!} /> },
      { name: 'frozen-by-you', node: <FlexBadge summary={SUMMARIES.custom!} /> },
      { name: 'rigid-body-your-choice', node: <FlexBadge summary={SUMMARIES.rigid!} /> },
      { name: 'no-bond-can-rotate', node: <FlexBadge summary={SUMMARIES.chemistry_rigid!} /> },
      { name: 'engine-decides', node: <FlexBadge summary={SUMMARIES.engine_decides!} /> },
      { name: 'prepared-elsewhere', node: <FlexBadge summary={SUMMARIES.supplied!} /> },
      { name: 'estimated', node: <FlexBadge summary={SUMMARIES.estimated!} /> },
      { name: 'ring-fixed', node: <FlexBadge summary={SUMMARIES.flexible!} ringFixedIn={['GNINA']} /> },
      { name: 'not-reported', node: <FlexBadge summary={{ ...SUMMARIES.flexible!, basis: 'n/a', engine_confirmed: null }} engine="GNINA" /> },
    ],
  },
  {
    id: 'FlexHeadline',
    group: 'Guidance',
    owner: 'W7',
    notes: 'The server\'s sentence about how the molecules may move, with the status of each clause underlined and said in words; the stamp appears only for a rigid-body choice.',
    states: [
      { name: 'decision-open', node: <FlexHeadline tokens={headline} protein={['The protein is held rigid.']} shape={{ kind: 'keep_file_3d', seed: 42 }} onSlot={noop} /> },
      { name: 'rigid-stamp', node: <FlexHeadline tokens={headline.slice(0, 2)} stamp /> },
      { name: 'updating', node: <FlexHeadline tokens={headline.slice(0, 2)} updating /> },
    ],
  },
  {
    id: 'RigidAcknowledgement',
    group: 'Overlays',
    owner: 'W7',
    notes: 'The only place that may set the rigid mode (U3). The safe button holds the focus; the other waits for the tick and says why.',
    states: [{ name: 'trigger', node: <AckDemo /> }],
  },
  {
    id: 'FreezeAssistant',
    group: 'Overlays',
    owner: 'W7',
    notes: 'Freeze bonds so a molecule fits: it proposes with a live counter and never applies; backbone bonds are never suggested.',
    states: [
      { name: 'over-limit', node: <div className="w-[min(30rem,100%)]"><FreezeAssistantPanel ligand="peptide-15mer" engine="autodock-gpu" audit={pep} whatIf={whatIf} previewRule={previewRule} canFreezeBond onApply={noop} onCancel={noop} active={false} /></div> },
      { name: 'rules-only', node: <div className="w-[min(30rem,100%)]"><FreezeAssistantPanel ligand="peptide-15mer" engine="autodock-gpu" audit={pep} whatIf={whatIf} canFreezeBond={false} onApply={noop} onCancel={noop} active={false} /></div> },
    ],
  },
  {
    id: 'FlexAuditPanel',
    group: 'Data',
    owner: 'W7',
    notes: 'The content of the per-molecule drawer: Bonds, Counts, Starting shape, Engines, File. The same content opens as a sheet on NEW.FLEX and in place on the molecule screen.',
    states: [
      { name: 'benznidazole', node: <div className="w-[min(46rem,100%)]"><FlexAuditPanel audit={bnz} bands={GOLDEN.bands} limitInfo={GOLDEN.limitInfo} canFreezeBond onChange={noop} /></div> },
      { name: 'muscone-torsdof-0', node: <div className="w-[min(46rem,100%)]"><FlexAuditPanel audit={mus} bands={GOLDEN.bands} limitInfo={GOLDEN.limitInfo} tab="counts" canFreezeBond /></div> },
      { name: 'over-limit-peptide', node: <div className="w-[min(46rem,100%)]"><FlexAuditPanel audit={pep} bands={GOLDEN.bands} limitInfo={GOLDEN.limitInfo} onDecide={noop} onOpenAssistant={noop} /></div> },
      { name: 'rigid-converter-file', node: <div className="w-[min(46rem,100%)]"><FlexAuditPanel audit={GOLDEN.suppliedRigid} bands={GOLDEN.bands} limitInfo={GOLDEN.limitInfo} onDecide={noop} /></div> },
      { name: 'read-only', node: <div className="w-[min(46rem,100%)]"><FlexAuditPanel audit={GOLDEN.benznidazoleAfterRun} bands={GOLDEN.bands} limitInfo={GOLDEN.limitInfo} readOnly /></div> },
    ],
  },
  {
    id: 'PocketDiagram2D',
    group: 'Data',
    owner: 'W7',
    notes: 'The map of a pose and its pocket (UX_SPEC 6.4). Laid on its plane: the pose as a structural formula, each residue in its direction round it, its spoke on the atom it touches. Without the pose in a plane: the radial layout round a capsule. A residue in front is drawn with its atom ringed.',
    states: [
      { name: 'radial', node: <div className="w-[min(34rem,100%)]"><PocketDiagram2D ligandName="benznidazole" contacts={MAP_CONTACTS} /></div> },
      { name: 'in-its-plane', node: <div className="w-[min(34rem,100%)]"><PocketDiagram2D ligandName="benznidazole" contacts={MAP_CONTACTS} geometry={MAP_GEOMETRY} /></div> },
      { name: 'residue-in-front', node: <div className="w-[min(34rem,100%)]"><PocketDiagram2D ligandName="benznidazole" contacts={MAP_CONTACTS} geometry={MAP_GEOMETRY} selectedResidue="B:TYR110" onSelectResidue={noop} /></div> },
    ],
  },
];

