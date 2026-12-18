// Documents of the install domain in the exact shape of API_CONTRACT 4, built from the host fixtures HF01 to HF14
// (UX_SPEC 3.12). They stand in for the server the way the fake API does, but they follow the contract field by field,
// so the installer matrix proves what the screens do with a server that keeps its promises. Nothing here is a rule: each
// state of 3.7 is a row, a flag or a number that a fixture says, and the page renders it.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { components } from '../../../../../packages/api-client/schema';
import type { HostFixture } from '../../helpers';

type S = components['schemas'];
export type PreflightCheck = S['PreflightCheck'];
export type PreflightDoc = S['PreflightDoc'];
export type ProfileDoc = S['ProfileDoc'];
export type ComponentDoc = S['ComponentDoc'];
export type InstallPlan = S['InstallPlan'];
export type InstallState = S['InstallState'];
export type SystemStep = S['SystemStep'];
export type StorageDoc = S['StorageDoc'];
export type DoctorReport = S['DoctorReport'];
export type EngineDoc = S['EngineDoc'];
export type Fix = S['Fix'];
export type Notice = S['Notice'];

export const MB = 1024 ** 2;
export const GB = 1024 ** 3;
const ISO = () => new Date().toISOString();

// ---- the host fixtures -------------------------------------------------------------------------------------------------------------
export interface HostFacts {
  distro_version: string;
  wsl_kind: string | null;
  cpu_count: number;
  memory_total_bytes: number;
  glibc: string;
  arch: string;
  gpus: { name: string; memory_mb: number; driver: string; compute_cap: string | null }[];
  nvidia: { ok: boolean | null; stderr: string | null; driver: string | null; cuda_driver_version: string | null };
  prefix: { path: string; exists: boolean; components: number; size_bytes: number | null };
  disks: { role: string; free_bytes: number; total_bytes: number; fstype: string; noexec: boolean }[];
  network: { speed_bps: number | null; online: boolean };
}

const cache = new Map<string, { system: HostFacts }>();
export function host(id: HostFixture): HostFacts {
  if (!cache.has(id)) cache.set(id, JSON.parse(readFileSync(resolve(import.meta.dirname, `../../fixtures/hosts/${id}.json`), 'utf8')) as { system: HostFacts });
  return cache.get(id)!.system;
}

const gb = (bytes: number) => `${Math.round(bytes / GB)} GB`;

// ---- preflight ---------------------------------------------------------------------------------------------------------------------
export function row(id: string, group: PreflightCheck['group'], title: string, detail: string, over: Partial<PreflightCheck> = {}): PreflightCheck {
  return {
    id,
    group,
    status: 'ok',
    title,
    detail,
    measured: {},
    how_we_know: 'the fixture of this host',
    fixes: [],
    blocks: [],
    state_id: null,
    evidence: 'measured_here',
    checked_at: ISO(),
    ...over,
  };
}

/** One passing row per group: computer, graphics card, disk, internet, tools, permissions (AC-SETUP.CHECK-01). */
export function baseChecks(id: HostFixture): PreflightCheck[] {
  const h = host(id);
  const gpu = h.gpus[0];
  const free = h.disks.find((d) => d.role === 'prefix')?.free_bytes ?? 0;
  return [
    row('P01', 'computer', 'This computer', `Ubuntu ${h.distro_version}${h.wsl_kind ? ` on ${h.wsl_kind.toUpperCase()}` : ''} - ${h.cpu_count} threads - ${gb(h.memory_total_bytes)} memory`),
    row('P14', 'gpu', 'Graphics card', gpu ? `${gpu.name} - ${Math.round(gpu.memory_mb / 1024)} GB - driver ${gpu.driver}` : 'No graphics card found'),
    row('P05', 'disk', 'Disk space', `${gb(free)} free here. Your choice will need about 3 GB.`),
    row('P08', 'network', 'Internet', 'Reached 11 of 11 sites at about 8 MB/s'),
    row('P12', 'tools', 'Tools', 'git, make, g++ found'),
    row('P04', 'permissions', 'Permissions', 'Installing for your user only. No administrator needed.'),
  ];
}

