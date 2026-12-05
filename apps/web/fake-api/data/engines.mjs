// Engines, their schemas and the message catalogue (API_CONTRACT 4.16 to 4.20, 4.24, 8.13).
// The limits here are probe results with a date, exactly as the contract requires: the interface prints them and
// never holds one (L2). The two engines that have never run on this host carry `verified: false`, so the interface
// shows "Not verified" and prints no time estimate for them (0.3, 8.3).
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();

// The contract's citation is an object (API_CONTRACT 4.16: `{ text, bibtex, url }`), read from the same catalogue file the
// real server reads, so the mock tier shows the sentence and not an id.
const ENGINE_WORDS = (() => {
  try {
    return JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../../ligandry/messages/engines.json'), 'utf8'));
  } catch {
    return {};
  }
})();
const citationOf = (key) => ({
  text: ENGINE_WORDS[`engines.${key}.citation.text`] ?? '',
  bibtex: ENGINE_WORDS[`engines.${key}.citation.bibtex`] ?? '',
  url: ENGINE_WORDS[`engines.${key}.citation.url`] ?? '',
});

const ENGINES = {
  'autodock-gpu': {
    name: 'AutoDock-GPU',
    component: 'autodock-gpu',
    version: '1.6.0',
    verified: true,
    reads_file: 'pdbqt',
    needs_box: true,
    limits: { max_torsions: 57, max_atoms: 256, max_atom_types: 14, max_grid_points: 255, max_edge_A: null, source: 'probe', engine_version: '1.6.0', checked_at: iso(-3600_000), evidence: 'measured_here' },
    quality_bands: { caution_torsions: 15, unreliable_torsions: 25, source: 'docs/design/notes', evidence: 'engine_docs' },
    torsional_term: 0.2983,
    devices: ['gpu-0'],
    timing: { per_ligand_s: { low: 0.25, high: 0.6 }, evidence: 'measured_here' },
    presets: ['fast', 'balanced', 'max'],
  },
  gnina: {
    name: 'GNINA',
    component: 'gnina',
    version: '1.3.3',
    verified: true,
    reads_file: 'sdf',
    needs_box: true,
    limits: { max_torsions: null, max_atoms: null, max_atom_types: null, max_grid_points: null, max_edge_A: null, source: 'unknown', engine_version: '1.3.3', checked_at: null, evidence: 'unverified' },
    quality_bands: null,
    torsional_term: null,
    devices: ['gpu-0'],
    timing: { per_ligand_s: { low: 5, high: 12 }, evidence: 'measured_here' },
    presets: ['rescore', 'refine'],
  },
  'vina-gpu': { name: 'Vina-GPU', component: 'vina-gpu', version: null, verified: false, reads_file: 'pdbqt', needs_box: true, limits: { max_torsions: null, max_atoms: null, max_atom_types: null, max_grid_points: null, max_edge_A: { default: 100, legacy: 70 }, source: 'engine_docs', engine_version: null, checked_at: null, evidence: 'unverified' }, quality_bands: null, torsional_term: null, devices: [], timing: null, presets: [] },
  boltz2: { name: 'Boltz-2', component: 'boltz2', version: null, verified: false, reads_file: 'smiles', needs_box: false, limits: { max_torsions: null, max_atoms: null, max_atom_types: null, max_grid_points: null, max_edge_A: null, source: 'unknown', engine_version: null, checked_at: null, evidence: 'unverified' }, quality_bands: null, torsional_term: null, devices: [], timing: null, presets: [] },
  dynamicbind: { name: 'DynamicBind', component: 'dynamicbind', version: null, verified: false, reads_file: 'smiles', needs_box: false, limits: { max_torsions: null, max_atoms: null, max_atom_types: null, max_grid_points: null, max_edge_A: null, source: 'unknown', engine_version: null, checked_at: null, evidence: 'unverified' }, quality_bands: null, torsional_term: null, devices: [], timing: null, presets: [] },
  // Never run on this host either: no limits, no time. It reads SMILES, needs no box and uses no protein; a scenario lists it only when a spec wants a sixth card.
  cellgemma: { name: 'CellGemma', component: 'cellgemma', version: null, verified: false, reads_file: 'smiles', needs_box: false, limits: { max_torsions: null, max_atoms: null, max_atom_types: null, max_grid_points: null, max_edge_A: null, source: 'unknown', engine_version: null, checked_at: null, evidence: 'unverified' }, quality_bands: null, torsional_term: null, devices: [], timing: null, presets: [] },
};

