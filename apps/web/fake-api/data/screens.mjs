// Targets, molecule sets, drafts, the Plan, the per-molecule audit, Settings, Policies and Home
// (API_CONTRACT 5, 6, 7, 10; UX_SPEC 2.5, 4, 5, 7.4). The canned facts are the ones the specification names: the
// Example protein with its thesis box, a cofactor fixture with FAD and NDP, a 100,000-row molecule set, and the
// rehearsal set whose molecules raise exactly one Decision each (7.6, 5.12).
import { installState } from './install.mjs';
import { BASE_FEATURES } from './scenarios.mjs';
import { PKG_VERSION, hostFixture } from './system.mjs';

const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const GB = 1024 ** 3;
const figure = (state, extra = {}) => ({ state, value: null, unit: null, direction: null, reason: null, raw: null, code: null, uncertainty: null, evidence: null, ...extra });

// ---- targets (contract 5.2) ----------------------------------------------------------------------------------------
const TARGETS = {
  'tgt-tr': {
    id: 'tgt-tr',
    name: 'tr.pdb',
    filename: 'tr.pdb',
    format: 'pdb',
    sha256: 'd41d8cd98f00b204e9800998ecf8427ed41d8cd98f00b204e9800998ecf8427e',
    size_bytes: 1_204_000,
    atoms: 14938,
    heavy_atoms: 14938,
    hydrogens: 0,
    hydrogens_state: 'added',
    models: 1,
    model_chosen: 1,
    chains: [
      { id: 'A', residues: 488, atoms: 7469, kind: 'protein' },
      { id: 'B', residues: 488, atoms: 7469, kind: 'protein' },
    ],
    altlocs: [],
    waters: 0,
    hetero: [],
    nonstandard_residues: [],
    disulfides: 2,
    ph: 7.4,
    ph_used: 7.4,
    histidines: [],
    is_example: true,
    pockets: [
      {
        pocket_id: 'pk-thesis',
        name: 'Active-site pocket (chains A and B)',
        center: [58.99, 58.47, 49.19],
        size: [30.0, 26.25, 26.25],
        source: { way: 'sample', detail: 'the named pocket that travels with the Example' },
      },
    ],
    used_by: [],
  },
  'tgt-ubq': {
    id: 'tgt-ubq',
    name: 'Ubiquitin',
    filename: '1UBQ.pdb',
    format: 'pdb',
    sha256: '9f3c5a7d1e0b2468ace13579bdf02468ace13579bdf02468ace13579bdf02468',
    size_bytes: 59_000,
    atoms: 602,
    heavy_atoms: 602,
    hydrogens: 0,
    hydrogens_state: 'absent',
    models: 1,
    model_chosen: 1,
    chains: [{ id: 'A', residues: 76, atoms: 602, kind: 'protein' }],
    altlocs: [],
    waters: 0,
    hetero: [],
    nonstandard_residues: [],
    disulfides: 0,
    ph: 7.4,
    ph_used: 7.4,
    histidines: [],
    is_example: false,
    // The hydrophobic patch of ubiquitin (Leu8, Ile44, His68, Val70) as a saved pocket: the CABS-flex pages use it as a binding-site hint and as the pocket of the Motion card.
    pockets: [
      {
        id: 'pk-ubq-patch',
        pocket_id: 'pk-ubq-patch',
        name: 'Ile44 hydrophobic patch',
        created_at: iso(-86400_000),
        box: { center: [27.81, 32.44, 22.25], size: [18, 18, 18], size_snapped: [18, 18, 18], intervals: [48, 48, 48], points: [49, 49, 49], padding: null, spacing: 0.375, volume_A3: 5832, source: { way: 'residues', detail: 'Leu8, Ile44, His68, Val70' } },
      },
    ],
    used_by: [],
  },
  'tgt-cofactor': {
    id: 'tgt-cofactor',
    name: 'cofactor_fixture.pdb',
    filename: 'cofactor_fixture.pdb',
    format: 'pdb',
    sha256: 'c0fac70r00000000000000000000000000000000000000000000000000000000',
    size_bytes: 92_000,
    atoms: 3184,
    heavy_atoms: 3184,
    hydrogens: 0,
    hydrogens_state: 'added',
    models: 1,
    model_chosen: 1,
    chains: [{ id: 'A', residues: 212, atoms: 3184, kind: 'protein' }],
    altlocs: [{ residue: 'A:3', altlocs: ['A', 'B'], chosen: 'A' }],
    waters: 112,
    water_instances: [
      { id: 'A:301', chain: 'A', resname: 'HOH', resseq: 301, polymer_distance_A: 2.7 },
      { id: 'A:302', chain: 'A', resname: 'HOH', resseq: 302, polymer_distance_A: 2.9 },
      { id: 'A:315', chain: 'A', resname: 'HOH', resseq: 315, polymer_distance_A: 3.4 },
    ],
    // The two hetero groups that make the hetero_group Decision real (MD7, HT20): neither has a default.
    hetero: [
      { code: 'FAD', copies: 1, atoms: 53, kind: 'cofactor', in_pocket: true, decision: 'hetero_group', default: null },
      { code: 'NDP', copies: 1, atoms: 48, kind: 'cofactor', in_pocket: true, decision: 'hetero_group', default: null },
      { code: 'HOH', copies: 112, atoms: 112, kind: 'water', in_pocket: false, decision: null, default: 'remove' },
    ],
    nonstandard_residues: [],
    disulfides: 0,
    ph: 7.4,
    ph_used: 7.4,
    histidines: [],
    is_example: true,
    pockets: [],
    used_by: [],
  },
  'tgt-mmp1-zn': {
    id: 'tgt-mmp1-zn',
    name: '3SHI_mmp1_zn.pdb',
    filename: '3SHI_mmp1_zn.pdb',
    format: 'pdb',
    sha256: '35h1000000000000000000000000000000000000000000000000000000000000',
    size_bytes: 284_000,
    atoms: 4120,
    heavy_atoms: 4120,
    hydrogens: 0,
    hydrogens_state: 'absent',
    models: 1,
    model_chosen: 1,
    chains: [
      { id: 'A', residues: 162, atoms: 1370, keep: true, kind: 'protein', gaps: [] },
      { id: 'M', residues: 162, atoms: 1375, keep: true, kind: 'protein', gaps: [] },
      { id: 'G', residues: 162, atoms: 1375, keep: false, kind: 'protein', gaps: [] },
    ],
    altlocs: [],
    waters: { count: 86, choice: 'remove' },
    water_instances: [
      { id: 'M:70', chain: 'M', resname: 'HOH', resseq: 70, polymer_distance_A: 2.1 },
      { id: 'M:268', chain: 'M', resname: 'HOH', resseq: 268, polymer_distance_A: 2.8 },
    ],
    hetero: [
      { key: 'ZN', resname: 'ZN', chain: 'A', count: 2, atoms: 2, category: 'metal', role_label: 'zinc ion', default: null, choice: null, decision_id: 'hetero_group:ZN' },
      { key: 'ZN', resname: 'ZN', chain: 'M', count: 2, atoms: 2, category: 'metal', role_label: 'zinc ion', default: null, choice: null, decision_id: 'hetero_group:ZN' },
      { key: 'CA', resname: 'CA', chain: 'M', count: 3, atoms: 3, category: 'metal', role_label: 'calcium ion', default: null, choice: null, decision_id: 'hetero_group:CA' },
      { key: 'ZN', resname: 'ZN', chain: 'G', count: 2, atoms: 2, category: 'metal', role_label: 'zinc ion', default: null, choice: null, decision_id: 'hetero_group:ZN' },
    ],
    nonstandard_residues: [],
    disulfides: 0,
    ph: 7.4,
    ph_used: true,
    histidines: [
      { id: 'A:10', chain: 'A', from_file: null, propka: null, choice: null },
      { id: 'M:222', chain: 'M', from_file: null, propka: null, choice: null },
      { id: 'M:218', chain: 'M', from_file: 'HIE', propka: null, choice: null },
      { id: 'G:50', chain: 'G', from_file: null, propka: null, choice: null },
    ],
    prepared: null,
    is_example: false,
    pockets: [],
    used_by: [],
  },
};

