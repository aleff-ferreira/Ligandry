// CABS-flex for the fake API (API_CONTRACT 10A): the capabilities, the estimate, the studies and what they found.
//
// The numbers are not invented. `cabs/flex-result.json`, `cabs/dock-result.json` and `cabs/peptide-result.json` are what `ligandry/cabs_worker.py` wrote for
// three real runs of CABS-flex standalone 3.0.26 (ubiquitin 1UBQ for 97 s; the same protein with the peptide HKLVQ; the peptide HKLVQLTHKL on its own), and the
// `cabs/*.json.gz` files hold their models, trimmed to the backbone and the beta carbon so the repository stays small. The estimate is the server's own formula
// (`ligandry/cabs.py MODEL`, fitted on a Threadripper 3970X) written again here, so the card the page shows is the card the real server would give.
//
// A study started here runs for about forty seconds of wall-clock time through the six stages, then becomes the result of its kind. Its job answers the
// same polls and streams the same events as a real one, so the running page can be driven and looked at.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { registerTarget, receptorDoc } from './screens.mjs';

const dir = resolve(fileURLToPath(import.meta.url), '..', 'cabs');
const json = (name) => JSON.parse(readFileSync(resolve(dir, name), 'utf8'));
const gz = (name) => JSON.parse(gunzipSync(readFileSync(resolve(dir, name))).toString('utf8'));

const FLEX = { result: json('flex-result.json'), files: gz('flex-models.json.gz') };
const PEPTIDE = { result: json('peptide-result.json'), files: gz('peptide-models.json.gz') };
const DOCK = { result: json('dock-result.json'), files: gz('dock-models.json.gz') };

const STAGES = ['setup', 'build', 'sampling', 'cluster', 'reconstruct', 'analyse'];
const STAGE_LABELS = { setup: 'Reading the structure', build: 'Preparing the simulation engine', sampling: 'Sampling conformations', cluster: 'Selecting representative models', reconstruct: 'Rebuilding all atoms', analyse: 'Analysing the ensemble' };
const TITLES = { flex: 'Protein flexibility', peptide: 'Peptide model', dock: 'Peptide docking' };
const SAMPLING = {
  flex: { quick: [10, 25, 50, 1], standard: [20, 50, 50, 1], thorough: [40, 100, 50, 1] },
  peptide: { quick: [10, 25, 50, 1], standard: [20, 50, 50, 1], thorough: [40, 100, 50, 1] },
  dock: { quick: [10, 25, 50, 5], standard: [20, 50, 50, 10], thorough: [40, 100, 50, 10] },
};
const AMINO = new Set('ACDEFGHIKLMNPQRSTVWY');
const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const round = (v, d = 1) => Math.round(v * 10 ** d) / 10 ** d;

/** How long a study started here takes on the clock: the page is meant to be watched, not waited for. */
export const SIMULATED_MS = 40_000;