const WORST_TITLE = {
  ok: 'This computer can run Ligandry',
  note: 'This computer can run Ligandry',
  fix: 'Almost: one thing needs you',
  blocked: 'Ligandry cannot run here yet, and here is why',
} as const;
const ORDER = { ok: 0, note: 1, fix: 2, blocked: 3, pending: 0, skipped: 0 } as const;

export function preflightDoc(checks: PreflightCheck[], over: Partial<PreflightDoc> = {}, id: HostFixture = 'HF01'): PreflightDoc {
  const worst = checks.reduce<PreflightDoc['worst']>((w, c) => (ORDER[c.status] > ORDER[w] ? (c.status as PreflightDoc['worst']) : w), 'ok');
  const h = host(id);
  return {
    checks,
    worst,
    title: WORST_TITLE[worst],
    system_step: null,
    network_speed: h.network.speed_bps === null ? null : { bytes_per_s: h.network.speed_bps, host: 'github.com', sample_bytes: 2 * MB, evidence: 'measured_here' },
    prefix: { path: h.prefix.path, ok: true, problems: [] },
    checked_at: ISO(),
    seconds: 2.4,
    ...over,
  };
}

/** Replaces one row of the base set by id, keeping the order. */
export function withRow(checks: PreflightCheck[], id: string, over: Partial<PreflightCheck>): PreflightCheck[] {
  return checks.map((c) => (c.id === id ? { ...c, ...over } : c));
}

export function systemStep(over: Partial<SystemStep> = {}): SystemStep {
  return {
    id: 'sys-1',
    title: 'AutoDock-GPU needs three tools that only an administrator can install:',
    lines: [
      { package: 'git', why: 'to download source code', needed_by: ['autodock-gpu'] },
      { package: 'build-essential', why: 'make and g++, to compile for your GPU', needed_by: ['autodock-gpu'] },
    ],
    command: { text: 'sudo apt-get install -y --no-install-recommends git build-essential', needs_root: true },
    message_for_admin: 'Please install git and build-essential on this computer so that Ligandry can build AutoDock-GPU for its graphics card.',
    check_ids: ['P12'],
    leave_out: [{ component: 'autodock-gpu', loses: 'you will not be able to prepare molecules or dock on this computer' }],
    wsl: false,
    ...over,
  };
}

// ---- goal cards and parts -----------------------------------------------------------------------------------------------------------
export function profile(over: Partial<ProfileDoc['profiles'][number]> & { id: ProfileDoc['profiles'][number]['id'] }): ProfileDoc['profiles'][number] {
  return {
    title: over.id,
    body: '',
    preselected: false,
    available: true,
    reason: null,
    state_id: null,
    components: [],
    excluded: [],
    added_because: [],
    download_bytes: 0,
    disk_bytes: 0,
    peak_bytes: 0,
    seconds: null,
    evidence: 'estimate',
    verified: true,
    engine: null,
    ...over,
  };
}

export function profilesDoc(over: Partial<ProfileDoc> = {}): ProfileDoc {
  return {
    profiles: [
      profile({
        id: 'starter',
        title: 'Start docking on this computer',
        body: 'Prepare molecules and proteins, build scoring maps, dock on your GPU, and get the Example data.',
        preselected: true,
        components: ['core', 'rdkit-meeko', 'autogrid4', 'autodock-gpu', 'sample-data'],
        download_bytes: 2.2 * GB,
        disk_bytes: 2.5 * GB,
        peak_bytes: 3.1 * GB,
        seconds: { low: 300, high: 780 },
        engine: 'autodock-gpu',
      }),
      profile({
        id: 'gnina',
        title: 'Add AI re-scoring (GNINA)',
        body: 'GNINA re-scores poses with a neural network.',
        components: ['gnina', 'cuda-dnn'],
        added_because: [{ id: 'cuda-dnn', because: 'GPU libraries (cuda-dnn) added because GNINA cannot start without it' }],
        download_bytes: 4.3 * GB,
        disk_bytes: 5.5 * GB,
        peak_bytes: 6 * GB,
        engine: 'gnina',
      }),
      profile({ id: 'example_only', title: 'Just look around with the Example', body: 'Only the Example data.', components: ['sample-data'], download_bytes: 40 * MB, disk_bytes: 60 * MB, peak_bytes: 80 * MB }),
    ],
    cheapest_engine: { id: 'autodock-gpu', variant: 'prebuilt_cuda', reason: 'The prebuilt AutoDock-GPU matches this card.' },
    ...over,
  };
}