/** The catalogue ids the engine cards read (`engines.<key>.card.*`); the server sends the id, the browser the text. */
const CARD_KEY = { 'autodock-gpu': 'adg', gnina: 'gn', 'vina-gpu': 'vg', boltz2: 'b2', dynamicbind: 'db', cellgemma: 'cg' };

function doc(sc, id) {
  const spec = ENGINES[id];
  if (!spec) return null;
  const state = sc.engines.find((e) => e.id === id) ?? { state: 'not_installed', installed: false };
  const unhealthy = state.state === 'needs_repair';
  return {
    id,
    name: spec.name,
    component: spec.component,
    capabilities: spec.needs_box ? ['box'] : ['no_box'],
    installed: state.installed,
    message: unhealthy ? 'Missing library libcudnn.so.9, provided by "GPU libraries (cuda-dnn)".' : '',
    version: state.installed ? spec.version : null,
    state: state.state,
    health: {
      ok: state.state === 'ready',
      state: state.state,
      message: unhealthy ? 'Missing library libcudnn.so.9, provided by "GPU libraries (cuda-dnn)".' : '',
      code: unhealthy ? 'E_LIB_MISSING' : null,
      checked_at: state.installed ? iso(-120_000) : null,
      selftest_seconds: state.state === 'ready' ? 4.1 : null,
    },
    selftest: state.state === 'ready' ? { id: 'smoke', title: `Self-test of ${spec.name}`, status: 'ok', seconds: 4.1, at: iso(-120_000) } : null,
    selftest_stale: false,
    verified: spec.verified,
    blocked: [],
    runtime_model: spec.needs_box ? 'box' : 'whole_protein',
    ligand_formats: [spec.reads_file],
    receptor_format: spec.needs_box ? 'pdbqt' : 'pdb',
    reads_file: spec.reads_file,
    reads_file_rule: id === 'gnina' ? 'PDBQT whenever the flexibility settings differ from the defaults (FX-16)' : null,
    needs_box: spec.needs_box,
    protein: `engines.${CARD_KEY[id]}.card.protein`,
    molecule: `engines.${CARD_KEY[id]}.card.molecule`,
    card: { what: `engines.${CARD_KEY[id]}.card.what`, protein: `engines.${CARD_KEY[id]}.card.protein`, molecule: `engines.${CARD_KEY[id]}.card.molecule`, score: `engines.${CARD_KEY[id]}.card.score`, reads: `engines.${CARD_KEY[id]}.card.reads` },
    score: id === 'gnina' ? { id: 'gn.cnnaffinity', label: 'CNNaffinity', unit: '', direction: 'higher_better' } : { id: 'adg.dg', label: 'Estimated free energy of binding', unit: 'kcal/mol', direction: 'lower_better' },
    limits: spec.limits,
    quality_bands: spec.quality_bands,
    torsional_term_kcal_per_bond: spec.torsional_term,
    device_index_base: 1,
    device_kind: 'gpu',
    devices: spec.devices,
    timing: spec.timing,
    presets: spec.presets,
    pose: `engines.${CARD_KEY[id]}.pose`,
    notices: unhealthy
      ? [
          {
            id: 'n1',
            code: 'run.engine_unhealthy',
            severity: 'blocker',
            title: `${spec.name} cannot start`,
            cause: 'Missing library libcudnn.so.9, provided by "GPU libraries (cuda-dnn)".',
            effect: `Screens that use ${spec.name} cannot start.`,
            raw: 'gnina: error while loading shared libraries: libcudnn.so.9',
            subject: { kind: 'engine', id },
            fixes: [{ id: 'repair', label: 'Repair', kind: 'install', component: 'cuda-dnn' }],
            evidence: 'measured_here',
            persistent: true,
            group: null,
          },
        ]
      : [],
    citation: citationOf(CARD_KEY[id]),
    licence: id === 'gnina' ? 'Apache-2.0' : 'LGPL-2.1',
    schema_url: `/api/engines/${id}/schema`,
  };
}