/** A target made while the server runs (a CABS-flex model used as a target): it is listed and served like the others. */
export function registerTarget(doc) {
  TARGETS[doc.id] = doc;
  return doc;
}

export function receptorsPage() {
  const rows = Object.values(TARGETS).map((t) => ({ ...t, residues: (t.chains ?? []).filter((c) => c.kind === 'protein').reduce((n, c) => n + c.residues, 0), created_at: iso(-86400_000), updated_at: iso(-3600_000), etag: `"${t.id}-1"`, source: t.source ?? { kind: 'sample', detail: 'Example data' }, flexibility: null, prepared: t.prepared === undefined ? { ok: true, at: iso(-3600_000), sha256: t.sha256 } : t.prepared, prepare_job: null, bounding_box: null, center_of_mass: null }));
  return { rows, next_cursor: null, total: rows.length, total_is_estimate: false, applied: { sort: '', filter: '', q: '' } };
}
export function receptorDoc(scenarioUnused, id) {
  void scenarioUnused;
  const row = receptorsPage().rows.find((r) => r.id === id);
  return row ?? null;
}

// ---- molecule sets (contract 6) ------------------------------------------------------------------------------------
const EXAMPLE_MOLECULES = [
  { name: 'benznidazole', smiles: 'O=[N+]([O-])c1cncc(n1)CNC(=O)c1ccccc1', free_bonds: 5, control: null },
  { name: 'nifurtimox', smiles: 'CC1CS(=O)(=O)CCN1N=Cc1ccc(o1)[N+](=O)[O-]', free_bonds: 4, control: null },
  { name: 'fexinidazole', smiles: 'Cc1ncc([N+](=O)[O-])n1CCOc1ccc(cc1)Sc1ccccc1', free_bonds: 5, control: null },
  { name: 'clomipramine', smiles: 'CN(C)CCCN1c2ccccc2CCc2ccc(Cl)cc21', free_bonds: 3, control: null },
  { name: 'quinacrine', smiles: 'CCN(CC)CCCC(C)Nc1c2ccc(Cl)cc2nc2ccc(OC)cc12', free_bonds: 5, control: null },
  { name: 'trypanothione-fragment', smiles: 'NCCCNC(=O)CCC(N)C(=O)O', free_bonds: 6, control: 'binder' },
];

const REHEARSAL_MOLECULES = [
  { name: 'peptide-15mer', smiles: 'CC(N)C(=O)NC(C)C(=O)NC(C)C(=O)O', free_bonds: 62, control: null, trigger: 'over_limit' },
  { name: 'muscone', smiles: 'CC1CCCCCCCCCCCCCC1=O', free_bonds: 14, control: null, trigger: 'engine_cannot_honour' },
  { name: 'adamantane', smiles: 'C1C2CC3CC1CC(C2)C3', free_bonds: 0, control: null, trigger: 'rigid_body_found' },
  { name: 'supplied-rigid', smiles: null, free_bonds: 0, control: null, trigger: 'supplied_pdbqt' },
  { name: 'halogenated', smiles: 'FC(F)(F)c1ccc(Br)cc1', free_bonds: 1, control: null, trigger: null },
];

const LIBRARIES = {
  'lib-example': { id: 'lib-example', name: 'Example molecules', total: EXAMPLE_MOLECULES.length, molecule_class: 'drug_like', rows: EXAMPLE_MOLECULES },
  'lib-rehearsal': { id: 'lib-rehearsal', name: 'When something is off', total: REHEARSAL_MOLECULES.length, molecule_class: 'rehearsal', rows: REHEARSAL_MOLECULES },
  'lib-big': { id: 'lib-big', name: 'Screening set (100,000)', total: 100_000, molecule_class: 'drug_like', rows: null },
};

function bigRow(i) {
  // Deterministic rows, so a cursor page is the same on every run and the grid can be tested at 100,000 rows (9.2).
  const n = i + 1;
  return { name: `LIG-${String(n).padStart(6, '0')}`, smiles: 'c1ccccc1' + 'C'.repeat(1 + (n % 7)), free_bonds: n % 13, control: null, status: 'ok' };
}

export function librariesPage() {
  const rows = Object.values(LIBRARIES).map((l) => ({
    id: l.id,
    name: l.name,
    created: Date.now() / 1000 - 3600,
    created_at: iso(-3600_000),
    total: l.total,
    molecule_class: l.molecule_class,
    formats: ['smiles'],
    errors: [],
    n_errors: 0,
    preview: (l.rows ?? [bigRow(0), bigRow(1), bigRow(2)]).slice(0, 3).map((r) => r.name),
    sha256: `${l.id}0000000000000000000000000000000000000000000000000000000000`.slice(0, 64),
    files: [{ name: `${l.id}.smi`, bytes: l.total * 64 }],
    funnel: { input: l.total, read: l.total, valid: l.total, unique: l.total, selected: l.total, prepared: null, prep_failed: null },
    validation: { ok: true, problems: 0 },
    needs_mapping: false,
    name_collisions: 0,
    supplied_pdbqt: l.id === 'lib-rehearsal' ? 1 : 0,
    descriptors_ready: true,
    used_by: [],
    derived_from: null,
  }));
  return { rows, next_cursor: null, total: rows.length, total_is_estimate: false, applied: { sort: '', filter: '', q: '' } };
}

export function libraryDoc(scenarioUnused, id) {
  void scenarioUnused;
  const row = librariesPage().rows.find((r) => r.id === id);
  return row ?? null;
}

/** Keyset paging over a molecule set, including the 100,000-row one (contract 1.4, UX_SPEC 9.2). */
export function libraryLigands(doc, { cursor, limit = 200, q } = {}) {
  const size = Math.max(1, Math.min(1000, limit || 200));
  const start = cursor ? Number(Buffer.from(cursor, 'base64').toString('utf8')) : 0;
  const source = LIBRARIES[doc.id];
  const total = source.total;
  const rows = [];
  for (let i = start; i < Math.min(total, start + size); i += 1) {
    const row = source.rows ? source.rows[i] : bigRow(i);
    if (q && !row.name.toLowerCase().includes(q.toLowerCase())) continue;
    rows.push({ name: row.name, smiles: row.smiles ?? null, status: 'ok', free_bonds: figure(row.free_bonds === null ? 'missing' : 'value', { value: row.free_bonds, unit: 'free bonds', basis: 'audit:rdkit' }), control: row.control, flags: row.trigger ? [row.trigger.toUpperCase()] : [] });
  }
  const next = start + size;
  return {
    rows,
    next_cursor: next < total ? Buffer.from(String(next), 'utf8').toString('base64') : null,
    total,
    total_is_estimate: false,
    applied: { sort: '', filter: '', q: q ?? '' },
  };
}

// ---- drafts (contract 7.1) -----------------------------------------------------------------------------------------
const DRAFTS = {
  'drf-example': { id: 'drf-example', name: 'Example: TR vs 6 molecules', target: 'tgt-tr', library: 'lib-example', needs_you: 0, is_example: true },
  'drf-rehearsal': { id: 'drf-rehearsal', name: 'When something is off', target: 'tgt-cofactor', library: 'lib-rehearsal', needs_you: 5, is_example: false },
};

