// Host facts (API_CONTRACT 4.3 to 4.5, 4.13, 4.14, 4.21, 4.22): the system document, the polled strip, devices,
// network, storage, preflight, profiles, components and the Doctor report, all built from one host fixture so the
// simulated machine is the single source (UX_SPEC 3.12). Nothing here is computed: a fixture says it, or it is null
// with a `source` saying why.
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = resolve(fileURLToPath(import.meta.url), '..');
const hostsDir = resolve(here, '../../e2e/fixtures/hosts');
export const PKG_VERSION = JSON.parse(readFileSync(resolve(here, '../../package.json'), 'utf8')).version;
const GB = 1024 ** 3;

const cache = new Map();
export function hostFixture(id) {
  if (!cache.has(id)) cache.set(id, JSON.parse(readFileSync(resolve(hostsDir, `${id}.json`), 'utf8')));
  return cache.get(id);
}
export function hostIds() {
  return readdirSync(hostsDir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => f.replace(/\.json$/, ''))
    .sort();
}

const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const sourced = (value, source) => ({ value, source });

export function systemDoc(sc, version) {
  const host = hostFixture(sc.host).system;
  const changed = sc.faults.includes('gpu_changed');
  return {
    os: host.os,
    distro: host.distro,
    arch: host.arch,
    wsl: host.wsl,
    python: host.python,
    cpu_count: host.cpu_count,
    gpus: host.gpus,
    tools: host.tools,
    capabilities: host.capabilities,
    capability_tokens: host.capabilities,
    distro_version: sourced(host.distro_version, '/etc/os-release'),
    distro_like: host.distro_like,
    supported: host.supported,
    kernel: host.kernel,
    glibc: sourced(host.glibc, 'getconf GNU_LIBC_VERSION'),
    wsl_kind: host.wsl_kind,
    container: host.container,
    root: host.root,
    sudo: host.sudo,
    memory: sourced({ total_bytes: host.memory_total_bytes, available_bytes: host.memory_available_bytes, swap_bytes: host.swap_bytes }, '/proc/meminfo'),
    cpu: { count: host.cpu_count, affinity: host.cpu_affinity, cgroup_quota: null, build_jobs: Math.max(1, Math.min(host.cpu_affinity, Math.floor(host.memory_total_bytes / (2 * GB)))) },
    prefix: host.prefix,
    data_dir: { path: '~/.local/share/ligandry', same_as_prefix: false },
    disks: host.disks,
    nvidia: host.nvidia,
    opencl: host.opencl,
    fetchers: host.fetchers,
    proxy: host.proxy,
    network: { online: sc.faults.includes('net_down') ? false : host.network.online, checked_at: iso(-30_000), work_offline: host.network.work_offline },
    fingerprint: { glibc: host.glibc, arch: host.arch, gpus: host.gpus.map((g) => g.name), driver: host.nvidia.driver, prefix: host.prefix.path, distro_version: host.distro_version },
    fingerprint_at_install: host.fingerprint_at_install ?? null,
    machine_changed: changed
      ? { changed: ['gpus'], text: 'AutoDock-GPU was built for an RTX 5070 but this computer now has an RTX 4060' }
      : null,
    simulated: { fixture: sc.host, faults: sc.faults },
    features: sc.features,
    version,
    detected_at: iso(-1000),
    detect_seconds: 0.14,
  };
}

