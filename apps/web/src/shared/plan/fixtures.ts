/* eslint-disable ligandry/no-magic-limits -- these are test documents: the probe numbers of a fixture engine are data the page must read, never code */
// Contract-shaped documents for tests, the gallery and the Playwright double (API_CONTRACT 2.3, 4.16, 4.17, 7.1, 7.2). Every
// builder returns the type the generated client declares, so these fixtures fail to compile when the contract moves. The
// numbers are illustrative test data (the specification's own examples); no page reads them as rules (L2).
import type { ConsensusPresetsDoc, Decision, DefaultsDoc, Draft, EngineDoc, Notice, Plan, SettingDefault } from '../api';

/** A real receptor document of a live server (API_CONTRACT 5.2), for the pages that read one. */
export { receptorDoc } from './receptorFixture';

type Preset = NonNullable<EngineDoc['presets']>[number];
export type PlanEngineDoc = Plan['engines'][number];
export type DraftEngineDoc = Draft['engines'][number];

const NOW = '2026-10-13T12:04:00.000Z';
const HOUR_AGO = '2026-10-13T11:04:00.000Z';

export type EngineKey = 'autodock-gpu' | 'gnina' | 'vina-gpu' | 'boltz2' | 'dynamicbind';
export const ENGINE_IDS: readonly EngineKey[] = ['autodock-gpu', 'gnina', 'vina-gpu', 'boltz2', 'dynamicbind'];

const NAMES: Record<EngineKey, string> = { 'autodock-gpu': 'AutoDock-GPU', gnina: 'GNINA', 'vina-gpu': 'Vina-GPU', boltz2: 'Boltz-2', dynamicbind: 'DynamicBind' };
export const engineNameOf = (id: string): string => NAMES[id as EngineKey] ?? id;

// ---- presets ---------------------------------------------------------------------------------------------------------------------------------

export const AD_PRESETS: Preset[] = [
  { id: 'fast_triage', title: 'Fast triage', values: { nrun: 10, nev: 1000000, lsit: 100 }, by_free_bonds: null, per_ligand_s: { low: 0.2, high: 0.5 }, evidence: 'measured_here', basis: 'measured:autodock-gpu:fast_triage', accuracy_note: 'mean +0.20 kcal/mol against Max accuracy' },
  {
    id: 'balanced',
    title: 'Balanced',
    values: { nrun: 50 },
    by_free_bonds: [
      { max_free_bonds: 8, values: { nrun: 20 }, warn: null, evidence: 'measured_here' },
      { max_free_bonds: 15, values: { nrun: 50 }, warn: null, evidence: 'measured_here' },
      { max_free_bonds: 24, values: { nrun: 100 }, warn: null, evidence: 'estimate' },
      { max_free_bonds: null, values: { nrun: 100 }, warn: 'unreliable', evidence: 'estimate' },
    ],
    per_ligand_s: { low: 0.9, high: 1.6 },
    evidence: 'measured_here',
    basis: 'measured:autodock-gpu:balanced',
    accuracy_note: 'seed-to-seed spread 0.11 kcal/mol mean',
  },
  { id: 'max_accuracy', title: 'Max accuracy', values: { nrun: 200, nev: 50000000 }, by_free_bonds: null, per_ligand_s: { low: 1.8, high: 2.6 }, evidence: 'measured_here', basis: 'measured:autodock-gpu:max_accuracy', accuracy_note: null },
];

export const GN_PRESETS: Preset[] = [
  { id: 'fast_triage', title: 'Fast triage', values: { exhaustiveness: 4, num_modes: 3 }, by_free_bonds: null, per_ligand_s: { low: 4.5, high: 6 }, evidence: 'measured_here', basis: 'measured:gnina:fast_triage', accuracy_note: null },
  { id: 'balanced', title: 'Balanced', values: { exhaustiveness: 8, num_modes: 9 }, by_free_bonds: null, per_ligand_s: { low: 9, high: 11 }, evidence: 'measured_here', basis: 'measured:gnina:balanced', accuracy_note: null },
  { id: 'max_accuracy', title: 'Max accuracy', values: { exhaustiveness: 64, num_modes: 9 }, by_free_bonds: null, per_ligand_s: { low: 11, high: 13 }, evidence: 'measured_here', basis: 'measured:gnina:max_accuracy', accuracy_note: null },
];

// ---- engines (GET /api/engines, 4.16) ---------------------------------------------------------------------------------------------------------