export function draftDoc(sc, id) {
  const d = DRAFTS[id];
  if (!d) return null;
  const plan = planDoc(sc, id);
  return {
    id: d.id,
    name: d.name,
    created_at: iso(-7200_000),
    updated_at: iso(-600_000),
    etag: `"${d.id}-7"`,
    draft_hash: `${d.id}hash`,
    status: 'draft',
    run_id: null,
    is_example: d.is_example,
    derived_from: null,
    target: { receptor_id: d.target, name: TARGETS[d.target].name, prepared: true },
    pocket: TARGETS[d.target].pockets[0] ?? { pocket_id: null, name: null, center: [58.99, 58.47, 49.19], size: [30.0, 26.25, 26.25], source: { way: 'coordinates', detail: 'typed' } },
    molecules: { library_id: d.library, count: LIBRARIES[d.library].total, selection: 'all' },
    engines: sc.engines.filter((e) => e.state === 'ready').map((e) => ({ id: e.id, preset: e.id === 'gnina' ? 'rescore' : 'balanced', params: {} })),
    consensus: { preset: 'rank-mean', weights: null },
    flexibility: { mode: 'flexible', amides: 'frozen', macrocycles: 'open', polar_h_rotors: 'flexible', symmetric_tops: 'flexible', esters: 'flexible', freeze: [], ring_opening: null, gnina_input: 'auto', ack: null, ligands: {} },
    decisions: plan.decisions,
    acks: [],
    trust_checks: [],
    over_limit_remainder: null,
    plan: { plan_id: plan.plan_id, plan_hash: plan.plan_hash, computed_at: iso(-60_000) },
    needs_you: d.needs_you,
  };
}

// ---- the Plan (contract 7.2) ---------------------------------------------------------------------------------------
const token = (text, status = null, ref = null) => ({ text, status, ref });

function exampleSentence() {
  return [
    token('Docking '),
    token('6 molecules', 'default', { step: 'molecules', field: 'count' }),
    token(' (all free to bend: median 5 free bonds, longest 6) into the pocket of chains A and B of '),
    token('tr.pdb', 'chosen', { step: 'target', field: 'receptor_id' }),
    token(' (30.00 x 26.25 x 26.25 A at 58.99, 58.47, 49.19) with '),
    token('AutoDock-GPU (Balanced)', 'chosen', { step: 'engines', field: 'autodock-gpu' }),
    token(' and '),
    token('GNINA (re-scoring)', 'chosen', { step: 'engines', field: 'gnina' }),
    token('. The protein is held rigid. Seed '),
    token('8415', 'default', { step: 'engines', field: 'seed' }),
    token('.'),
  ];
}

function rehearsalDecisions() {
  return [
    {
      id: 'dec-over-limit',
      kind: 'over_limit',
      question: 'peptide-15mer has 62 free bonds and AutoDock-GPU accepts up to 57. What should happen?',
      required: true,
      options: [
        { id: 'skip', label: 'Skip it for AutoDock-GPU and list it', consequence: 'It is docked by GNINA only and appears in the problems list.', recommended: true, patch: [], needs_ack: false, policy_answerable: true },
        { id: 'freeze', label: 'Freeze 5 bonds to fit', consequence: 'Five bonds are held still, with a recorded reason on the molecule.', recommended: false, patch: [], needs_ack: false, policy_answerable: false },
        { id: 'fail', label: 'Let it fail visibly', consequence: "The engine's own refusal is shown on the row.", recommended: false, patch: [], needs_ack: false, policy_answerable: true },
      ],
      affects: { ligands: 1, engines: ['autodock-gpu'], ligand_names: ['peptide-15mer'] },
      step: 'flexibility',
      answered_by: null,
    },
    {
      id: 'dec-supplied',
      kind: 'supplied_pdbqt',
      question: 'supplied-rigid came as a PDBQT with no free bonds. What should happen?',
      required: true,
      options: [
        { id: 'reprepare', label: 'Prepare it again from its structure', consequence: 'Ligandry writes the file and audits every bond.', recommended: true, patch: [], needs_ack: false, policy_answerable: true },
        { id: 'as_supplied', label: 'Dock it as supplied', consequence: 'It is docked as one fixed piece and every result row carries the stamp.', recommended: false, patch: [], needs_ack: true, policy_answerable: false },
      ],
      affects: { ligands: 1, engines: ['autodock-gpu', 'gnina'], ligand_names: ['supplied-rigid'] },
      step: 'molecules',
      answered_by: null,
    },
    {
      id: 'dec-engine-cannot-honour',
      kind: 'engine_cannot_honour',
      question: 'muscone has a large ring that GNINA keeps fixed. What should happen?',
      required: true,
      options: [
        { id: 'run_with_change', label: 'Run it with the stated change', consequence: 'GNINA docks it with the ring fixed, and the row says so.', recommended: true, patch: [], needs_ack: false, policy_answerable: true },
        { id: 'exclude', label: 'Skip it for GNINA', consequence: 'Only AutoDock-GPU docks it.', recommended: false, patch: [], needs_ack: false, policy_answerable: true },
      ],
      affects: { ligands: 1, engines: ['gnina'], ligand_names: ['muscone'] },
      step: 'flexibility',
      answered_by: null,
    },
    {
      id: 'dec-hetero-fad',
      kind: 'hetero_group',
      question: 'FAD sits in the pocket. Keep it or remove it?',
      required: true,
      options: [
        { id: 'keep', label: 'Keep FAD', consequence: 'It becomes part of the protein and shapes the pocket.', recommended: false, patch: [], needs_ack: false, policy_answerable: false },
        { id: 'remove', label: 'Remove FAD', consequence: 'The pocket is docked without it.', recommended: false, patch: [], needs_ack: false, policy_answerable: false },
      ],
      affects: { ligands: 5, engines: ['autodock-gpu', 'gnina'], ligand_names: null },
      step: 'target',
      answered_by: null,
    },
    {
      id: 'dec-hetero-ndp',
      kind: 'hetero_group',
      question: 'NDP sits in the pocket. Keep it or remove it?',
      required: true,
      options: [
        { id: 'keep', label: 'Keep NDP', consequence: 'It becomes part of the protein and shapes the pocket.', recommended: false, patch: [], needs_ack: false, policy_answerable: false },
        { id: 'remove', label: 'Remove NDP', consequence: 'The pocket is docked without it.', recommended: false, patch: [], needs_ack: false, policy_answerable: false },
      ],
      affects: { ligands: 5, engines: ['autodock-gpu', 'gnina'], ligand_names: null },
      step: 'target',
      answered_by: null,
    },
  ];
}