// ---- the capabilities -------------------------------------------------------------------------------------------------------------------
export function capabilities(sc) {
  const citation = { authors: 'Nithin C, Wróblewski K, Szukało P, Fasemire A, Kuriata A, Kurcinski M, Koliński A, Kmiecik S', title: 'CABS-flex standalone 3: an open command-line platform for protein flexibility simulation, peptide structure modeling, and protein-peptide docking', journal: 'Bioinformatics 2026;42(12):btag876', doi: '10.1093/bioinformatics/btag876' };
  const alsoCite = [
    { authors: 'Heo L, Feig M', title: 'One bead per residue can describe all-atom protein structures', journal: 'Structure 2024;32(1):97-111.e6', doi: '10.1016/j.str.2023.10.013', for: 'the all-atom rebuild of every model (cg2all; its weights are CC BY 4.0, Zenodo 8393343)' },
    { authors: 'Eastman P, Galvelis R, Pelaez RP, Abreu CRA, Farr SE, Gallicchio E, Gorenko A, Henry MM, Hu F, Huang J, Kramer A, Michel J, Mitchell JA, Pande VS, Rodrigues JPGLM, Rodriguez-Guerra J, Simmonett AC, Singh S, Swails J, Turner P, Wang Y, Zhang I, Chodera JD, De Fabritiis G, Markland TE', title: 'OpenMM 8: Molecular Dynamics Simulation with Machine Learning Potentials', journal: 'J Phys Chem B 2024;128(1):109-116', doi: '10.1021/acs.jpcb.3c06662', for: 'the relaxation of the rebuilt models' },
  ];
  const base = { installed: true, ready: true, reason: null, fixes: [], engine: sc.hosted ? 'supervisor' : 'toolchain', hosted: Boolean(sc.hosted), kinds: ['flex', 'peptide', 'dock'], presets: ['quick', 'standard', 'thorough'], modes: ['flexible', 'rigid', 'plddt', 'unleashed'], citation, also_cite: alsoCite, versions: FLEX.result.versions, modeller: false, cyclic: false };
  if (sc.name === 'cabs_missing') {
    return { ...base, installed: false, ready: false, engine: 'none', versions: null, reason: { code: 'E_CABS_TOOL_MISSING', title: 'CABS-flex is not installed.', cause: 'The cabs-flex component was not found in this installation.' }, fixes: [{ id: 'install', label: 'Install CABS-flex', kind: 'install', component: 'cabs-flex' }] };
  }
  if (sc.name === 'cabs_broken') {
    return { ...base, ready: false, reason: { code: 'E_CABS_PROBE', title: 'CABS-flex is installed but does not load.', cause: 'ImportError: libgfortran.so.5: cannot open shared object file: No such file or directory' }, fixes: [{ id: 'install', label: 'Install CABS-flex again', kind: 'install', component: 'cabs-flex' }] };
  }
  return base;
}

// ---- the estimate (ligandry/cabs.py MODEL, ligandry/estimate.py) ----------------------------------------------------------------------------
function plan(body, sc, receptorLookup) {
  const kind = body.kind;
  const fields = [];
  const refuse = (path, message, title) => {
    fields.push({ type: 'value_error', loc: ['body', ...path.split('.')], msg: message, input: null });
    return { title, fields };
  };
  if (!['flex', 'peptide', 'dock'].includes(kind)) return { error: refuse('kind', 'unknown', 'A study is one of: flex, peptide, dock.') };
  const preset = body.preset ?? 'standard';
  const [a0, y0, s0, r0] = SAMPLING[kind][preset] ?? SAMPLING[kind].standard;
  const g = body.sampling ?? {};
  const sampling = { annealing: g.annealing ?? a0, cycles: g.cycles ?? y0, steps: g.steps ?? s0, replicas: g.replicas ?? r0 };
  let peptide = 0;
  let receptor = 0;
  let target = null;
  let chains = [];
  if (kind !== 'flex') {
    const sequence = String(body.peptide?.sequence ?? '').trim().toUpperCase();
    if (!body.peptide) return { error: refuse('peptide', 'missing', 'A peptide is needed: its sequence, and optionally its secondary structure.') };
    if (sequence.length < 2) return { error: refuse('peptide.sequence', 'too short', 'A peptide needs at least two residues.') };
    const wrong = [...new Set([...sequence].filter((c) => !AMINO.has(c)))].sort();
    if (wrong.length) return { error: refuse('peptide.sequence', 'not a standard residue', `CABS-flex reads the 20 standard amino acids; ${wrong.join(', ')} ${wrong.length === 1 ? 'is' : 'are'} not one.`) };
    if (body.peptide.cyclic || (body.peptide.disulfides ?? []).length) return { error: { title: 'Cyclic peptides and disulfide bonds need MODELLER, which this installation does not include.', code: 'E_CABS_NEEDS_MODELLER', fields: [{ type: 'value_error', loc: ['body', 'peptide'], msg: 'needs MODELLER', input: null }] } };
    peptide = sequence.length;
  }
  if (kind !== 'peptide') {
    if (!body.target_id) return { error: refuse('target_id', 'missing', 'Choose the protein to study.') };
    const doc = receptorLookup(body.target_id);
    if (!doc) return { error: { status: 404, code: 'E_NOT_FOUND', title: 'There is no such target.' } };
    const proteins = (doc.chains ?? []).filter((c) => c.kind === 'protein' || c.kind === undefined);
    const wanted = body.chains?.length ? body.chains : proteins.map((c) => c.id);
    const unknown = wanted.filter((c) => !proteins.some((p) => p.id === c));
    if (unknown.length) return { error: refuse('chains', 'unknown chain', `Chain ${unknown.join(', ')} is not a protein chain of this target. Chains: ${proteins.map((c) => c.id).join(', ')}.`) };
    receptor = proteins.filter((c) => wanted.includes(c.id)).reduce((n, c) => n + c.residues, 0);
    target = { id: doc.id, name: doc.name, sha256: doc.sha256 };
    chains = wanted;
  }
  const residues = receptor + peptide;
  const models = body.models ?? 10;
  const sizes = { receptor_residues: receptor, peptide_residues: peptide, residues, chains: chains.length + (peptide ? 1 : 0), snapshots: sampling.annealing * sampling.cycles, mc_cycles: sampling.annealing * sampling.cycles * sampling.steps * sampling.replicas };
  return { kind, preset, sampling, models, sizes, target, chains, peptide: peptide ? { sequence: String(body.peptide.sequence).trim().toUpperCase(), cyclic: false, disulfides: [] } : null, seed: body.seed ?? 4217, mode: kind === 'peptide' ? null : (body.mode ?? (kind === 'dock' ? 'rigid' : 'flexible')), minimize: body.minimize !== false, name: body.name ?? null };
}