export function statusDoc(sc) {
  const host = hostFixture(sc.host).system;
  const data = host.disks.find((d) => d.role === 'data') ?? host.disks[0];
  return {
    api: { version: PKG_VERSION, uptime_s: 42, pid: 4242 },
    gpus: host.gpus.map((g) => ({
      id: g.id,
      name: g.name,
      memory_used_mb: g.memory_free_mb === null ? null : g.memory_mb - g.memory_free_mb,
      memory_total_mb: g.memory_mb,
      utilisation_pct: g.utilisation_pct,
      temperature_c: g.temperature_c,
      power_w: g.power_w,
      unavailable_reason: g.unavailable_reason,
      sampled_at: iso(-2000),
    })),
    needs_you: sc.drafts.length > 0 ? 2 : 0,
    install: sc.install ? { id: 'inst01', status: sc.install.status, component: sc.install.component, fraction: sc.install.fraction, indeterminate: false, needs_input: false } : null,
    disk: {
      data_free_bytes: data.free_bytes,
      data_total_bytes: data.total_bytes,
      prefix_free_bytes: data.free_bytes,
      warning: data.warning,
    },
    // has_selftest is the server's: false for the engine that has no self-test (Vina-GPU), so the top bar does not warn about its check_again.
    engines: sc.engines.map((e) => ({ id: e.id, state: e.state, selftest_age_s: e.state === 'ready' ? 120 : null, has_selftest: e.id !== 'vina-gpu' })),
    runs: { running: sc.runs.includes('run-running') ? 1 : 0, paused: sc.runs.includes('run-paused') ? 1 : 0 },
    attention: sc.attention.length,
    sampled_at: iso(),
  };
}

export function devicesDoc(sc) {
  const host = hostFixture(sc.host).system;
  return { gpus: host.gpus, cpu: { count: host.cpu_count, affinity: host.cpu_affinity, name: 'processor' }, opencl: host.opencl, sampled_at: iso() };
}

export function networkDoc(sc) {
  const host = hostFixture(sc.host).system;
  const down = sc.faults.includes('net_down') || host.network.online === false;
  return {
    online: host.network.work_offline ? null : !down,
    checked_at: iso(-20_000),
    work_offline: host.network.work_offline,
    proxy: host.proxy,
    hosts: ['github.com', 'pypi.org', 'conda.anaconda.org'].map((hostname) => ({ host: hostname, ok: !down, ms: down ? null : 120, status: down ? 'no answer' : 'reached' })),
    speed: host.network.speed_bps === null ? null : { bytes_per_second: host.network.speed_bps, measured_at: iso(-60_000), evidence: 'measured_here' },
  };
}

export function storageDoc(sc) {
  const host = hostFixture(sc.host).system;
  const data = host.disks.find((d) => d.role === 'data') ?? host.disks[0];
  return {
    prefix: host.prefix.path,
    data_dir: '~/.local/share/ligandry',
    free_bytes: data.free_bytes,
    total_bytes: data.total_bytes,
    groups: [
      { id: 'software', label: 'Software', bytes: 3 * GB, actions: [] },
      { id: 'caches', label: 'Caches', bytes: 4.1 * GB, actions: [{ id: 'clear-downloads', label: 'Clear download caches (frees 4.1 GB)', kind: 'apply' }] },
      { id: 'maps', label: 'Maps cache', bytes: 1.2 * GB, actions: [{ id: 'clear-maps', label: 'Remove maps not used for 30 days', kind: 'apply' }] },
      { id: 'libraries', label: 'Molecule sets', bytes: 0.4 * GB, actions: [] },
      { id: 'runs', label: 'Screens', bytes: 0.9 * GB, actions: [] },
      { id: 'logs', label: 'Logs', bytes: 0.05 * GB, actions: [] },
    ],
    sampled_at: iso(),
  };
}

/** P01 to P17 (API_CONTRACT 2.9). A fixture may override single rows; everything else passes on a good machine. */
const CHECKS = [
  ['P01', 'computer', 'This computer', 'Ubuntu {distro_version} ({kind}), {threads} threads, {memory} memory'],
  ['P02', 'computer', 'Processor type', '{arch}'],
  ['P03', 'computer', 'System libraries', 'glibc {glibc}'],
  ['P04', 'permissions', 'Install folder', '{prefix} can be written'],
  ['P05', 'tools', 'git', '{git}'],
  ['P06', 'tools', 'C++ compiler', '{compiler}'],
  ['P07', 'gpu', 'Graphics card', '{gpu}'],
  ['P08', 'gpu', 'Driver', '{driver}'],
  ['P09', 'gpu', 'Compute capability', '{cc}'],
  ['P10', 'disk', 'Free space', '{free} free on {prefix}'],
  ['P11', 'disk', 'Temporary folder', '/tmp is usable'],
  ['P12', 'gpu', 'Prebuilt engines', 'The prebuilt engines match this card'],
  ['P13', 'network', 'Download hosts', '{net}'],
  ['P14', 'network', 'Proxy', '{proxy}'],
  ['P15', 'permissions', 'No sudo needed', 'Everything goes into {prefix}'],
  ['P16', 'tools', 'Python', '{python}'],
  ['P17', 'computer', 'Existing installation', '{existing}'],
];