const limits = (id: EngineKey): NonNullable<EngineDoc['limits']> =>
  id === 'autodock-gpu'
    ? { max_torsions: 57, max_atoms: 256, max_atom_types: 14, max_grid_points: 255, max_edge_A: null, source: 'probe', engine_version: '1.6.0', checked_at: HOUR_AGO, evidence: 'measured_here' }
    : { max_torsions: null, max_atoms: null, max_atom_types: null, max_grid_points: null, max_edge_A: null, source: 'unknown', engine_version: null, checked_at: null, evidence: 'unverified' };

const CARD: Record<EngineKey, { what: string; protein: string; molecule: string; score: string; reads: string }> = {
  'autodock-gpu': {
    what: 'Tries many positions and shapes of each molecule in your pocket and scores them (AutoDock 4 scoring).',
    protein: 'The protein is held rigid.',
    molecule: "The molecule's free bonds are searched.",
    score: 'Score: estimated free energy of binding, kcal/mol, lower is better. Includes 0.2983 kcal/mol per free bond.',
    reads: 'Reads: the prepared PDBQT file',
  },
  gnina: {
    what: 'Docks and re-scores with a neural network.',
    protein: 'The protein is held rigid (flexible side chains: none).',
    molecule: "The molecule's rotatable bonds are searched; a neural network re-scores the poses.",
    score: 'Scores: Vina-style minimizedAffinity (kcal/mol, lower is better), CNNscore (0 to 1), CNNaffinity (higher is better), CNN_VS.',
    reads: 'Reads: the SDF (or the prepared PDBQT when settings differ from defaults)',
  },
  'vina-gpu': { what: 'Vina scoring on an OpenCL device.', protein: 'The protein is held rigid.', molecule: "The molecule's free bonds are searched.", score: 'Score: Vina-style, kcal/mol, lower is better.', reads: 'Reads: the prepared PDBQT file' },
  boltz2: {
    what: 'Predicts how the protein and molecule bind together with AI.',
    protein: 'The protein and the molecule are both predicted from sequence and structure.',
    molecule: 'There is no box and no flexibility setting.',
    score: 'Scores: binder probability (0 to 1), affinity value, confidence.',
    reads: 'Reads: SMILES',
  },
  dynamicbind: {
    what: 'Flexible-protein docking with AI.',
    protein: 'The protein is allowed to move.',
    molecule: 'The molecule is placed anywhere on the protein (no box).',
    score: 'Scores: affinity (higher is better), lDDT.',
    reads: 'Reads: SMILES',
  },
};

export type EngineState = NonNullable<EngineDoc['state']>;

export function engineDoc(id: EngineKey, overrides: Partial<EngineDoc> = {}): EngineDoc {
  const ready = id === 'autodock-gpu' || id === 'gnina';
  const verified = ready;
  const presets = id === 'autodock-gpu' ? AD_PRESETS : id === 'gnina' ? GN_PRESETS : [];
  const base: EngineDoc = {
    id,
    name: NAMES[id],
    component: id,
    capabilities: [],
    installed: ready,
    usable: overrides.state === undefined ? ready : overrides.state === 'ready' || overrides.state === 'check_again' || overrides.state === 'update_available',
    has_selftest: id !== 'vina-gpu',
    message: '',
    version: ready ? (id === 'gnina' ? '1.3.3' : '1.6.0') : null,
    state: ready ? 'ready' : 'not_installed',
    health: { ok: ready, message: '', missing_libs: [], version: ready ? '1.6.0' : null, checked_at: NOW },
    selftest: ready ? { id: 'smoke', title: `Self-test of ${NAMES[id]}`, status: 'ok', seconds: 4.1, at: NOW, gpu: 'RTX 5070', limits: null, log_tail: [], decoded: null, detail: '' } : null,
    selftest_stale: false,
    verified,
    blocked: null,
    runtime_model: id === 'gnina' || id === 'autodock-gpu' ? 'per_ligand' : 'batch',
    ligand_formats: [],
    receptor_format: null,
    reads_file: id === 'autodock-gpu' || id === 'vina-gpu' ? 'pdbqt' : id === 'gnina' ? 'sdf' : 'smiles',
    reads_file_rule: '',
    needs_box: id === 'boltz2' || id === 'dynamicbind' ? 'none' : 'required',
    protein: { treatment: id === 'dynamicbind' ? 'moves' : id === 'boltz2' ? 'predicted' : 'rigid', sentence: `${CARD[id].protein}` },
    molecule: { treatment: 'free_bonds_from_file', sentence: CARD[id].molecule },
    card: CARD[id],
    score: { primary: { key: 'score', label: 'Score', unit: 'kcal/mol', direction: 'lower_better', description: '', typical: null, uncertainty_note: null }, extras: [] },
    limits: limits(id),
    quality_bands: id === 'autodock-gpu' ? { caution_torsions: 15, unreliable_torsions: 25, source: 'docs', evidence: 'engine_docs' } : null,
    torsional_term_kcal_per_bond: id === 'autodock-gpu' ? 0.2983 : null,
    device_index_base: id === 'autodock-gpu' ? 1 : id === 'gnina' || id === 'dynamicbind' ? 0 : null,
    device_kind: id === 'boltz2' ? 'count' : 'index',
    devices: [{ id: 'gpu-0', index_for_engine: id === 'autodock-gpu' ? 1 : 0 }],
    timing: verified
      ? { per_ligand_s: id === 'autodock-gpu' ? { low: 0.3, high: 2 } : { low: 9, high: 11 }, evidence: 'measured_here', basis: `measured:${id}`, measured_at: HOUR_AGO }
      : { per_ligand_s: null, evidence: 'unverified', basis: null, measured_at: null },
    presets,
    pose: { format: 'pdbqt', collected: true, frame: 'receptor', note: null },
    notices: [],
    citation: { text: '', bibtex: '', url: '' },
    licence: '',
    schema_url: `/api/engines/${id}/schema`,
  };
  return { ...base, ...overrides };
}

