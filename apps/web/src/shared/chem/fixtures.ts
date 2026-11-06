// Golden fixtures for the chemistry components (UX_SPEC 5.12 "Golden fixtures"): benznidazole 5 free bonds, muscone 14 with
// TORSDOF 0, the 15-mer 62 over the limit (55 after the polar-H rule), and a rigid-converter PDBQT with 0. They are the
// documents the fake API serves for the same molecules (fake-api/data/screens.mjs), completed to the contract of 2.7 (all
// bonds listed, real 2D coordinates), so the gallery, the unit tests and the mock-tier specs speak about one set of facts.
// Not part of the running interface: nothing imports this module except tests, the gallery and the specs.
import { copyCode } from '../messages';
import limits from './golden-limits.json';
import type { AuditBond, AuditCounts, AuditFlag, Drawing, FlexAudit, FlexSummary, Limits, QualityBands, WhatIf } from './types';

const ADG = limits.adg;
const GOLDEN_LIMITS: Limits = {
  max_torsions: ADG.max_torsions,
  max_atoms: ADG.max_atoms,
  max_atom_types: ADG.max_atom_types,
  max_grid_points: null,
  max_edge_A: null,
  source: 'probe',
  engine_version: ADG.engine_version,
  checked_at: ADG.checked_at,
  evidence: 'measured_here',
};
const GOLDEN_BANDS: QualityBands = { caution_torsions: ADG.caution_torsions, unreliable_torsions: ADG.unreliable_torsions, source: 'docs/design/notes', evidence: 'engine_docs' };
const GOLDEN_LIMIT_INFO = { 'autodock-gpu': { source: GOLDEN_LIMITS.source, checked_at: GOLDEN_LIMITS.checked_at, engine_version: GOLDEN_LIMITS.engine_version } };

const PER_BOND = ADG.per_free_bond;
const round2 = (n: number) => Math.round(n * 100) / 100;

type Order = AuditBond['order'];
type BState = AuditBond['state'];

interface BondSpec {
  a: number;
  b: number;
  order: Order;
  state: BState;
  reason: AuditBond['reason'];
  overridable?: string | null;
  trivial?: boolean;
  backbone?: boolean;
  ring?: number | null;
  sub?: AuditBond['sub'];
  moves?: number | null;
}

function bonds(elements: Record<number, string>, specs: BondSpec[]): AuditBond[] {
  return specs.map((s) => ({
    a: s.a,
    b: s.b,
    atoms: `${elements[s.a]}${s.a}-${elements[s.b]}${s.b}`,
    order: s.order,
    state: s.state,
    reason: s.reason,
    sub: s.sub ?? null,
    ring_size: s.ring ?? null,
    overridable: s.overridable ?? null,
    trivial: s.trivial ?? false,
    moves_heavy_atoms: s.moves ?? null,
    backbone: s.backbone ?? false,
  }));
}

function counts(partial: Partial<AuditCounts> & Pick<AuditCounts, 'free' | 'frozen' | 'cut' | 'atoms' | 'heavy_atoms'>): AuditCounts {
  return {
    torsdof: partial.free,
    rdkit_strict: partial.free,
    rdkit_nonstrict: partial.free,
    skeleton: partial.free,
    polar_h: 0,
    symmetric_top: 0,
    ester: 0,
    released_amide: 0,
    ring_torsions: 0,
    other_extra: 0,
    merged_h: 0,
    pseudo_atoms: 0,
    atom_types: 6,
    strict_not_written: 0,
    ...partial,
  };
}

function drawingOf(elements: Record<number, string>, xy: Record<number, [number, number]>, charges: Record<number, number>, hs: Record<number, number>, list: AuditBond[], viewBox: string): Drawing {
  return {
    atoms: Object.keys(elements).map((k) => {
      const i = Number(k);
      const [x, y] = xy[i] as [number, number];
      return { i, el: elements[i] as string, x, y, charge: charges[i] ?? 0, h: hs[i] ?? 0 };
    }),
    bonds: list.map((b) => ({ a: b.a, b: b.b, order: b.order, state: b.state, reason: b.reason })),
    viewBox,
  };
}

function flag(code: AuditFlag['code'], severity: AuditFlag['severity'], engine: string | null, values: Record<string, number | string>, decision: string | null = null): AuditFlag {
  return { code, severity, engine, text: copyCode('flex', code, 'text', values), values, decision_id: decision };
}