export function enginesList(sc) {
  return Object.keys(ENGINES).map((id) => doc(sc, id));
}
export function engineDoc(sc, id) {
  return doc(sc, id);
}
export function engineHealth(sc, id) {
  const d = doc(sc, id);
  return d ? d.health : null;
}

/** An engine's parameter schema with the `x-ligandry` annotations of UX_SPEC 10.7, which SchemaForm reads. */
export function engineSchema(sc, id) {
  if (!ENGINES[id]) return null;
  if (id !== 'autodock-gpu' && id !== 'gnina') {
    return { engine: id, schema: { type: 'object', properties: {} }, 'x-ligandry': { groups: [], presets: [] } };
  }
  const adg = {
    type: 'object',
    properties: {
      nrun: {
        type: 'integer',
        default: 10,
        minimum: 1,
        maximum: 1000,
        'x-ligandry': { label: 'Search repetitions', help: 'How many times the search is repeated for each molecule.', unit: 'runs', level: 'basic', group: 'Search effort', recommended: { min: 10, max: 50 }, engine_default: 20, cost_hint: 'time', warnings: ['ADG-RUNS-LOW'] },
      },
      heuristics: {
        type: 'boolean',
        default: true,
        'x-ligandry': { label: 'Automatic search budget', help: 'Lets the engine choose how long to search from the number of free bonds.', level: 'basic', group: 'Search effort', engine_default: true, cost_hint: 'time' },
      },
      nev: {
        type: 'integer',
        default: 2500000,
        minimum: 1,
        'x-ligandry': { label: 'Hard evaluation limit', help: 'An absolute cap on evaluations per run.', unit: 'evaluations', level: 'basic', group: 'Search effort', engine_default: 2500000, visible_if: 'heuristics == false' },
      },
      autostop: {
        type: 'boolean',
        default: true,
        'x-ligandry': { label: 'Stop early when nothing improves', help: 'Stops a repetition that stopped improving. It is not convergence.', level: 'advanced', group: 'Search effort', engine_default: true },
      },
      lsmet: {
        type: 'string',
        enum: ['sw', 'sd', 'fire', 'ad', 'adadelta'],
        default: 'ad',
        'x-ligandry': { label: 'Local search', help: 'How a pose is polished after the global search.', level: 'advanced', group: 'Search effort', engine_default: 'ad', warnings: ['ADG-LS-NOT-DOCKING'] },
      },
      spacing: {
        type: 'number',
        default: 0.375,
        minimum: 0.2,
        maximum: 0.6,
        'x-ligandry': { label: 'Grid spacing', help: 'How fine the scoring maps are.', unit: 'A', level: 'advanced', group: 'Search region', recommended: { min: 0.3, max: 0.45 }, engine_default: 0.375, cost_hint: 'memory', warnings: ['ADG-SPACING'] },
      },
      seed: { type: 'integer', default: 0, 'x-ligandry': { label: 'Seed', help: 'A number that makes a random search repeatable.', level: 'managed', group: 'Reproducibility', engine_default: 0 } },
      gbest: { type: 'boolean', default: false, 'x-ligandry': { label: 'Keep the best pose of the whole batch', help: "Differs from the engine's own default.", level: 'advanced', group: 'Search effort', engine_default: true } },
      devnum: { type: 'integer', default: 1, minimum: 1, 'x-ligandry': { label: 'Graphics card', help: 'Which card runs the search.', level: 'managed', group: 'Hardware', engine_default: 1 } },
    },
    required: [],
  };
  const gnina = {
    type: 'object',
    properties: {
      cnn_scoring: {
        type: 'string',
        enum: ['none', 'rescore', 'refinement', 'metrorescore', 'metrorefine', 'all'],
        default: 'rescore',
        'x-ligandry': { label: 'Neural network scoring', help: 'How much of the work the neural network does.', level: 'basic', group: 'Scoring', engine_default: 'rescore', cost_hint: 'time' },
      },
      exhaustiveness: { type: 'integer', default: 8, minimum: 1, maximum: 64, 'x-ligandry': { label: 'Search effort', help: 'How hard the search looks.', level: 'basic', group: 'Search effort', recommended: { min: 8, max: 32 }, engine_default: 8, cost_hint: 'time' } },
      num_modes: { type: 'integer', default: 9, minimum: 1, maximum: 20, 'x-ligandry': { label: 'Poses to keep', help: 'How many poses are written per molecule.', level: 'basic', group: 'Results', engine_default: 9 } },
      seed: { type: 'integer', default: 0, 'x-ligandry': { label: 'Seed', help: 'A number that makes a random search repeatable.', level: 'managed', group: 'Reproducibility', engine_default: 0 } },
      out_flex: { type: 'boolean', default: false, 'x-ligandry': { label: 'Write the flexible side chains', help: 'Only when flexible side chains are on.', level: 'managed', group: 'Protein', engine_default: false, visible_if: 'receptor_flex' } },
    },
    required: [],
  };
  return {
    engine: id,
    schema: id === 'autodock-gpu' ? adg : gnina,
    'x-ligandry': {
      groups: ['Search effort', 'Search region', 'Scoring', 'Protein', 'Hardware', 'Reproducibility', 'Results'],
      presets:
        id === 'autodock-gpu'
          ? [
              { id: 'fast', name: 'Fast triage', values: { nrun: 10, heuristics: true }, seconds_per_ligand: { low: 0.25, high: 0.6 }, evidence: 'measured_here' },
              { id: 'balanced', name: 'Balanced', values: { nrun: 20, heuristics: true }, seconds_per_ligand: { low: 0.5, high: 1.2 }, evidence: 'measured_here' },
              { id: 'max', name: 'Max accuracy', values: { nrun: 50, heuristics: false }, seconds_per_ligand: { low: 1.5, high: 4 }, evidence: 'estimate' },
            ]
          : [
              { id: 'rescore', name: 'Re-scoring', values: { cnn_scoring: 'rescore' }, seconds_per_ligand: { low: 5, high: 12 }, evidence: 'measured_here' },
              { id: 'refine', name: 'Refinement', values: { cnn_scoring: 'refinement' }, seconds_per_ligand: { low: 12, high: 30 }, evidence: 'estimate' },
            ],
    },
  };
}

