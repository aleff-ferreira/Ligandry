// The scenarios the fake API can be in (UX_SPEC 2.5 rules 1 to 8, 3.12). A scenario is a situation, not a rule:
// it says what exists (engines, installs, screens, drafts) and the server then answers every endpoint consistently.
// `GET /api/home` picks its card from the same table the specification names, so the page never computes a rule.

/** Fault names of HF13 (UX_SPEC 3.12) plus the two the interface needs for its own states (2.9). */
export const FAULTS = [
  'disk_full',
  'net_down',
  'build_fail',
  'checksum',
  'glibc_old',
  'driver_old',
  'no_git',
  'slow_net',
  'host_down',
  'state_corrupt',
  'stale_lock',
  'step_killed',
  'gpu_changed',
  'port_busy',
  'cancel',
  'no_session',
  'token_used',
  'home_down',
  'validity_missing', // the optional pose-validity component is not installed (API_CONTRACT 9.6)
  'frozen_moved', // the measured check finds a frozen bond that moved on the AutoDock-GPU pose (API_CONTRACT 9.2, I11)
  'frozen_unmeasured', // the prepared file is gone, so the frozen bonds cannot be measured
];

const ENGINE_IDS = ['autodock-gpu', 'gnina', 'vina-gpu', 'boltz2', 'dynamicbind'];

const ready = (ids) =>
  ENGINE_IDS.map((id) => ({
    id,
    state: ids.includes(id) ? 'ready' : id === 'vina-gpu' || id === 'boltz2' || id === 'dynamicbind' ? 'not_installed' : 'not_installed',
    installed: ids.includes(id),
  }));

/**
 * Each scenario names: the engines and their state, whether an install is in progress or was interrupted, which
 * screens and drafts exist, and which Home rule the server will answer with. The rule is data here exactly because
 * the browser must not hold it (AC-HOME-03).
 */
export const SCENARIOS = {
  fresh: {
    title: 'Nothing is installed yet',
    rule_id: 6,
    engines: ready([]),
    install: null,
    runs: [],
    drafts: [],
    features: { install_api: true, samples: false },
  },
  installing: {
    title: 'An install is running',
    rule_id: 2,
    engines: ready(['autodock-gpu']).map((e) => (e.id === 'gnina' ? { ...e, state: 'installing' } : e)),
    install: { status: 'running', component: 'gnina', fraction: 0.43 },
    runs: [],
    drafts: [],
    features: { install_api: true, samples: true },
  },
  interrupted_install: {
    title: 'An install was interrupted',
    rule_id: 1,
    engines: ready(['autodock-gpu']),
    install: { status: 'interrupted', component: 'gnina', fraction: 0.43 },
    runs: [],
    drafts: [],
    features: { install_api: true, samples: true },
  },
  ready: {
    title: 'An engine is ready and there are no screens',
    rule_id: 7,
    engines: ready(['autodock-gpu', 'gnina']),
    install: null,
    runs: [],
    drafts: [],
    features: {},
  },
  running: {
    title: 'A screen is running',
    rule_id: 3,
    engines: ready(['autodock-gpu', 'gnina']),
    install: null,
    runs: ['run-running'],
    drafts: [],
    features: {},
  },
  interrupted_run: {
    title: 'A screen stopped when Ligandry stopped',
    rule_id: 4,
    engines: ready(['autodock-gpu', 'gnina']),
    install: null,
    runs: ['run-interrupted'],
    drafts: [],
    features: {},
  },
  draft_decisions: {
    title: 'A draft has open Decisions',
    rule_id: 5,
    engines: ready(['autodock-gpu', 'gnina']),
    install: null,
    runs: [],
    drafts: ['drf-rehearsal'],
    features: {},
  },
  screens: {
    title: 'Finished screens exist',
    rule_id: 8,
    engines: ready(['autodock-gpu', 'gnina']),
    install: null,
    runs: ['run-finished', 'run-paused'],
    drafts: ['drf-example'],
    features: {},
  },
  // The component CABS-flex is not there, or is there and does not load: the install card, with its reason and its fix.
  cabs_missing: {
    title: 'CABS-flex is not installed',
    rule_id: 7,
    engines: ready(['autodock-gpu', 'gnina']),
    install: null,
    runs: [],
    drafts: [],
    features: { cabs_flex: false, cabs_peptide: false, cabs_dock: false },
  },
  cabs_broken: {
    title: 'CABS-flex is installed but does not load',
    rule_id: 7,
    engines: ready(['autodock-gpu', 'gnina']),
    install: null,
    runs: [],
    drafts: [],
    features: { cabs_flex: false, cabs_peptide: false, cabs_dock: false },
  },
  // The hosted workstation (build the interface with VITE_LIGANDRY_HOSTED=1): a tester, whose jobs wait for approval, and the operator, who sees the queue.
  hosted_user: {
    title: 'Hosted workstation: a tester',
    rule_id: 8,
    engines: ready(['autodock-gpu', 'gnina']),
    install: null,
    runs: ['run-finished'],
    drafts: ['drf-example'],
    hosted: { operator: false, username: 'marina' },
    features: {},
  },
  hosted_operator: {
    title: 'Hosted workstation: the operator',
    rule_id: 8,
    engines: ready(['autodock-gpu', 'gnina']),
    install: null,
    runs: ['run-finished'],
    drafts: ['drf-example'],
    hosted: { operator: true, username: 'operator' },
    features: {},
  },
  attention: {
    title: 'A finished screen and two unresolved notices',
    rule_id: 8,
    engines: ready(['autodock-gpu', 'gnina']).map((e) => (e.id === 'gnina' ? { ...e, state: 'needs_repair' } : e)),
    install: null,
    runs: ['run-finished'],
    drafts: [],
    attention: ['gpu_changed', 'selftest_stale'],
    features: {},
  },
};