const stage = (id, seconds, resource = 'cpu', threads = 1) => ({ id, label: STAGE_LABELS[id], seconds: round(seconds, 1), resource, threads });

export function estimateOf(p) {
  const n = Math.max(1, p.sizes.residues);
  const frames = Math.min(p.sampling.annealing * p.sampling.cycles * p.sampling.replicas, 1000);
  const seconds = {
    setup: 2,
    build: 3,
    sampling: 5.0e-6 * n ** 1.46 * p.sizes.mc_cycles,
    cluster: 3 + 9.4e-8 * frames * frames * n ** 1.27,
    reconstruct: Math.min(p.models, Math.max(1, frames)) * (3.8 + 0.021 * n),
    analyse: 1 + 0.002 * n,
  };
  const threads = 4;
  const stages = STAGES.map((id) => stage(id, seconds[id], 'cpu', ['setup', 'build', 'sampling', 'cluster'].includes(id) ? 1 : threads));
  const typical = stages.reduce((a, s) => a + s.seconds, 0);
  const spread = n > 40 ? 0.3 : 0.5;
  const coreSeconds = stages.reduce((a, s) => a + s.seconds * s.threads, 0);
  const parts = [`${n.toLocaleString('en-US')} residues`, ...(p.sampling.replicas > 1 ? [`${p.sampling.replicas} replicas`] : []), `${p.sizes.snapshots.toLocaleString('en-US')} snapshots`];
  const kept = Math.min(p.sampling.annealing * p.sampling.cycles * p.sampling.replicas, 1000);
  const warnings = [];
  if (p.models > kept) warnings.push(`${p.models.toLocaleString('en-US')} models were asked for but the simulation keeps ${kept.toLocaleString('en-US')} snapshots: expect ${kept.toLocaleString('en-US')} models, one for each.`);
  if (seconds.sampling > 3600) warnings.push(`The simulation alone is expected to take about ${Math.round(seconds.sampling / 60)} min.`);
  const memory = Math.round(480 + 0.9 * n * Math.sqrt(Math.max(1, p.sampling.replicas)));
  const disk = Math.round(6 + (137 * frames * n) / 2 ** 20 + (p.models * n * 9 * 82) / 2 ** 20 * 2);
  return {
    kind: `cabs.${p.kind}`,
    title: TITLES[p.kind],
    summary: parts.join(', '),
    seconds: { low: round(typical * (1 - spread), 1), typical: round(typical, 1), high: round(typical * (1 + 1.5 * spread), 1) },
    evidence: 'calibrated',
    stages,
    hardware: { gpu: { needed: false, device: null, vram_mib: null, gpu_seconds: 0 }, cpu: { threads, core_seconds: round(coreSeconds, 1) }, memory_mib: memory, disk_mib: disk },
    cost: { gpu_hours: 0, cpu_core_hours: round(coreSeconds / 3600, 4), energy_kwh: round((coreSeconds * 9) / 3_600_000, 5), money: null },
    notes: ['Fitted to runs on AMD Ryzen Threadripper 3970X. The simulation uses one core and the rebuild up to 4; there is no GPU.'],
    warnings,
  };
}