export function consensusPresets() {
  return {
    presets: [
      { id: 'rank-mean', name: 'Mean rank', formula: 'mean of the per-engine ranks', method: 'rank', terms: [{ id: 'adg.dg', label: 'AutoDock-GPU score', direction: 'lower_better', weight: 1 }, { id: 'gn.cnnaffinity', label: 'CNNaffinity', direction: 'higher_better', weight: 1 }], compatibility: true, warning: null },
      { id: 'adg-only', name: 'AutoDock-GPU only', formula: 'the AutoDock-GPU score', method: 'minmax', terms: [{ id: 'adg.dg', label: 'AutoDock-GPU score', direction: 'lower_better', weight: 1 }], compatibility: true, warning: null },
      { id: 'min-max-mean', name: 'Scaled mean', formula: 'mean of the min-max scaled scores', method: 'minmax', terms: [{ id: 'adg.dg', label: 'AutoDock-GPU score', direction: 'lower_better', weight: 1 }, { id: 'gn.cnnaffinity', label: 'CNNaffinity', direction: 'higher_better', weight: 1 }], compatibility: false, warning: 'These two engines use different torsion models, so their scores are not on one scale.' },
    ],
  };
}

/** GET /api/messages serves the one catalogue: ligandry/messages/*.json (UX_SPEC 9.4). */
export function messagesDoc(repoRoot, domainFilter) {
  const dir = resolve(repoRoot, 'ligandry/messages');
  const wanted = domainFilter ? domainFilter.split(',').map((d) => d.trim()) : null;
  const domains = {};
  const flat = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const domain = file.replace(/\.json$/, '');
    if (wanted && !wanted.includes(domain)) continue;
    const entries = JSON.parse(readFileSync(resolve(dir, file), 'utf8'));
    domains[domain] = entries;
    Object.assign(flat, entries);
  }
  return { version: '1', domains, messages: flat };
}