export function planDoc(sc, draftId = 'drf-example', planId = null) {
  const rehearsal = draftId === 'drf-rehearsal';
  const decisions = rehearsal ? rehearsalDecisions() : [];
  const engines = sc.engines.filter((e) => e.state === 'ready');
  const molCount = rehearsal ? REHEARSAL_MOLECULES.length : EXAMPLE_MOLECULES.length;
  const targetName = rehearsal ? 'cofactor_fixture.pdb' : 'tr.pdb';
  const targetOpen = decisions.filter((d) => d.step === 'target').length;
  const molOpen = decisions.filter((d) => d.step === 'molecules').length;
  const engOpen = decisions.filter((d) => d.kind === 'over_limit' || d.kind === 'engine_cannot_honour').length;
  const readiness = {
    target: targetOpen > 0 ? { status: 'needs_you', text: `${targetOpen} decisions about the protein.` } : { status: 'ok', text: `${targetName}: held rigid.` },
    pocket: rehearsal ? { status: 'missing', text: 'No pocket chosen yet.' } : { status: 'ok', text: '30.0 × 26.2 × 26.2 Å box.' },
    molecules: molOpen > 0 ? { status: 'needs_you', text: `${molOpen} decision about supplied molecules.` } : { status: 'ok', text: `${molCount} molecules.` },
    engines: engines.length === 0 ? { status: 'missing', text: 'No engine chosen yet.' } : engOpen > 0 ? { status: 'needs_you', text: `${engOpen} decisions about the engines.` } : { status: 'ok', text: engines.map((e) => (e.id === 'gnina' ? 'GNINA' : 'AutoDock-GPU')).join(', ') + '.' },
    flexibility: { status: 'ok', text: `${molCount} of ${molCount} molecules audited.` },
    disk: { status: 'note', text: 'About 240 MB of output (estimate). Free space is not checked here.' },
    gpu: { status: 'note', text: 'GPU use is checked when the engine starts.' },
    network: { status: 'ok', text: 'Nothing in this plan needs the internet.' },
  };
  return {
    plan_id: planId ?? (rehearsal ? 'pln-rehearsal' : 'pln-example'),
    plan_hash: rehearsal ? 'rehearsalhash01' : 'examplehash0001',
    draft_id: draftId,
    draft_hash: `${draftId}hash`,
    valid: true,
    can_start: decisions.length === 0 && engines.length > 0,
    start_label:
      decisions.length > 0
        ? `Start blocked: ${decisions.length} decisions to make`
        : `Start screening ${molCount} molecules · ${engines.length} engines · about 3 min`,
    readiness,
    target: {
      receptor_id: rehearsal ? 'tgt-cofactor' : 'tgt-tr',
      name: targetName,
      chains: rehearsal ? ['A'] : ['A', 'B'],
      waters_removed: rehearsal ? 112 : 0,
      hetero_kept: [],
      hetero_removed: [],
      hydrogens: 'added',
      rigid: true,
    },
    box: rehearsal
      ? null
      : {
          center: [58.99, 58.47, 49.19],
          size: [30.0, 26.25, 26.25],
          // What the server derives from the box and the spacing (plan.py: GridSpec): the snapped size, the grid intervals and points.
          size_snapped: [30.0, 26.25, 26.25],
          spacing: 0.375,
          intervals: [80, 70, 70],
          points: [81, 71, 71],
          volume_A3: 20671.9,
          padding: 4,
          source: { way: 'sample', detail: 'Active-site pocket (chains A and B)' },
        },
    molecules: {
      library_id: rehearsal ? 'lib-rehearsal' : 'lib-example',
      name: rehearsal ? 'When something is off' : 'Example molecules',
      total: molCount,
      selected: molCount,
      controls: rehearsal ? [] : ['trypanothione-fragment'],
      supplied_pdbqt: rehearsal ? 1 : 0,
      shape: 'keep',
      shape_seed: 42,
      drawn_neutral: 0,
    },
    sentence: exampleSentence(),
    sentence_plain: 'Docking 6 molecules (all free to bend: median 5 free bonds, longest 6) into the pocket of chains A and B of tr.pdb (30.00 x 26.25 x 26.25 A at 58.99, 58.47, 49.19) with AutoDock-GPU (Balanced) and GNINA (re-scoring). The protein is held rigid. Seed 8415.',
    notices: rehearsal
      ? [
          { id: 'n-over', code: 'OVER_LIMIT', severity: 'decision', title: '1 molecule is over the limit of AutoDock-GPU', cause: 'peptide-15mer has 62 free bonds; this build accepts up to 57 (checked today).', effect: 'It is not docked by AutoDock-GPU until you decide.', raw: 'Error: Ligand includes too many rotatable bonds (more than 57).', subject: { kind: 'ligand', id: 'peptide-15mer' }, fixes: [{ id: 'decide', label: 'Decide', kind: 'navigate', to: '/screens/new/flexibility' }], evidence: 'measured_here', persistent: true, group: 'over_limit' },
          { id: 'n-macro', code: 'MACRO_KEPT_RIGID', severity: 'heads_up', title: 'GNINA keeps one large ring fixed', cause: 'muscone has a 15-membered ring that GNINA does not open.', effect: 'Its GNINA pose keeps the ring of the starting shape.', raw: null, subject: { kind: 'ligand', id: 'muscone' }, fixes: [], evidence: 'engine_docs', persistent: true, group: 'engine_cannot_honour' },
        ]
      : [],
    decisions,
    steps: [
      { id: 'prep-receptor', title: 'Prepare the protein', seconds: { low: 4, high: 40 }, evidence: 'estimate', reuse: 'the prepared protein from an earlier screen' },
      { id: 'prep-ligands', title: 'Prepare the molecules', seconds: { low: 2, high: 20 }, evidence: 'measured_here' },
      { id: 'maps', title: 'Build the scoring maps', seconds: { low: 20, high: 60 }, evidence: 'measured_here' },
      { id: 'dock-adg', title: 'Dock with AutoDock-GPU', seconds: { low: 2, high: 6 }, evidence: 'measured_here' },
      { id: 'rescore-gn', title: 'Re-score with GNINA', seconds: { low: 30, high: 72 }, evidence: 'measured_here' },
    ],
    estimates: { seconds: { low: 60, high: 200 }, disk_mb: 240, vram_mb: 900, evidence: 'measured_here' },
    engines: engines.map((e) => ({
      id: e.id,
      effective_params: e.id === 'gnina' ? { cnn_scoring: 'rescore', exhaustiveness: 8, num_modes: 9, seed: 8415 } : { nrun: 20, heuristics: true, autostop: true, lsmet: 'ad', spacing: 0.375, seed: 8415 },
      command: e.id === 'gnina' ? ['gnina', '--receptor', 'tr.pdbqt', '--ligand', 'ligands.sdf', '--cnn_scoring', 'rescore', '--seed', '8415'] : ['autodock_gpu_128wi', '--ffile', 'tr.maps.fld', '--lfile', 'ligand.pdbqt', '--nrun', '20', '--seed', '8415'],
      honours: { amides: 'honoured', macrocycles: e.id === 'gnina' ? 'changed' : 'honoured', polar_h_rotors: 'honoured', esters: 'honoured' },
      limits: { max_torsions: e.id === 'gnina' ? null : 57, max_atoms: e.id === 'gnina' ? null : 256, max_atom_types: e.id === 'gnina' ? null : 14, max_grid_points: e.id === 'gnina' ? null : 255, max_edge_A: null, source: e.id === 'gnina' ? 'unknown' : 'probe', engine_version: e.id === 'gnina' ? '1.3.3' : '1.6.0', checked_at: e.id === 'gnina' ? null : iso(-3600_000), evidence: e.id === 'gnina' ? 'unverified' : 'measured_here' },
      reads_file: e.id === 'gnina' ? 'sdf' : 'pdbqt',
    })),
    flexibility: {
      headline: [token('All '), token(rehearsal ? '5 molecules' : '6 molecules', 'default'), token(' are free to bend.')],
      mode: 'flexible',
      ack: null,
      histogram: rehearsal ? [1, 1, 0, 0, 1, 0, 0, 1, 0, 1] : [0, 0, 0, 1, 2, 2, 1],
      median: rehearsal ? 14 : 5,
      max: rehearsal ? 62 : 6,
      completeness: { audited: rehearsal ? 5 : 6, of: rehearsal ? 5 : 6, method: 'full', seed: null, remaining_policy: null },
    },
    policies_applied: [],
    reuse: { maps: 'the maps of an earlier screen on this pocket', prepared: 0 },
  };
}