export function component(over: Partial<ComponentDoc> & { id: string }): ComponentDoc {
  return {
    name: over.id,
    title: over.id,
    description: '',
    why: '',
    group: 'engine',
    installed: false,
    state: 'not_installed',
    status: 'ok',
    reasons: [],
    remote_possible: false,
    requires: [],
    size_mb: 100,
    sizes: { download_bytes: 100 * MB, disk_bytes: 200 * MB, peak_bytes: 300 * MB, measured_here: null, evidence: 'estimate' },
    time: { seconds: { low: 20, high: 120 }, evidence: 'estimate' },
    dependencies: [],
    dependants: [],
    rating: { status: 'ok', notes: [], caveats: [], reason_codes: [] },
    ...over,
  };
}

export function componentsDocs(): ComponentDoc[] {
  return [
    component({ id: 'core', title: 'Ligandry core', group: 'core', why: 'Runs the program you are looking at.', installed: true, state: 'installed', sizes: { download_bytes: 133 * MB, disk_bytes: 300 * MB, peak_bytes: 400 * MB, measured_here: 133 * MB, evidence: 'measured_here' } }),
    component({ id: 'rdkit-meeko', title: 'Molecule preparation', group: 'prep', why: 'Builds 3D molecules and the protein.', sizes: { download_bytes: 371 * MB, disk_bytes: 900 * MB, peak_bytes: 1000 * MB, measured_here: null, evidence: 'measured_here' } }),
    component({ id: 'autogrid4', title: 'Scoring maps', group: 'prep', why: "Pre-computes the protein's grid.", sizes: { download_bytes: 46 * MB, disk_bytes: 120 * MB, peak_bytes: 150 * MB, measured_here: null, evidence: 'measured_here' } }),
    component({
      id: 'autodock-gpu',
      title: 'AutoDock-GPU',
      group: 'engine',
      engine_id: 'autodock-gpu',
      why: 'Docks molecules on your GPU.',
      requires: ['cuda-core'],
      dependencies: [{ id: 'cuda-core', when: [], unless: [], applies: true, because: 'AutoDock-GPU cannot start without it' }],
      sizes: { download_bytes: 1.6 * GB, disk_bytes: 1.8 * GB, peak_bytes: 2 * GB, measured_here: null, evidence: 'estimate' },
    }),
    component({
      id: 'gnina',
      title: 'GNINA',
      group: 'engine',
      engine_id: 'gnina',
      why: 'Docks and re-scores with a neural network.',
      requires: ['cuda-dnn'],
      dependencies: [{ id: 'cuda-dnn', when: [], unless: [], applies: true, because: 'GNINA cannot start without it' }],
      sizes: { download_bytes: 1.96 * GB, disk_bytes: 2 * GB, peak_bytes: 2.2 * GB, measured_here: 1.96 * GB, evidence: 'measured_here' },
    }),
    component({ id: 'cuda-core', title: 'GPU libraries (cuda-core)', group: 'runtime', why: 'The small set of GPU libraries AutoDock-GPU needs.', dependants: ['autodock-gpu'], sizes: { download_bytes: 72 * MB, disk_bytes: 170 * MB, peak_bytes: 200 * MB, measured_here: null, evidence: 'estimate' } }),
    component({ id: 'cuda-dnn', title: 'GPU libraries (cuda-dnn)', group: 'runtime', why: 'The full set of GPU libraries GNINA needs.', dependants: ['gnina'], sizes: { download_bytes: 2.3 * GB, disk_bytes: 3.5 * GB, peak_bytes: 3.6 * GB, measured_here: null, evidence: 'measured_here' } }),
    component({ id: 'sample-data', title: 'Example data', group: 'extra', why: 'The protein and molecules for the Example.', sizes: { download_bytes: 40 * MB, disk_bytes: 60 * MB, peak_bytes: 80 * MB, measured_here: null, evidence: 'measured_here' } }),
  ];
}