export function engineList(overrides: Partial<Record<EngineKey, Partial<EngineDoc>>> = {}): EngineDoc[] {
  return ENGINE_IDS.map((id) => engineDoc(id, overrides[id] ?? {}));
}

// ---- schemas (GET /api/engines/{id}/schema, 4.17) -------------------------------------------------------------------------------------------

type XProp = Record<string, unknown>;
const x = (over: XProp): XProp => ({
  label: '',
  help: '',
  unit: null,
  level: 'basic',
  group: 'Search effort',
  recommended: null,
  engine_default: null,
  requires: [],
  visible_if: null,
  warnings: [],
  cost_hint: null,
  honoured: true,
  index_base: null,
  kind: 'number',
  ...over,
});

export function engineSchema(id: 'autodock-gpu' | 'gnina'): Record<string, unknown> {
  if (id === 'autodock-gpu') {
    return {
      type: 'object',
      required: [],
      properties: {
        nrun: {
          type: 'integer',
          default: 20,
          minimum: 1,
          maximum: 1000,
          'x-ligandry': x({ label: 'Search repetitions (runs)', help: 'How many independent searches are run for each molecule; each ends in one pose.', unit: 'runs', recommended: { low: 20, high: 100 }, engine_default: 20, warnings: ['ADG-RUNS-LOW'] }),
        },
        heuristics: { type: 'boolean', default: true, 'x-ligandry': x({ label: 'Automatic search budget', help: "Let AutoDock-GPU choose the number of evaluations from each molecule's flexibility.", engine_default: true, kind: 'switch' }) },
        lsmet: {
          type: 'string',
          enum: ['ad', 'sw', 'sd', 'fire'],
          default: 'ad',
          'x-ligandry': x({ label: 'Local-search method', help: 'How each candidate pose is refined.', level: 'advanced', engine_default: 'ad', kind: 'choice', warnings: ['ADG-LS-HEUR', 'ADG-LS-NOT-DOCKING'] }),
        },
        nev: { type: 'integer', default: 2500000, minimum: 1, 'x-ligandry': x({ label: 'Hard evaluation limit', help: 'An absolute cap on evaluations per run.', unit: 'evaluations', level: 'basic', engine_default: 2500000, visible_if: 'heuristics == false' }) },
        seed: { type: 'integer', 'x-ligandry': x({ label: 'Random seed', help: 'Makes a run repeatable.', level: 'basic', group: 'Reproducibility', kind: 'seed' }) },
        devnum: { type: 'integer', 'x-ligandry': x({ label: 'Graphics card', help: 'Which graphics card to use.', level: 'basic', group: 'Hardware', kind: 'device', index_base: 1 }) },
        gbest: { type: 'boolean', default: true, 'x-ligandry': x({ label: 'Save the best pose file', help: 'Ligandry needs it for the viewer.', level: 'managed', group: 'Results', kind: 'switch', engine_default: true }) },
      },
      'x-ligandry': {
        presets: AD_PRESETS,
        groups: [
          { id: 'search_effort', title: 'Search effort', order: 0 },
          { id: 'reproducibility', title: 'Reproducibility', order: 1 },
          { id: 'hardware', title: 'Hardware', order: 2 },
          { id: 'results', title: 'Results', order: 3 },
        ],
        rules: [],
        managed: ['gbest'],
      },
    };
  }
  return {
    type: 'object',
    required: [],
    properties: {
      exhaustiveness: { type: 'integer', default: 8, minimum: 1, maximum: 64, 'x-ligandry': x({ label: 'Search thoroughness', help: 'How many independent searches start from random poses.', unit: 'searches', recommended: { low: 8, high: 32 }, engine_default: 8 }) },
      num_modes: { type: 'integer', default: 9, minimum: 1, maximum: 20, 'x-ligandry': x({ label: 'Poses kept per molecule', help: 'The most binding poses written for each molecule.', unit: 'poses', group: 'Results', engine_default: 9 }) },
      cnn_scoring: { type: 'string', enum: ['none', 'rescore', 'refinement'], default: 'rescore', 'x-ligandry': x({ label: 'Neural-network scoring', help: 'When the neural network is used.', group: 'Scoring', engine_default: 'rescore', kind: 'choice' }) },
    },
    'x-ligandry': {
      presets: GN_PRESETS,
      groups: [
        { id: 'search_effort', title: 'Search effort', order: 0 },
        { id: 'scoring', title: 'Scoring', order: 1 },
        { id: 'results', title: 'Results', order: 2 },
      ],
      rules: [],
      managed: [],
    },
  };
}

