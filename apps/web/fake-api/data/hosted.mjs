// The hosted workstation for the fake API: the gateway's own endpoints (API_CONTRACT: `/api/hosted/session`, `/api/submissions`, `/api/operator/*`) and the hold
// they put on a job that starts a computation. Only the `hosted_user` and `hosted_operator` scenarios have any of this; every other scenario answers these paths
// as a local program does (no route), which is how a local build is kept from ever drawing the approval screens.
//
// A tester's `POST /api/runs` and `POST /api/cabs/studies` are answered 202 `AWAITING_APPROVAL` with a submission; an operator's are not held. The operator's
// page reads the same store: what waits, what runs, what was decided, and what each job would take (priced at the gateway's rates, which a tester never sees).
import { cancelStudy, estimateRequest, startStudy } from './cabs.mjs';

const GPU = 'NVIDIA GeForce RTX 4090';
const RATES = { kwh: 0.85, gpuHour: 2.5, currency: 'BRL' };
const stamp = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;
const newId = () => `${Math.random().toString(16).slice(2, 10)}-${Math.random().toString(16).slice(2, 6)}-4${Math.random().toString(16).slice(2, 5)}-a${Math.random().toString(16).slice(2, 5)}-${Math.random().toString(16).slice(2, 14).padEnd(12, '0')}`;

// ---- estimates of a screen (API_CONTRACT 8.18) -----------------------------------------------------------------------------------------------------------
/** The memory each engine holds on the GPU at the least, in MiB (the Plan's own minima). */
const VRAM = { 'autodock-gpu': 512, gnina: 640, 'vina-gpu': 2560, boltz2: 12288, dynamicbind: 9216, cellgemma: 19456 };
const PER_MOLECULE = { 'autodock-gpu': 0.42, gnina: 1.9, 'vina-gpu': 0.3, boltz2: 38, dynamicbind: 52, cellgemma: 5.5 };
const NAMES = { 'autodock-gpu': 'AutoDock-GPU', gnina: 'GNINA', 'vina-gpu': 'Vina-GPU', boltz2: 'Boltz-2', dynamicbind: 'DynamicBind', cellgemma: 'CellGemma' };

export function screenEstimate({ molecules = 1204, engines = ['autodock-gpu', 'gnina'], title } = {}) {
  const used = engines.filter((e) => VRAM[e]);
  const stages = [{ id: 'prepare', label: 'Preparing the molecules and the target', seconds: round(8 + molecules * 0.05, 1), resource: 'cpu', threads: 8 }];
  for (const e of used) stages.push({ id: e, label: `${NAMES[e]}: docking ${molecules.toLocaleString('en-US')} molecules`, seconds: round(PER_MOLECULE[e] * molecules + 20, 1), resource: 'gpu', threads: 1, vram_mib: VRAM[e] + Math.round(molecules * 0.4) });
  const typical = stages.reduce((a, s) => a + s.seconds, 0);
  const gpuSeconds = stages.filter((s) => s.resource === 'gpu').reduce((a, s) => a + s.seconds, 0);
  const coreSeconds = stages.filter((s) => s.resource !== 'gpu').reduce((a, s) => a + s.seconds * s.threads, 0);
  const vram = Math.max(0, ...stages.map((s) => s.vram_mib ?? 0));
  const spread = 0.35;
  const parts = used.map((e) => ({ kind: e, title: NAMES[e], summary: `${molecules.toLocaleString('en-US')} molecules`, seconds: { low: round(PER_MOLECULE[e] * molecules * 0.7, 1), typical: round(PER_MOLECULE[e] * molecules + 20, 1), high: round(PER_MOLECULE[e] * molecules * 1.5 + 30, 1) }, evidence: 'calibrated', hardware: { gpu: { needed: true, device: GPU, vram_mib: VRAM[e], gpu_seconds: round(PER_MOLECULE[e] * molecules + 20, 1) } } }));
  return {
    kind: 'screen',
    title: title ?? 'Screen',
    summary: `${molecules.toLocaleString('en-US')} molecules with ${used.map((e) => NAMES[e]).join(' and ')}`,
    seconds: { low: round(typical * (1 - spread), 1), typical: round(typical, 1), high: round(typical * (1 + 1.5 * spread), 1) },
    evidence: 'calibrated',
    stages,
    hardware: { gpu: { needed: gpuSeconds > 0, device: GPU, vram_mib: vram, gpu_seconds: round(gpuSeconds, 1) }, cpu: { threads: 8, core_seconds: round(coreSeconds, 1) }, memory_mib: 6200 + Math.round(molecules * 0.9), disk_mib: 300 + Math.round(molecules * 1.6) },
    cost: { gpu_hours: round(gpuSeconds / 3600, 4), cpu_core_hours: round(coreSeconds / 3600, 4), energy_kwh: round((coreSeconds * 9 + gpuSeconds * 300) / 3_600_000, 5), money: null },
    notes: ['From the engines\' own estimates for this molecule set and the memory each engine holds on the GPU.'],
    warnings: gpuSeconds > 7200 ? [`The card would be held for about ${Math.round(gpuSeconds / 3600)} h.`] : [],
    parts,
  };
}

