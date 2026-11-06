// Setup and system (UX_SPEC 8.13, 3.6 to 3.10, 7.1, 7.2, owner W3): PreflightRow, SystemStepCard, InstallStepRow,
// CommandPreview, LogViewer, ComponentCard, DeviceCard, StorageBar, SupportReportPreview, plus the StateCard that renders
// one installer state from the catalogue and the Measure that opens a number's provenance. Every state of 3.7 that a
// component can show has a cell, and nothing is carried by colour alone (L12).
import type { ReactNode } from 'react';
import { copy } from '../../src/shared/messages';
import { Button } from '../../src/shared/ui';
import {
  CommandBlock,
  CommandPreview,
  ComponentCard,
  DeviceCard,
  InstallStepRow,
  LogViewer,
  Measure,
  PreflightRow,
  StateCard,
  StorageBar,
  SupportReportPreview,
  SystemStepCard,
  ToolOutput,
  type InstallComponentState,
  type PreflightRowData,
  type StorageDoc,
  type SystemStep,
} from '../../src/shared/system';
import type { GalleryEntry } from '../registry';

const GB = 1024 ** 3;
const MB = 1024 ** 2;
const noop = () => undefined;

const check = (over: Partial<PreflightRowData> = {}): PreflightRowData => ({
  id: 'P14',
  group: 'gpu',
  status: 'ok',
  title: 'Graphics card',
  detail: 'NVIDIA RTX 5070 Laptop – 8 GB – driver 592.02',
  measured: { gpu: 'NVIDIA RTX 5070 Laptop', memory_mb: 8151, driver: '592.02', compute_cap: '12.0', cc: '12.0' },
  how_we_know: 'nvidia-smi --query-gpu=name,memory.total,driver_version,compute_cap',
  fixes: [],
  blocks: [],
  state_id: null,
  evidence: 'measured_here',
  ...over,
});

const systemStep = (over: Partial<SystemStep> = {}): SystemStep => ({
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
});

const progress = (over: Partial<InstallComponentState['steps'][number]['progress']> = {}) => ({
  attempt: 1,
  bytes_done: null,
  bytes_total: null,
  elapsed_s: 0,
  eta_s: null,
  indeterminate: false,
  last_line: null,
  lines: 0,
  rate_bps: null,
  ...over,
});

const part = (over: Partial<InstallComponentState> & { step?: Partial<InstallComponentState['steps'][number]> } = {}): InstallComponentState => {
  const { step, ...rest } = over;
  return {
    id: 'autodock-gpu',
    title: 'AutoDock-GPU',
    status: 'running',
    waiting_for: null,
    step_index: 0,
    duration_s: null,
    error: null,
    smoke_test: null,
    steps: [{ index: 0, title: 'Download the GPU libraries', status: 'running', phase: 'downloading', started_at: null, finished_at: null, duration_s: null, progress: progress(), ...step }],
    ...rest,
  };
};

const storage: StorageDoc['categories'] = [
  { id: 'software', bytes: 3 * GB, path: '~/.ligandry', actions: [] },
  { id: 'caches', bytes: 4.1 * GB, path: '~/.ligandry/cache', actions: [{ id: 'clear-downloads', label: 'Clear download caches (frees 4.1 GB)', frees_bytes: 4.1 * GB, preview_url: '/api/storage/clean' }] },
  { id: 'maps', bytes: 1.2 * GB, path: '~/.local/share/ligandry/maps', actions: [{ id: 'clear-maps', label: 'Remove maps not used for 30 days (frees 0.6 GB)', frees_bytes: 0.6 * GB, preview_url: '/api/storage/clean' }] },
  { id: 'molecule_sets', bytes: 0.4 * GB, path: '~/.local/share/ligandry/libraries', actions: [] },
  { id: 'screens', bytes: 0.9 * GB, path: '~/.local/share/ligandry/runs', actions: [] },
  { id: 'logs', bytes: 0.05 * GB, path: '~/.ligandry/logs', actions: [] },
];

