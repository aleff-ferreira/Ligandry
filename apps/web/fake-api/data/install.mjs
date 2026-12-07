// The install plan, its state and its event timelines (API_CONTRACT 4.8 to 4.12, 11.1; UX_SPEC 3.6, 3.10).
// Five timelines, chosen by the injected fault: a clean run, a failed build (S29), a full disk (S47), a checksum
// mismatch (S22) and a cancel after the current part (3.10.1). Every step says what it is for and what it will not
// touch; nothing here needs sudo (L10).
import { PKG_VERSION } from './system.mjs';
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const GB = 1024 ** 3;

const STEPS = {
  'cuda-core': [
    { step_type: 'download', title: 'Download the GPU libraries', why: 'AutoDock-GPU needs them to talk to the card.', command: null, est: { low: 30, high: 300 }, bytes: 0.72 * GB },
    { step_type: 'verify', title: 'Check what was downloaded', why: 'The checksum must match the pinned one.', command: null, est: { low: 1, high: 4 }, bytes: null },
    { step_type: 'extract', title: 'Unpack into the install folder', why: 'Everything goes into ~/.ligandry.', command: null, est: { low: 5, high: 30 }, bytes: null },
  ],
  'autodock-gpu': [
    { step_type: 'clone', title: 'Get the AutoDock-GPU source', why: 'This graphics card is newer than the prebuilt engine.', command: ['git', 'clone', '--depth', '1', 'https://github.com/ccsb-scripps/AutoDock-GPU'], est: { low: 5, high: 60 }, bytes: null },
    { step_type: 'compile', title: 'Build AutoDock-GPU for this card', why: 'A build for this card is faster and is the only one that runs.', command: ['make', 'DEVICE=CUDA', 'TARGETS=120'], est: { low: 120, high: 900 }, bytes: null },
    { step_type: 'selftest', title: 'Dock one test molecule', why: 'A part that cannot dock is not installed.', command: null, est: { low: 1, high: 5 }, bytes: null },
  ],
  gnina: [
    { step_type: 'download', title: 'Download GNINA', why: 'The prebuilt binary matches this driver.', command: null, est: { low: 60, high: 600 }, bytes: 2 * GB },
    { step_type: 'verify', title: 'Check what was downloaded', why: 'The checksum must match the pinned one.', command: null, est: { low: 2, high: 8 }, bytes: null },
    { step_type: 'selftest', title: 'Re-score one test molecule', why: 'A part that cannot score is not installed.', command: null, est: { low: 2, high: 12 }, bytes: null },
  ],
  'prep-tools': [
    { step_type: 'download', title: 'Download the preparation tools', why: 'They turn your molecules into what an engine reads.', command: null, est: { low: 20, high: 200 }, bytes: 0.62 * GB },
    { step_type: 'selftest', title: 'Prepare two test molecules', why: 'The audit of every molecule comes from this tool.', command: null, est: { low: 2, high: 10 }, bytes: null },
  ],
  'sample-data': [{ step_type: 'download', title: 'Download the Example data', why: 'A real screen you can run at once.', command: null, est: { low: 3, high: 40 }, bytes: 39 * 1024 ** 2 }],
};

const ORDER = ['cuda-core', 'autodock-gpu', 'prep-tools', 'gnina', 'sample-data'];