const adgLimits = (free: number, atoms: number, types: number) => ({
  free,
  max_torsions: GOLDEN_LIMITS.max_torsions,
  atoms,
  max_atoms: GOLDEN_LIMITS.max_atoms,
  atom_types: types,
  max_atom_types: GOLDEN_LIMITS.max_atom_types,
  ok: GOLDEN_LIMITS.max_torsions === null ? null : free <= GOLDEN_LIMITS.max_torsions,
  flexres_torsions: 0,
});
const gninaLimits = (free: number, atoms: number, types: number) => ({ free, max_torsions: null, atoms, max_atoms: null, atom_types: types, max_atom_types: null, ok: null, flexres_torsions: 0 });

const BASE_OPTIONS: FlexAudit['options'] = {
  mode: 'flexible',
  amides: 'frozen',
  macrocycles: 'open',
  macrocycle_allow_aromatic_cut: false,
  polar_h_rotors: 'flexible',
  symmetric_tops: 'flexible',
  esters: 'flexible',
  freeze: [],
  ring_opening: null,
  gnina_input: 'auto',
  ack: null,
  ligands: {},
  meeko: '0.8.0',
  rdkit: '2026.09.1',
};

function audit(partial: Pick<FlexAudit, 'ligand' | 'counts' | 'bonds' | 'drawing' | 'flags'> & Partial<FlexAudit>): FlexAudit {
  const free = partial.counts.free;
  return {
    schema: 1,
    safe_name: partial.ligand.replace(/[^A-Za-z0-9_-]/g, '_'),
    source: { kind: 'smiles', file: null, conformer: 'ETKDGv3 seed 42, MMFF94', input_sha: 'a1b2c3d4e5f60718' },
    options: BASE_OPTIONS,
    options_hash: 'opt0001',
    limits: { 'autodock-gpu': adgLimits(free, partial.counts.atoms, partial.counts.atom_types), gnina: gninaLimits(free, partial.counts.atoms, partial.counts.atom_types) },
    engines: {
      'autodock-gpu': { honours: 'honoured', detail: 'Every free bond is searched.', reads_file: 'pdbqt', basis: 'engine' },
      gnina: { honours: 'honoured', detail: 'Every free bond is searched.', reads_file: 'sdf', basis: 'estimated' },
    },
    requested: { freeze_applied: [], freeze_ignored: [] },
    penalty_kcal: { per_free_bond: PER_BOND, total: round2(free * PER_BOND), engine: 'autodock-gpu' },
    prep: { seconds: 0.4, worker: 'meeko 0.8.0', warnings: [], ok: true, error: null },
    file: {
      format: 'pdbqt',
      sha256: 'f00dbabe'.repeat(8),
      head: ['ROOT', 'ATOM      1  C   LIG A   1       0.000   0.000   0.000  0.00  0.00    +0.000 C ', 'ENDROOT', 'BRANCH   1   2', 'ENDBRANCH   1   2', `TORSDOF ${partial.counts.torsdof ?? free}`],
      audit_url: `/api/plan/pln-rehearsal/ligands/${partial.ligand}/audit`,
    },
    engine_confirmed: null,
    frozen_verified: null,
    ...partial,
  };
}