const LOG = [
  { id: 1, text: 'Resolving github.com', component: 'autodock-gpu', stream: 'stdout' },
  { id: 2, text: 'Downloading adgpu-v1.6_linux_x64_cuda12_128wi (11.9 MB)', component: 'autodock-gpu', stream: 'stdout' },
  { id: 3, text: 'HTTPS_PROXY=http://user:hunter2@proxy.example:3128', component: 'autodock-gpu', stream: 'stdout' },
  { id: 4, text: 'Authorization: Bearer abcdef0123456789abcdef', component: 'autodock-gpu', stream: 'stdout' },
  { id: 5, text: 'warning: libcudart.so.12 is older than the driver supports', component: 'autodock-gpu', stream: 'stderr' },
  { id: 6, text: '[ 12%] Building CUDA object src/calcenergy.cu.o', component: 'autodock-gpu', stream: 'stdout' },
  { id: 7, text: 'Collecting rdkit', component: 'prep-tools', stream: 'stdout' },
];

const REPORT = [
  'Ligandry 0.1.0 support report',
  'Ubuntu 24.04 (WSL2), x86_64, 24 threads, 20 GB memory',
  '',
  '[ok] P01 This computer: Ubuntu 24.04 on WSL2',
  '[ok] P14 Graphics card: NVIDIA RTX 5070 Laptop, driver 592.02',
  '[fix] P12 Tools: git not found',
  '',
  'autodock-gpu / Build AutoDock-GPU for your GPU (E_BUILD_FAILED): the compiler stopped',
  'nvcc fatal : Unsupported gpu architecture compute_120',
].join('\n');

const list = (children: ReactNode) => <ul className="w-full space-y-2">{children}</ul>;