export function installPlan(sc, body = {}) {
  const profileComps =
    body.profile === 'docking-only'
      ? ['cuda-core', 'autodock-gpu', 'prep-tools']
      : ['cuda-core', 'autodock-gpu', 'prep-tools', 'gnina', 'sample-data'];
  const requested = Array.isArray(body.with) && body.with.length > 0 ? body.with : Array.isArray(body.components) && body.components.length > 0 ? body.components : profileComps;
  const without = new Set(Array.isArray(body.without) ? body.without : []);
  const selected = requested.filter((id) => STEPS[id] && !without.has(id));
  const download = selected.reduce((n, id) => n + STEPS[id].reduce((m, s) => m + (s.bytes ?? 0), 0), 0);
  const slow = sc.faults.includes('slow_net');
  const blockers = [];
  if (sc.faults.includes('disk_full')) blockers.push({ id: 'b-disk', code: 'E_DISK_FULL', severity: 'blocker', title: 'Your disk is full', cause: `Installing GNINA needs 4.0 GB and 0.4 GB is free.`, state_id: 'S47', fixes: [] });
  if (sc.faults.includes('net_down')) blockers.push({ id: 'b-net', code: 'net.unreachable', severity: 'blocker', title: 'Cannot reach github.com', cause: 'No answer after 3 tries.', state_id: 'S19', fixes: [] });
  return {
    plan_hash: 'planhash0001',
    created_at: iso(),
    prefix: '~/.ligandry',
    host: sc.host,
    components: selected.map((id, index) => ({
      id,
      index,
      title: id,
      why: STEPS[id][0]?.why ?? '',
      status: 'planned',
      included_because: [],
      steps: STEPS[id].map((s, i) => ({ index: i, count: STEPS[id].length, step: i, type: s.step_type, step_type: s.step_type, title: s.title, why: s.why, applies: true, command: s.command, seconds: { low: s.est.low, high: s.est.high }, est_seconds: s.est, download_bytes: s.bytes, bytes: s.bytes, indeterminate: s.step_type === 'compile', evidence: s.step_type === 'compile' ? 'estimate' : 'measured_here', phases: [], hosts: [], resumable: true })),
      download_bytes: STEPS[id].reduce((m, s) => m + (s.bytes ?? 0), 0),
      disk_bytes: STEPS[id].reduce((m, s) => m + (s.bytes ?? 0), 0) * 2,
      peak_bytes: STEPS[id].reduce((m, s) => m + (s.bytes ?? 0), 0) * 3,
      seconds: { low: 30, high: 300 },
      evidence: 'estimate',
      smoke_test: { id: 'smoke', title: `Self-test of ${id}` },
      can_start_example_after: id === 'autodock-gpu',
    })),
    totals: { download_bytes: download, disk_bytes: download * 2, peak_bytes: download * 3, parts: selected.length, seconds: { low: slow ? 3600 : 240, high: slow ? 36000 : 2400 }, evidence: 'estimate' },
    hosts: [{ host: 'github.com', purpose: 'releases and source', components: selected }, { host: 'conda.anaconda.org', purpose: 'chemistry packages', components: ['prep-tools'] }],
    will_not_touch: ['your system packages', 'anything outside ~/.ligandry and ~/.local/share/ligandry', 'your screens, molecule sets and maps'],
    sites_offline: sc.faults.includes('net_down'),
    prerequisites: { system_step: null, blocking: [], notes: [] },
    disk: { required_bytes: download * 2, margin_pct: 15, by_mount: [{ path: '~/.ligandry', required_bytes: download * 2, free_bytes: sc.faults.includes('disk_full') ? 0.4 * GB : 444 * GB, ok: !sc.faults.includes('disk_full') }], options: [] },
    network_speed: slow ? { bytes_per_s: 60 * 1024, sample_bytes: 2 * 1024 * 1024, evidence: 'measured_here' } : { bytes_per_s: 12 * 1024 * 1024, sample_bytes: 2 * 1024 * 1024, evidence: 'measured_here' },
    slow_network: slow ? { component: 'gnina', seconds: 3600, fixes: [] } : null,
    excluded: [],
    can_start: blockers.length === 0,
    blockers,
    notices: [],
    equivalent_command: `ligandry install --profile ${body.profile ?? 'starter'}`,
    lock: { version: 1, created_at: iso(), host: { arch: 'x86_64', gpus: ['RTX 5070'], prefix: '~/.ligandry' }, components: [], ligandry: PKG_VERSION },
  };
}

export function installState(sc) {
  if (!sc.install) return null;
  const { status, component, fraction } = sc.install;
  return {
    id: 'inst01',
    status,
    started_at: iso(-120_000),
    finished_at: status === 'interrupted' || status === 'running' ? null : iso(-10_000),
    prefix: '~/.ligandry',
    plan_hash: 'planhash0001',
    selected: ORDER,
    component,
    components: ORDER.map((id) => ({
      id,
      status: ORDER.indexOf(id) < ORDER.indexOf(component) ? 'installed' : id === component ? (status === 'interrupted' ? 'not_attempted' : 'installing') : 'not_attempted',
      version: ORDER.indexOf(id) < ORDER.indexOf(component) ? '1.6.0' : null,
      smoke_test: null,
      error: null,
    })),
    progress: { fraction, indeterminate: false, eta_s: 600, label: `Installing ${component}`, can_run_example: true },
    needs_input: false,
    log_path: '~/.local/share/ligandry/logs/install-inst01.log',
    lock_path: '~/.ligandry/components.lock',
    last_event_seq: 12,
    epoch: 1,
    cancel_requested: false,
  };
}

