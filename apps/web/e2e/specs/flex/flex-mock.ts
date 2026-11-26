// A stateful stand-in for the parts of the server that NEW.FLEX talks to (API_CONTRACT 7.1 to 7.7), for the mock-tier specs of
// stream W7. The fake API (fake-api/) answers every P0 endpoint but keeps no state and still sends the ledger and the Plan's
// flexibility block in an older shape, so a draft edit never reaches the Plan. This file serves those endpoints from a small
// in-memory model, in the shapes of the contract, and passes every other request through to the fake API untouched. The
// molecules and their audits are the fake API's own golden ones (benznidazole 5, muscone 14 with TORSDOF 0, the 15-mer 62,
// a rigid-converter PDBQT), read from it, so the numbers the specs assert are the ones the fake API serves.
// The model decides nothing a person would call science: it applies the person's rules by arithmetic the golden documents
// define, which is what a server does; the page under test computes none of it (U1).
import type { Page, Request, Route } from '@playwright/test';

type Json = Record<string, unknown>;
const J = (v: unknown) => v as Json;

export const FAKE_ORIGIN = `http://127.0.0.1:${process.env.FAKE_API_PORT ?? 8001}`;
/** The limit and the caution value of the probed AutoDock-GPU build, as the fake API's engine description states them. */
export interface EngineFacts {
  max_torsions: number;
  caution: number;
  per_bond: number;
}

export interface MockOptions {
  /** Capability flags overriding the fake API's (`fixed_shape_mode: true` opens the rigid path for the rigid-body journey). */
  features?: Record<string, boolean>;
  /** `rehearsal` has every kind of trouble; `calm` has molecules that need nobody; `supplied` has one rigid-converter PDBQT. */
  set?: 'rehearsal' | 'calm' | 'supplied';
  /** Another limit on free bonds than the probed one, to show the page reads it from the description. */
  limitOverride?: number;
  /** The audit covers a sample only (4.6). */
  sampled?: boolean;
  /** Ask for a molecule that is not audited yet: the audit endpoint answers 202 once, then the audit. */
  audit202?: boolean;
  /** Make the n-th next ledger request answer 500 (an error handler must never change a count). */
  failLedger?: number;
  /** Make the n-th next POST /api/plan answer 500. */
  failPlan?: number;
  /** Number of molecules with ionisable groups drawn neutral (O6). */
  drawnNeutral?: number;
}

interface Molecule {
  name: string;
  audit: Json;
  source: string;
  /** A person-visible fate of the molecule in this set. */
  kind: 'ok' | 'over' | 'supplied' | 'macro' | 'rigid_chem' | 'failed' | 'warn';
}

export interface FlexMock {
  facts: EngineFacts;
  /** The draft as the server holds it. */
  draft: () => Json;
  /** The Plan the server would compute for the draft as it stands. */
  plan: () => Promise<Json>;
  calls: { method: string; path: string; body: unknown }[];
  /** The molecules of the set, by name. */
  names: () => string[];
  setFeature: (flag: string, on: boolean) => void;
  options: MockOptions;
}