// ---- decisions and notices ---------------------------------------------------------------------------------------------------------------------

export function overLimitDecision(overrides: Partial<Decision> = {}): Decision {
  return {
    id: 'dec-over-limit',
    kind: 'over_limit',
    question: "3 molecules exceed AutoDock-GPU's limit of free bonds. What should happen?",
    required: true,
    options: [
      { id: 'skip_ad', label: 'Skip 3 molecules for AutoDock-GPU', consequence: 'GNINA still docks them; they are listed as skipped for AutoDock-GPU.', recommended: false, patch: [], needs_ack: false, policy_answerable: true },
      { id: 'skip_all', label: 'Skip 3 molecules everywhere', consequence: 'No engine docks them and they are listed.', recommended: false, patch: [], needs_ack: false, policy_answerable: true },
      { id: 'fail', label: 'Let them fail visibly', consequence: "The engine's own refusal is shown on each row.", recommended: false, patch: [], needs_ack: false, policy_answerable: true },
    ],
    affects: { ligands: 3, engines: ['autodock-gpu'], ligand_names: ['peptide-a', 'peptide-b', 'peptide-c'] },
    step: 'flexibility',
    answered_by: null,
    ...overrides,
  };
}

export function msaDecision(overrides: Partial<Decision> = {}): Decision {
  return {
    id: 'dec-msa',
    kind: 'msa_server',
    question: "Boltz-2 needs an evolutionary alignment of your protein. Use the free ColabFold server (your protein's sequence is sent to api.colabfold.com), choose your own alignment file, or skip it (less accurate).",
    required: true,
    options: [
      { id: 'server', label: 'Use the ColabFold server', consequence: "Your protein's sequence is sent to api.colabfold.com once.", recommended: false, patch: [], needs_ack: false, policy_answerable: false },
      { id: 'file', label: 'Choose my own alignment file', consequence: 'Nothing leaves this computer.', recommended: false, patch: [], needs_ack: false, policy_answerable: false },
      { id: 'empty', label: 'Skip the alignment', consequence: 'Less accurate predictions; nothing leaves this computer.', recommended: false, patch: [], needs_ack: false, policy_answerable: false },
    ],
    affects: { ligands: 0, engines: ['boltz2'], ligand_names: null },
    step: 'engines',
    answered_by: null,
    ...overrides,
  };
}

export function notice(code: string, severity: Notice['severity'], title: string, overrides: Partial<Notice> = {}): Notice {
  return { id: `n-${code}-${title.length}`, code, severity, title, cause: null, effect: null, raw: null, subject: null, fixes: [], evidence: null, persistent: false, group: null, ...overrides };
}

// ---- drafts (7.1) -------------------------------------------------------------------------------------------------------------------------------

export function draftEngine(id: string, overrides: Partial<DraftEngineDoc> = {}): DraftEngineDoc {
  return { id, use: true, preset: 'balanced', params: {}, workers: null, batch_size: null, timeout_s: null, device: null, seeds: [], replicates: 1, ...overrides };
}

export function draftDoc(overrides: Partial<Draft> = {}): Draft {
  return {
    id: 'a1b2c3d4e5f6',
    name: 'Untitled screen',
    created_at: NOW,
    updated_at: NOW,
    etag: '"v1"',
    draft_hash: 'hash-1',
    status: 'draft',
    run_id: null,
    is_example: false,
    derived_from: null,
    target: { receptor_id: 'tr-pdb-0001' },
    pocket: { box: { center: [58.99, 58.47, 49.19], size: [30, 26.25, 26.25] }, spacing: 0.375, padding: 4, source: { way: 'coordinates', detail: null }, pocket_id: null, reference_file_id: null },
    molecules: { library_id: 'lib-0000000001', selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 42 },
    engines: [draftEngine('autodock-gpu'), draftEngine('gnina')],
    consensus: { mode: 'separate', recipe_id: null, terms: null, method: 'minmax' },
    flexibility: {},
    decisions: {},
    acks: [],
    trust_checks: { redock: false, controls_first: false, pilot: null },
    over_limit_remainder: null,
    plan: null,
    needs_you: 0,
    ...overrides,
  };
}