/** What an operator sees: the same estimate priced at the gateway's rates. A tester's own view never carries money. */
export function priced(estimate) {
  if (!estimate) return estimate;
  const c = estimate.cost;
  const amount = c.energy_kwh * RATES.kwh + c.gpu_hours * RATES.gpuHour;
  return { ...estimate, cost: { ...c, money: { amount: round(amount, 2), currency: RATES.currency, basis: `${RATES.kwh} per kWh + ${RATES.gpuHour} per GPU hour` } } };
}

// ---- the submissions --------------------------------------------------------------------------------------------------------------------------------
const OWNERS = { marina: { id: 7, username: 'marina' }, alice: { id: 3, username: 'alice' }, bruno: { id: 5, username: 'bruno' } };
const lookup = (tid) => ({ id: tid, name: tid === 'tgt-tr' ? 'tr.pdb' : 'Ubiquitin', sha256: tid, chains: tid === 'tgt-tr' ? [{ id: 'A', residues: 488, kind: 'protein' }, { id: 'B', residues: 488, kind: 'protein' }] : [{ id: 'A', residues: 76, kind: 'protein' }] });
const fromCabs = (body, id = 'tgt-ubq') => estimateRequest({ ...body, target_id: body.target_id ?? id }, {}, lookup);

let SUBMISSIONS = [];

function submission(base) {
  return { id: newId(), kind: 'screen', title: '', summary: '', state: 'pending', created_at: stamp(), decided_at: null, decided_by: null, note: null, started_at: null, stopped: false, owner: OWNERS.marina, estimate: null, result: null, error: null, limits: null, queue: null, _plan: null, ...base };
}