export function preflightDoc(sc) {
  const fixture = hostFixture(sc.host);
  const host = fixture.system;
  const prefixDisk = host.disks.find((d) => d.role === 'prefix') ?? host.disks[0];
  const values = {
    distro_version: host.distro_version,
    kind: host.wsl_kind ?? 'native',
    threads: String(host.cpu_count),
    memory: `${Math.round(host.memory_total_bytes / GB)} GB`,
    arch: host.arch,
    glibc: host.glibc ?? 'unknown',
    prefix: host.prefix.path,
    git: host.tools.git ?? 'not installed',
    compiler: host.tools['g++'] ?? 'not installed',
    gpu: host.gpus[0]?.name ?? 'none found',
    driver: host.nvidia.driver ? `${host.nvidia.driver} (CUDA ${host.nvidia.cuda_driver_version})` : 'no driver',
    cc: host.gpus[0]?.compute_cap ?? 'not applicable',
    free: `${Math.round(prefixDisk.free_bytes / GB)} GB`,
    net: host.network.online ? 'reached' : 'no answer',
    proxy: host.proxy.https_proxy ? host.proxy.https_proxy : 'none',
    python: host.python,
    existing: host.prefix.exists ? `${host.prefix.components} parts installed` : 'none',
  };
  const checks = CHECKS.map(([id, group, title, template]) => {
    const override = fixture.preflight?.[id] ?? {};
    return {
      id,
      group,
      status: 'ok',
      title,
      detail: template.replace(/\{(\w+)\}/g, (_, k) => values[k] ?? ''),
      measured: { ...values },
      how_we_know: 'the fake API read e2e/fixtures/hosts/' + sc.host + '.json',
      fixes: [],
      blocks: [],
      state_id: null,
      evidence: 'measured_here',
      checked_at: iso(),
      ...override,
    };
  });
  const order = { ok: 0, note: 1, fix: 2, blocked: 3 };
  const worst = checks.reduce((w, c) => (order[c.status] > order[w] ? c.status : w), 'ok');
  return {
    checks,
    worst,
    title: worst === 'ok' ? 'This computer can run Ligandry' : 'Some parts need a decision',
    system_step: checks.some((c) => c.status === 'fix' && c.group === 'tools')
      ? { needed: true, title: 'One step needs your system package manager', commands: ['sudo apt-get install -y build-essential git'], why: 'Ligandry never runs sudo itself (L10).' }
      : { needed: false, title: null, commands: [], why: null },
    network_speed: networkDoc(sc).speed,
    prefix: host.prefix,
    checked_at: iso(),
    seconds: 2.4,
  };
}