// ---- the Plan (7.2) -------------------------------------------------------------------------------------------------------------------------------

export function planEngine(id: EngineKey, overrides: Partial<PlanEngineDoc> = {}): PlanEngineDoc {
  const ad = id === 'autodock-gpu';
  const doc = engineDoc(id);
  return {
    id,
    name: NAMES[id],
    use: true,
    status: 'ready',
    reason: null,
    preset: { id: 'balanced', diff: [] },
    effective_params: ad
      ? {
          nrun: { value: 50, provenance: 'preset', label: 'Search repetitions (runs)', unit: 'runs', level: 'basic' },
          heuristics: { value: true, provenance: 'default', label: 'Automatic search budget', unit: null, level: 'basic' },
          lsmet: { value: 'ad', provenance: 'default', label: 'Local-search method', unit: null, level: 'advanced' },
          seed: { value: 8415, provenance: 'managed', label: 'Random seed', unit: null, level: 'managed' },
        }
      : {
          exhaustiveness: { value: 8, provenance: 'preset', label: 'Search thoroughness', unit: 'searches', level: 'basic' },
          num_modes: { value: 9, provenance: 'preset', label: 'Poses kept per molecule', unit: 'poses', level: 'basic' },
          seed: { value: 8415, provenance: 'managed', label: 'Random seed', unit: null, level: 'managed' },
        },
    workers: 1,
    batch_size: 50,
    batch_rule: 'a batch lasts about 2 to 5 minutes',
    timeout_s: null,
    buckets: ad
      ? [
          { max_free_bonds: 8, ligands: 900, nrun: 20, heurmax: null, warn: null },
          { max_free_bonds: 15, ligands: 257, nrun: 50, heurmax: null, warn: null },
          { max_free_bonds: null, ligands: 41, nrun: 100, heurmax: 50000000, warn: null },
        ]
      : null,
    command: ad ? ['autodock_gpu_128wi', '--ffile', 'maps/tr.maps.fld', '--lfile', 'ligands/ligand_1.pdbqt', '--nrun', '50', '--seed', '8415', '--devnum', '1'] : ['gnina', '--receptor', 'tr.pdbqt', '--ligand', 'ligands.sdf', '--seed', '8415', '--device', '0'],
    honours: { free_bonds: 'honoured', frozen_bonds: 'honoured', opened_macrocycle: ad ? 'honoured' : 'changed', rigid_body: 'honoured' },
    limits: limits(id),
    reads_file: ad ? 'pdbqt' : 'sdf',
    reads_file_reason: '',
    device: { id: 'gpu-0', index_for_engine: ad ? 1 : 0, name: 'RTX 5070 Laptop' },
    seeds: [8415],
    replicates: 1,
    protein: doc.protein ?? { treatment: 'rigid', sentence: '' },
    molecule: doc.molecule ?? { treatment: 'free_bonds_from_file', sentence: '' },
    counts: { will_dock: 1198, skipped: 0, excluded: 0, changed: 0, needs_decision: 0 },
    estimate: { seconds: ad ? { low: 1500, high: 1900 } : { low: 11000, high: 12500 }, per_ligand_s: ad ? { low: 1.2, high: 1.6 } : { low: 9, high: 10.5 }, evidence: 'measured_here', basis: `measured:${id}` },
    rules: [],
    ...overrides,
  };
}

export function sentenceTokens(): Plan['sentence'] {
  const t = (text: string, status: 'default' | 'chosen' | 'decision' | null = null, ref: { step: 'target' | 'pocket' | 'molecules' | 'engines' | 'flexibility'; field: string } | null = null) => ({ text, status, ref });
  return [
    t('Docking '),
    t('1,198 molecules', 'default', { step: 'molecules', field: 'count' }),
    t(' (all free to bend: median 7 free bonds, longest 31) into the pocket of chains A and B of '),
    t('tr.pdb', 'chosen', { step: 'target', field: 'receptor' }),
    t(' (30.0 × 26.3 × 26.3 Å at 58.99, 58.47, 49.19) with '),
    t('AutoDock-GPU (Balanced)', 'chosen', { step: 'engines', field: 'autodock-gpu' }),
    t(' and '),
    t('GNINA (re-scoring)', 'chosen', { step: 'engines', field: 'gnina' }),
    t('. The protein is held rigid. Seed '),
    t('8415', 'default', { step: 'engines', field: 'seed' }),
    t('.'),
  ];
}