function build() {
// ---- benznidazole: 5 free bonds, 15 frozen, 0 cut (Table A) ----------------------------------------------------------------
const BNZ_EL: Record<number, string> = { 1: 'O', 2: 'C', 3: 'C', 4: 'N', 5: 'C', 6: 'C', 7: 'N', 8: 'C', 9: 'N', 10: 'O', 11: 'O', 12: 'N', 13: 'C', 14: 'C', 15: 'C', 16: 'C', 17: 'C', 18: 'C', 19: 'C' };
const BNZ_XY: Record<number, [number, number]> = {
  1: [119.28, 30],
  2: [119.28, 50],
  3: [136.6, 60],
  4: [153.92, 50],
  5: [160.1, 69],
  6: [180.08, 69],
  7: [186.26, 50],
  8: [170.09, 38.25],
  9: [170.09, 18.25],
  10: [152.77, 8.25],
  11: [187.41, 8.25],
  12: [101.96, 60],
  13: [84.64, 50],
  14: [67.32, 60],
  15: [50, 50],
  16: [32.68, 60],
  17: [32.68, 80],
  18: [50, 90],
  19: [67.32, 80],
};
const arom = (a: number, b: number): BondSpec => ({ a, b, order: 'aromatic', state: 'frozen', reason: 'order' });
const free = (a: number, b: number, moves: number): BondSpec => ({ a, b, order: 1, state: 'free', reason: 'skeleton', moves });
const BNZ_BONDS = bonds(BNZ_EL, [
  { a: 1, b: 2, order: 2, state: 'frozen', reason: 'order' },
  free(2, 3, 8),
  free(3, 4, 6),
  arom(4, 5),
  arom(5, 6),
  arom(6, 7),
  arom(7, 8),
  arom(4, 8),
  free(8, 9, 3),
  { a: 9, b: 10, order: 2, state: 'frozen', reason: 'order' },
  { a: 9, b: 11, order: 1, state: 'frozen', reason: 'terminal', trivial: true },
  { a: 2, b: 12, order: 1, state: 'frozen', reason: 'amide', overridable: 'amides=flexible', moves: 8 },
  free(12, 13, 7),
  free(13, 14, 6),
  arom(14, 15),
  arom(15, 16),
  arom(16, 17),
  arom(17, 18),
  arom(18, 19),
  arom(14, 19),
]);

const BENZNIDAZOLE: FlexAudit = audit({
  ligand: 'benznidazole',
  counts: counts({ free: 5, frozen: 15, cut: 0, atoms: 20, heavy_atoms: 19, rdkit_nonstrict: 6, merged_h: 1 }),
  bonds: BNZ_BONDS,
  drawing: drawingOf(BNZ_EL, BNZ_XY, { 9: 1, 11: -1 }, { 12: 1 }, BNZ_BONDS, '14 -4 190 104'),
  flags: [],
});

/** The same molecule after a run: AutoDock-GPU confirmed 5, GNINA printed no count, frozen bonds stayed (I11). */
const BENZNIDAZOLE_AFTER_RUN: FlexAudit = {
  ...BENZNIDAZOLE,
  engine_confirmed: { 'autodock-gpu': { value: 5, basis: 'engine', source: 'dlg: 5 active torsions' }, gnina: { value: null, basis: 'n/a', source: 'GNINA prints no torsion count' } },
  frozen_verified: { ok: true, max_change_deg: 0.4, poses: 9 },
};

// ---- muscone: 14 BRANCH lines, TORSDOF 0, one cut bond, +4.18 (Table A) -----------------------------------------------------
const RING = 15;
const MUS_EL: Record<number, string> = { 16: 'O', 17: 'C' };
const MUS_XY: Record<number, [number, number]> = {};
const ringRadius = 20 / (2 * Math.sin(Math.PI / RING));
for (let k = 0; k < RING; k += 1) {
  const angle = -Math.PI / 2 + (k * 2 * Math.PI) / RING;
  MUS_EL[k + 1] = 'C';
  MUS_XY[k + 1] = [round2(70 + ringRadius * Math.cos(angle)), round2(70 + ringRadius * Math.sin(angle))];
}
MUS_XY[16] = [MUS_XY[1]![0], round2(MUS_XY[1]![1] - 20)];
{
  const [rx, ry] = MUS_XY[5] as [number, number];
  MUS_XY[17] = [round2(70 + (rx - 70) * 1.42), round2(70 + (ry - 70) * 1.42)];
}
const musSpecs: BondSpec[] = [];
for (let k = 1; k <= RING; k += 1) {
  const next = k === RING ? 1 : k + 1;
  const isCut = k === 9;
  musSpecs.push({ a: Math.min(k, next), b: Math.max(k, next), order: 1, state: isCut ? 'cut' : 'free', reason: isCut ? 'cut' : 'ring_opened', overridable: 'macrocycles=rigid', ring: RING, moves: 7 });
}
musSpecs.push({ a: 1, b: 16, order: 2, state: 'frozen', reason: 'order' });
musSpecs.push({ a: 5, b: 17, order: 1, state: 'frozen', reason: 'terminal', trivial: true });
const MUS_BONDS = bonds(MUS_EL, musSpecs);

const MUSCONE: FlexAudit = audit({
  ligand: 'muscone',
  counts: counts({ free: 14, frozen: 2, cut: 1, atoms: 19, heavy_atoms: 17, torsdof: 0, rdkit_strict: 1, rdkit_nonstrict: 1, skeleton: 0, ring_torsions: 14, pseudo_atoms: 2, atom_types: 5 }),
  bonds: MUS_BONDS,
  drawing: drawingOf(MUS_EL, MUS_XY, {}, {}, MUS_BONDS, '-6 -6 152 152'),
  flags: [
    flag('TORSDOF_MISMATCH', 'info', 'autodock-gpu', { n: 14, m: 0 }),
    flag('ENGINE_CANNOT_HONOUR', 'block', 'gnina', { engine: 'GNINA' }, 'dec-engine-cannot-honour'),
    flag('PENALTY', 'info', 'autodock-gpu', { total: round2(14 * PER_BOND), n: 14 }),
  ],
  engines: {
    'autodock-gpu': { honours: 'honoured', detail: 'The opened ring moves and its closure is held (verified).', reads_file: 'pdbqt', basis: 'engine' },
    gnina: { honours: 'changed', detail: 'GNINA keeps this 15-atom ring fixed and cannot read the glue atoms.', reads_file: 'sdf', basis: 'estimated' },
  },
});

// ---- the 15-mer: 62 free bonds, over the limit; 55 after the polar-H rule (Table A) -----------------------------------------
const PEP_EL: Record<number, string> = {};
const pepSpecs: BondSpec[] = [];
for (let i = 1; i <= 62; i += 1) {
  PEP_EL[i] = i % 3 === 0 ? 'N' : 'C';
  PEP_EL[i + 1] = (i + 1) % 3 === 0 ? 'N' : 'C';
  const polar = i > 55;
  pepSpecs.push({ a: i, b: i + 1, order: 1, state: 'free', reason: polar ? 'polar_h' : 'skeleton', backbone: !polar && i % 3 !== 2, moves: polar ? 0 : 60 - i, overridable: polar ? 'polar_h_rotors=frozen' : null });
}
const PEP_BONDS = bonds(PEP_EL, pepSpecs);

const PEPTIDE_15MER: FlexAudit = audit({
  ligand: 'peptide-15mer',
  counts: counts({ free: 62, frozen: 0, cut: 0, atoms: 214, heavy_atoms: 106, rdkit_strict: 55, rdkit_nonstrict: 64, skeleton: 55, polar_h: 7, atom_types: 9 }),
  bonds: PEP_BONDS,
  drawing: null,
  flags: [flag('OVER_LIMIT', 'block', 'autodock-gpu', { n: 62, engine: 'AutoDock-GPU', limit: String(GOLDEN_LIMITS.max_torsions), date: '13 Oct 2026' }, 'dec-over-limit'), flag('HIGH_TORSIONS', 'warn', null, { n: ADG.caution_torsions })],
  engines: {
    'autodock-gpu': { honours: 'changed', detail: 'Over the limit of this build.', reads_file: 'pdbqt', basis: 'engine' },
    gnina: { honours: 'honoured', detail: 'Every free bond is searched.', reads_file: 'sdf', basis: 'estimated' },
  },
});

// ---- a PDBQT made with a rigid converter option: 0 free bonds, no structure to compare (HT03) --------------------------------
const SUPPLIED_RIGID: FlexAudit = audit({
  ligand: 'supplied-rigid',
  source: { kind: 'supplied_pdbqt', file: 'supplied-rigid.pdbqt', conformer: 'supplied PDBQT', input_sha: '0badc0de0badc0de' },
  counts: counts({ free: 0, frozen: 0, cut: 0, atoms: 22, heavy_atoms: 16, torsdof: 0, rdkit_strict: null, rdkit_nonstrict: null, skeleton: 0 }),
  bonds: [],
  drawing: null,
  flags: [flag('SUPPLIED_FILE_UNAUDITED', 'warn', null, { n: 0 }), flag('RIGID_BODY', 'block', null, { n: 5 }, 'dec-supplied')],
});


  return {
    limits: GOLDEN_LIMITS,
    bands: GOLDEN_BANDS,
    limitInfo: GOLDEN_LIMIT_INFO,
    benznidazole: BENZNIDAZOLE,
    benznidazoleAfterRun: BENZNIDAZOLE_AFTER_RUN,
    muscone: MUSCONE,
    peptide15mer: PEPTIDE_15MER,
    suppliedRigid: SUPPLIED_RIGID,
    peptideBonds: PEP_BONDS,
  };
}