export function seedSubmissions() {
  const dock = fromCabs({ kind: 'dock', preset: 'standard', peptide: { sequence: 'HKLVQ' } });
  const flexQuick = fromCabs({ kind: 'flex', preset: 'quick' });
  const flexTr = fromCabs({ kind: 'flex', preset: 'thorough' }, 'tgt-tr');
  const pep = fromCabs({ kind: 'peptide', preset: 'standard', peptide: { sequence: 'HKLVQLTHKL' } }, 'tgt-ubq');
  const flexLong = fromCabs({ kind: 'flex', preset: 'thorough', models: 2000, sampling: { annealing: 80, cycles: 200 } }, 'tgt-tr');
  const screenA = screenEstimate({ molecules: 1204, engines: ['autodock-gpu', 'gnina'], title: 'Screen' });
  const screenB = screenEstimate({ molecules: 12000, engines: ['autodock-gpu', 'gnina'], title: 'Screen' });
  const screenHuge = screenEstimate({ molecules: 100000, engines: ['autodock-gpu', 'gnina', 'vina-gpu'], title: 'Screen' });
  const screenBoltz = screenEstimate({ molecules: 40, engines: ['boltz2'], title: 'Screen' });
  SUBMISSIONS = [
    submission({ id: 'a3c1d8e4-1f20-4b6a-9d3e-6c0e5a7b1001', kind: 'cabs.dock', title: 'Peptide docking: Ubiquitin + HKLVQ', summary: dock.estimate.summary, created_at: stamp(-14 * 60_000), estimate: dock.estimate, _plan: dock.plan }),
    submission({ id: 'a3c1d8e4-1f20-4b6a-9d3e-6c0e5a7b1002', kind: 'screen', title: 'Screen: 1,204 molecules on tr.pdb', summary: screenA.summary, created_at: stamp(-3 * 60_000), estimate: screenA }),
    submission({ id: 'a3c1d8e4-1f20-4b6a-9d3e-6c0e5a7b1003', kind: 'cabs.flex', title: 'Protein flexibility: Ubiquitin (thorough)', summary: flexQuick.estimate.summary, state: 'started', created_at: stamp(-80 * 60_000), decided_at: stamp(-72 * 60_000), started_at: stamp(-71 * 60_000), decided_by: 'operator', note: 'Fine to run now; the card is free.', estimate: flexQuick.estimate, result: { study_id: 'e92a7d4410bc' }, limits: { deadline_seconds: null } }),
    submission({ id: 'a3c1d8e4-1f20-4b6a-9d3e-6c0e5a7b1004', kind: 'screen', title: 'Screen: 100,000 molecules on tr.pdb', summary: screenHuge.summary, state: 'rejected', created_at: stamp(-26 * 3_600_000), decided_at: stamp(-25 * 3_600_000), decided_by: 'operator', note: 'That set would hold the card for about two days. Please send the first 5,000 and I will look at the rest after.', estimate: screenHuge }),
    submission({ id: 'a3c1d8e4-1f20-4b6a-9d3e-6c0e5a7b1005', kind: 'cabs.flex', title: 'Protein flexibility: tr.pdb', summary: flexTr.estimate.summary, state: 'failed', created_at: stamp(-50 * 3_600_000), decided_at: stamp(-49 * 3_600_000), decided_by: 'operator', note: null, estimate: flexTr.estimate, error: { code: 'E_CABS_FAILED', title: 'CABS-flex stopped without an answer.', cause: 'Fortran runtime error: Cannot allocate memory. The simulation of 976 residues needs about 1.4 GB and the process was stopped by the system.' } }),
    submission({ id: 'a3c1d8e4-1f20-4b6a-9d3e-6c0e5a7b1006', kind: 'cabs.peptide', title: 'Peptide model: HKLVQLTHKL', summary: pep.estimate.summary, state: 'cancelled', created_at: stamp(-96 * 3_600_000), decided_at: stamp(-96 * 3_600_000 + 120_000), decided_by: 'marina', estimate: pep.estimate }),
    // Other people's, which only an operator sees.
    submission({ id: 'b7e2f9a1-3c44-4d10-8e5b-2a9d4c6e2001', kind: 'screen', title: 'Screen: 12,000 molecules on 3SHI', summary: screenB.summary, owner: OWNERS.alice, created_at: stamp(-130 * 60_000), estimate: screenB }),
    submission({ id: 'b7e2f9a1-3c44-4d10-8e5b-2a9d4c6e2002', kind: 'cabs.flex', title: 'Protein flexibility: tr.pdb (thorough, 2,000 models)', summary: flexLong.estimate.summary, owner: OWNERS.bruno, created_at: stamp(-41 * 60_000), estimate: flexLong.estimate }),
    submission({ id: 'b7e2f9a1-3c44-4d10-8e5b-2a9d4c6e2003', kind: 'screen', title: 'Screen: 40 molecules with Boltz-2', summary: screenBoltz.summary, owner: OWNERS.bruno, state: 'started', created_at: stamp(-9 * 3_600_000), decided_at: stamp(-9 * 3_600_000 + 600_000), started_at: stamp(-9 * 3_600_000 + 660_000), decided_by: 'operator', note: 'Boltz-2 holds 12 GB: nothing else on the card meanwhile.', estimate: screenBoltz, result: { run_id: 'run-running' }, limits: { deadline_seconds: 5400 } }),
    submission({ id: 'b7e2f9a1-3c44-4d10-8e5b-2a9d4c6e2005', kind: 'screen', title: 'Screen: 2,000 molecules on 3SHI', summary: screenA.summary, owner: OWNERS.alice, state: 'started', stopped: true, created_at: stamp(-5 * 3_600_000), decided_at: stamp(-5 * 3_600_000 + 400_000), started_at: stamp(-5 * 3_600_000 + 460_000), decided_by: 'operator', note: 'Stopped at its time limit of 60 minutes.', estimate: screenA, result: { run_id: 'run-finished' }, limits: { deadline_seconds: 3600 } }),
    submission({ id: 'b7e2f9a1-3c44-4d10-8e5b-2a9d4c6e2004', kind: 'cabs.peptide', title: 'Peptide model: HKLVQLTHKL', summary: pep.estimate.summary, owner: OWNERS.alice, state: 'rejected', created_at: stamp(-3 * 86_400_000), decided_at: stamp(-3 * 86_400_000 + 3_600_000), decided_by: 'operator', note: 'Duplicate of the one you ran yesterday.', estimate: pep.estimate }),
  ];
}
seedSubmissions();