export function profilesDoc(sc) {
  const host = hostFixture(sc.host).system;
  const gpu = host.gpus.length > 0;
  return {
    profiles: [
      {
        id: 'starter',
        title: 'Starter: fast GPU docking and neural re-scoring',
        body: 'AutoDock-GPU for rapid conformational search, GNINA for 3D CNN re-scoring, RDKit/Meeko preparation, and the Example dataset.',
        name: 'Starter',
        goal: 'Dock small molecules and re-score them',
        preselected: true,
        recommended: true,
        available: true,
        verified: true,
        engine: gpu ? 'autodock-gpu' : 'vina-cpu',
        components: gpu ? ['autodock-gpu', 'gnina', 'prep-tools', 'sample-data'] : ['vina-cpu', 'prep-tools', 'sample-data'],
        excluded: [],
        added_because: [{ id: 'cuda-core', because: 'required by AutoDock-GPU' }],
        download_bytes: 2.2 * GB,
        disk_bytes: 5.4 * GB,
        peak_bytes: 7.6 * GB,
        seconds: { low: 180, high: 2400 },
        evidence: 'estimate',
      },
      {
        id: 'docking-only',
        title: 'Docking only: physics search with minimal disk footprint',
        body: 'Installs AutoDock-GPU and RDKit/Meeko preparation tools without neural-network weights.',
        name: 'Docking only',
        goal: 'Dock, nothing else',
        preselected: false,
        recommended: false,
        available: true,
        verified: true,
        engine: 'autodock-gpu',
        components: ['autodock-gpu', 'prep-tools'],
        excluded: [],
        added_because: [],
        download_bytes: 0.4 * GB,
        disk_bytes: 1.1 * GB,
        peak_bytes: 1.5 * GB,
        seconds: { low: 60, high: 600 },
        evidence: 'estimate',
      },
      {
        id: 'everything',
        title: 'Complete workbench: every engine supported on this computer',
        body: 'Installs all compatible physics, neural, and co-folding engines plus preparation and reporting.',
        name: 'Everything that runs here',
        goal: 'Every engine this computer can run',
        preselected: false,
        recommended: false,
        available: true,
        verified: false,
        engine: 'autodock-gpu',
        components: ['autodock-gpu', 'gnina', 'prep-tools', 'sample-data', 'report'],
        excluded: [],
        added_because: [],
        download_bytes: 6.1 * GB,
        disk_bytes: 14 * GB,
        peak_bytes: 20.1 * GB,
        seconds: { low: 600, high: 7200 },
        evidence: 'estimate',
      },
    ],
    cheapest_engine: { id: gpu ? 'autodock-gpu' : null, variant: gpu ? 'source_build' : 'none', reason: 'AutoDock-GPU is the smallest docking engine that works here' },
  };
}

const COMPONENTS = [
  {
    id: 'autodock-gpu',
    name: 'AutoDock-GPU',
    group: 'engine',
    engine_id: 'autodock-gpu',
    size_mb: 410,
    requires: ['cuda-core'],
    why: 'Docks molecules on your GPU using physics-based affinity maps (AutoGrid4 + Solis-Wets search).',
    description: 'Fast GPU physics docking engine compiled for this graphics card, with DLG cluster and torsion verification.',
  },
  {
    id: 'gnina',
    name: 'GNINA',
    group: 'engine',
    engine_id: 'gnina',
    size_mb: 2048,
    requires: ['cuda-dnn'],
    why: 'Docks and re-scores poses with 3D convolutional neural networks (CNNscore and CNNaffinity).',
    description: 'Deep-learning molecular docking and rescoring binary paired with CUDA and cuDNN runtime libraries.',
  },
  {
    id: 'cuda-core',
    name: 'GPU libraries (cuda-core)',
    group: 'core',
    engine_id: null,
    size_mb: 720,
    requires: [],
    why: 'CUDA runtime and math libraries needed by GPU docking engines.',
    description: 'Self-contained CUDA runtime, cuBLAS and cuRAND libraries isolated inside Ligandry.',
  },
  {
    id: 'cuda-dnn',
    name: 'GPU libraries (cuda-dnn)',
    group: 'core',
    engine_id: null,
    size_mb: 3500,
    requires: ['cuda-core'],
    why: 'Deep neural network (cuDNN) libraries required by GNINA 3D CNN scoring.',
    description: 'cuDNN neural inference libraries used for 3D convolutional pose scoring on NVIDIA GPUs.',
  },
  {
    id: 'prep-tools',
    name: 'Preparation tools',
    group: 'prep',
    engine_id: null,
    size_mb: 620,
    requires: [],
    why: 'Builds 3D conformers with torsion trees (RDKit + Meeko) and protonates proteins at target pH.',
    description: 'RDKit, Meeko, Gemmi and PDB2PQR/PROPKA for deterministic ligand and receptor preparation.',
  },
  {
    id: 'sample-data',
    name: 'Example data',
    group: 'extra',
    engine_id: null,
    size_mb: 39,
    requires: [],
    why: 'Trypanothione reductase structure, thesis pocket and 6-molecule library for the Example screen.',
    description: 'Curated protein target and reference antiparasitic ligands ready to run offline in minutes.',
  },
];