// ---- the plan ----------------------------------------------------------------------------------------------------------------------------
export function planComponent(id: string, title: string, why: string, bytes: number, over: Partial<InstallPlan['components'][number]> = {}): InstallPlan['components'][number] {
  return {
    id,
    title,
    why,
    index: 0,
    status: 'planned',
    reason: null,
    included_because: [],
    download_bytes: bytes,
    disk_bytes: bytes * 1.2,
    peak_bytes: bytes * 1.4,
    seconds: { low: 20, high: 90 },
    evidence: 'estimate',
    hardware_bound: null,
    smoke_test: { id: `${id}-smoke`, title: `Test of ${title}` },
    steps: [
      { index: 0, count: 2, type: 'download', title: `Download ${title}`, why: 'The checksum must match the pinned one.', applies: true, skipped_reason: null, download_bytes: bytes, disk_bytes: bytes, seconds: { low: 10, high: 60 }, evidence: 'estimate', indeterminate: false, phases: ['downloading'], command: null, hosts: ['github.com'], resumable: true },
      { index: 1, count: 2, type: 'verify', title: `Check ${title}`, why: 'A part that cannot start is not installed.', applies: true, skipped_reason: null, download_bytes: null, disk_bytes: null, seconds: { low: 1, high: 5 }, evidence: 'estimate', indeterminate: false, phases: ['testing'], command: null, hosts: [], resumable: false },
    ],
    ...over,
  };
}

export function planDoc(over: Partial<InstallPlan> = {}, id: HostFixture = 'HF01'): InstallPlan {
  const free = host(id).disks.find((d) => d.role === 'prefix')?.free_bytes ?? 444 * GB;
  const components = [
    planComponent('core', 'Ligandry core', 'Runs the program you are looking at.', 133 * MB, { index: 0, status: 'installed', steps: [] }),
    planComponent('rdkit-meeko', 'Molecule preparation', 'Builds 3D molecules and the protein.', 371 * MB, { index: 1 }),
    planComponent('autogrid4', 'Scoring maps', "Pre-computes the protein's grid.", 46 * MB, { index: 2 }),
    planComponent('autodock-gpu', 'AutoDock-GPU', 'Docks molecules on your GPU.', 1.6 * GB, { index: 3 }),
    planComponent('sample-data', 'Example data', 'The protein and molecules for the Example.', 40 * MB, { index: 4 }),
  ];
  return {
    plan_hash: 'planhash-a3f9c2',
    created_at: ISO(),
    prefix: host(id).prefix.path,
    host: { arch: 'x86_64', distro_version: host(id).distro_version, driver: null, glibc: host(id).glibc, gpus: [], prefix: host(id).prefix.path },
    components,
    totals: { download_bytes: 2.2 * GB, disk_bytes: 2.5 * GB, peak_bytes: 3.1 * GB, seconds: { low: 420, high: 660 }, evidence: 'estimate', parts: 4 },
    hosts: [
      { host: 'github.com', purpose: 'The program files of the engines', components: ['autodock-gpu'] },
      { host: 'pypi.org', purpose: 'Python packages for molecule preparation', components: ['rdkit-meeko'] },
      { host: 'conda.anaconda.org', purpose: 'Scoring maps and their tools', components: ['autogrid4'] },
    ],
    will_not_touch: ['system files', 'your shell profile or PATH', 'other Python or conda environments', 'your GPU driver', 'Never uses sudo.'],
    sites_offline: false,
    prerequisites: { system_step: null, blocking: [], notes: [] },
    disk: { required_bytes: 3.6 * GB, margin_pct: 15, by_mount: [{ path: host(id).prefix.path, required_bytes: 3.6 * GB, free_bytes: free, ok: true }], options: [] },
    network_speed: { bytes_per_s: 8.4 * MB, host: 'github.com', sample_bytes: 2 * MB, evidence: 'measured_here' },
    slow_network: null,
    excluded: [],
    can_start: true,
    blockers: [],
    notices: [],
    equivalent_command: 'ligandry install --profile starter',
    lock: { version: 1, components: [{ id: 'autodock-gpu', version: '1.6.0' }] } as unknown as InstallPlan['lock'],
    ...over,
  };
}