function build2DDrawing(name, a) {
  if (name === 'benznidazole') {
    // 2-nitroimidazole ring (left) -- CH2-NH-C(=O) linker -- phenyl ring (right)
    const atoms = [
      { i: 1, el: 'N', x: 10, y: 14, charge: 1, h: 0 },
      { i: 2, el: 'O', x: 4, y: 6, charge: 0, h: 0 },
      { i: 3, el: 'C', x: 35, y: 28, charge: 0, h: 0 },
      { i: 4, el: 'C', x: 20, y: 20, charge: 0, h: 0 },
      { i: 5, el: 'N', x: 25, y: 38, charge: 0, h: 0 },
      { i: 6, el: 'C', x: 13, y: 31, charge: 0, h: 0 },
      { i: 7, el: 'C', x: 50, y: 26, charge: 0, h: 0 },
      { i: 8, el: 'N', x: 63, y: 34, charge: 0, h: 1 },
      { i: 9, el: 'C', x: 77, y: 26, charge: 0, h: 0 },
      { i: 10, el: 'C', x: 91, y: 34, charge: 0, h: 0 },
      { i: 11, el: 'C', x: 104, y: 26, charge: 0, h: 0 },
      { i: 12, el: 'C', x: 117, y: 34, charge: 0, h: 0 },
      { i: 13, el: 'C', x: 117, y: 49, charge: 0, h: 0 },
      { i: 14, el: 'N', x: 34, y: 15, charge: 0, h: 0 },
      { i: 15, el: 'C', x: 77, y: 12, charge: 0, h: 0 },
      { i: 16, el: 'O', x: 67, y: 6, charge: 0, h: 1 },
      { i: 17, el: 'C', x: 104, y: 56, charge: 0, h: 0 },
      { i: 18, el: 'C', x: 91, y: 49, charge: 0, h: 0 },
    ];
    const auditedMap = new Map(a.bonds.map((b) => [`${Math.min(b.a, b.b)}-${Math.max(b.a, b.b)}`, b]));
    const skeletonPairs = [
      [1, 2, 2], [1, 4, 1], [4, 14, 1], [14, 3, 2], [3, 5, 1], [5, 6, 2], [6, 4, 1],
      [3, 7, 1], [7, 8, 1], [8, 9, 1], [9, 15, 1], [15, 16, 1], [9, 10, 1],
      [10, 11, 2], [11, 12, 1], [12, 13, 2], [13, 17, 1], [17, 18, 2], [18, 10, 1],
    ];
    const bonds = skeletonPairs.map(([u, v, ord]) => {
      const hit = auditedMap.get(`${Math.min(u, v)}-${Math.max(u, v)}`);
      if (hit) return { a: hit.a, b: hit.b, order: hit.order === 'aromatic' ? 2 : hit.order, state: hit.state, reason: hit.reason };
      return { a: u, b: v, order: ord, state: 'frozen', reason: ord > 1 ? 'order' : 'ring' };
    });
    return { atoms, bonds, viewBox: '0 0 126 64' };
  }
  const n = Math.max(3, Math.min(a.heavy_atoms, 16));
  const atoms = Array.from({ length: n }, (_, i) => ({
    i: i + 1,
    el: i % 5 === 0 ? 'N' : 'C',
    x: 24 + 18 * Math.cos((i / n) * 2 * Math.PI),
    y: 24 + 18 * Math.sin((i / n) * 2 * Math.PI),
    charge: 0,
    h: 0,
  }));
  const audited = a.bonds.filter((b) => b.a <= n && b.b <= n).slice(0, 16);
  const ringFallback = Array.from({ length: n }, (_, i) => ({ a: i + 1, b: ((i + 1) % n) + 1, order: 1, state: 'plain', reason: null }));
  const seen = new Set(audited.map((b) => `${Math.min(b.a, b.b)}-${Math.max(b.a, b.b)}`));
  const bonds = [
    ...audited.map((b) => ({ a: b.a, b: b.b, order: b.order === 'aromatic' ? 2 : b.order, state: b.state, reason: b.reason })),
    ...ringFallback.filter((b) => !seen.has(`${Math.min(b.a, b.b)}-${Math.max(b.a, b.b)}`)),
  ];
  return { atoms, bonds, viewBox: '0 0 48 48' };
}
const AUDITS = {
  benznidazole: {
    free: 5,
    torsdof: 5,
    rdkit_strict: 5,
    rdkit_nonstrict: 6,
    atoms: 25,
    heavy_atoms: 18,
    bonds: [
      { a: 7, b: 8, atoms: 'C7-N8', order: 1, state: 'free', reason: 'skeleton', ring_size: null, overridable: null, trivial: false, moves_heavy_atoms: 9, backbone: false, sub: null },
      { a: 8, b: 9, atoms: 'N8-C9', order: 1, state: 'frozen', reason: 'amide', ring_size: null, overridable: 'amides=flexible', trivial: false, moves_heavy_atoms: 8, backbone: false, sub: null },
      { a: 9, b: 10, atoms: 'C9-C10', order: 1, state: 'free', reason: 'skeleton', ring_size: null, overridable: null, trivial: false, moves_heavy_atoms: 6, backbone: false, sub: null },
      { a: 3, b: 7, atoms: 'C3-C7', order: 1, state: 'free', reason: 'skeleton', ring_size: null, overridable: null, trivial: false, moves_heavy_atoms: 11, backbone: false, sub: null },
      { a: 1, b: 2, atoms: 'N1-O2', order: 2, state: 'frozen', reason: 'order', ring_size: null, overridable: null, trivial: false, moves_heavy_atoms: 1, backbone: false, sub: null },
      { a: 12, b: 13, atoms: 'C12-C13', order: 'aromatic', state: 'frozen', reason: 'ring', ring_size: 6, overridable: null, trivial: false, moves_heavy_atoms: 0, backbone: false, sub: null },
      { a: 4, b: 5, atoms: 'C4-N5', order: 1, state: 'free', reason: 'skeleton', ring_size: null, overridable: null, trivial: false, moves_heavy_atoms: 4, backbone: false, sub: null },
      { a: 15, b: 16, atoms: 'C15-O16', order: 1, state: 'free', reason: 'polar_h', ring_size: null, overridable: 'polar_h_rotors=frozen', trivial: true, moves_heavy_atoms: 0, backbone: false, sub: null },
    ],
    flags: [],
  },
  muscone: {
    free: 14,
    torsdof: 0,
    rdkit_strict: 1,
    rdkit_nonstrict: 1,
    atoms: 47,
    heavy_atoms: 17,
    bonds: Array.from({ length: 15 }, (_, i) => ({ a: i + 1, b: ((i + 1) % 15) + 1, atoms: `C${i + 1}-C${((i + 1) % 15) + 1}`, order: 1, state: i < 14 ? 'free' : 'cut', reason: i < 14 ? 'ring_opened' : 'cut', ring_size: 15, overridable: 'macrocycles=rigid', trivial: false, moves_heavy_atoms: 8, backbone: false, sub: null })),
    flags: [
      { code: 'TORSDOF_MISMATCH', severity: 'info', engine: 'autodock-gpu', text: 'The file says TORSDOF 0 and has 14 BRANCH records; Ligandry counts the 14 bonds that were written.', values: { torsdof: 0, branch: 14 }, decision_id: null },
      { code: 'MACRO_KEPT_RIGID', severity: 'warn', engine: 'gnina', text: 'GNINA keeps the large ring fixed.', values: { ring_size: 15 }, decision_id: 'dec-engine-cannot-honour' },
      { code: 'PENALTY', severity: 'info', engine: 'autodock-gpu', text: 'The torsional term is +4.18 kcal/mol (14 x 0.2983).', values: { total: 4.18, per_bond: 0.2983, free: 14 }, decision_id: null },
    ],
  },
  'peptide-15mer': {
    free: 62,
    torsdof: 62,
    rdkit_strict: 62,
    rdkit_nonstrict: 64,
    atoms: 214,
    heavy_atoms: 106,
    bonds: Array.from({ length: 62 }, (_, i) => ({ a: i + 1, b: i + 2, atoms: `C${i + 1}-N${i + 2}`, order: 1, state: 'free', reason: 'skeleton', ring_size: null, overridable: null, trivial: false, moves_heavy_atoms: 106 - i, backbone: i % 3 === 0, sub: null })),
    flags: [
      { code: 'OVER_LIMIT', severity: 'block', engine: 'autodock-gpu', text: '62 free bonds; this build accepts up to 57 (checked today).', values: { free: 62, limit: 57 }, decision_id: 'dec-over-limit' },
      { code: 'HIGH_TORSIONS', severity: 'warn', engine: null, text: 'Above 25 free bonds a docking score is not reliable.', values: { free: 62 }, decision_id: null },
    ],
  },
  'supplied-rigid': {
    free: 0,
    torsdof: 0,
    rdkit_strict: null,
    rdkit_nonstrict: null,
    atoms: 22,
    heavy_atoms: 16,
    bonds: [],
    flags: [
      { code: 'SUPPLIED_FILE_UNAUDITED', severity: 'block', engine: null, text: 'This file was prepared elsewhere and has no free bonds; Ligandry did not write it.', values: { free: 0 }, decision_id: 'dec-supplied' },
      { code: 'RIGID_BODY', severity: 'block', engine: null, text: 'As supplied this molecule would be docked as one fixed piece.', values: {}, decision_id: 'dec-supplied' },
    ],
  },
  adamantane: {
    free: 0,
    torsdof: 0,
    rdkit_strict: 0,
    rdkit_nonstrict: 0,
    atoms: 26,
    heavy_atoms: 10,
    bonds: [{ a: 1, b: 2, atoms: 'C1-C2', order: 1, state: 'frozen', reason: 'ring', ring_size: 6, overridable: null, trivial: false, moves_heavy_atoms: 0, backbone: false, sub: null }],
    flags: [{ code: 'FREEZE_NOOP', severity: 'info', engine: null, text: 'This molecule has nothing that twists, so one shape is all there is.', values: {}, decision_id: null }],
  },
};