/** The capability flags of UX_SPEC 11.5. A flag is true only where the fake API answers that endpoint. */
export const BASE_FEATURES = {
  session_token: true,
  plan_api: true,
  install_api: true,
  samples: true,
  receptor_upload: true,
  receptor_keep_hetero: true,
  receptor_flex: false,
  box_suggest: true,
  box_drag: false,
  pocket_scan: false,
  redock_check: true,
  depictions: false,
  csv_gz_intake: true,
  flex_audit: true,
  streaming_audit: true,
  bond_freeze: true,
  // FX-2: the rigid path stays closed until the audit worker ships; the fake API never opens it.
  fixed_shape_mode: false,
  limits_probe: true,
  engine_progress_per_ligand: true,
  stop_keeps_partial: true,
  replicate_runs: false,
  typed_contacts: false,
  pose_serving: true,
  pose_validity: true,
  receipts: true,
  consensus_custom: true,
  export_jobs: true,
  offline_bundle: false,
  remote_backends: false,
  // CABS-flex (API_CONTRACT 10A): the component is installed in the fake API; the `cabs_missing` scenario turns the three flags off.
  cabs_flex: true,
  cabs_peptide: true,
  cabs_dock: true,
};

/** Resolves the request's selection into one scenario object every data module reads. */
export function scenario(selection) {
  const base = SCENARIOS[selection.state] ?? SCENARIOS.ready;
  const faults = selection.faults ?? [];
  const features = { ...BASE_FEATURES, ...base.features };
  if (faults.includes('net_down')) features.offline_bundle = false;
  if (faults.includes('validity_missing')) features.pose_validity = false;
  return {
    ...base,
    name: selection.state,
    host: selection.host,
    faults,
    features,
    engines: faults.includes('gpu_changed') ? base.engines.map((e) => (e.installed ? { ...e, state: 'needs_rebuild' } : e)) : base.engines,
    attention: base.attention ?? [],
  };
}