/** The estimate of a request, or the refusal the server would give; `lookup` finds a target's document. */
export function estimateRequest(body, sc, lookup) {
  const p = plan(body, sc, lookup);
  return p.error ? { error: p.error } : { plan: p, estimate: estimateOf(p) };
}

// ---- studies ------------------------------------------------------------------------------------------------------------------------------
const studies = new Map();
const results = { flex: FLEX, peptide: PEPTIDE, dock: DOCK };

function seed(doc) {
  studies.set(doc.id, doc);
  return doc;
}

function done({ id, kind, name, target, chains, peptide, preset, sizes, daysAgo, estimate_seconds, total_seconds, headline }) {
  const created = Date.now() - daysAgo * 86_400_000;
  return seed({
    id, kind, name, status: 'done', stage: null, created_at: new Date(created).toISOString(), started_at: new Date(created + 1500).toISOString(), finished_at: new Date(created + 1500 + total_seconds * 1000).toISOString(),
    job_id: null, target, chains, peptide, preset, sizes, estimate_seconds, total_seconds, error: null, headline,
    plan: { kind, preset, models: 10, minimize: true }, estimate: null, notes: [], notices: [], versions: FLEX.result.versions, timings: results[kind].result.timings_s, input: { structure: 'input/structure.pdb' },
  });
}

const UBQ = { id: 'tgt-ubq', name: 'Ubiquitin', sha256: '9f3c5a7d1e0b2468ace13579bdf02468ace13579bdf02468ace13579bdf02468' };
const headlineOf = (result, kind) => {
  const models = result.models;
  if (kind === 'dock') return { models: models.length, hotspots: result.docking.hotspots.slice(0, 3).map((h) => h.label), interface_residues: models[0].interface_residues ?? null };
  return { models: models.length, rmsf_median_A: result.rmsf.median, rmsf_max_A: result.rmsf.max, ca_rmsd_max_A: Math.max(0, ...models.map((m) => m.ca_rmsd_to_input_A ?? m.ca_rmsd_to_first_A ?? 0)) };
};