export function planDoc(overrides: Partial<Plan> = {}): Plan {
  const tokens = sentenceTokens();
  const base: Plan = {
    plan_id: 'a3f9c2a3f9c2',
    plan_hash: 'a3f9c2e1b7d4f06a',
    draft_id: 'a1b2c3d4e5f6',
    draft_hash: 'hash-1',
    created_at: NOW,
    valid: true,
    can_start: true,
    start_label: '',
    blockers: [],
    notices: [],
    decisions: [],
    sentence: tokens,
    sentence_plain: tokens.map((t) => t.text).join(''),
    readiness: {
      target: { status: 'ok', text: 'tr.pdb, chains A and B' },
      pocket: { status: 'ok', text: 'Box 30.0 × 26.3 × 26.3 Å' },
      molecules: { status: 'ok', text: '1,198 molecules' },
      engines: { status: 'ok', text: 'AutoDock-GPU and GNINA' },
      flexibility: { status: 'ok', text: 'All free to bend' },
      disk: { status: 'ok', text: '120 GB free' },
      gpu: { status: 'ok', text: 'RTX 5070 Laptop, 6.9 GB free' },
      network: { status: 'ok', text: 'Not needed' },
    },
    target: { receptor_id: 'tr-pdb-0001', name: 'tr.pdb', sha256: 'c0ffee1234567890', prepared: null, chains: ['A', 'B'], hetero_actions: [{ key: 'FAD', action: 'remove', by: 'default' }, { key: 'NDP', action: 'remove', by: 'default' }], hydrogens: 'added', ph: 7.4, flexibility: 'rigid', sentence: 'The protein is held rigid, as one structure.' },
    box: { center: [58.99, 58.47, 49.19], size: [30, 26.25, 26.25], size_snapped: [30, 26.25, 26.25], spacing: 0.375, intervals: [80, 70, 70], points: [81, 71, 71], volume_A3: 20737.5, padding: 4, source: { way: 'coordinates', detail: null } },
    box_check: null,
    molecules: { library_id: 'lib-0000000001', name: 'thesis set', sha256: 'beef1234567890ab', total: 1198, selected: 1198, selection: { kind: 'all', count: 1198, total: 1198, n: null, seed: null, names: null, q: null, filter: null, recorded: true }, controls: [], supplied_pdbqt: 0, shape: 'keep_file_3d', shape_seed: 42, protonation_note: '', drawn_neutral: 0 },
    engines: [planEngine('autodock-gpu'), planEngine('gnina')],
    flexibility: {
      options: { ack: null, amides: 'frozen', esters: 'flexible', freeze: [], gnina_input: 'auto', ligands: {}, macrocycle_allow_aromatic_cut: false, macrocycles: 'open', mode: 'flexible', polar_h_rotors: 'flexible', ring_opening: null, symmetric_tops: 'flexible' },
      changed_from_defaults: [],
      headline: [{ text: 'All ', status: null, ref: null }, { text: '1,198 molecules', status: 'default', ref: { step: 'flexibility', field: 'mode' } }, { text: ' are free to bend: median 7 free bonds, longest 31.', status: null, ref: null }] as never,
      headline_plain: 'All 1,198 molecules are free to bend: median 7 free bonds, longest 31.',
      mode: 'flexible',
      ack: null,
      stamp: null,
      histogram: { edges: [0, 8, 16, 24, 32], counts: [900, 257, 30, 11] },
      median: 7,
      max: 31,
      rigid_bodies: 0,
      chemistry_rigid: 0,
      supplied: 0,
      needs_decision: 0,
      flagged: 0,
      quality_bands: null,
      limits: {},
      per_engine: {},
      not_sampled: '',
      audit: { status: 'complete', job_id: null, audited: 1198, of: 1198, method: 'full', seed: null, remaining_policy: null, seconds: 12 },
      gnina_input: { effective: 'sdf', reason: '' },
    },
    steps: [
      { id: 'prepare_receptor', engine: null, title: 'Prepare the protein (hydrogens kept)', seconds: { low: 4, high: 12 }, evidence: 'estimate', reuse: null },
      { id: 'build_maps', engine: 'autodock-gpu', title: 'Build the scoring maps', seconds: { low: 8, high: 10 }, evidence: 'measured_here', reuse: 'maps for this protein and box exist: reused' },
      { id: 'prepare_ligands', engine: null, title: 'Prepare 1,198 molecules', seconds: { low: 200, high: 280 }, evidence: 'estimate', reuse: null },
      { id: 'dock', engine: 'autodock-gpu', title: 'Dock: AutoDock-GPU', seconds: { low: 1500, high: 1900 }, evidence: 'measured_here', reuse: null },
      { id: 'dock', engine: 'gnina', title: 'Dock: GNINA', seconds: { low: 11000, high: 12500 }, evidence: 'measured_here', reuse: null },
      { id: 'rank', engine: null, title: 'Rank and save', seconds: null, evidence: 'estimate', reuse: null },
    ],
    estimates: {
      seconds: { low: 12000, high: 14000 },
      disk_bytes: 1288490189,
      vram_bytes: 2147483648,
      evidence: 'estimate',
      per_engine: {
        'autodock-gpu': { seconds: { low: 1500, high: 1900 }, per_ligand_s: { low: 1.2, high: 1.6 }, batches: 24, evidence: 'measured_here' },
        gnina: { seconds: { low: 11000, high: 12500 }, per_ligand_s: { low: 9, high: 10.5 }, batches: 24, evidence: 'measured_here' },
      },
    },
    reuse: { maps: { cached: true, key: 'maps-key' }, prepared_ligands: 0 },
    reproducibility: {
      versions: { meeko: '0.8.0', rdkit: '2026.09.1', 'autodock-gpu': '1.6.0', gnina: '1.3.3' },
      limits: { 'autodock-gpu': limits('autodock-gpu') },
      hashes: { receptor: 'c0ffee1234567890', prepared_receptor: null, library: 'beef1234567890ab', options: 'f00dfeed12345678' },
      seeds: { 'autodock-gpu': [8415], gnina: [8415] },
      device: { id: 'gpu-0', name: 'RTX 5070 Laptop' },
    },
    policies_applied: [],
    commands: [
      { engine: 'autodock-gpu', argv: ['autodock_gpu_128wi', '--ffile', 'maps/tr.maps.fld', '--lfile', 'ligands/ligand_1.pdbqt', '--nrun', '50', '--seed', '8415'], cwd: null, env: [], sample_ligand: 'ligand_1' },
      { engine: 'gnina', argv: ['gnina', '--receptor', 'tr.pdbqt', '--ligand', 'ligands.sdf', '--seed', '8415'], cwd: null, env: [], sample_ligand: 'ligand_1' },
    ],
    methods: 'Molecules were prepared with Meeko 0.8.0 and RDKit 2026.09.1, then docked with AutoDock-GPU v1.6 (50 runs, seed 8415) and GNINA 1.3.3 (seed 8415).',
    trust_checks: { redock: { available: true, seconds: { low: 18, high: 22 }, reason: null }, controls: 3, pilot: { n: 50, seed: 7, seconds: { low: 280, high: 340 } } },
    legacy: false,
  };
  return { ...base, ...overrides };
}