/** A submission as the gateway sends it: the stored fields, the queue position of a waiting one, and a job that was approved a moment ago started. */
function document(sub, { operator = false } = {}) {
  if (sub.state === 'approved' && Date.now() - Date.parse(sub.decided_at) > 4000) {
    sub.state = 'started';
    sub.started_at = new Date(Date.parse(sub.decided_at) + 4000).toISOString();
  }
  const open = SUBMISSIONS.filter((s) => s.state === 'pending' || s.state === 'approved' || s.state === 'starting').sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const running = SUBMISSIONS.filter((s) => s.state === 'started');
  const runningSeconds = running.reduce((a, s) => a + (s.estimate?.seconds.typical ?? 0) * 0.4, 0);
  let queue = null;
  if (sub.state === 'pending') {
    const index = open.findIndex((s) => s.id === sub.id);
    const ahead = open.slice(0, index).reduce((a, s) => a + (s.estimate?.seconds.typical ?? 0), 0);
    queue = { position: index + 1, ahead_seconds: round(ahead + runningSeconds, 0) };
  }
  const { _plan, ...rest } = sub;
  void _plan;
  return { ...rest, estimate: operator ? priced(sub.estimate) : sub.estimate, queue };
}

const counts = (list) => {
  const out = { pending: 0, approved: 0, starting: 0, started: 0, rejected: 0, cancelled: 0, failed: 0 };
  for (const s of list) out[s.state] += 1;
  return out;
};
const filtered = (list, state) => {
  if (!state || state === 'all') return list;
  if (state === 'open') return list.filter((s) => s.state === 'pending' || s.state === 'approved' || s.state === 'starting');
  return list.filter((s) => s.state === state);
};
const newest = (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at);

/** Holds a request that starts a computation: the 202 of a tester, or null for an operator, whose requests are not held. */
export function hold(sc, { kind, title, summary, estimate, plan }) {
  if (!sc.hosted || sc.hosted.operator) return null;
  const sub = submission({ kind, title, summary, estimate, _plan: plan ?? null, owner: OWNERS[sc.hosted.username] ?? OWNERS.marina });
  SUBMISSIONS.unshift(sub);
  return { code: 'AWAITING_APPROVAL', submission: document(sub) };
}

// ---- the routes ---------------------------------------------------------------------------------------------------------------------------------------
function overview() {
  const t = Date.now() / 1000;
  const used = Math.round(9210 + 420 * Math.sin(t / 7));
  const open = SUBMISSIONS.filter((s) => s.state === 'pending');
  return {
    hardware: {
      gpu: { name: GPU, memory_total_mib: 24564, memory_used_mib: used, utilization_percent: Math.round(34 + 22 * Math.sin(t / 5)) },
      cpu: { threads: 64, load_1m: round(3.2 + 1.1 * Math.sin(t / 9), 2), load_percent: round(5 + 1.7 * Math.sin(t / 9), 1) },
      memory: { total_mib: 128_000, available_mib: Math.round(71_400 + 1500 * Math.sin(t / 11)) },
      disk: { free_gib: 812.4 },
    },
    queue: { pending: open.length, approved: SUBMISSIONS.filter((s) => s.state === 'approved').length, started: SUBMISSIONS.filter((s) => s.state === 'started').length, pending_seconds: round(open.reduce((a, s) => a + (s.estimate?.seconds.typical ?? 0), 0), 0) },
    accounts: { active: 3, limit: 8 },
  };
}