export function seedStudies() {
  studies.clear();
  const flexPlan = estimateRequest({ kind: 'flex', target_id: 'tgt-ubq', preset: 'quick' }, {}, (id) => receptorDoc(null, id));
  const flex = done({ id: '3f9a1c0d7b42', kind: 'flex', name: 'Protein flexibility: Ubiquitin', target: UBQ, chains: ['A'], peptide: null, preset: 'quick', sizes: flexPlan.plan.sizes, daysAgo: 2, estimate_seconds: flexPlan.estimate.seconds.typical, total_seconds: FLEX.result.total_s, headline: headlineOf(FLEX.result, 'flex') });
  flex.estimate = flexPlan.estimate;
  const dockPlan = estimateRequest({ kind: 'dock', target_id: 'tgt-ubq', preset: 'quick', sampling: { replicas: 10 }, peptide: { sequence: 'HKLVQ' } }, {}, (id) => receptorDoc(null, id));
  const dock = done({ id: 'b84e22a9c1d5', kind: 'dock', name: 'Peptide docking: Ubiquitin + HKLVQ', target: UBQ, chains: ['A'], peptide: { sequence: 'HKLVQ', secondary_structure: null, cyclic: false, disulfides: [] }, preset: 'quick', sizes: dockPlan.plan.sizes, daysAgo: 1, estimate_seconds: dockPlan.estimate.seconds.typical, total_seconds: DOCK.result.total_s, headline: headlineOf(DOCK.result, 'dock') });
  dock.estimate = dockPlan.estimate;
  const pepPlan = estimateRequest({ kind: 'peptide', preset: 'standard', peptide: { sequence: 'HKLVQLTHKL' } }, {}, () => null);
  const pep = done({ id: 'c70d5e18a9f3', kind: 'peptide', name: 'Peptide model: HKLVQLTHKL', target: null, chains: [], peptide: { sequence: 'HKLVQLTHKL', secondary_structure: null, cyclic: false, disulfides: [] }, preset: 'standard', sizes: pepPlan.plan.sizes, daysAgo: 0.4, estimate_seconds: pepPlan.estimate.seconds.typical, total_seconds: PEPTIDE.result.total_s, headline: headlineOf(PEPTIDE.result, 'peptide') });
  pep.estimate = pepPlan.estimate;
  const trPlan = estimateRequest({ kind: 'flex', target_id: 'tgt-tr', preset: 'standard' }, {}, (id) => receptorDoc(null, id));
  seed({
    id: 'd51f0b36e2a8', kind: 'flex', name: 'Protein flexibility: tr.pdb', status: 'failed', stage: null, created_at: iso(-3 * 86_400_000), started_at: iso(-3 * 86_400_000 + 1500), finished_at: iso(-3 * 86_400_000 + 612_000), job_id: null,
    target: { id: 'tgt-tr', name: 'tr.pdb', sha256: 'd41d8cd98f00' }, chains: ['A', 'B'], peptide: null, preset: 'standard', sizes: trPlan.plan.sizes, estimate_seconds: trPlan.estimate.seconds.typical, total_seconds: null,
    error: { code: 'E_CABS_FAILED', title: 'CABS-flex stopped without an answer.', cause: '[ERROR] CABS: Fortran runtime error: Cannot allocate memory\nThe simulation of 976 residues needs about 1.4 GB and the process was stopped by the system.' }, headline: null,
    plan: {}, estimate: trPlan.estimate, notes: [], notices: [], versions: null, timings: null, input: { structure: 'input/structure.pdb' },
  });
  // A study that is running, and stays so: its progress follows the clock from the moment the server started, and holds at the end of the sampling.
  const runPlan = estimateRequest({ kind: 'flex', target_id: 'tgt-ubq', preset: 'thorough' }, {}, (id) => receptorDoc(null, id));
  seed({
    id: 'e92a7d4410bc', kind: 'flex', name: 'Protein flexibility: Ubiquitin (thorough)', status: 'running', stage: 'sampling', created_at: iso(-95_000), started_at: iso(-94_000), finished_at: null, job_id: 'job-cabs-e92a7d4410bc',
    target: UBQ, chains: ['A'], peptide: null, preset: 'thorough', sizes: runPlan.plan.sizes, estimate_seconds: runPlan.estimate.seconds.typical, total_seconds: null, error: null, headline: null,
    plan: { kind: 'flex', preset: 'thorough' }, estimate: runPlan.estimate, notes: [], notices: [], versions: null, timings: null, input: { structure: 'input/structure.pdb' }, _held: true,
  });
}
seedStudies();

const summaryKeys = ['id', 'kind', 'name', 'status', 'stage', 'created_at', 'started_at', 'finished_at', 'job_id', 'target', 'chains', 'peptide', 'preset', 'sizes', 'estimate_seconds', 'total_seconds', 'error', 'headline'];
const pick = (doc, keys) => Object.fromEntries(keys.filter((k) => k in doc).map((k) => [k, doc[k]]));

/** The point a study that was started here has reached on the clock: its stage, how far through all of them, and whether it has ended. */
function clockOf(study) {
  const started = Date.parse(study.started_at);
  const estimate = study.estimate;
  const weights = STAGES.map((id) => Math.max(0.5, estimate.stages.find((s) => s.id === id)?.seconds ?? 1));
  const total = weights.reduce((a, b) => a + b, 0);
  const elapsed = Date.now() - started;
  // A seeded study that is meant to stay running holds at 55% of the whole.
  const f = study._held ? Math.min(0.55, elapsed / (SIMULATED_MS * 3)) : Math.min(1, elapsed / SIMULATED_MS);
  let acc = 0;
  let current = STAGES[STAGES.length - 1];
  for (let i = 0; i < STAGES.length; i += 1) {
    acc += weights[i] / total;
    if (f <= acc + 1e-9) {
      current = STAGES[i];
      break;
    }
  }
  return { fraction: f, stage: current, finished: f >= 1, elapsed_s: round(elapsed / 1000, 1), eta_s: round(Math.max(0, 1 - f) * estimate.seconds.typical, 0) };
}