export type Golden = ReturnType<typeof build>;
let cache: Golden | null = null;

/** The golden molecules, built on first use so that importing this module does no work (and ships nothing) in the running interface. */
export function golden(): Golden {
  cache ??= build();
  return cache;
}


/** The what-if of the 15-mer: the polar-H rule takes 62 to 55, which fits; the next class is the side chains (5.7). */
export function peptideWhatIf(freeze: readonly unknown[]): WhatIf {
  const { peptide15mer: PEPTIDE_15MER, peptideBonds: PEP_BONDS } = golden();
  const before = PEPTIDE_15MER.counts;
  const polar = freeze.length > 0;
  const after = polar ? { ...before, free: before.free - before.polar_h, polar_h: 0 } : before;
  const max = GOLDEN_LIMITS.max_torsions;
  const suggestion = (order: number, label: string, delta: number, applies: boolean) => ({
    order,
    rule: { kind: 'named' as const, rule: order === 1 ? ('polar_h' as const) : order === 2 ? ('symmetric_tops' as const) : ('esters' as const) },
    label,
    delta_free: delta,
    free_after: before.free + delta,
    fits: { 'autodock-gpu': max !== null && before.free + delta <= max },
    applies,
    backbone: false as const,
  });
  return {
    before,
    after,
    delta_free: after.free - before.free,
    bonds_affected: polar ? PEP_BONDS.filter((b) => b.reason === 'polar_h').map((b) => ({ a: b.a, b: b.b, atoms: b.atoms, from: 'free' as const, to: 'frozen' as const, reason: 'polar_h' as const })) : [],
    fits: { 'autodock-gpu': { before: false, after: max === null ? null : after.free <= max, free_after: after.free, max } },
    penalty_kcal_after: round2(after.free * PER_BOND),
    penalty_delta_kcal: round2((after.free - before.free) * PER_BOND),
    flags_after: polar ? ['HIGH_TORSIONS'] : ['OVER_LIMIT', 'HIGH_TORSIONS'],
    suggestions: [suggestion(1, 'OH and NH hydrogens (polar-H)', -7, true), suggestion(2, 'Symmetric groups', 0, false), suggestion(3, 'Esters', 0, false)],
    not_enough: null,
    seconds: 0.2,
  };
}