const merge = (doc: unknown, patch: unknown): unknown => {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const base: Json = doc && typeof doc === 'object' && !Array.isArray(doc) ? { ...(doc as Json) } : {};
  for (const [k, v] of Object.entries(patch as Json)) {
    if (v === null) delete base[k];
    else base[k] = merge(base[k], v);
  }
  return base;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

async function fakeJson(path: string): Promise<Json> {
  const response = await fetch(`${FAKE_ORIGIN}${path}`);
  if (!response.ok) throw new Error(`the fake API answered ${response.status} for ${path}`);
  return (await response.json()) as Json;
}

export async function installFlexMock(page: Page, options: MockOptions = {}): Promise<FlexMock> {
  const calls: FlexMock['calls'] = [];
  const features: Record<string, boolean> = { ...(options.features ?? {}) };
  const engineDoc = J(await fakeJson('/api/engines/autodock-gpu'));
  const limits = options.limitOverride === undefined ? J(engineDoc.limits) : { ...J(engineDoc.limits), max_torsions: options.limitOverride };
  const bands = J(engineDoc.quality_bands);
  const facts: EngineFacts = { max_torsions: Number(limits.max_torsions), caution: Number(bands.caution_torsions), per_bond: Number(engineDoc.torsional_term_kcal_per_bond ?? 0.2983) };

  const names = options.set === 'calm' ? ['benznidazole', 'adamantane'] : options.set === 'supplied' ? ['benznidazole', 'supplied-rigid'] : ['benznidazole', 'muscone', 'peptide-15mer', 'supplied-rigid', 'adamantane', 'bad-smiles'];
  const molecules: Molecule[] = [];
  for (const name of names) {
    if (name === 'bad-smiles') {
      const base = J(await fakeJson('/api/plan/pln-rehearsal/ligands/muscone/audit'));
      molecules.push({ name, source: 'smiles', kind: 'failed', audit: { ...base, ligand: name, safe_name: name, prep: { seconds: 0.2, ok: false, error: 'RDKit could not embed this molecule', worker: 'meeko 0.8.0', warnings: [] }, flags: [{ code: 'PREP_FAILED', severity: 'fail', engine: null, text: 'This molecule could not be prepared: RDKit could not embed this molecule. It was not docked, rather than docked with a hidden change.', values: { reason: 'RDKit could not embed this molecule' }, decision_id: 'dec-prep-failed' }], file: { format: null, sha256: null, head: null, audit_url: `/api/plan/x/ligands/${name}/audit` }, drawing: null, bonds: [], counts: { ...J(base.counts), free: 0, frozen: 0, cut: 0 } } });
      continue;
    }
    const audit = J(await fakeJson(`/api/plan/pln-rehearsal/ligands/${name}/audit`));
    if (name === 'peptide-15mer') {
      // The fake API's 15-mer lists 62 plain bonds; the golden one is 55 skeleton bonds plus 7 OH and NH hydrogens (5.12), which
      // is what lets the polar-H rule take it from 62 to 55. The first 55 stay as they are, the last 7 become polar-H rotors.
      const bonds = (audit.bonds as Json[]).map((b, i) => (i >= 55 ? { ...b, reason: 'polar_h', overridable: 'polar_h_rotors=frozen', moves_heavy_atoms: 0, backbone: false } : b));
      audit.bonds = bonds;
      audit.counts = { ...J(audit.counts), skeleton: 55, polar_h: 7 };
    }
    const kind: Molecule['kind'] = name === 'peptide-15mer' ? 'over' : name === 'supplied-rigid' ? 'supplied' : name === 'muscone' ? 'macro' : name === 'adamantane' ? 'rigid_chem' : 'ok';
    molecules.push({ name, source: name === 'supplied-rigid' ? 'supplied_pdbqt' : 'smiles', kind, audit });
  }

  // ---- the draft the server holds -------------------------------------------------------------------------------------------
  let version = 1;
  const draftDoc = (): Json => ({
    id: 'drf-flex',
    name: 'Flexibility rehearsal',
    created_at: '2026-11-06T08:00:00.000Z',
    updated_at: new Date(Date.UTC(2026, 10, 6, 8, 0, version)).toISOString(),
    etag: `"v${version}"`,
    draft_hash: `h${version}`,
    status: 'draft',
    run_id: null,
    is_example: false,
    derived_from: null,
    target: { receptor_id: 'tgt-tr' },
    pocket: { box: null, padding: null, pocket_id: null, reference_file_id: null, source: null, spacing: 0.375 },
    molecules: { library_id: 'lib-flex', selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 42 },
    engines: [
      { id: 'autodock-gpu', preset: 'balanced', params: {} },
      { id: 'gnina', preset: 'rescore', params: {} },
    ],
    consensus: { method: 'rank', mode: 'separate', recipe_id: null, terms: null },
    trust_checks: { controls_first: false, pilot: null, redock: false },
    needs_you: 0,
    plan: null,
    ...state,
  });
  let state: Json = { flexibility: {}, decisions: {}, acks: [], over_limit_remainder: null };

  // ---- applying the person's options to a golden audit ---------------------------------------------------------------------
  const opts = (): Json => J(state.flexibility ?? {});
  const ligandOptions = (name: string): Json => J(J(opts().ligands)?.[name] ?? {});
  const pairKeys = (name: string): Set<string> => {
    const rules = [...((ligandOptions(name).freeze as Json[]) ?? []), ...(((opts().freeze as Json[]) ?? []).filter((r) => r.kind === 'pair'))];
    return new Set(rules.filter((r) => r.kind === 'pair' && r.ligand === name).map((r) => `${Math.min(Number(r.a), Number(r.b))}-${Math.max(Number(r.a), Number(r.b))}`));
  };
  const namedRule = (name: string, rule: string) => ((ligandOptions(name).freeze as Json[]) ?? []).some((r) => r.kind === 'named' && r.rule === rule);
  const rigidSet = () => opts().mode === ['r', 'igid'].join('');
  const answered = (id: string) => (J(state.decisions) as Json)[id] as Json | undefined;

  const auditOf = (m: Molecule): Json => {
    const base = JSON.parse(JSON.stringify(m.audit)) as Json;
    const counts = J(base.counts);
    const bonds = base.bonds as Json[];
    const o = opts();
    const frozenPairs = pairKeys(m.name);
    let free = Number(counts.free);
    let frozen = Number(counts.frozen);
    let polar = Number(counts.polar_h ?? 0);
    for (const b of bonds) {
      const key = `${Math.min(Number(b.a), Number(b.b))}-${Math.max(Number(b.a), Number(b.b))}`;
      if (b.state === 'free' && frozenPairs.has(key)) {
        b.state = 'frozen';
        b.reason = 'user';
        free -= 1;
        frozen += 1;
      } else if (b.state === 'free' && b.reason === 'polar_h' && (o.polar_h_rotors === 'frozen' || namedRule(m.name, 'polar_h'))) {
        b.state = 'frozen';
        b.reason = 'user';
        free -= 1;
        frozen += 1;
        polar -= 1;
      } else if (b.state === 'frozen' && b.reason === 'amide' && o.amides === 'flexible') {
        b.state = 'free';
        b.reason = 'released_amide';
        free += 1;
        frozen -= 1;
      }
    }
    base.counts = { ...counts, free, frozen, polar_h: polar };
    const flags = [...(base.flags as Json[])];
    const lim = J(J(base.limits)['autodock-gpu']);
    const over = free > facts.max_torsions;
    base.limits = { ...J(base.limits), 'autodock-gpu': { ...lim, free, ok: !over } };
    base.penalty_kcal = { per_free_bond: facts.per_bond, total: round2(free * facts.per_bond), engine: 'autodock-gpu' };
    base.flags = flags.filter((f) => !(f.code === 'OVER_LIMIT' && !over) && !(f.code === 'HIGH_TORSIONS' && free <= facts.caution));
    if (o.amides === 'flexible' && m.name === 'benznidazole') (base.flags as Json[]).push({ code: 'AMIDES_FLEXIBLE', severity: 'warn', engine: null, text: 'Amide rotation is on for this molecule. Real amides are planar.', values: {}, decision_id: null });
    base.options = { ...J(base.options), ...o, ligands: o.ligands ?? {}, meeko: '0.8.0', rdkit: '2026.09.1' };
    return base;
  };

  const summaryOf = (m: Molecule, audit: Json): Json => {
    const c = J(audit.counts);
    const flags = (audit.flags as Json[]).map((f) => String(f.code));
    const frozenByUser = (audit.bonds as Json[]).filter((b) => b.reason === 'user').length;
    const rigid = rigidSet() || (answered('dec-rigid-body-found') as Json | undefined)?.option === 'dock_rigid';
    let mode = 'flexible';
    let label = `${c.free} free bonds`;
    if (rigid && m.kind !== 'failed') {
      mode = ['r', 'igid'].join('');
      label = 'Rigid body (your choice)';
    } else if (m.kind === 'supplied') {
      mode = 'supplied';
      label = 'Prepared elsewhere';
    } else if (Number(c.free) === 0 && m.kind === 'rigid_chem') {
      mode = 'chemistry_rigid';
      label = 'No bond can rotate';
    } else if (frozenByUser > 0) {
      mode = 'custom';
      label = `${frozenByUser} frozen by you`;
    }
    return { mode, free: m.kind === 'failed' ? null : Number(c.free), rdkit_strict: c.rdkit_strict ?? null, frozen_by_user: frozenByUser, engine_confirmed: null, basis: 'engine', flags, options_hash: `o${version}`, label };
  };

  const decisionsNow = (): Json[] => {
    const out: Json[] = [];
    const mk = (id: string, kind: string, question: string, optionsList: Json[], affects: Json): void => {
      const a = answered(id);
      out.push({ id, kind, question, required: true, step: 'flexibility', options: optionsList, affects, answered_by: a ? { at: a.at, option: a.option, policy: null, reason: a.reason ?? null } : null });
    };
    const o = (id: string, label: string, consequence: string, extra: Json = {}): Json => ({ id, label, consequence, recommended: false, needs_ack: false, policy_answerable: false, patch: [], ...extra });
    for (const m of molecules) {
      const audit = auditOf(m);
      if (m.kind === 'over' && Number(J(audit.counts).free) > facts.max_torsions) {
        mk('dec-over-limit', 'over_limit', `${J(audit.counts).free} free bonds is more than AutoDock-GPU can take. What should happen?`, [o('skip_engine', 'Skip it only for AutoDock-GPU', 'The other engines still dock it.', { policy_answerable: true }), o('skip_all', 'Skip it everywhere', 'It is left out of this screen.'), o('freeze', 'Freeze bonds so it fits', 'The assistant proposes the bonds; you choose.'), o('fail', 'Let it fail visibly', 'Its row reads the engine’s own refusal.', { policy_answerable: true })], { ligands: 1, engines: ['autodock-gpu'], ligand_names: [m.name] });
      }
      if (m.kind === 'supplied') {
        mk('dec-supplied', 'supplied_pdbqt', 'This file was prepared elsewhere and lets none of its bonds move. What should happen?', [o('reprepare', 'Re-prepare it from the structure', 'Ligandry writes the file and audits every bond.', { recommended: true, policy_answerable: true }), o('as_supplied', 'Dock as is (marked “prepared elsewhere”)', 'It is docked as one fixed piece and every result row carries the stamp.', { needs_ack: true }), o('leave_out', 'Leave it out', 'It is not docked.')], { ligands: 1, engines: ['autodock-gpu', 'gnina'], ligand_names: [m.name] });
      }
      if (m.kind === 'macro') {
        mk('dec-engine-cannot-honour', 'engine_cannot_honour', 'GNINA cannot bend large rings. 1 molecule has one.', [o('run_with_change', 'Run GNINA with these rings fixed (marked in results)', 'GNINA docks it with the ring fixed, and the row says so.', { recommended: true, policy_answerable: true }), o('exclude', 'Skip these for GNINA', 'Only AutoDock-GPU docks it.', { policy_answerable: true })], { ligands: 1, engines: ['gnina'], ligand_names: [m.name] });
      }
      if (m.kind === 'failed') {
        mk('dec-prep-failed', 'prep_failed', 'This molecule could not be prepared. What should happen?', [o('reprepare', 'Re-prepare it', 'Ligandry tries again from the structure.', { recommended: true }), o('leave_out', 'Leave it out', 'It is not docked.')], { ligands: 1, engines: ['autodock-gpu', 'gnina'], ligand_names: [m.name] });
      }
    }
    return out;
  };

  const rowOf = (m: Molecule): Json => {
    const audit = auditOf(m);
    const c = J(audit.counts);
    const dec = decisionsNow();
    const decOf = (id: string) => dec.find((d) => d.id === id);
    const openDec = (id: string) => {
      const d = decOf(id);
      return Boolean(d && !d.answered_by);
    };
    const engines: Json = {};
    const status = (engine: 'autodock-gpu' | 'gnina'): Json => {
      if (m.kind === 'failed') return { status: 'failed', text: 'could not be prepared', estimated: false };
      if (engine === 'autodock-gpu' && m.kind === 'over') {
        if (!openDec('dec-over-limit')) {
          const a = answered('dec-over-limit') as Json | undefined;
          return a && String(a.option).startsWith('skip') ? { status: 'skipped', text: 'skipped (your choice)', estimated: false } : Number(c.free) > facts.max_torsions ? { status: 'failed', text: 'free bonds over the limit', estimated: false } : { status: Number(c.free) > facts.caution ? 'ok_caution' : 'ok', text: 'ok', estimated: false };
        }
        return { status: 'needs_you', text: 'needs you', estimated: false };
      }
      if (m.kind === 'supplied') return openDec('dec-supplied') ? { status: 'needs_you', text: 'needs you', estimated: false } : { status: 'ok', text: 'ok', estimated: engine === 'gnina' };
      if (engine === 'gnina' && m.kind === 'macro') return openDec('dec-engine-cannot-honour') ? { status: 'needs_you', text: 'needs you', estimated: true } : answered('dec-engine-cannot-honour')?.option === 'exclude' ? { status: 'excluded', text: 'left out (your choice)', estimated: false } : { status: 'changed', text: 'ring fixed in GNINA', estimated: true };
      return { status: Number(c.free) > facts.caution ? 'ok_caution' : 'ok', text: 'ok', estimated: engine === 'gnina' };
    };
    engines['autodock-gpu'] = status('autodock-gpu');
    engines.gnina = status('gnina');
    const frozenReasons = new Map<string, number>();
    for (const b of audit.bonds as Json[]) if (b.state === 'frozen') frozenReasons.set(String(b.reason), (frozenReasons.get(String(b.reason)) ?? 0) + 1);
    return {
      name: m.name,
      safe_name: m.name,
      source: m.source,
      atoms: m.kind === 'failed' ? null : c.atoms,
      heavy_atoms: m.kind === 'failed' ? null : c.heavy_atoms,
      free: m.kind === 'failed' ? null : c.free,
      rdkit_strict: c.rdkit_strict ?? null,
      torsdof: c.torsdof ?? null,
      frozen: m.kind === 'failed' ? null : { count: c.frozen, top_reasons: [...frozenReasons.entries()].map(([code, n]) => ({ code, n })).sort((a, b) => b.n - a.n).slice(0, 3) },
      flags: (audit.flags as Json[]).map((f) => f.code),
      decision_ids: (audit.flags as Json[]).map((f) => f.decision_id).filter(Boolean),
      engines,
      flex: m.kind === 'failed' ? null : summaryOf(m, audit),
      prep: J(audit.prep).ok === false ? { seconds: null, ok: false, error: J(audit.prep).error } : { seconds: J(audit.prep).seconds, ok: true, error: null },
      audited: !(options.sampled && m.name !== 'benznidazole'),
      audit_url: `/api/plan/x/ligands/${m.name}/audit`,
    };
  };

  const histogram = (rows: Json[]): Json => {
    const edges: number[] = [];
    for (let e = 0; e <= 70; e += 5) edges.push(e);
    const counts = edges.slice(0, -1).map((lo, i) => rows.filter((r) => typeof r.free === 'number' && (r.free as number) >= lo && (r.free as number) < (edges[i + 1] as number)).length);
    return { counts, edges };
  };

  const planDoc = async (): Promise<Json> => {
    const fake = await fakeJson('/api/plan/pln-rehearsal');
    const rows = molecules.map(rowOf);
    const decs = decisionsNow();
    const open = decs.filter((d) => !d.answered_by);
    const frees = rows.map((r) => r.free).filter((n): n is number => typeof n === 'number').sort((a, b) => a - b);
    const stats = (id: 'autodock-gpu' | 'gnina') => {
      const s = { ok: 0, caution: 0, needs_you: 0, changed: 0, engine_decides: 0, skipped: 0, blocked: 0, estimated: id === 'gnina' };
      for (const r of rows) {
        const st = J(J(r.engines)[id]).status as string;
        if (st === 'ok') s.ok += 1;
        else if (st === 'ok_caution') s.caution += 1;
        else if (st === 'needs_you') s.needs_you += 1;
        else if (st === 'changed') s.changed += 1;
        else if (st === 'skipped' || st === 'excluded') s.skipped += 1;
        else if (st === 'blocked' || st === 'failed') s.blocked += 1;
      }
      return s;
    };
    const rigid = rigidSet() || decs.some((d) => d.answered_by && J(d.answered_by).option === 'dock_rigid');
    const n = molecules.length;
    const median = frees.length ? (frees[Math.floor((frees.length - 1) / 2)] as number) : 0;
    const headline = rigid
      ? [{ text: `${n} molecules`, status: 'default', ref: { step: 'molecules', field: 'count' } }, { text: `: docked as rigid bodies by your choice. ${n} rigid bodies. ${open.length} need your decision.`, status: null, ref: null }]
      : [{ text: `${n} molecules`, status: 'default', ref: { step: 'molecules', field: 'count' } }, { text: `: all free to bend (median ${median} free bonds, longest ${frees[frees.length - 1] ?? 0}). 0 rigid bodies. `, status: null, ref: null }, { text: open.length === 0 ? '0 need your decision' : `${open.length} need your decision`, status: open.length > 0 ? 'decision' : 'default', ref: { step: 'flexibility', field: 'decisions' } }, { text: '.', status: null, ref: null }];
    const headlinePlain = headline.map((t) => t.text).join('');
    const changed = Object.keys(opts()).filter((k) => !['mode', 'ack', 'ligands'].includes(k));
    const draftHash = `h${version}`;
    const drawnNeutral = options.drawnNeutral ?? 0;
    const protonationNotices: Json[] =
      drawnNeutral > 0
        ? [
            {
              id: 'n-lig-prot',
              code: 'X-LIG-PROTONATION',
              severity: 'heads_up',
              title: `${drawnNeutral} molecules have an acid or amine drawn neutral. They will be docked neutral.`,
              cause: null,
              effect: null,
              raw: null,
              subject: null,
              fixes: [],
              evidence: 'rdkit',
              persistent: true,
              group: 'protonation',
            },
          ]
        : [];
    return {
      ...fake,
      plan_id: `pln-${draftHash}`,
      plan_hash: `ph-${draftHash}`,
      draft_id: 'drf-flex',
      draft_hash: draftHash,
      can_start: open.length === 0,
      start_label: '',
      decisions: decs,
      notices: protonationNotices,
      blockers: [],
      sentence: headline,
      sentence_plain: headlinePlain,
      target: { chains: ['A'], flexibility: 'rigid', hetero_actions: [], hydrogens: 'added', name: 'tr.pdb', ph: null, prepared: null, receptor_id: 'tgt-tr', sentence: 'The protein is held rigid.', sha256: 'abc' },
      molecules: { controls: [], drawn_neutral: drawnNeutral, library_id: 'abcdef123456', name: 'Flexibility rehearsal', protonation_note: '', selected: n, selection: {}, sha256: 'def', shape: 'keep_file_3d', shape_seed: 42, supplied_pdbqt: molecules.some((m) => m.kind === 'supplied') ? 1 : 0, total: n },
      readiness: Object.fromEntries(['target', 'pocket', 'molecules', 'engines', 'flexibility', 'gpu', 'disk', 'network'].map((k) => [k, { status: k === 'flexibility' && open.length > 0 ? 'needs_you' : 'ok', text: k }])),
      engines: [
        { id: 'autodock-gpu', name: 'AutoDock-GPU', use: true, status: 'ready', limits, reads_file: 'pdbqt', protein: { sentence: 'The protein is held rigid.', treatment: 'rigid' }, honours: { free_bonds: 'honoured', frozen_bonds: 'honoured', opened_macrocycle: 'honoured', rigid_body: 'honoured' }, effective_params: {}, command: ['autodock_gpu'], counts: { changed: 0, excluded: 0, needs_decision: 0, skipped: 0, will_dock: n } },
        { id: 'gnina', name: 'GNINA', use: true, status: 'ready', limits: { max_torsions: null, max_atoms: null, max_atom_types: null, max_grid_points: null, max_edge_A: null, source: 'unknown', engine_version: '1.3.3', checked_at: null, evidence: 'unverified' }, reads_file: opts().gnina_input === 'pdbqt' ? 'pdbqt' : 'sdf', protein: { sentence: 'The protein is held rigid.', treatment: 'rigid' }, honours: { free_bonds: 'honoured', frozen_bonds: 'honoured', opened_macrocycle: 'changed', rigid_body: 'honoured' }, effective_params: {}, command: ['gnina'], counts: { changed: 0, excluded: 0, needs_decision: 0, skipped: 0, will_dock: n } },
      ],
      flexibility: {
        ack: (opts().ack as Json) ?? null,
        audit: options.sampled
          ? { audited: 1, job_id: null, method: 'stratified_sample', of: n, remaining_policy: (state.over_limit_remainder as string | null) ?? null, seconds: 1, seed: 7, status: 'sampled' }
          : { audited: n, job_id: null, method: 'full', of: n, remaining_policy: null, seconds: 1, seed: null, status: 'complete' },
        changed_from_defaults: changed,
        chemistry_rigid: rows.filter((r) => J(r.flex)?.mode === 'chemistry_rigid').length,
        flagged: rows.filter((r) => (r.flags as unknown[]).length > 0).length,
        gnina_input: { effective: opts().gnina_input === 'pdbqt' || changed.length > 0 ? 'pdbqt' : 'sdf', reason: changed.length > 0 && opts().gnina_input !== 'pdbqt' ? 'your settings differ from the defaults, so only the prepared file keeps its bonds' : 'You chose the prepared PDBQT.' },
        headline,
        headline_plain: headlinePlain,
        histogram: histogram(rows),
        limits: { 'autodock-gpu': limits },
        max: frees[frees.length - 1] ?? null,
        median,
        mode: rigid ? ['r', 'igid'].join('') : (opts().mode as string) === 'custom' || changed.length > 0 ? 'custom' : 'flexible',
        needs_decision: open.length,
        not_sampled: 'x',
        options: { mode: 'flexible', amides: 'frozen', macrocycles: 'open', macrocycle_allow_aromatic_cut: false, polar_h_rotors: 'flexible', symmetric_tops: 'flexible', esters: 'flexible', freeze: [], ring_opening: null, gnina_input: 'auto', ack: null, ligands: {}, ...opts() },
        per_engine: { 'autodock-gpu': stats('autodock-gpu'), gnina: stats('gnina') },
        quality_bands: bands,
        rigid_bodies: rigid ? n : 0,
        stamp: rigid ? 'rigid_body' : null,
        supplied: molecules.filter((m) => m.kind === 'supplied').length,
      },
    };
  };

  const whatIf = (name: string, body: Json): Json => {
    const m = molecules.find((x) => x.name === name);
    if (!m) return {};
    const audit = auditOf(m);
    const before = J(audit.counts);
    const change = J(body.changes);
    const freeze = (body.freeze as Json[]) ?? [];
    const bondsList = audit.bonds as Json[];
    let delta = 0;
    const affected: Json[] = [];
    if (change.amides === 'flexible') {
      for (const b of bondsList) if (b.state === 'frozen' && b.reason === 'amide') {
        delta += 1;
        affected.push({ a: b.a, b: b.b, atoms: b.atoms, from: 'frozen', to: 'free', reason: 'amide' });
      }
    }
    const polarRule = freeze.some((r) => r.kind === 'named' && r.rule === 'polar_h') || change.polar_h_rotors === 'frozen';
    if (polarRule) {
      for (const b of bondsList) if (b.state === 'free' && b.reason === 'polar_h') {
        delta -= 1;
        affected.push({ a: b.a, b: b.b, atoms: b.atoms, from: 'free', to: 'frozen', reason: 'polar_h' });
      }
    }
    for (const r of freeze) if (r.kind === 'pair') {
      delta -= 1;
      affected.push({ a: r.a, b: r.b, atoms: `${r.a}-${r.b}`, from: 'free', to: 'frozen', reason: 'user' });
    }
    const after = { ...before, free: Number(before.free) + delta };
    const max = facts.max_torsions;
    const polarCount = bondsList.filter((b) => b.state === 'free' && b.reason === 'polar_h').length;
    const sugg = (order: number, label: string, rule: Json, d: number, applies: boolean): Json => ({ order, label, rule, delta_free: d, free_after: Number(before.free) + d, fits: { 'autodock-gpu': Number(before.free) + d <= max }, applies, backbone: false });
    return {
      before,
      after,
      delta_free: delta,
      bonds_affected: affected,
      fits: { 'autodock-gpu': { before: Number(before.free) <= max, after: after.free <= max, free_after: after.free, max } },
      penalty_kcal_after: round2(after.free * facts.per_bond),
      penalty_delta_kcal: round2(delta * facts.per_bond),
      flags_after: [],
      suggestions: [sugg(1, 'OH and NH hydrogens (polar-H)', { kind: 'named', rule: 'polar_h' }, -polarCount, polarCount > 0), sugg(2, 'Symmetric groups', { kind: 'named', rule: 'symmetric_tops' }, 0, false), sugg(3, 'Esters', { kind: 'named', rule: 'esters' }, 0, false)],
      not_enough: freeze.length > 0 && after.free > max ? { engine: 'autodock-gpu', still_over_by: after.free - max, next_class: 'Side-chain bonds that move up to 3 atoms' } : null,
      seconds: 0.2,
    };
  };

  const rulePreview = (rule: Json): Json => {
    if (rule.kind === 'smarts') {
      const text = String(rule.smarts);
      if (text.includes('(')) return { error: 'unbalanced parenthesis', free_delta: { total: 0, by_molecule_min: 0, by_molecule_max: 0 }, matches: { bonds: 0, molecules: 0 }, noop_molecules: 0, over_limit_change: {}, sample: [], seconds: 0.01, valid_smarts: false };
      const none = text.includes('99');
      return { error: null, free_delta: { total: none ? 0 : -3, by_molecule_min: -2, by_molecule_max: -1 }, matches: none ? { bonds: 0, molecules: 0 } : { bonds: 3, molecules: 2 }, noop_molecules: none ? molecules.length : 0, over_limit_change: {}, sample: [], seconds: 0.01, valid_smarts: true };
    }
    const option = String(rule.option);
    const value = String(rule.value);
    if (option === 'amides' && value === 'flexible') return { error: null, free_delta: { total: 1, by_molecule_min: 0, by_molecule_max: 1 }, matches: { bonds: 1, molecules: 1 }, noop_molecules: 0, over_limit_change: { 'autodock-gpu': { before: 1, after: 1 } }, sample: [], seconds: 0.01, valid_smarts: true };
    if (option === 'polar_h_rotors' && value === 'frozen') return { error: null, free_delta: { total: -7, by_molecule_min: -7, by_molecule_max: 0 }, matches: { bonds: 7, molecules: 1 }, noop_molecules: 5, over_limit_change: { 'autodock-gpu': { before: 1, after: 0 } }, sample: [], seconds: 0.01, valid_smarts: true };
    return { error: null, free_delta: { total: 0, by_molecule_min: 0, by_molecule_max: 0 }, matches: { bonds: 0, molecules: 0 }, noop_molecules: 0, over_limit_change: {}, sample: [], seconds: 0.01, valid_smarts: true };
  };

  // ---- the routes ---------------------------------------------------------------------------------------------------------------
  let ledgerFailures = options.failLedger ?? 0;
  let planFailures = options.failPlan ?? 0;
  let served202 = false;
  const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) => route.fulfill({ status, contentType: 'application/json', headers, body: JSON.stringify(body) });
  const error = (route: Route, status: number, code: string, title: string, extra: Json = {}) => json(route, status, { code, title, cause: null, effect: null, fixes: [], ...extra });

  await page.route('**/api/**', async (route: Route) => {
    const request: Request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    let body: unknown = null;
    try {
      body = request.postDataJSON();
    } catch {
      body = null;
    }
    const m = (re: RegExp) => path.match(re);

    if (method === 'GET' && path === '/api/system') {
      const response = await route.fetch();
      const doc = (await response.json()) as Json;
      return json(route, 200, { ...doc, features: { ...J(doc.features), ...features } });
    }
    if (method === 'GET' && path === '/api/drafts') {
      calls.push({ method, path, body });
      return json(route, 200, { rows: [draftDoc()], next_cursor: null, total: 1, total_is_estimate: false, applied: { sort: '', filter: '', q: '' } });
    }
    if (method === 'POST' && path === '/api/drafts') {
      calls.push({ method, path, body });
      return json(route, 201, draftDoc(), { etag: `"v${version}"` });
    }
    const d = m(/^\/api\/drafts\/([^/]+)$/);
    if (d) {
      calls.push({ method, path, body });
      if (method === 'GET') return json(route, 200, draftDoc(), { etag: `"v${version}"` });
      if (method === 'PATCH') {
        const ifMatch = request.headers()['if-match'];
        if (ifMatch && ifMatch !== `"v${version}"`) return error(route, 412, 'E_ETAG', 'This draft changed in another tab.', { current: draftDoc() });
        const patch = J(body);
        const { flexibility, decisions, acks, over_limit_remainder } = patch;
        if ('flexibility' in patch) state = { ...state, flexibility: flexibility === null ? {} : merge(state.flexibility, flexibility) };
        if (decisions) state = { ...state, decisions: merge(state.decisions, decisions) };
        if (acks) state = { ...state, acks };
        if ('over_limit_remainder' in patch) state = { ...state, over_limit_remainder };
        version += 1;
        return json(route, 200, draftDoc(), { etag: `"v${version}"` });
      }
    }
    if (method === 'POST' && path === '/api/plan') {
      calls.push({ method, path, body });
      if (planFailures > 0) {
        planFailures -= 1;
        return error(route, 500, 'E_INTERNAL', 'The plan could not be computed.');
      }
      // An inline draft is the what-if of Compare: the Plan this draft would have, with nothing stored (the draft the server holds is untouched).
      const inline = J(body).draft as Json | undefined;
      if (inline) {
        const held = state;
        state = { ...state, flexibility: J(inline.flexibility ?? {}) };
        try {
          return json(route, 200, await planDoc());
        } finally {
          state = held;
        }
      }
      return json(route, 200, await planDoc());
    }
    const ligands = m(/^\/api\/plan\/([^/]+)\/ligands$/);
    if (ligands && method === 'GET') {
      calls.push({ method, path: path + url.search, body });
      if (ledgerFailures > 0) {
        ledgerFailures -= 1;
        return error(route, 500, 'E_INTERNAL', 'The ledger could not be read.');
      }
      let rows = molecules.map(rowOf);
      const status = url.searchParams.get('status');
      if (status === 'needs_you') rows = rows.filter((r) => Object.values(J(r.engines)).some((e) => J(e).status === 'needs_you'));
      else if (status === 'rigid') rows = rows.filter((r) => J(r.flex)?.mode === ['r', 'igid'].join(''));
      else if (status === 'frozen_by_you') rows = rows.filter((r) => Number(J(r.flex)?.frozen_by_user) > 0);
      else if (status === 'flags') rows = rows.filter((r) => (r.flags as unknown[]).length > 0);
      else if (status === 'failed') rows = rows.filter((r) => J(r.prep).ok === false);
      const q = url.searchParams.get('q');
      if (q) rows = rows.filter((r) => String(r.name).toLowerCase().includes(q.toLowerCase()));
      const filter = url.searchParams.get('filter');
      const fm = filter?.match(/free:(\d*)\.\.(\d*)/);
      if (fm) rows = rows.filter((r) => typeof r.free === 'number' && (fm[1] === '' || (r.free as number) >= Number(fm[1])) && (fm[2] === '' || (r.free as number) <= Number(fm[2])));
      const sort = url.searchParams.get('sort') ?? '';
      if (sort === '-free') rows = [...rows].sort((a, b) => Number(b.free ?? -1) - Number(a.free ?? -1));
      else if (sort === 'free') rows = [...rows].sort((a, b) => Number(a.free ?? 1e9) - Number(b.free ?? 1e9));
      else rows = [...rows].sort((a, b) => String(a.name).localeCompare(String(b.name)));
      const limit = Number(url.searchParams.get('limit') ?? 200);
      const start = url.searchParams.get('cursor') ? Number(atob(String(url.searchParams.get('cursor')))) : 0;
      const page = rows.slice(start, start + limit);
      const next = start + limit < rows.length ? btoa(String(start + limit)) : null;
      return json(route, 200, { rows: page, next_cursor: next, total: rows.length, total_is_estimate: false, applied: { sort, filter: filter ?? '', q: q ?? '' } });
    }
    const audit = m(/^\/api\/plan\/([^/]+)\/ligands\/([^/]+)\/audit$/);
    if (audit && method === 'GET') {
      calls.push({ method, path, body });
      const mol = molecules.find((x) => x.name === decodeURIComponent(audit[2] as string));
      if (!mol) return error(route, 404, 'E_NOT_FOUND', 'That molecule is not in this screen.');
      if (options.audit202 && !served202) {
        served202 = true;
        return json(route, 202, { events_url: '/api/jobs/job-audit/events', job_id: 'jobaudit0001', kind: 'plan.audit', result_url: null, status: 'running' });
      }
      return json(route, 200, auditOf(mol));
    }
    if (method === 'GET' && m(/^\/api\/jobs\/jobaudit0001$/)) {
      return json(route, 200, { cancellable: false, created_at: '2026-11-06T08:00:00.000Z', epoch: 1, error: null, events_url: '', finished_at: '2026-11-06T08:00:01.000Z', job_id: 'jobaudit0001', kind: 'plan.audit', last_event_seq: 1, progress: { done: 1, elapsed_s: 1, indeterminate: false, phase: null, total: 1 }, result_ref: null, result_url: null, started_at: '2026-11-06T08:00:00.000Z', status: 'finished' });
    }
    const wi = m(/^\/api\/plan\/([^/]+)\/ligands\/([^/]+)\/whatif$/);
    if (wi && method === 'POST') {
      calls.push({ method, path, body });
      return json(route, 200, whatIf(decodeURIComponent(wi[2] as string), J(body)));
    }
    if (method === 'POST' && path === '/api/plan/rules/preview') {
      calls.push({ method, path, body });
      return json(route, 200, rulePreview(J(J(body).rule)));
    }
    const planGet = m(/^\/api\/plan\/([^/]+)$/);
    if (planGet && method === 'GET') return json(route, 200, await planDoc());
    if (method === 'POST' && path === '/api/runs') {
      calls.push({ method, path, body });
      const open = decisionsNow().filter((x) => !x.answered_by);
      if (open.length > 0) return error(route, 409, 'DECISIONS_OPEN', `${open.length} ${open.length === 1 ? 'decision' : 'decisions'} to make first`, { current: { decisions: open } });
      return json(route, 201, { id: 'run-new', plan_id: 'x', events_url: '/api/runs/run-new/events' });
    }
    return route.continue();
  });

  return {
    facts,
    draft: draftDoc,
    plan: planDoc,
    calls,
    names: () => molecules.map((x) => x.name),
    setFeature: (flag, on) => {
      features[flag] = on;
    },
    options,
  };
}