// ---- consensus recipes (8.13) ---------------------------------------------------------------------------------------------------------------

export function consensusPresets(): ConsensusPresetsDoc {
  return {
    presets: [
      { id: 'vina_cnn', title: 'Vina score with the network score', formula: 'mean of the min-max scaled scores', method: 'minmax', engines: ['gnina'], legacy_id: null, compatibility: false, warning: null, terms: [] },
      { id: 'dbsa', title: 'AutoDock-GPU with GNINA', formula: 'mean of the min-max scaled scores', method: 'minmax', engines: ['autodock-gpu', 'gnina'], legacy_id: null, compatibility: false, warning: null, terms: [] },
      { id: 'dbsa-legacy', title: 'The old pipeline', formula: 'reproduces the old pipeline, which ranks the weakest predicted binders first', method: 'rank', engines: ['autodock-gpu', 'gnina'], legacy_id: 'dbsa', compatibility: true, warning: null, terms: [] },
    ],
  };
}

// ---- the server's defaults (GET /api/defaults, contract 4.25) -----------------------------------------------------------------------------------

type DefaultsDocFixture = DefaultsDoc;
const sd = (id: string, over: Partial<SettingDefault> = {}): SettingDefault => ({
  id,
  value: null,
  unit: null,
  minimum: null,
  exclusive_minimum: false,
  maximum: null,
  step: null,
  recommended: null,
  options: null,
  reason: null,
  basis: null,
  ...over,
});