/** A study as the server holds it at this moment: a running one that has reached the end becomes a finished one, with the result of its kind. */
export function studyDoc(id) {
  const study = studies.get(id);
  if (!study) return null;
  if (study.status === 'running' || study.status === 'queued') {
    const clock = clockOf(study);
    if (clock.finished && !study._held) {
      const result = results[study.kind].result;
      Object.assign(study, { status: 'done', stage: null, finished_at: iso(), total_seconds: round(SIMULATED_MS / 1000, 1), headline: headlineOf(result, study.kind), timings: result.timings_s, versions: FLEX.result.versions });
    } else if (study._cancelled) {
      Object.assign(study, { status: 'cancelled', stage: null, finished_at: iso() });
    } else {
      study.status = 'running';
      study.stage = clock.stage;
    }
  }
  return study;
}

export function listStudies(q) {
  let rows = [...studies.values()].map((s) => studyDoc(s.id)).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  if (q.get('kind')) rows = rows.filter((s) => s.kind === q.get('kind'));
  if (q.get('status')) rows = rows.filter((s) => s.status === q.get('status'));
  if (q.get('target_id')) rows = rows.filter((s) => s.target?.id === q.get('target_id'));
  const limit = Number(q.get('limit') ?? 200);
  return { studies: rows.slice(0, limit).map((s) => pick(s, summaryKeys)), total: rows.length };
}

export const publicStudy = (doc) => ({ ...pick(doc, summaryKeys), plan: doc.plan, estimate: doc.estimate, notes: doc.notes, notices: doc.notices, versions: doc.versions, timings: doc.timings, input: doc.input });
export const summaryOf = (doc) => pick(doc, summaryKeys);

/** What a study is called when its request gave no name: the kind, the protein and the peptide. */
export function studyName(p, name) {
  const base = p.target?.name ? p.target.name : p.peptide?.sequence.slice(0, 24);
  return name || `${TITLES[p.kind]}: ${base}${p.kind === 'dock' ? ` + ${p.peptide.sequence.slice(0, 12)}` : ''}`;
}