/** The five timelines of UX_SPEC 3.10 and 13.5, chosen by the injected fault. */
export function installTimeline(sc) {
  const faults = sc.faults;
  const events = [];
  let seq = 0;
  const push = (type, extra) => events.push({ seq: seq++, ts: iso(), scope: 'install', type, install_id: 'inst01', ...extra });

  push('install.started', { selected: ORDER, dry_run: false, prefix: '~/.ligandry', plan_hash: 'planhash0001', source: 'browser', pid: 4242 });
  const components = faults.includes('cancel') ? ORDER.slice(0, 2) : ORDER;
  for (const [index, id] of components.entries()) {
    push('component.started', { component: id, index, count: components.length, title: id });
    for (const [step, s] of STEPS[id].entries()) {
      push('step.started', { component: id, step, count: STEPS[id].length, step_type: s.step_type, title: s.title, why: s.why, command: s.command, phases: s.bytes ? ['resolving', 'downloading', 'verifying'] : [s.step_type === 'compile' ? 'compiling' : 'writing'], indeterminate: s.step_type === 'compile', est_seconds: s.est, evidence: s.step_type === 'compile' ? 'estimate' : 'measured_here' });
      if (s.bytes) {
        for (const done of [0.25, 0.6, 1]) {
          push('step.progress', { component: id, step, phase: 'downloading', bytes_done: Math.round(s.bytes * done), bytes_total: s.bytes, items_done: null, items_total: null, rate_bps: faults.includes('slow_net') ? 60 * 1024 : 11 * 1024 * 1024, eta_s: Math.round((1 - done) * 60), indeterminate: false, elapsed_s: Math.round(done * 60), lines: 0, last_line: null, fraction: done });
        }
      }
      if (s.step_type === 'compile') {
        push('step.log', { component: id, step, stream: 'stdout', lines: ['[ 12%] Building CUDA object src/calcenergy.cu.o', '[ 48%] Building CUDA object src/kernels.cu.o'], offset: 0 });
        if (faults.includes('build_fail')) {
          push('error', { component: id, step, error: { code: 'E_BUILD_FAILED', severity: 'failure', title: 'The build of AutoDock-GPU failed', cause: 'nvcc stopped with an error.', effect: 'AutoDock-GPU is not installed; nothing else changed.', fixes: [{ id: 'retry', label: 'Try the build again', kind: 'retry' }, { id: 'report', label: 'Copy the last 40 lines', kind: 'command', command: { text: 'tail -40 ~/.local/share/ligandry/logs/install-inst01.log', needs_root: false } }], raw: 'nvcc fatal : Unsupported gpu architecture compute_120', subject: { kind: 'component', id } }, raw_tail: ['nvcc fatal : Unsupported gpu architecture compute_120'] });
          push('component.finished', { component: id, status: 'failed', version: null, sha256: null, smoke_test: null, error: { code: 'E_BUILD_FAILED', severity: 'failure', title: 'The build of AutoDock-GPU failed' }, duration_s: 120, waiting_for: null });
          push('install.finished', { status: 'partial', installed: components.slice(0, index), failed: [id], skipped: [], not_attempted: components.slice(index + 1), next: [{ id: 'retry', label: 'Try the build again', kind: 'retry' }], duration_s: 300, log_path: '~/.local/share/ligandry/logs/install-inst01.log', lock_path: '~/.ligandry/components.lock' });
          return events;
        }
      }
      if (faults.includes('disk_full') && id === 'gnina' && s.step_type === 'download') {
        push('error', { component: id, step, error: { code: 'E_DISK_FULL', severity: 'failure', title: 'Your disk is full', cause: 'Installing GNINA needs 4.0 GB and 0.4 GB is free.', effect: 'GNINA is not installed; what is already installed still works.', fixes: [{ id: 'clean', label: "Clear Ligandry's own caches (frees 4.1 GB)", kind: 'apply' }, { id: 'retry', label: 'Free some space, then continue', kind: 'retry' }], raw: 'OSError: [Errno 28] No space left on device', subject: { kind: 'component', id } }, raw_tail: ['OSError: [Errno 28] No space left on device'] });
        push('component.finished', { component: id, status: 'failed', version: null, sha256: null, smoke_test: null, error: { code: 'E_DISK_FULL', severity: 'failure', title: 'Your disk is full' }, duration_s: 40, waiting_for: null });
        push('install.finished', { status: 'partial', installed: components.slice(0, index), failed: [id], skipped: [], not_attempted: components.slice(index + 1), next: [{ id: 'clean', label: "Clear Ligandry's own caches (frees 4.1 GB)", kind: 'apply' }], duration_s: 260, log_path: '~/.local/share/ligandry/logs/install-inst01.log', lock_path: '~/.ligandry/components.lock' });
        return events;
      }
      if (faults.includes('checksum') && s.step_type === 'verify') {
        push('error', { component: id, step, error: { code: 'E_CHECKSUM_MISMATCH', severity: 'failure', title: 'What was downloaded is not what was expected', cause: 'The checksum of the file differs from the pinned one.', effect: 'Nothing was installed from this download; the file was removed.', fixes: [{ id: 'retry', label: 'Download it again', kind: 'retry' }], raw: 'expected 9f2c..., got 1a77...', subject: { kind: 'component', id } }, raw_tail: ['expected 9f2c..., got 1a77...'] });
        push('rollback.started', { component: id, removes: [`~/.ligandry/components/${id}`], keeps: ['your screens, molecule sets and maps'] });
        push('rollback.finished', { component: id, removed: [`~/.ligandry/components/${id}`], kept: ['your screens, molecule sets and maps'] });
        push('install.finished', { status: 'failed', installed: components.slice(0, index), failed: [id], skipped: [], not_attempted: components.slice(index + 1), next: [{ id: 'retry', label: 'Download it again', kind: 'retry' }], duration_s: 90, log_path: '~/.local/share/ligandry/logs/install-inst01.log', lock_path: '~/.ligandry/components.lock' });
        return events;
      }
      push('step.finished', { component: id, step, status: 'ok', duration_s: 12, bytes_transferred: s.bytes, sha256: s.bytes ? 'a3f9c2e1b70d4455aa1c93e2f0b8d7c6a3f9c2e1b70d4455aa1c93e2f0b8d7c6' : null });
    }
    push('component.verifying', { component: id, test: 'smoke', title: `Self-test of ${id}` });
    push('component.finished', { component: id, status: 'installed', version: '1.6.0', sha256: 'a3f9c2e1b70d4455aa1c93e2f0b8d7c6a3f9c2e1b70d4455aa1c93e2f0b8d7c6', smoke_test: { id: 'smoke', title: `Self-test of ${id}`, status: 'ok' }, error: null, duration_s: 48, waiting_for: null });
    push('install.progress', { fraction: (index + 1) / components.length, indeterminate: false, eta_s: 240, label: `Installed ${id}`, can_run_example: index >= 1 });
  }
  if (faults.includes('cancel')) {
    push('install.finished', { status: 'cancelled', installed: components, failed: [], skipped: [], not_attempted: ORDER.slice(components.length), next: [{ id: 'resume', label: 'Install the rest', kind: 'navigate', to: '/setup/review' }], duration_s: 200, log_path: '~/.local/share/ligandry/logs/install-inst01.log', lock_path: '~/.ligandry/components.lock' });
    return events;
  }
  push('install.finished', { status: 'success', installed: components, failed: [], skipped: [], not_attempted: [], next: [{ id: 'test', label: 'Make sure each part really works', kind: 'navigate', to: '/setup/test' }], duration_s: 420, log_path: '~/.local/share/ligandry/logs/install-inst01.log', lock_path: '~/.ligandry/components.lock' });
  return events;
}