export function notice(over: Partial<Notice> & { code: string; title: string }): Notice {
  return { id: over.code, severity: 'blocker', cause: null, effect: null, raw: null, subject: null, fixes: [], group: null, evidence: null, persistent: true, ...over };
}

// ---- the install ---------------------------------------------------------------------------------------------------------------------------
export function stepProgress(over: Partial<InstallState['components'][number]['steps'][number]['progress']> = {}) {
  return { attempt: 1, bytes_done: null, bytes_total: null, elapsed_s: 0, eta_s: null, indeterminate: false, last_line: null, lines: 0, rate_bps: null, ...over };
}

export function installPart(id: string, title: string, over: Partial<InstallState['components'][number]> = {}): InstallState['components'][number] {
  return { id, title, status: 'installed', waiting_for: null, step_index: null, steps: [], error: null, smoke_test: null, duration_s: 12, ...over };
}

export function installState(over: Partial<InstallState> = {}): InstallState {
  return {
    id: 'inst-01',
    plan_hash: 'planhash-a3f9c2',
    status: 'running',
    result: null,
    source: 'browser',
    pid: 4242,
    started_at: new Date(Date.now() - 120_000).toISOString(),
    finished_at: null,
    prefix: '~/.ligandry',
    dry_run: false,
    components: [
      installPart('core', 'Ligandry core', { duration_s: 12 }),
      installPart('rdkit-meeko', 'Molecule preparation', { duration_s: 41 }),
      installPart('autogrid4', 'Scoring maps', {
        status: 'running',
        step_index: 0,
        duration_s: null,
        steps: [{ index: 0, title: 'Download micromamba', status: 'running', phase: 'downloading', started_at: null, finished_at: null, duration_s: null, progress: stepProgress({ bytes_done: 12 * MB, bytes_total: 18 * MB, rate_bps: 8.4 * MB, eta_s: 6 }) }],
      }),
      installPart('autodock-gpu', 'AutoDock-GPU', { status: 'waiting', duration_s: null }),
      installPart('sample-data', 'Example data', { status: 'waiting', duration_s: null }),
    ],
    progress: { fraction: 0.38, indeterminate: false, eta_s: 360, label: 'Installing Scoring maps', weighted_by: 'bytes_and_duration' },
    needs_input: null,
    stall: null,
    can_run_example: false,
    last_event_seq: 12,
    epoch: 1,
    log_path: '~/.ligandry/logs/install-inst-01.log',
    ...over,
  };
}

export function finishedInstall(result: NonNullable<InstallState['result']>, parts: InstallState['components'], over: Partial<InstallState> = {}): InstallState {
  return installState({ status: 'finished', result, finished_at: new Date().toISOString(), components: parts, progress: { fraction: 1, indeterminate: false, eta_s: null, label: 'Done', weighted_by: 'bytes_and_duration' }, ...over });
}

// ---- engines, doctor, storage ---------------------------------------------------------------------------------------------------------
export function smoke(over: Partial<S['SmokeTest']> = {}): S['SmokeTest'] {
  return { id: 'smoke', title: 'Docked a test molecule', status: 'ok', seconds: 0.8, detail: 'Docked the test molecule in 0.8 s.', limits: null, decoded: null, log_tail: [], at: new Date(Date.now() - 120_000).toISOString(), gpu: 'RTX 5070', ...over };
}