/** Starts a study from a priced request. */
export function startStudy(p, estimate, name) {
  const id = Array.from({ length: 12 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
  const doc = {
    id, kind: p.kind, name: studyName(p, name), status: 'running', stage: 'setup', created_at: iso(), started_at: iso(), finished_at: null, job_id: `job-cabs-${id}`,
    target: p.target, chains: p.chains, peptide: p.peptide, preset: p.preset, sizes: p.sizes, estimate_seconds: estimate.seconds.typical, total_seconds: null, error: null, headline: null,
    plan: p, estimate, notes: [], notices: [], versions: null, timings: null, input: { structure: 'input/structure.pdb' },
  };
  studies.set(id, doc);
  return doc;
}

export function cancelStudy(id) {
  const study = studies.get(id);
  if (!study) return null;
  study._cancelled = true;
  study._held = false;
  return studyDoc(id);
}

export function deleteStudy(id) {
  const study = studies.get(id);
  if (!study) return null;
  studies.delete(id);
  return { deleted: true, freed_bytes: 1_820_000 };
}

// ---- the job of a study -------------------------------------------------------------------------------------------------------------------------
export function jobIdOf(id) {
  return `job-cabs-${id}`;
}
export const studyOfJob = (jobId) => (jobId.startsWith('job-cabs-') ? jobId.slice('job-cabs-'.length) : null);

export function jobDoc(jobId) {
  const id = studyOfJob(jobId);
  const study = id ? studyDoc(id) : null;
  if (!study) return null;
  const clock = study.status === 'running' ? clockOf(study) : null;
  const status = study.status === 'running' ? 'running' : study.status === 'done' ? 'finished' : study.status === 'cancelled' ? 'cancelled' : 'failed';
  return {
    job_id: jobId, id: jobId, kind: `cabs.${study.kind}`, title: study.name, status, events_url: `/api/jobs/${jobId}/events`, result_url: `/api/cabs/studies/${id}`,
    created_at: study.created_at, started_at: study.started_at, finished_at: study.finished_at,
    progress: { phase: clock ? clock.stage : null, done: clock ? Math.round(clock.fraction * 1000) : 1000, total: 1000, indeterminate: false, elapsed_s: clock ? clock.elapsed_s : (study.total_seconds ?? 0) },
    result_ref: study.status === 'done' ? { kind: 'cabs', id, url: `/api/cabs/studies/${id}` } : null, error: null, last_event_seq: 0, epoch: 1, cancellable: status === 'running', cancel_requested: Boolean(study._cancelled),
  };
}

const LOG = [
  '[INFO] Protein: Loading structure.pdb:A as input protein',
  '[INFO] PDB: DSSP assignment was performed with MDTraj.',
  '[INFO] CABS: Setting up CABS simulation.',
  '[INFO] CABS: CABS simulation running...',
  '[INFO] CABS: CABS simulation done',
  '[INFO] JOB: Trajectories loaded successfully',
  '[INFO] CG2ALL: Reconstructing model_0...',
  '[INFO] CG2ALL: Reconstructing model_1...',
  '[INFO] CG2ALL: Reconstructing model_2...',
  '[INFO] JOB: Simulation completed successfully',
];

/** The events of a study's job from the start to its end, one a second of simulated time (a study that is held running ends its stream after the first few). */
export function jobEvents(jobId) {
  const id = studyOfJob(jobId);
  const study = id ? studies.get(id) : null;
  if (!study) return [];
  const base = { scope: 'job', job_id: jobId, kind: `cabs.${study.kind}` };
  const events = [{ seq: 0, ts: iso(), ...base, type: 'job.started', started_at: study.started_at, cancellable: true }];
  const weights = STAGES.map((sid) => Math.max(0.5, study.estimate.stages.find((s) => s.id === sid)?.seconds ?? 1));
  const total = weights.reduce((a, b) => a + b, 0);
  const steps = study._held ? 4 : Math.round(SIMULATED_MS / 1000);
  const upto = study._held ? 0.55 : 1;
  for (let i = 1; i <= steps; i += 1) {
    const f = (i / steps) * upto;
    let acc = 0;
    let at = STAGES.length - 1;
    for (let k = 0; k < STAGES.length; k += 1) {
      acc += weights[k] / total;
      if (f <= acc + 1e-9) {
        at = k;
        break;
      }
    }
    events.push({ seq: events.length, ts: iso(), ...base, type: 'job.progress', phase: STAGES[at], done: Math.round(f * 1000), total: 1000, indeterminate: false, elapsed_s: Math.round((i * SIMULATED_MS) / steps / 1000), eta_s: Math.round((1 - f) * study.estimate.seconds.typical), label: STAGE_LABELS[STAGES[at]] });
    if (i % 4 === 0 && LOG[(i / 4 - 1) % LOG.length]) events.push({ seq: events.length, ts: iso(), ...base, type: 'job.log', lines: [LOG[(i / 4 - 1) % LOG.length]], offset: events.length });
  }
  if (!study._held) events.push({ seq: events.length, ts: iso(), ...base, type: 'job.finished', status: 'finished', result_ref: { kind: 'cabs', id }, error: null, duration_s: round(SIMULATED_MS / 1000, 1) });
  return events;
}

// ---- results and files ----------------------------------------------------------------------------------------------------------------------------
const pad = (n) => String(n).padStart(2, '0');
const REMARK = { flex: 'The B-factor column holds the per-residue RMSF in angstroms.', peptide: 'The B-factor column holds the per-residue RMSF in angstroms.', dock: 'Docked peptide models in the frame of the receptor.' };

const withoutRemarks = (text) => text.split('\n').filter((line) => !line.startsWith('REMARK')).join('\n');

function modelText(kind, n) {
  const set = results[kind].files;
  const head = `REMARK Ligandry CABS-flex ${kind} model\nREMARK ${REMARK[kind]}\nREMARK Model ${n} of 10\n`;
  if (kind === 'dock') return `${head}${withoutRemarks(set.receptor).trimEnd()}\nTER\n${withoutRemarks(set.peptides[n - 1]).trimEnd()}\nEND\n`;
  return `${head}${withoutRemarks(set.models[n - 1])}`;
}

function filesOf(kind) {
  const names = [];
  const texts = new Map();
  const models = Array.from({ length: 10 }, (_, i) => i + 1);
  texts.set('ensemble.pdb', models.map((n) => `MODEL ${String(n).padStart(8)}\n${modelText(kind, n).replace(/^END\n?$/m, '')}ENDMDL`).join('\n') + '\nEND\n');
  for (const n of models) texts.set(`models/model_${pad(n)}.pdb`, modelText(kind, n));
  if (kind === 'flex') texts.set('input_rmsf.pdb', `REMARK Ligandry CABS-flex flex model\nREMARK Input structure.\n${withoutRemarks(results.flex.files.input)}`);
  const residues = results[kind].result.residues.filter((r) => r.rmsf_A !== null);
  if (residues.length) texts.set('rmsf.tsv', ['label\tresidue\trmsf_A', ...residues.map((r) => `${r.label}\t${r.name}\t${r.rmsf_A}`)].join('\n') + '\n');
  const kinds = (name) => (name === 'ensemble.pdb' ? 'ensemble' : name.startsWith('models/') ? 'model' : name === 'input_rmsf.pdb' ? 'rmsf' : 'table');
  for (const name of texts.keys()) names.push({ name, kind: kinds(name), bytes: Buffer.byteLength(texts.get(name)) });
  return { list: names, texts };
}
const fileCache = new Map();
const filesFor = (kind) => {
  if (!fileCache.has(kind)) fileCache.set(kind, filesOf(kind));
  return fileCache.get(kind);
};

export function resultOf(id) {
  const study = studyDoc(id);
  if (!study || study.status !== 'done') return null;
  const base = results[study.kind].result;
  return { ...base, files: filesFor(study.kind).list };
}

export function fileOf(id, name) {
  const study = studyDoc(id);
  if (!study || study.status !== 'done') return null;
  return filesFor(study.kind).texts.get(name) ?? null;
}

const madeTargets = new Map();

/** The structure file of a target the CABS-flex fixtures stand behind: a model that was made a target, or the ubiquitin of the studies; null for any other target. */
export function structureOfTarget(id) {
  if (madeTargets.has(id)) return madeTargets.get(id);
  return id === 'tgt-ubq' ? ubiquitinText() : null;
}

/** A target made of model `n` of a flexibility study: the model's file is served as the target's structure. */
export function modelTarget(id, n, register = registerTarget) {
  const study = studyDoc(id);
  if (!study || study.kind !== 'flex' || study.status !== 'done') return { error: { status: 409, code: 'E_CABS_STATE', title: 'Only a finished flexibility study has models that can be used as targets.' } };
  const result = results.flex.result;
  if (n < 1 || n > result.models.length) return { error: { status: 404, code: 'E_NOT_FOUND', title: `The study has ${result.models.length} models; there is no model ${n}.` } };
  const doc = register({
    id: `tgt-cabs-${id.slice(0, 6)}-m${pad(n)}`, name: `${study.target?.name ?? 'Target'} · CABS-flex model ${n}`, filename: `cabs_${id.slice(0, 6)}_m${pad(n)}.pdb`, format: 'pdb', sha256: `${id}${pad(n)}`.padEnd(64, '0'), size_bytes: 52_000, atoms: 380, heavy_atoms: 380, hydrogens: 0, hydrogens_state: 'absent', models: 1, model_chosen: 1,
    chains: [{ id: 'A', residues: 76, atoms: 380, kind: 'protein' }], altlocs: [], waters: 0, hetero: [], nonstandard_residues: [], disulfides: 0, ph: 7.4, ph_used: 7.4, histidines: [], is_example: false, pockets: [], used_by: [],
    source: { kind: 'cabs', study_id: id, model: n, parent_id: study.target?.id ?? null },
  });
  madeTargets.set(doc.id, modelText('flex', n));
  return { doc };
}

/** The ubiquitin of the studies, without the fluctuation in its B-factor column. */
function ubiquitinText() {
  return results.flex.files.input
    .split('\n')
    .map((line) => (line.startsWith('ATOM') ? `${line.slice(0, 60)}  0.00${line.slice(66)}` : line))
    .join('\n');
}