/** The document the server sends, as far as the tests need it: the nine ids of the draft and every leaf of the settings record. */
export function defaultsDoc(overrides: Partial<DefaultsDocFixture> = {}): DefaultsDocFixture {
  return {
    version: 1,
    draft: {
      'pocket.spacing': sd('pocket.spacing', { value: 0.375, unit: 'Å', minimum: 0.05, exclusive_minimum: true, maximum: 2, step: 0.025, recommended: { min: 0.25, max: 0.5 }, reason: 'AutoDock 4 maps are built at this spacing unless you choose another.', basis: 'ligandry/pocket.py DEFAULT_SPACING' }),
      'pocket.padding': sd('pocket.padding', { value: 4, unit: 'Å', minimum: 0, maximum: 20, step: 0.5, reason: "GNINA's own autobox_add default.", basis: null }),
      'molecules.shape': sd('molecules.shape', { value: 'keep_file_3d', options: ['keep_file_3d', 'rebuild_all'], reason: 'Your 3D shapes are kept when the file has them.', basis: null }),
      'target.ph': sd('target.ph', { value: 7.4, minimum: 0, maximum: 14, step: 0.1, recommended: { min: 6, max: 8 }, reason: 'Physiological pH.', basis: null }),
      'target.waters': sd('target.waters', { value: 'remove', options: ['remove', 'keep'], reason: 'Crystallographic waters are removed unless you keep them.' }),
      'target.additives': sd('target.additives', { value: 'remove', options: ['remove', 'keep'], reason: 'Listed crystallisation additives are removed.' }),
      'target.hydrogens': sd('target.hydrogens', { value: 'auto', options: ['auto', 'keep', 'add'], reason: 'Kept when the file already has them; added at the chosen pH when it has none.' }),
      'trust_checks.redock': sd('trust_checks.redock', { value: false, reason: 'No trust check runs unless you ask for it.' }),
      'trust_checks.controls_first': sd('trust_checks.controls_first', { value: false, reason: 'No trust check runs unless you ask for it.' }),
    },
    // Every leaf of the settings record, with the values the server sends (the ones the Settings pages read).
    settings: {
      'appearance.theme': sd('appearance.theme', { value: 'auto', options: ['auto', 'dark', 'light'] }),
      'appearance.layout': sd('appearance.layout', { value: 'guided', options: ['guided', 'workbench'] }),
      'appearance.home': sd('appearance.home', { value: 'next_step', options: ['next_step', 'bridge'] }),
      'appearance.density': sd('appearance.density', { value: 'comfortable', options: ['comfortable', 'compact'] }),
      'appearance.motion': sd('appearance.motion', { value: 'auto', options: ['auto', 'reduce'] }),
      'appearance.text_size_pct': sd('appearance.text_size_pct', { value: 100, unit: '%', minimum: 85, maximum: 150, step: 5 }),
      'appearance.patterns': sd('appearance.patterns', { value: false }),
      'appearance.more_contrast': sd('appearance.more_contrast', { value: false }),
      'appearance.single_key_shortcuts': sd('appearance.single_key_shortcuts', { value: true }),
      'computer.gpus_allowed': sd('computer.gpus_allowed', { value: [], reason: 'Empty means every GPU Ligandry detects.' }),
      'computer.cpu_thread_limit': sd('computer.cpu_thread_limit', { value: 23, unit: 'threads', minimum: 1, maximum: null, step: 1, reason: "All of this computer's threads but one, so the interface stays responsive." }),
      'storage.upload_roots': sd('storage.upload_roots', { value: [] }),
      'network.proxy_url': sd('network.proxy_url', { value: null }),
      'network.no_proxy': sd('network.no_proxy', { value: null }),
      'network.ca_file': sd('network.ca_file', { value: null }),
      'network.mirrors.github': sd('network.mirrors.github', { value: null }),
      'network.mirrors.pypi': sd('network.mirrors.pypi', { value: null }),
      'network.mirrors.conda': sd('network.mirrors.conda', { value: null }),
      'network.work_offline': sd('network.work_offline', { value: false }),
      'privacy.pdb_fetch': sd('privacy.pdb_fetch', { value: true, reason: 'On: typing a 4-character PDB id sends that id to the PDB, and nothing else.' }),
      'privacy.compound_lookup': sd('privacy.compound_lookup', { value: true, reason: 'On: looking up a compound sends the name, CAS number or CID you typed to PubChem, and nothing else.' }),
      'privacy.msa_server': sd('privacy.msa_server', { value: false, reason: 'Off until you choose it for a screen: it sends your protein sequence.' }),
      'privacy.update_checks': sd('privacy.update_checks', { value: 'manual', options: ['manual'] }),
      'privacy.model_downloads': sd('privacy.model_downloads', { value: true }),
      'advanced.expert_controls': sd('advanced.expert_controls', { value: false }),
      'advanced.lan_access': sd('advanced.lan_access', { value: false, reason: 'Off: Ligandry listens on this computer only.' }),
      'advanced.port': sd('advanced.port', { value: 8000, minimum: 1024, maximum: 65535, step: 1 }),
      'advanced.background_at_login': sd('advanced.background_at_login', { value: false }),
      'advanced.log_level': sd('advanced.log_level', { value: 'info', options: ['info', 'debug'] }),
    },
    ...overrides,
  };
}