export function componentsDoc(sc) {
  const host = hostFixture(sc.host).system;
  return COMPONENTS.map((c) => {
    const engine = sc.engines.find((e) => e.id === c.engine_id);
    const installed = engine ? engine.installed : sc.name !== 'fresh';
    const blockedBy = Object.values(hostFixture(sc.host).preflight ?? {}).filter((row) => (row.blocks ?? []).includes(c.id));
    return {
      id: c.id,
      name: c.name,
      group: c.group,
      description: c.description,
      size_mb: c.size_mb,
      requires: c.requires,
      installed,
      status: installed ? 'installed' : blockedBy.length > 0 ? 'not_available' : 'available',
      reasons: blockedBy.map((row) => row.detail),
      remote_possible: false,
      title: c.name,
      why: c.why,
      state: engine ? engine.state : installed ? 'ready' : 'not_installed',
      rating: blockedBy.length > 0 ? 'not_here' : 'ok',
      dependencies: c.requires,
      dependants: COMPONENTS.filter((o) => o.requires.includes(c.id)).map((o) => o.id),
      requirements: c.requires,
      requirements_status: blockedBy.length === 0 ? 'ok' : 'blocked',
      sizes: { download_bytes: c.size_mb * 1024 ** 2, disk_bytes: c.size_mb * 2 * 1024 ** 2 },
      time: { seconds: { low: 20, high: 600 }, evidence: 'estimate' },
      hosts: ['github.com'],
      relocatable: c.group !== 'engine',
      rebuild_on: c.id === 'autodock-gpu' ? ['gpus', 'driver'] : [],
      hardware_bound: c.id === 'autodock-gpu',
      version: installed ? '1.6.0' : null,
      health: engine ? { ok: engine.state === 'ready', state: engine.state, message: '', code: null, checked_at: iso(-120_000) } : null,
      limits: null,
      size_on_disk_bytes: installed ? c.size_mb * 2 * 1024 ** 2 : null,
      variant: host.arch === 'x86_64' ? 'prebuilt' : 'source',
      engine_id: c.engine_id,
    };
  });
}

export function doctorReport(sc) {
  const host = hostFixture(sc.host).system;
  const gnina = sc.engines.find((e) => e.id === 'gnina');
  return {
    checked_at: iso(),
    seconds: 6.2,
    worst: gnina && gnina.state !== 'ready' ? 'fix' : 'ok',
    rows: [
      { id: 'computer', group: 'computer', status: 'ok', title: 'This computer', detail: `Ubuntu ${host.distro_version}, ${host.wsl_kind ?? 'native'}, ${Math.round(host.memory_total_bytes / GB)} GB memory`, fixes: [] },
      { id: 'gpu', group: 'gpu', status: host.gpus.length > 0 ? 'ok' : 'note', title: 'Graphics card', detail: host.gpus[0] ? `${host.gpus[0].name}, driver ${host.nvidia.driver} (CUDA ${host.nvidia.cuda_driver_version})` : 'none found', fixes: [] },
      { id: 'autodock-gpu', group: 'engine', status: 'ok', title: 'AutoDock-GPU', detail: 'docked a test molecule in 0.8 s; limits 57 free bonds / 256 atoms (checked just now)', fixes: [] },
      {
        id: 'gnina',
        group: 'engine',
        status: gnina && gnina.state === 'ready' ? 'ok' : 'fix',
        title: 'GNINA',
        detail: gnina && gnina.state === 'ready' ? 'docked and re-scored a test molecule in 4.1 s' : 'cannot start: missing library libcudnn.so.9, provided by "GPU libraries (cuda-dnn)"',
        fixes: gnina && gnina.state === 'ready' ? [] : [{ id: 'repair', label: 'Repair', kind: 'install', component: 'cuda-dnn' }],
      },
      { id: 'prep', group: 'prep', status: 'ok', title: 'Preparation tools', detail: 'prepared 2 test molecules', fixes: [] },
      { id: 'record', group: 'record', status: 'ok', title: 'Install record', detail: 'consistent', fixes: [] },
    ],
    support_report: [
      `Ligandry ${PKG_VERSION} support report (fake API)`,
      `host fixture: ${sc.host}`,
      `prefix: ${host.prefix.path}`,
      'nothing is ever sent anywhere',
    ].join('\n'),
  };
}