export function planLigandAudit(sc, name) {
  const a = AUDITS[name];
  if (!a) return null;
  return {
    schema: 1,
    ligand: name,
    safe_name: name.replace(/[^A-Za-z0-9_-]/g, '_'),
    source: { kind: name === 'supplied-rigid' ? 'supplied_pdbqt' : 'smiles', file: null, conformer: name === 'supplied-rigid' ? 'supplied PDBQT' : 'ETKDGv3 seed 42, MMFF94', input_sha: 'a1b2c3d4' },
    options: { mode: 'flexible', amides: 'frozen', macrocycles: 'open', macrocycle_allow_aromatic_cut: false, polar_h_rotors: 'flexible', symmetric_tops: 'flexible', esters: 'flexible', freeze: [], ring_opening: null, gnina_input: 'auto', ack: null, ligands: {}, meeko: '0.8.0', rdkit: '2024.03.5' },
    options_hash: 'opt0001',
    counts: {
      free: a.free,
      torsdof: a.torsdof,
      rdkit_strict: a.rdkit_strict,
      rdkit_nonstrict: a.rdkit_nonstrict,
      skeleton: a.bonds.filter((b) => b.reason === 'skeleton').length,
      polar_h: a.bonds.filter((b) => b.reason === 'polar_h').length,
      symmetric_top: 0,
      ester: 0,
      released_amide: 0,
      ring_torsions: a.bonds.filter((b) => b.reason === 'ring_opened').length,
      other_extra: 0,
      frozen: a.bonds.filter((b) => b.state === 'frozen').length,
      cut: a.bonds.filter((b) => b.state === 'cut').length,
      merged_h: 2,
      atoms: a.atoms,
      heavy_atoms: a.heavy_atoms,
      pseudo_atoms: 0,
      atom_types: 7,
      strict_not_written: 0,
    },
    bonds: a.bonds,
    drawing: build2DDrawing(name, a),
    limits: {
      'autodock-gpu': { free: a.free, max_torsions: 57, atoms: a.heavy_atoms, max_atoms: 256, atom_types: 7, max_atom_types: 14, ok: a.free <= 57, flexres_torsions: 0 },
      gnina: { free: a.free, max_torsions: null, atoms: a.heavy_atoms, max_atoms: null, atom_types: 7, max_atom_types: null, ok: null, flexres_torsions: 0 },
    },
    engines: {
      'autodock-gpu': { honours: a.free <= 57 ? 'honoured' : 'changed', detail: a.free <= 57 ? 'Every free bond is searched.' : 'Over the limit of this build.', reads_file: 'pdbqt', basis: 'engine' },
      gnina: { honours: name === 'muscone' ? 'changed' : 'honoured', detail: name === 'muscone' ? 'The large ring is kept fixed.' : 'Every free bond is searched.', reads_file: 'sdf', basis: 'estimated' },
    },
    flags: a.flags,
    requested: { freeze_applied: [], freeze_ignored: [] },
    penalty_kcal: { per_free_bond: 0.2983, total: Number((a.free * 0.2983).toFixed(2)), engine: 'autodock-gpu' },
    prep: { seconds: 0.4, worker: 'meeko 0.8.0', warnings: [], ok: true, error: null },
    file: { format: name === 'supplied-rigid' ? 'pdbqt' : 'pdbqt', sha256: 'f00dbabe'.repeat(8), head: ['ROOT', 'ATOM      1  C   LIG d   1', 'ENDROOT', `TORSDOF ${a.torsdof}`], audit_url: `/api/plan/pln-rehearsal/ligands/${name}/audit` },
    engine_confirmed: name === 'benznidazole' ? { 'autodock-gpu': { value: 5, basis: 'engine', source: 'dlg: 5 active torsions' }, gnina: { value: null, basis: 'n/a', source: 'GNINA prints no torsion count' } } : null,
    frozen_verified: name === 'benznidazole' ? { ok: true, max_change_deg: 0.4, poses: 9 } : null,
  };
}

export function planLigands(sc, planId, { cursor, limit = 200, q = '', status = 'all', sort = 'name' } = {}) {
  const rehearsal = planId === 'pln-rehearsal';
  const baseList = rehearsal ? REHEARSAL_MOLECULES : EXAMPLE_MOLECULES;
  const readyEngines = sc.engines.filter((e) => e.state === 'ready');
  let allRows = baseList.map((mol) => {
    const name = mol.name;
    const audit = AUDITS[name];
    const free = audit ? audit.free : (mol.free_bonds ?? 0);
    const atoms = audit ? audit.atoms : Math.max(18, free * 4 + 8);
    const heavyAtoms = audit ? audit.heavy_atoms : Math.max(12, free * 3 + 5);
    const rdkitStrict = name === 'supplied-rigid' ? null : (audit?.rdkit_strict ?? free);
    const frozenBonds = audit ? audit.bonds.filter((b) => b.state === 'frozen') : [{ reason: 'amide' }];
    const reasonCounts = {};
    for (const b of frozenBonds) reasonCounts[b.reason] = (reasonCounts[b.reason] ?? 0) + 1;
    const topReasons = Object.entries(reasonCounts).map(([code, n]) => ({ code, n }));
    const mode = name === 'supplied-rigid' ? 'supplied' : free === 0 ? 'chemistry_rigid' : 'flexible';
    const label =
      mode === 'supplied'
        ? 'Prepared elsewhere'
        : mode === 'chemistry_rigid'
          ? 'No bond can rotate'
          : `${free} free bond${free === 1 ? '' : 's'}`;
    const flags = (audit?.flags ?? []).map((f) => f.code);
    const engines = {};
    for (const e of readyEngines) {
      if (name === 'peptide-15mer' && e.id === 'autodock-gpu') {
        engines[e.id] = { status: 'needs_you', text: '62 free bonds > limit 57', estimated: false };
      } else if (name === 'muscone' && e.id === 'gnina') {
        engines[e.id] = { status: 'changed', text: 'ring fixed in GNINA', estimated: true };
      } else if (name === 'supplied-rigid') {
        engines[e.id] = { status: 'needs_you', text: 'supplied PDBQT', estimated: false };
      } else {
        engines[e.id] = { status: 'ok', text: 'ok', estimated: e.id === 'gnina' };
      }
    }
    return {
      name,
      safe_name: name.replace(/[^A-Za-z0-9_-]/g, '_'),
      source: name === 'supplied-rigid' ? 'supplied_pdbqt' : 'smiles',
      atoms,
      heavy_atoms: heavyAtoms,
      free,
      rdkit_strict: rdkitStrict,
      torsdof: audit?.torsdof ?? free,
      frozen: { count: frozenBonds.length, top_reasons: topReasons },
      free_bonds: figure('value', { value: free, unit: 'free bonds', basis: 'audit:branch' }),
      rdkit: figure(rdkitStrict === null ? 'missing' : 'value', { value: rdkitStrict, unit: 'free bonds', reason: rdkitStrict === null ? 'this file came prepared, so there is no molecular graph to count' : null, basis: 'audit:rdkit' }),
      mode,
      flex: { mode, free, rdkit_strict: rdkitStrict, frozen_by_user: 0, engine_confirmed: null, basis: 'engine', flags, options_hash: 'opt0001', label },
      engines,
      prep: { seconds: 0.4, ok: true, error: null },
      audited: true,
      flags,
      decision_ids: (audit?.flags ?? []).map((f) => f.decision_id).filter(Boolean),
      audit_url: `/api/plan/${planId}/ligands/${name}/audit`,
    };
  });
  if (q) allRows = allRows.filter((r) => r.name.toLowerCase().includes(String(q).toLowerCase()));
  if (status === 'needs_you') allRows = allRows.filter((r) => Object.values(r.engines).some((c) => c.status === 'needs_you'));
  if (status === 'flags') allRows = allRows.filter((r) => r.flags.length > 0);
  if (status === 'rigid') allRows = allRows.filter((r) => r.free === 0);
  if (sort === '-free') allRows.sort((a, b) => (b.free ?? 0) - (a.free ?? 0));
  else if (sort === 'free') allRows.sort((a, b) => (a.free ?? 0) - (b.free ?? 0));
  const start = cursor ? Number(Buffer.from(cursor, 'base64').toString('utf8')) : 0;
  const rows = allRows.slice(start, start + limit);
  return {
    rows,
    next_cursor: start + limit < allRows.length ? Buffer.from(String(start + limit), 'utf8').toString('base64') : null,
    total: allRows.length,
    total_is_estimate: false,
    applied: { sort: sort ?? '', filter: status === 'all' ? '' : `status=${status}`, q: q ?? '' },
  };
}