export function engineDoc(id: string, name: string, over: Partial<EngineDoc> = {}): EngineDoc {
  return {
    id,
    name,
    component: id,
    capabilities: [],
    installed: true,
    usable: true,
    has_selftest: id !== 'vina-gpu',
    message: null,
    state: 'ready',
    version: '1.6.0',
    verified: true,
    licence: 'LGPL-2.1',
    card: { what: `${name} docks molecules.`, protein: 'The protein is held rigid.', molecule: 'Every molecule is flexible.', score: 'A score.', reads: 'Reads PDBQT.' },
    limits: { max_torsions: 57, max_atoms: 256, max_atom_types: 14, max_grid_points: 255, max_edge_A: null, source: 'probe', engine_version: '1.6.0', checked_at: new Date(Date.now() - 3600_000).toISOString(), evidence: 'measured_here' },
    selftest: smoke(),
    selftest_stale: false,
    citation: { text: 'A citation.', url: 'https://example.invalid', bibtex: '@article{x}' },
    ...over,
  };
}

export function storageDoc(over: Partial<StorageDoc> = {}): StorageDoc {
  return {
    categories: [
      { id: 'software', bytes: 3 * GB, path: '~/.ligandry', actions: [] },
      { id: 'caches', bytes: 4.1 * GB, path: '~/.ligandry/cache', actions: [{ id: 'clear-downloads', label: 'Clear download caches (frees 4.1 GB)', frees_bytes: 4.1 * GB, preview_url: '/api/storage/clean' }] },
      { id: 'maps', bytes: 1.2 * GB, path: '~/.local/share/ligandry/maps', actions: [] },
      { id: 'molecule_sets', bytes: 0.4 * GB, path: '~/.local/share/ligandry/libraries', actions: [] },
      { id: 'screens', bytes: 0.9 * GB, path: '~/.local/share/ligandry/runs', actions: [] },
      { id: 'logs', bytes: 0.05 * GB, path: '~/.ligandry/logs', actions: [] },
    ],
    other_caches: [{ tool: 'uv', path: '~/.cache/uv', bytes: 2.4 * GB, note: "not Ligandry's; shown for information only" }],
    free_bytes: 441 * GB,
    total_bytes: 500 * GB,
    data_dir: '~/.local/share/ligandry',
    prefix: '~/.ligandry',
    ...over,
  };
}

/** A plan that follows the request: what the person left out is absent, what they deferred is marked, and the command says so. */
export function planFollowing(id: HostFixture, over: Partial<InstallPlan> = {}) {
  return (body: Record<string, unknown>): InstallPlan => {
    const without = (body.without as string[] | undefined) ?? [];
    const defer = (body.defer as string[] | undefined) ?? [];
    const withIds = (body.with as string[] | undefined) ?? [];
    const base = planDoc({}, id);
    const known = componentsDocs();
    const extra = withIds.filter((w) => !base.components.some((c) => c.id === w)).map((w, i) => planComponent(w, known.find((c) => c.id === w)?.title ?? w, '', 100 * MB, { index: 10 + i }));
    const components = [...base.components, ...extra]
      .filter((c) => !without.includes(c.id))
      .map((c) => (defer.includes(c.id) ? { ...c, status: 'deferred' as const } : c));
    const profileId = (body.profile as string | null) ?? 'starter';
    return {
      ...base,
      components,
      totals: { ...base.totals, parts: components.filter((c) => c.status === 'planned').length },
      excluded: without.map((w) => ({ id: w, reason: 'You left it out.', state_id: null, remote_possible: false })),
      equivalent_command: `ligandry install --profile ${profileId}${withIds.map((w) => ` --with ${w}`).join('')}${without.map((w) => ` --without ${w}`).join('')}`,
      ...over,
    };
  };
}