export const system: GalleryEntry[] = [
  {
    id: 'PreflightRow',
    group: 'Setup and system',
    owner: 'W3',
    notes: 'A status as shape plus word, the measured value, Why?, the catalogue note of its state, the fixes the server named, and the raw facts on request.',
    states: [
      { name: 'ok', node: list(<PreflightRow check={check()} />) },
      { name: 'note-with-state', node: list(<PreflightRow check={check({ status: 'note', state_id: 'S25', group: 'tools', title: 'Package tool', detail: 'No conda found' })} />) },
      { name: 'fix-needs-package', node: list(<PreflightRow check={check({ status: 'fix', id: 'P12', group: 'tools', title: 'Tools', detail: 'git and make were not found', state_id: 'S26', measured: {} })} onFix={noop} />) },
      {
        name: 'blocked-with-command',
        node: list(
          <PreflightRow
            check={check({
              status: 'blocked',
              id: 'P03',
              group: 'computer',
              title: 'This computer',
              detail: 'Ubuntu 24.04 on WSL1',
              state_id: 'S06',
              measured: { name: 'Ubuntu-24.04' },
              fixes: [{ id: 'wsl2', label: 'Move this Ubuntu to WSL2', kind: 'command', command: { text: 'wsl --set-version Ubuntu-24.04 2', needs_root: false } }],
            })}
          />,
        ),
      },
      {
        name: 'gpu-failing-verbatim',
        node: list(
          <PreflightRow
            check={check({ status: 'fix', state_id: 'S09', detail: 'nvidia-smi exited with an error' })}
            stderr="NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver. Make sure that the latest NVIDIA driver is installed and running."
          />,
        ),
      },
      { name: 'pending', node: list(<PreflightRow check={check({ status: 'pending', detail: '' })} />) },
      { name: 'skipped', node: list(<PreflightRow check={check({ status: 'skipped', detail: 'Not checked: no graphics card was found' })} />) },
      { name: 'details-open', node: list(<PreflightRow check={check()} showDetails />) },
    ],
  },
  {
    id: 'SystemStepCard',
    group: 'Setup and system',
    owner: 'W3',
    notes: 'The one-time system step of 3.9: a copyable command, never a password field, Check again that re-runs only its own checks, and Leave out that names what is lost.',
    states: [
      { name: 'default', node: <SystemStepCard step={systemStep()} onRecheck={noop} onLeaveOut={noop} titles={{ 'autodock-gpu': 'AutoDock-GPU' }} className="w-full" /> },
      { name: 'wsl', node: <SystemStepCard step={systemStep({ wsl: true })} onRecheck={noop} titles={{ 'autodock-gpu': 'AutoDock-GPU' }} className="w-full" /> },
      { name: 'rechecking', node: <SystemStepCard step={systemStep()} onRecheck={noop} rechecking titles={{ 'autodock-gpu': 'AutoDock-GPU' }} className="w-full" /> },
      { name: 'still-missing', node: <SystemStepCard step={systemStep()} onRecheck={noop} stillMissing={['git']} titles={{ 'autodock-gpu': 'AutoDock-GPU' }} className="w-full" /> },
      { name: 'paused-component', node: <SystemStepCard step={systemStep()} onRecheck={noop} pausedComponent="autodock-gpu" headingLevel={3} titles={{ 'autodock-gpu': 'AutoDock-GPU' }} className="w-full" /> },
    ],
  },
  {
    id: 'InstallStepRow',
    group: 'Setup and system',
    owner: 'W3',
    notes: 'A part of an install with the phase written out. A step with no percentage shows elapsed time, a line counter and the last line; it never shows a percentage it does not know.',
    states: [
      { name: 'waiting-needs', node: list(<InstallStepRow component={part({ status: 'waiting', steps: [] })} needsFirst="Scoring maps" />) },
      { name: 'downloading', node: list(<InstallStepRow component={part({ step: { progress: progress({ bytes_done: 812 * MB, bytes_total: 3.6 * GB, rate_bps: 4.1 * MB, eta_s: 660 }) } })} />) },
      {
        name: 'compiling-no-percentage',
        node: list(
          <InstallStepRow
            gpu="RTX 5070"
            component={part({ step: { title: 'Build AutoDock-GPU for your GPU', phase: 'compiling', progress: progress({ indeterminate: true, elapsed_s: 200, lines: 412, last_line: '[ 48%] Building CUDA object src/kernels.cu.o' }) } })}
          />,
        ),
      },
      {
        name: 'stalled',
        node: list(<InstallStepRow stall={{ since_s: 45, attempt: 2, max_attempts: 5, next_retry_s: 8 }} component={part({ step: { progress: progress({ bytes_done: 120 * MB, bytes_total: 3.6 * GB, attempt: 2 }) } })} />),
      },
      { name: 'done', node: list(<InstallStepRow component={part({ status: 'installed', duration_s: 41, steps: [], smoke_test: { id: 'smoke', title: 'Prepared benzene and benznidazole', status: 'ok', seconds: 2, detail: '', limits: null, decoded: null, log_tail: [], at: null, gpu: null } })} />) },
      { name: 'failed', node: list(<InstallStepRow component={part({ status: 'failed', steps: [] })}><p className="text-sm text-ink-2">E_BUILD_FAILED</p></InstallStepRow>) },
      { name: 'installed-not-working', node: list(<InstallStepRow component={part({ status: 'installed_not_working', steps: [] })} />) },
      { name: 'waiting-for-dependency', node: list(<InstallStepRow titles={{ 'autodock-gpu': 'AutoDock-GPU' }} component={part({ id: 'gnina', title: 'GNINA', status: 'not_attempted', waiting_for: 'autodock-gpu', steps: [] })} />) },
    ],
  },
  {
    id: 'CommandPreview',
    group: 'Setup and system',
    owner: 'W3',
    notes: 'The footer of every Setup screen: the equivalent terminal command with Copy, and Save plan as components.lock.',
    states: [
      { name: 'command-only', node: <CommandPreview command="ligandry install --profile starter" className="w-full" /> },
      { name: 'with-lock', node: <CommandPreview command="ligandry install --profile starter --with gnina" onSaveLock={noop} className="w-full" /> },
      { name: 'saved', node: <CommandPreview command="ligandry install --profile starter" onSaveLock={noop} lockSaved className="w-full" /> },
      { name: 'lock-disabled', node: <CommandPreview command="ligandry install --profile starter" onSaveLock={noop} lockDisabledReason={copy('ui.setup.review.computing')} className="w-full" /> },
    ],
  },
  {
    id: 'LogViewer',
    group: 'Setup and system',
    owner: 'W3',
    notes: 'A virtualised, filterable install log with Copy and Save. Tokens and proxy credentials are redacted in what is shown, copied and saved; stderr lines carry the word stderr.',
    states: [
      {
        name: 'lines-redacted',
        node: <LogViewer lines={LOG} parts={[{ id: 'autodock-gpu', title: 'AutoDock-GPU' }, { id: 'prep-tools', title: 'Preparation tools' }]} component="" stream="" onFilter={noop} logPath="~/.ligandry/logs/install-inst01.log" className="w-full" />,
      },
      {
        name: 'filtered-to-errors',
        node: <LogViewer lines={LOG} parts={[{ id: 'autodock-gpu', title: 'AutoDock-GPU' }]} component="" stream="stderr" onFilter={noop} className="w-full" />,
      },
      { name: 'empty', node: <LogViewer lines={[]} parts={[]} component="" stream="" onFilter={noop} className="w-full" /> },
      { name: 'older-available', node: <LogViewer lines={LOG.slice(0, 3)} parts={[]} component="" stream="" onFilter={noop} hasOlder onLoadOlder={noop} className="w-full" /> },
    ],
  },
  {
    id: 'ComponentCard',
    group: 'Setup and system',
    owner: 'W3',
    notes: 'The state table of 7.1, one cell per row. A part whose self-test failed reads Needs repair with the decoded cause, never Installed.',
    states: [
      {
        name: 'installed',
        node: (
          <ComponentCard
            id="gnina"
            title="GNINA"
            engine={{ id: 'gnina', verified: true }}
            state="installed"
            version="1.3.3"
            why="Docks and re-scores with a neural network."
            sizeText="2.0 GB + 3.5 GB GPU libraries"
            selfTestText="Self-test passed 2 min ago (4.1 s on your RTX 5070)"
            needsText="Needs: GPU libraries (cuda-dnn)."
            neededByText="Needed by: nothing else."
            onAction={{ selftest: noop, update: undefined, repair: noop, remove: noop }}
            disabledReasons={{ update: 'You have the pinned version. Updates are checked by hand.' }}
            className="w-full"
          />
        ),
      },
      { name: 'check-stale', node: <ComponentCard id="autodock-gpu" title="AutoDock-GPU" engine={{ id: 'autodock-gpu', verified: true }} state="check_stale" version="1.6.0" selfTestText="Last checked more than 7 days ago" onAction={{ selftest: noop }} className="w-full" /> },
      {
        name: 'needs-repair',
        node: (
          <ComponentCard
            id="gnina"
            title="GNINA"
            engine={{ id: 'gnina', verified: true }}
            state="needs_repair"
            version="1.3.3"
            cause={{ code: 'E_LIB_MISSING', text: 'It needs libcudnn.so.9, which GPU libraries (cuda-dnn) provides.' }}
            onAction={{ repair: noop, remove: noop, copy_report: noop }}
            className="w-full"
          />
        ),
      },
      { name: 'needs-rebuild', node: <ComponentCard id="autodock-gpu" title="AutoDock-GPU" engine={{ id: 'autodock-gpu', verified: true }} state="needs_rebuild" why="Built for an RTX 5070; this computer now has an RTX 4060." onAction={{ rebuild: noop }} className="w-full" /> },
      { name: 'not-installed', node: <ComponentCard id="gnina" title="GNINA" engine={{ id: 'gnina', verified: true }} state="not_installed" sizeText="Download 2.0 GB, on disk 2.0 GB" onAction={{ install: noop, see_plan: noop }} className="w-full" /> },
      { name: 'not-available', node: <ComponentCard id="boltz2" title="Boltz-2" engine={{ id: 'boltz2', verified: false }} state="not_available" reason="This computer has no NVIDIA graphics card, and Boltz-2 needs one." onAction={{}} disabledReasons={{ another_computer: copy('install.S14.coming_later') }} className="w-full" /> },
      { name: 'update-available', node: <ComponentCard id="prep-tools" title="Preparation tools" state="update_available" version="0.8.0" updateText="Meeko 0.8.1 replaces 0.8.0." onAction={{ update: noop, skip_update: noop }} className="w-full" /> },
      { name: 'installing', node: <ComponentCard id="gnina" title="GNINA" engine={{ id: 'gnina', verified: true }} state="installing" progress={{ fraction: 0.43, label: 'Downloading' }} onAction={{ watch: noop, pause: noop, stop: noop }} className="w-full" /> },
    ],
  },
  {
    id: 'DeviceCard',
    group: 'Setup and system',
    owner: 'W3',
    notes: 'A graphics card as an engine can use it: memory, driver, compute capability, use, and the device number each engine counts it as. A value that is not exposed says why.',
    states: [
      {
        name: 'default',
        node: (
          <DeviceCard
            device={{ index: 0, id: 'gpu-0-ab12cd34', name: 'NVIDIA RTX 5070 Laptop', memory_mb: 8151, memory_free_mb: 6963, driver: '592.02', compute_cap: '12.0', utilisation_pct: 3, temperature_c: 41, power_w: 18, unavailable_reason: null, uuid: null, source: 'nvidia-smi', allowed: true, index_for: { 'autodock-gpu': 1, gnina: 0 } }}
            engineNames={{ 'autodock-gpu': 'AutoDock-GPU', gnina: 'GNINA' }}
            onAllowedChange={noop}
            className="w-full"
          />
        ),
      },
      {
        name: 'not-reported',
        node: (
          <DeviceCard
            device={{ index: 0, id: 'gpu-0', name: 'NVIDIA RTX 5070 Laptop', memory_mb: 8151, memory_free_mb: null, driver: '592.02', compute_cap: null, utilisation_pct: null, temperature_c: null, power_w: null, unavailable_reason: 'This platform does not expose it', uuid: null, source: 'nvidia-smi' }}
            className="w-full"
          />
        ),
      },
    ],
  },
  {
    id: 'StorageBar',
    group: 'Setup and system',
    owner: 'W3',
    notes: 'Software, caches, maps, molecule sets, screens and logs as a stacked bar with a pattern per category, a word and a size each, and a safe action that previews what goes.',
    states: [
      { name: 'default', node: <StorageBar categories={storage} freeBytes={441 * GB} totalBytes={500 * GB} onAction={noop} className="w-full" /> },
      {
        name: 'other-caches-shown-only',
        node: <StorageBar categories={storage.slice(0, 2)} freeBytes={441 * GB} totalBytes={500 * GB} onAction={noop} otherCaches={[{ tool: 'uv', path: '~/.cache/uv', bytes: 2.4 * GB, note: "not Ligandry's; shown for information only" }, { tool: 'pip', path: '~/.cache/pip', bytes: 0.3 * GB, note: "not Ligandry's; shown for information only" }]} className="w-full" />,
      },
    ],
  },
  {
    id: 'SupportReportPreview',
    group: 'Setup and system',
    owner: 'W3',
    notes: 'A preview of the exact text before it can be copied: home folder as ~, no token, nothing sent anywhere. The text shown is the text copied.',
    states: [{ name: 'default', node: <SupportReportPreview text={REPORT} className="w-full" /> }],
  },
  {
    id: 'StateCard',
    group: 'Setup and system',
    owner: 'W3',
    notes: 'One installer state rendered from the catalogue by its stable id: title and body verbatim, a shape plus a word for its severity, and buttons that name their consequence.',
    states: [
      { name: 'S05-supported-with-limits', node: <StateCard stateId="S05" kind="heads_up" params={{ size: '30 MB' }} actions={<Button size="sm" variant="primary">{copy('install.S05.continue')}</Button>} className="w-full" /> },
      { name: 'S11-blackwell', node: <StateCard stateId="S11" kind="info" params={{ gpu: 'RTX 5070 Laptop', cc: '12.0' }} actions={<><Button size="sm" variant="primary">{copy('install.S11.install_build')}</Button><Button size="sm">{copy('install.S11.other_engine')}</Button></>} className="w-full" /> },
      { name: 'S16-not-enough-space', node: <StateCard stateId="S16" kind="blocker" params={{ free: '1.2 GB', need: '3.1 GB' }} actions={<Button size="sm">{copy('install.S16.apply')}</Button>} className="w-full" /> },
      { name: 'S47-disk-full', node: <StateCard stateId="S47" kind="failure" actions={<><Button size="sm" variant="primary">{copy('install.S47.continue')}</Button><Button size="sm">{copy('install.S47.stop')}</Button></>} className="w-full" /> },
      { name: 'fallback-to-server-words', node: <StateCard stateId="S99" kind="info" fallbackTitle="A state this version has no copy for" fallbackBody="The server's own sentence is shown instead." className="w-full" /> },
    ],
  },
  {
    id: 'CommandBlock',
    group: 'Setup and system',
    owner: 'W3',
    notes: 'A command to copy: the prompt is not selectable, a long line wraps instead of scrolling, and a command that needs an administrator says so in a word. Ligandry never runs it.',
    states: [
      { name: 'one-line', node: <CommandBlock lines={['ligandry open']} className="w-full" /> },
      { name: 'needs-administrator', node: <CommandBlock lines={['sudo apt-get install -y --no-install-recommends git build-essential libgomp1 libx11-6 libxext6 libxrender1']} needsRoot className="w-full" /> },
      { name: 'no-prompt', node: <CommandBlock lines={['wsl --set-version Ubuntu-24.04 2']} prompt={false} className="w-full" /> },
    ],
  },
  {
    id: 'ToolOutput',
    group: 'Setup and system',
    owner: 'W3',
    notes: 'What a program wrote, shown as it wrote it: a read-only text area that wraps, selects and scrolls with the keyboard.',
    states: [
      { name: 'one-line', node: <ToolOutput text="NVIDIA-SMI has failed because it couldn't communicate with the NVIDIA driver." label="Output of nvidia-smi" className="w-full" /> },
      { name: 'many-lines', node: <ToolOutput text={Array.from({ length: 30 }, (_, i) => `[ ${i * 3}%] Building CUDA object src/file${i}.cu.o`).join('\n')} label="The last lines of the build" className="w-full" /> },
    ],
  },
  {
    id: 'Measure',
    group: 'Setup and system',
    owner: 'W3',
    notes: 'A size, time or speed that opens its five-part provenance; Estimate and Not verified are always visible.',
    states: [
      { name: 'measured', node: <Measure kind="speed" text="8.4 MB/s" basis="probe:github.com" evidence="measured_here" /> },
      { name: 'estimate', node: <Measure kind="time" text="about 9 min" basis="plan:a3f9c2" evidence="estimate" /> },
      { name: 'unverified', node: <Measure kind="time" text="about 3 min" basis="manifest:autodock-gpu" evidence="unverified" /> },
      { name: 'size', node: <Measure kind="download" text="2.2 GB" basis="plan:a3f9c2:download_bytes" evidence="measured_here" /> },
    ],
  },
];