// ---- samples (contract 10.1) ---------------------------------------------------------------------------------------
export function samplesDoc(sc) {
  const installed = sc.features.samples !== false && sc.name !== 'fresh';
  const ready = sc.engines.filter((e) => e.state === 'ready').map((e) => e.id);
  return {
    samples: [
      {
        id: 'example',
        title: 'The Example screen',
        body: 'A real screen on real engines: 6 molecules against trypanothione reductase.',
        installed,
        component: 'sample-data',
        install_fix: installed ? null : { id: 'install-sample', label: 'Install the Example data', kind: 'install', component: 'sample-data' },
        target: { name: 'tr.pdb', atoms: 14938, chains: ['A', 'B'], hetero: [], pocket: { name: 'Active-site pocket (chains A and B)', center: [58.99, 58.47, 49.19], size: [30.0, 26.25, 26.25], source: 'the named pocket that travels with the Example' } },
        molecules: { count: 6, kinds: ['drug_like'], controls: 1, triggers: [] },
        engines_required: ['autodock-gpu'],
        engines_optional: ['gnina'],
        runnable: installed && ready.includes('autodock-gpu'),
        reason: installed ? (ready.includes('autodock-gpu') ? null : 'No engine is ready yet.') : 'The Example data is not installed yet.',
        // No duration until it was measured on this computer (3.13): the card then says "About ... on this computer".
        duration: null,
        provenance: { text: 'tr.pdb and the molecule set ship with the Example data component; every file carries a sha256 in its manifest.', files: [{ name: 'tr.pdb', sha256: 'd41d8cd98f00b204e9800998ecf8427ed41d8cd98f00b204e9800998ecf8427e' }] },
        last_run: sc.runs.includes('run-finished') ? { run_id: 'run-finished', finished_at: iso(-3600_000), seconds: 86 } : null,
      },
      {
        id: 'rehearsal',
        title: 'When something is off',
        body: 'Five molecules that each raise exactly one Decision, so you can see what Ligandry does about them.',
        installed,
        component: 'sample-data',
        install_fix: installed ? null : { id: 'install-sample', label: 'Install the Example data', kind: 'install', component: 'sample-data' },
        target: { name: 'cofactor_fixture.pdb', atoms: 3184, chains: ['A'], hetero: ['FAD', 'NDP'], pocket: null },
        molecules: {
          count: 5,
          kinds: ['rehearsal'],
          controls: 0,
          triggers: [
            { name: 'peptide-15mer', decision: 'over_limit', flag: 'OVER_LIMIT', why: 'has 62 free bonds, over the limit of this AutoDock-GPU build' },
            { name: 'muscone', decision: 'engine_cannot_honour', flag: 'MACRO_KEPT_RIGID', why: 'a large ring Meeko opens and GNINA keeps fixed' },
            { name: 'adamantane', decision: null, flag: 'FREEZE_NOOP', why: 'no bond can rotate' },
            { name: 'supplied-rigid', decision: 'supplied_pdbqt', flag: 'SUPPLIED_FILE_UNAUDITED', why: 'came as a PDBQT with no free bonds' },
            { name: 'halogenated', decision: null, flag: null, why: 'a halogenated molecule, to show the atom types' },
          ],
        },
        engines_required: ['autodock-gpu'],
        engines_optional: ['gnina'],
        runnable: installed && ready.includes('autodock-gpu'),
        reason: installed ? (ready.includes('autodock-gpu') ? null : 'No engine is ready yet.') : 'The Example data is not installed yet.',
        duration: null,
        provenance: { text: 'The rehearsal structures ship with the Example data component.', files: [] },
        last_run: null,
      },
    ],
  };
}

// ---- settings and policies (contract 4.23, 7.9) --------------------------------------------------------------------
// One settings document per session (the cookie), so parallel tests and two browser windows never share a change.
const settingsBySession = new Map();
export function settingsDoc(sc, patch, session = 'default') {
  const host = hostFixture(sc.host).system;
  // RFC 7396, as the server does it: `null` removes what the person set, so the default applies again (Reset in Settings).
  if (patch) settingsBySession.set(session, mergePatch(settingsBySession.get(session) ?? {}, patch));
  const settingsOverride = settingsBySession.get(session) ?? {};
  const base = {
    appearance: { theme: 'auto', layout: 'guided', home: 'next_step', density: 'comfortable', motion: 'auto', text_size_pct: 100, patterns: false, more_contrast: false, single_key_shortcuts: true },
    computer: { gpus_allowed: [], cpu_thread_limit: Math.max(1, host.cpu_count - 1), detected: { gpus: host.gpus, threads: host.cpu_count, source: 'nvidia-smi' } },
    storage: { prefix: host.prefix.path, data_dir: '~/.local/share/ligandry', cache_dir: '~/.cache/ligandry', upload_roots: [{ id: 'home', path: '~', label: 'Your home folder' }] },
    // What the server stores: nothing set by default (a proxy or a mirror the environment offers is not a setting), like settings.DEFAULTS.
    network: { proxy_url: null, no_proxy: null, ca_file: null, mirrors: { github: null, pypi: null, conda: null, python: null }, github_token_set: false, work_offline: host.network.work_offline },
    privacy: {
      pdb_fetch: true,
      compound_lookup: true,
      msa_server: false,
      update_checks: 'manual',
      model_downloads: true,
      sends: [
        { feature: 'PDB fetch', what: 'the 4-character id' },
        { feature: 'Compound lookup', what: 'the compound name, CAS number or CID you typed, to PubChem' },
        { feature: 'Boltz-2 alignment server', what: "your protein's sequence" },
        { feature: 'Update checks', what: 'installed version numbers' },
        { feature: 'Model downloads', what: 'nothing identifying; needed to install' },
        { feature: 'Connectivity check', what: 'one HEAD request to each download host named in the component manifests' },
      ],
    },
    advanced: { expert_controls: false, lan_access: false, port: 8000, background_at_login: false, log_level: 'info', allow_server_paths: false },
    about: { version: PKG_VERSION, licences_url: '/api/settings/licences', citations: [{ id: 'autodock-gpu', text: 'Santos-Martins et al. (2021) J. Chem. Theory Comput. 17:1060.' }, { id: 'gnina', text: 'McNutt et al. (2025) J. Cheminform. 17:28.' }] },
    updated_at: iso(),
    etag: '"settings-1"',
  };
  const doc = merge(base, settingsOverride);
  // Enabling LAN access returns the token once (AC-SETTINGS-02).
  if (patch?.advanced?.lan_access === true) return { ...doc, lan_token: '0f3a9c71b24d4ef8a0c5d6e7f8a9b0c1' };
  return doc;
}