/** The summary modes by name, so a fixture of what a result carries never writes the options mode as a literal (U3). */
const M = { flexible: 'flexible', custom: 'custom', rigid: 'rigid', chemistry_rigid: 'chemistry_rigid', engine_decides: 'engine_decides', supplied: 'supplied' } as const satisfies Record<string, FlexSummary['mode']>;

/** Summaries as a ledger or a results row carries them (FX-9). */
export const summaries = (): Record<string, FlexSummary> => ({
  flexible: { mode: M.flexible, free: 14, rdkit_strict: 14, frozen_by_user: 0, engine_confirmed: 14, basis: 'engine', flags: [], options_hash: 'opt0001', label: '14 free bonds' },
  custom: { mode: M.custom, free: 11, rdkit_strict: 14, frozen_by_user: 3, engine_confirmed: null, basis: 'engine', flags: ['FREEZE_NOOP'], options_hash: 'opt0002', label: '3 frozen by you' },
  rigid: { mode: M.rigid, free: 0, rdkit_strict: 5, frozen_by_user: 0, engine_confirmed: 0, basis: 'engine', flags: [], options_hash: 'opt0003', label: 'Rigid body (your choice)' },
  chemistry_rigid: { mode: M.chemistry_rigid, free: 0, rdkit_strict: 0, frozen_by_user: 0, engine_confirmed: null, basis: 'engine', flags: [], options_hash: 'opt0004', label: 'No bond can rotate' },
  engine_decides: { mode: M.engine_decides, free: null, rdkit_strict: null, frozen_by_user: 0, engine_confirmed: null, basis: 'n/a', flags: [], options_hash: null, label: 'The engine decides' },
  supplied: { mode: M.supplied, free: 12, rdkit_strict: null, frozen_by_user: 0, engine_confirmed: null, basis: 'engine', flags: ['SUPPLIED_FILE_UNAUDITED'], options_hash: null, label: 'Prepared elsewhere' },
  estimated: { mode: M.flexible, free: 14, rdkit_strict: 14, frozen_by_user: 0, engine_confirmed: null, basis: 'estimated', flags: [], options_hash: 'opt0001', label: '14 free bonds' },
});