export async function hostedRoutes({ sc, is, q, res, readBody, send, fail }) {
  if (!sc.hosted) return false;
  const me = OWNERS[sc.hosted.username] ?? OWNERS.marina;
  const operatorOnly = () => {
    if (sc.hosted.operator) return false;
    fail(res, 403, 'STATION_403', { title: 'Only the operator can do this.', cause: 'This account is a tester.' });
    return true;
  };

  if (is('GET', '/api/hosted/session')) {
    send(res, 200, { account: me.id, username: me.username, operator: sc.hosted.operator, approval: true });
    return true;
  }
  if (is('GET', '/api/submissions')) {
    const own = SUBMISSIONS.filter((s) => s.owner.id === me.id).sort(newest);
    send(res, 200, { submissions: filtered(own, q.get('state')).map((s) => document(s)), counts: counts(own) });
    return true;
  }
  {
    const m = is('GET', '/api/submissions/{id}');
    if (m) {
      const sub = SUBMISSIONS.find((s) => s.id === m.id && s.owner.id === me.id);
      if (!sub) fail(res, 404, 'E_NOT_FOUND', { title: 'There is no such submission.' });
      else send(res, 200, document(sub));
      return true;
    }
  }
  {
    const m = is('POST', '/api/submissions/{id}/cancel');
    if (m) {
      const sub = SUBMISSIONS.find((s) => s.id === m.id && s.owner.id === me.id);
      if (!sub) fail(res, 404, 'E_NOT_FOUND', { title: 'There is no such submission.' });
      else if (sub.state !== 'pending') fail(res, 409, 'E_CONFLICT', { title: 'Only a submission that is waiting can be cancelled.', cause: 'The operator has already answered it.', effect: 'Nothing was changed.' });
      else {
        Object.assign(sub, { state: 'cancelled', decided_at: stamp(), decided_by: me.username });
        send(res, 200, document(sub));
      }
      return true;
    }
  }
  if (is('GET', '/api/operator/overview')) {
    if (!operatorOnly()) send(res, 200, overview());
    return true;
  }
  if (is('GET', '/api/operator/submissions')) {
    if (operatorOnly()) return true;
    const limit = Number(q.get('limit') ?? 200);
    const rows = [...SUBMISSIONS].sort(newest);
    send(res, 200, { submissions: filtered(rows, q.get('state')).slice(0, limit).map((s) => document(s, { operator: true })), counts: counts(rows) });
    return true;
  }
  {
    const m = is('POST', '/api/operator/submissions/{id}/approve');
    if (m) {
      if (operatorOnly()) return true;
      const sub = SUBMISSIONS.find((s) => s.id === m.id);
      const body = await readBody();
      if (!sub) fail(res, 404, 'E_NOT_FOUND', { title: 'There is no such submission.' });
      else if (sub.state !== 'pending') fail(res, 409, 'E_CONFLICT', { title: 'This submission is not waiting.', cause: `Its state is ${sub.state}.`, effect: 'Nothing was changed.' });
      else if (body.deadline_seconds !== undefined && body.deadline_seconds !== null && !(Number(body.deadline_seconds) >= 60)) {
        fail(res, 422, 'E_VALIDATION', { title: 'A time limit is at least one minute.', fields: [{ type: 'value_error', loc: ['body', 'deadline_seconds'], msg: 'too short', input: body.deadline_seconds }] });
      } else send(res, 200, decide('approve', sub, body, sc));
      return true;
    }
  }
  {
    const m = is('POST', '/api/operator/submissions/{id}/reject');
    if (m) {
      if (operatorOnly()) return true;
      const sub = SUBMISSIONS.find((s) => s.id === m.id);
      if (!sub) fail(res, 404, 'E_NOT_FOUND', { title: 'There is no such submission.' });
      else if (sub.state !== 'pending') fail(res, 409, 'E_CONFLICT', { title: 'This submission is not waiting.', cause: `Its state is ${sub.state}.`, effect: 'Nothing was changed.' });
      else send(res, 200, decide('reject', sub, await readBody(), sc));
      return true;
    }
  }
  {
    const m = is('POST', '/api/operator/submissions/{id}/stop');
    if (m) {
      if (operatorOnly()) return true;
      const sub = SUBMISSIONS.find((s) => s.id === m.id);
      if (!sub) fail(res, 404, 'E_NOT_FOUND', { title: 'There is no such submission.' });
      else if (sub.state !== 'started') fail(res, 409, 'E_CONFLICT', { title: 'This job is not running.', cause: `Its state is ${sub.state}.`, effect: 'Nothing was changed.' });
      else send(res, 200, decide('stop', sub, await readBody(), sc));
      return true;
    }
  }
  return false;
}

/** The operator's decisions, applied once the route has read the body. */
function decide(action, sub, body, sc) {
  const by = sc.hosted?.username ?? 'operator';
  if (action === 'approve') {
    Object.assign(sub, { state: 'approved', decided_at: stamp(), decided_by: by, note: body.note?.trim() || null, limits: { deadline_seconds: typeof body.deadline_seconds === 'number' ? body.deadline_seconds : null } });
    if (sub.kind.startsWith('cabs.') && sub._plan) {
      const study = startStudy(sub._plan, sub.estimate, null);
      sub.result = { study_id: study.id };
    } else sub.result = { run_id: 'run-running' };
  } else if (action === 'reject') {
    Object.assign(sub, { state: 'rejected', decided_at: stamp(), decided_by: by, note: body.note?.trim() || null });
  } else if (action === 'stop') {
    // A job the gateway stopped stays `started` and says `stopped`: it was a decision, and it did not fail.
    Object.assign(sub, { stopped: true, note: 'Stopped by the operator.', decided_by: by });
    if (sub.result?.study_id) cancelStudy(sub.result.study_id);
  }
  return document(sub, { operator: true });
}