function mergePatch(target, patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const out = target && typeof target === 'object' && !Array.isArray(target) ? { ...target } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = mergePatch(out[k], v);
  }
  return out;
}

function merge(a, b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return b === undefined ? a : b;
  const out = Array.isArray(a) ? [...a] : { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(out[k] ?? {}, v) : v;
  return out;
}

export function policiesDoc(sc) {
  return { policies: sc.name === 'screens' ? [{ id: 'pol-triage', name: 'Triage', class: 'over_limit', answer: 'skip', created_at: iso(-86400_000), used_by: ['run-finished'], description: 'Skip and list the molecules an engine refuses.' }] : [] };
}

// ---- Home (contract 7.10) ------------------------------------------------------------------------------------------
const fix = (id, label, kind, extra = {}) => ({ id, label, kind, patch: null, to: null, command: null, check_ids: null, component: null, ...extra });

// The Needs-attention items as `ligandry/api/home.py` sends them: `id` is `<code>:<subject>` (the id the snooze route takes), and a fix is a `navigate` to a route of the
// interface (the machine's changes go to the engines manager, a stale self-test to its engine).
const ATTENTION = {
  gpu_changed: {
    id: 'S42:machine',
    code: 'S42',
    text: 'AutoDock-GPU was built for an RTX 5070 but this computer now has an RTX 4060',
    blocking: true,
    snoozed_until: null,
    fix: fix('rebuild', 'Rebuild for this computer', 'navigate', { to: '/engines' }),
  },
  selftest_stale: {
    id: 'ENG-STALE:gnina',
    code: 'ENG-STALE',
    text: 'GNINA was last tested 9 days ago',
    blocking: false,
    snoozed_until: null,
    fix: fix('selftest', 'Run the self-test', 'navigate', { to: '/engines/gnina' }),
  },
};

/** The Workbench panels of `GET /api/home` (contract 7.10, `bridge()` in ligandry/api/home.py): the open Decisions, the screens running or queued, the devices, the data folder, the install. */
function bridgeDoc(sc, host) {
  const data = host.disks.find((d) => d.role === 'data') ?? host.disks[0];
  const open = sc.drafts.filter((id) => (DRAFTS[id]?.needs_you ?? 0) > 0);
  const running = sc.runs
    .filter((id) => id === 'run-running' || id === 'run-paused')
    .map((id) => ({ id, name: 'Example: TR vs 6 molecules', status: 'running', paused: id === 'run-paused', engine: 'autodock-gpu', done: 412, total: 1204 }));
  return {
    needs_you: open.flatMap((id) => (id === 'drf-rehearsal' ? rehearsalDecisions() : [])).slice(0, 25),
    running,
    devices: host.gpus,
    storage: { data_free_bytes: data.free_bytes, data_total_bytes: data.total_bytes, prefix_free_bytes: data.free_bytes, warning: data.warning ?? null, path: '~/.local/share/ligandry' },
    install: installState(sc),
  };
}

export function homeDoc(sc, session = 'default') {
  const host = hostFixture(sc.host).system;
  const data = host.disks.find((d) => d.role === 'data') ?? host.disks[0];
  const computerLine = `${host.distro === 'ubuntu' ? 'Ubuntu' : host.distro} ${host.distro_version}${host.wsl_kind ? ` (${host.wsl_kind.toUpperCase()})` : ''} - ${host.gpus[0]?.name ?? 'no graphics card'}${host.gpus[0] ? `, ${Math.round(host.gpus[0].memory_mb / 1024)} GB` : ''} - ${Math.round(data.free_bytes / GB)} GB free - ${host.cpu_count} threads`;

  const cards = {
    1: { title: 'Setup was interrupted', body: `Setup stopped while installing ${sc.install?.component ?? 'a part'} (43%). Nothing is half-installed.`, primary: fix('resume', 'Resume setup', 'navigate', { to: '/setup/review' }), secondary: fix('cleanup', 'Clean up', 'apply') },
    2: { title: `Installing ${sc.install?.component ?? 'a part'}: 43%`, body: 'You can use what is already installed.', primary: fix('watch', 'Watch', 'navigate', { to: '/setup/install/inst01' }), secondary: null },
    3: { title: 'AutoDock-GPU is docking: 412 of 1,204', body: 'About 28 to 41 min left (estimate).', primary: fix('open', 'Open screen', 'navigate', { to: '/screens/run-running' }), secondary: null },
    4: { title: 'This screen stopped when Ligandry stopped', body: 'Continue skips the 412 molecules that are finished.', primary: fix('continue', 'Continue', 'navigate', { to: '/screens/run-interrupted' }), secondary: fix('see', 'See what is done', 'navigate', { to: '/screens/run-interrupted/results' }) },
    5: { title: '"When something is off" needs 5 decisions before it can start', body: '', primary: fix('continue', 'Continue the draft', 'navigate', { to: '/screens/new/review' }), secondary: null },
    6: { title: 'Set up Ligandry', body: 'Ligandry finds out what this computer can do and installs only what you choose.', primary: fix('setup', 'Set up Ligandry', 'navigate', { to: '/setup/check' }), secondary: null },
    7: { title: 'Run the Example screen', body: 'A real screen on real engines: 6 molecules against trypanothione reductase.', primary: fix('example', 'Run the Example screen', 'navigate', { to: '/examples' }), secondary: fix('own', 'Start my own screen', 'navigate', { to: '/screens/new' }) },
    8: { title: 'Start a new screen', body: '', primary: fix('new', 'New screen', 'navigate', { to: '/screens/new' }), secondary: null },
  };

  const attention = sc.attention.map((key) => ATTENTION[key]).filter(Boolean);
  return {
    rule_id: sc.rule_id,
    card: { ...cards[sc.rule_id], values: {} },
    attention,
    attention_more: 0,
    computer: { line: computerLine, details_url: '/api/system' },
    recent: sc.runs.map((id) => ({ id, name: id === 'run-running' ? 'Example: TR vs 6 molecules' : 'Example: TR vs 6 molecules', status: id === 'run-running' ? 'running' : id === 'run-paused' ? 'paused' : id === 'run-interrupted' ? 'interrupted' : 'done', finished_at: id === 'run-finished' ? iso(-3600_000) : null, flags: id === 'run-finished' ? 7 : 0 })),
    drafts: sc.drafts.map((id) => ({ id, name: DRAFTS[id]?.name ?? id, needs_you: DRAFTS[id]?.needs_you ?? 0, updated_at: iso(-600_000) })),
    engines: sc.engines.map((e) => ({ id: e.id, state: e.state })),
    // Only when Settings, Appearance, `Home shows` says Bridge (the session's own settings, as on the real server): otherwise null.
    bridge: settingsDoc(sc, undefined, session).appearance.home === 'bridge' ? bridgeDoc(sc, host) : null,
  };
}

export { BASE_FEATURES };
