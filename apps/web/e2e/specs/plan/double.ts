// A contract-faithful double of the endpoints the new-screen journey uses (API_CONTRACT 4.16, 4.17, 7.1, 7.2, 8.1, 8.15), installed
// into one page with `page.route`. The fake API answers these with canned documents that predate the contract; this double
// answers with documents that are typed against the generated client (src/shared/plan/fixtures.ts), keeps a draft, bumps its
// ETag and hash on every save, answers 412 to a stale `If-Match`, and recomputes a Plan from the draft. It also answers 409
// DECISIONS_OPEN and PLAN_STALE the way the server does, so a spec can prove that the page, not a flag, is honest about them.
//
// The rules below (which Decision opens when, what blocks) exist only to give the page something to render. They are a test
// double's, never the product's: the page under test must hold none of them (L2).
import type { Page, Route } from '@playwright/test';
import { applyMergePatch } from '../../../src/shared/plan/patch';
import * as f from '../../../src/shared/plan/fixtures';
import type { Decision, Draft, EngineDoc, Notice, Plan } from '../../../src/shared/api';

type Plain = Record<string, unknown>;

export interface DoubleOptions {
  /** A draft exists when the page opens (default true). With false, a visit leaves nothing behind until the first edit. */
  draft?: boolean | Partial<Draft>;
  /** The Plan raises the over-limit Decision (3 molecules over AutoDock-GPU's limit) and skips them once it is answered. */
  overLimit?: boolean;
  /** The audit was a stratified sample: Start waits for the remainder radio. */
  sampled?: boolean;
  /** How many heads-up causes the Plan carries. */
  headsUps?: number;
  engines?: Partial<Record<f.EngineKey, Partial<EngineDoc>>>;
  /** Written by the server as the final copy of the launch bar. */
  serverLabels?: boolean;
}

export interface Recorded {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

export interface Double {
  requests: Recorded[];
  drafts: Map<string, Draft>;
  runs: { id: string; plan_id: string }[];
  /** The protein file changed after the plan was made: a Plan computed now has new ids and a start of the old one is refused. */
  invalidateInputs: () => void;
  /** Another tab saved the draft first. */
  saveFromOtherTab: (patch: Plain) => Draft;
  /** The next saves of the draft fail: as if Ligandry did not answer (`network`), or with an error of the server's own (`server`). */
  failSaves: (count: number, mode?: 'network' | 'server') => void;
  setEngineState: (id: f.EngineKey, doc: Partial<EngineDoc>) => void;
  find: (method: string, pathPart: string) => Recorded[];
  /** The Plan most recently computed. */
  lastPlan: () => Plan | null;
  /** Holds every answer to POST /api/plan for this long, to show the page while the Plan is being computed. */
  delayPlans: (ms: number) => void;
  /** Makes the next Plans carry what a draft edit would (a molecule over the limit and so on) without touching the draft. */
  setReadiness: (key: 'molecules' | 'target' | 'pocket', status: 'missing' | 'ok') => void;
  /** The next Start is refused with 409 DECISIONS_OPEN and these Decisions, though the Plan the page holds says it is ready (a Decision the page did not know about). */
  refuseNextStart: (decisions: Decision[]) => void;
}

const json = (route: Route, status: number, body: unknown, headers: Record<string, string> = {}) =>
  route.fulfill({ status, contentType: 'application/json; charset=utf-8', headers: { 'cache-control': 'no-store', ...headers }, body: JSON.stringify(body) });

function errorBody(code: string, title: string, extra: Plain = {}) {
  return { detail: title, error: { code, severity: 'blocker', title, cause: null, effect: null, fixes: [], raw: null, subject: null, request_id: 'abcd1234' }, ...extra };
}

const AD = 'autodock-gpu';

export async function installDouble(page: Page, options: DoubleOptions = {}): Promise<Double> {
  const requests: Recorded[] = [];
  const drafts = new Map<string, Draft>();
  const runs: { id: string; plan_id: string }[] = [];
  const engineOverrides: Partial<Record<f.EngineKey, Partial<EngineDoc>>> = { ...(options.engines ?? {}) };
  let version = 1;
  let inputsVersion = 1;
  let failing = 0;
  let failMode: 'network' | 'server' = 'network';
  let planCounter = 0;
  let planDelay = 0;
  const readinessOverride: Partial<Record<'molecules' | 'target' | 'pocket', 'missing' | 'ok'>> = {};
  let refusal: Decision[] | null = null;

  const engines = () => f.engineList(engineOverrides);
  const stamp = () => new Date(Date.UTC(2026, 9, 13, 12, 4, version)).toISOString();

  const defaultDraft = (over: Partial<Draft> = {}): Draft => {
    const ready = engines().filter((e) => e.state === 'ready');
    return f.draftDoc({ id: `d${String(drafts.size + 1).padStart(11, '0')}`, etag: `"v${version}"`, draft_hash: `h${version}`, engines: ready.map((e) => f.draftEngine(e.id)), updated_at: stamp(), ...over });
  };

  if (options.draft !== false) {
    const initial = defaultDraft({ id: 'a1b2c3d4e5f6', name: 'Untitled screen', ...(typeof options.draft === 'object' ? options.draft : {}) });
    drafts.set(initial.id, initial);
  }

  const bump = (doc: Draft, change: Plain): Draft => {
    version += 1;
    const next = applyMergePatch(doc, change) as Draft;
    const saved = { ...next, etag: `"v${version}"`, draft_hash: `h${version}`, updated_at: stamp() };
    drafts.set(saved.id, saved);
    return saved;
  };

  // ---- the Plan of a draft -------------------------------------------------------------------------------------------------------------------

  const answered = (draft: Draft, id: string): Decision['answered_by'] => {
    const a = draft.decisions?.[id];
    return a ? { option: a.option, at: a.at, policy: null, reason: a.reason } : null;
  };

  function planFor(draft: Draft): Plan {
    const used = (draft.engines ?? []).filter((e) => e.use !== false);
    const names = (id: string) => f.engineNameOf(id);
    const skipOption = draft.decisions?.['dec-over-limit']?.option;
    const skipFor = (id: string) => (options.overLimit && (skipOption === 'skip_all' || (skipOption === 'skip_ad' && id === AD)) ? 3 : 0);

    const planEngines = used.map((e, index) => {
      const doc = engines().find((x) => x.id === e.id) as EngineDoc;
      const presets = (doc.presets ?? []) as NonNullable<EngineDoc['presets']>;
      const preset = presets.find((p) => p.id === e.preset);
      const params = (e.params ?? {}) as Plain;
      const diff = Object.entries(params).filter(([k, v]) => JSON.stringify(preset?.values?.[k]) !== JSON.stringify(v)).map(([key, value]) => ({ key, preset: preset?.values?.[key], value }));
      const base = f.planEngine(e.id as f.EngineKey, {
        status: doc.state === 'ready' ? 'ready' : 'not_installed',
        preset: { id: diff.length > 0 || e.preset === 'custom' ? 'custom' : (e.preset as 'balanced'), diff },
        seeds: e.seeds?.length ? e.seeds : [8415],
        replicates: e.replicates ?? 1,
        counts: { will_dock: 1198 - skipFor(e.id), skipped: skipFor(e.id), excluded: 0, changed: 0, needs_decision: 0 },
      });
      const eff = { ...base.effective_params } as Plain;
      const entries = Object.entries(eff) as [string, { value: unknown; provenance: string; label: string; unit: string | null; level: string }][];
      for (const [key, entry] of entries) {
        if (key === 'seed') entry.value = base.seeds[0];
        else if (key in params) {
          entry.value = params[key];
          entry.provenance = 'chosen';
        } else if (preset && key in (preset.values ?? {})) {
          entry.value = (preset.values as Plain)[key];
          entry.provenance = 'preset';
        }
      }
      for (const [key, value] of Object.entries(params)) {
        if (!(key in eff)) eff[key] = { value, provenance: 'chosen', label: key, unit: null, level: 'advanced' };
      }
      base.effective_params = eff as never;
      const rules: Notice[] = [];
      if (e.id === AD) {
        const lsmet = (params.lsmet ?? 'ad') as string;
        const heuristics = params.heuristics ?? true;
        if ((lsmet === 'sd' || lsmet === 'fire') && heuristics !== false) {
          rules.push(
            f.notice('ADG-LS-HEUR', 'blocker', 'Refinement-only local search is blocked while the automatic budget is on.', {
              id: 'rule-heur',
              subject: { kind: 'engine', id: AD },
              evidence: 'engine_docs',
              fixes: [
                {
                  id: 'budget_off',
                  label: 'Switch the automatic budget off and set 2,500,000 evaluations',
                  kind: 'apply',
                  patch: [
                    { op: 'add', path: `/engines/${index}/params/heuristics`, value: false },
                    { op: 'add', path: `/engines/${index}/params/nev`, value: 2500000 },
                  ],
                },
              ],
            }),
          );
        }
        if ((lsmet === 'sd' || lsmet === 'fire') && heuristics === false) rules.push(f.notice('ADG-LS-NOT-DOCKING', 'heads_up', 'Refinement only: finds poses about 2.5 kcal/mol worse on average than docking.', { id: 'rule-notdock' }));
        if (typeof params.nrun === 'number' && params.nrun < 50) rules.push(f.notice('ADG-RUNS-LOW', 'heads_up', 'Fewer than 50 runs with molecules of 10+ free bonds.', { id: 'rule-low' }));
      }
      base.rules = rules;
      return base;
    });

    const decisions: Decision[] = [];
    if (options.overLimit) decisions.push(f.overLimitDecision({ answered_by: answered(draft, 'dec-over-limit') }));
    if (used.some((e) => e.id === 'boltz2')) decisions.push(f.msaDecision({ answered_by: answered(draft, 'dec-msa') }));

    const blockers = planEngines.flatMap((p) => p.rules.filter((n) => n.severity === 'blocker'));
    const open = decisions.filter((d) => d.required && !d.answered_by);
    const sampled = Boolean(options.sampled);
    const remainder = draft.over_limit_remainder ?? null;
    const remainderOpen = sampled && !remainder;
    const canStart = open.length === 0 && blockers.length === 0 && !remainderOpen && used.length > 0;

    const notices: Notice[] = Array.from({ length: options.headsUps ?? 0 }, (_, i) => f.notice(`X-CAUSE-${i}`, 'heads_up', `Heads-up cause number ${i + 1}`, { id: `hu${i}`, group: `cause-${i}` }));
    const adSeed = planEngines[0]?.seeds[0] ?? 8415;
    const label = (e: (typeof planEngines)[number]) => `${names(e.id)} (${e.preset.id === 'custom' ? 'Custom' : f.engineList().find((x) => x.id === e.id)?.presets?.find((p) => p.id === e.preset.id)?.title ?? e.preset.id})`;
    const sentence: Plan['sentence'] = [
      { text: 'Docking ', status: null, ref: null },
      { text: '1,198 molecules', status: 'default', ref: { step: 'molecules', field: 'count' } },
      { text: ' (all free to bend: median 7 free bonds, longest 31) into the pocket of chains A and B of ', status: null, ref: null },
      { text: 'tr.pdb', status: 'chosen', ref: { step: 'target', field: 'receptor' } },
      { text: ' (30.0 × 26.3 × 26.3 Å at 58.99, 58.47, 49.19) with ', status: null, ref: null },
      ...planEngines.flatMap((e, i) => [
        { text: i === 0 ? '' : i === planEngines.length - 1 ? ' and ' : ', ', status: null, ref: null },
        { text: label(e), status: 'chosen' as const, ref: { step: 'engines' as const, field: e.id } },
      ]),
      { text: '. The protein is held rigid. ', status: null, ref: null },
      ...(options.overLimit && skipOption ? [{ text: `Over-limit molecules: ${skipOption === 'skip_all' ? 'skipped everywhere' : 'skipped for AutoDock-GPU'} (your choice). `, status: 'chosen' as const, ref: { step: 'flexibility' as const, field: 'over_limit' } }] : []),
      ...(remainder ? [{ text: `Molecules over the limit found later: ${remainder === 'skip_and_list' ? 'skipped and listed' : remainder === 'fail_visibly' ? 'failed visibly' : 'the screen pauses and asks'} (your choice). `, status: 'chosen' as const, ref: { step: 'flexibility' as const, field: 'remainder' } }] : []),
      { text: 'Seed ', status: null, ref: null },
      { text: String(adSeed), status: draft.engines?.some((e) => e.seeds?.length) ? 'chosen' : 'default', ref: { step: 'engines', field: 'seed' } },
      { text: '.', status: null, ref: null },
    ];

    const hash = `${draft.draft_hash}-i${inputsVersion}`;
    const plan = f.planDoc({
      plan_id: `p${String(++planCounter).padStart(3, '0')}${hash}`.slice(0, 40),
      plan_hash: `${hash}${'0'.repeat(16)}`.slice(0, 16),
      draft_id: draft.id,
      draft_hash: draft.draft_hash,
      can_start: canStart,
      valid: true,
      start_label: options.serverLabels ? '' : '',
      blockers,
      notices,
      decisions,
      engines: planEngines,
      sentence,
      sentence_plain: sentence.map((t) => t.text).join(''),
      readiness: {
        target: { status: readinessOverride.target ?? (draft.target?.receptor_id ? 'ok' : 'missing'), text: 'tr.pdb, chains A and B' },
        pocket: { status: readinessOverride.pocket ?? (draft.pocket?.box ? 'ok' : 'missing'), text: 'Box 30.0 × 26.3 × 26.3 Å' },
        molecules: { status: readinessOverride.molecules ?? (draft.molecules?.library_id ? 'ok' : 'missing'), text: '1,198 molecules' },
        engines: { status: used.length > 0 ? (open.some((d) => d.step === 'engines') ? 'needs_you' : 'ok') : 'missing', text: used.map((e) => names(e.id)).join(' and ') || 'No engine chosen' },
        flexibility: { status: open.some((d) => d.step === 'flexibility') || remainderOpen ? 'needs_you' : 'ok', text: 'All free to bend' },
        disk: { status: 'ok', text: '120 GB free' },
        gpu: { status: 'ok', text: 'RTX 5070 Laptop, 6.9 GB free' },
        network: { status: 'ok', text: 'Not needed' },
      },
      reproducibility: { ...f.planDoc().reproducibility, seeds: Object.fromEntries(planEngines.map((e) => [e.id, e.seeds])) },
    });
    if (sampled) {
      plan.flexibility = { ...plan.flexibility, audit: { status: 'sampled', method: 'stratified_sample', audited: 500, of: 16212, seed: 7, remaining_policy: remainder, job_id: null, seconds: 31 } };
    }
    plan.estimates = estimatesFor(draft, used);
    return plan;
  }

  // A toy cost model, only so that an edit visibly moves the numbers a page prints (the double's, never the product's): the fixture's estimates
  // stay as they are for the default settings, and the search runs and the replicates scale the time, the grid spacing the disk, the padding the
  // GPU memory, each relative to its default.
  function estimatesFor(draft: Draft, used: Draft['engines']): Plan['estimates'] {
    const base = f.planDoc().estimates;
    const adEntry = used.find((e) => e.id === AD);
    const adPreset = (engines().find((e) => e.id === AD)?.presets ?? []).find((p) => p.id === adEntry?.preset);
    const nrun = Number(((adEntry?.params ?? {}) as Plain).nrun ?? (adPreset?.values as Plain | undefined)?.nrun ?? 50);
    const replicates = Math.max(1, used[0]?.replicates ?? 1);
    const kAd = (nrun / 50) * replicates;
    const perBase = base.per_engine as Record<string, { seconds: { low: number; high: number } | null }>;
    const mid = (id: string) => (perBase[id]?.seconds ? (perBase[id].seconds.low + perBase[id].seconds.high) / 2 : 0);
    const share = mid(AD) / Math.max(1, mid(AD) + mid('gnina'));
    const factor = share * kAd + (1 - share) * replicates;
    const scale = (r: { low: number; high: number } | null, k: number) => (r ? { low: r.low * k, high: r.high * k } : null);
    const perEngine = Object.fromEntries(Object.entries(base.per_engine).map(([id, e]) => [id, { ...e, seconds: scale(e.seconds, id === AD ? kAd : replicates) }])) as Plan['estimates']['per_engine'];
    const spacing = draft.pocket?.spacing ?? 0.375;
    const padding = draft.pocket?.padding ?? 4;
    return {
      ...base,
      seconds: scale(base.seconds, factor),
      disk_bytes: Math.round(base.disk_bytes * (0.375 / spacing) ** 3),
      vram_bytes: base.vram_bytes === null ? null : Math.round(base.vram_bytes * (1 + (padding - 4) / 20)),
      per_engine: perEngine,
    };
  }

  const plans = new Map<string, Plan>();
  let last: Plan | null = null;
  const compute = (draft: Draft, whatIf = false): Plan => {
    const plan = planFor(draft);
    plans.set(plan.plan_id, plan);
    // A what-if Plan (an inline draft, asked by Compare) is not the Plan of the draft: `lastPlan()` stays the one the page is showing.
    if (!whatIf) last = plan;
    return plan;
  };

  // ---- the script of a plan (HT12: every edited value appears) ----------------------------------------------------------------------------------

  function scriptFor(plan: Plan): string {
    const lines = ['#!/usr/bin/env bash', `# Ligandry script for plan ${plan.plan_id}`, 'set -euo pipefail'];
    for (const e of plan.engines) {
      const flags = Object.entries(e.effective_params).map(([k, p]) => `--${k} ${typeof p.value === 'boolean' ? (p.value ? 1 : 0) : String(p.value)}`);
      lines.push(`# ${e.name}`, [e.command[0], ...flags].join(' '));
    }
    return lines.join('\n') + '\n';
  }

  // ---- the routes ----------------------------------------------------------------------------------------------------------------------------------

  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const m = (pattern: RegExp) => path.match(pattern);
    let body: unknown = null;
    try {
      body = request.postDataJSON();
    } catch {
      body = request.postData();
    }
    const record = () => requests.push({ method, path, body, headers: request.headers() });

    if (path === '/api/drafts' && method === 'GET') {
      record();
      const rows = [...drafts.values()].filter((d) => (url.searchParams.get('status') ? d.status === url.searchParams.get('status') : true));
      return json(route, 200, { rows, next_cursor: null, total: rows.length, total_is_estimate: false, applied: { sort: '', filter: '', q: '' } });
    }
    if (path === '/api/drafts' && method === 'POST') {
      record();
      const created = defaultDraft({ ...(body as Partial<Draft>), id: `d${String(drafts.size + 1).padStart(11, '0')}` });
      const saved = bump(created, {});
      return json(route, 201, saved, { etag: saved.etag });
    }
    const one = m(/^\/api\/drafts\/([^/]+)$/);
    if (one) {
      record();
      const id = one[1] as string;
      const doc = drafts.get(id);
      if (!doc) return json(route, 404, errorBody('E_NOT_FOUND', 'This draft is not here.'));
      if (method === 'GET') return json(route, 200, doc, { etag: doc.etag });
      if (failing > 0) {
        failing -= 1;
        return failMode === 'network' ? route.abort('failed') : json(route, 500, errorBody('E_INTERNAL', 'Something went wrong inside Ligandry.'));
      }
      const ifMatch = request.headers()['if-match'];
      if (ifMatch !== doc.etag) return json(route, 412, errorBody('E_ETAG', 'This draft changed in another tab.', { current: doc }));
      if (doc.status === 'started') return json(route, 409, errorBody('STARTED', 'This draft was started and can no longer change.'));
      const saved = bump(doc, body as Plain);
      return json(route, 200, saved, { etag: saved.etag });
    }

    if (path === '/api/plan' && method === 'POST') {
      record();
      const payload = body as { draft_id?: string; draft?: Draft };
      const draft = payload.draft_id ? drafts.get(payload.draft_id) : payload.draft;
      if (!draft) return json(route, 404, errorBody('E_NOT_FOUND', 'This draft is not here.'));
      if (planDelay > 0) await new Promise((resolve) => setTimeout(resolve, planDelay));
      return json(route, 200, compute(draft, !payload.draft_id));
    }
    const planOne = m(/^\/api\/plan\/([^/]+)$/);
    if (planOne && method === 'GET') {
      record();
      const plan = plans.get(planOne[1] as string);
      return plan ? json(route, 200, plan) : json(route, 404, errorBody('E_NOT_FOUND', 'This plan is not here.'));
    }

    if (path === '/api/runs' && method === 'POST') {
      record();
      const { plan_id } = body as { plan_id: string };
      const plan = plans.get(plan_id);
      if (!plan) return json(route, 404, errorBody('E_NOT_FOUND', 'This plan is not here.'));
      if (refusal) {
        const decisions = refusal;
        refusal = null;
        return json(route, 409, errorBody('DECISIONS_OPEN', `${decisions.length} decisions to make first`, { current: { decisions } }));
      }
      const draft = drafts.get(plan.draft_id as string) as Draft;
      const fresh = planFor(draft);
      const open = fresh.decisions.filter((d) => d.required && !d.answered_by);
      if (open.length > 0) return json(route, 409, errorBody('DECISIONS_OPEN', `${open.length} decisions to make first`, { current: { decisions: open } }));
      if (fresh.flexibility.audit.status === 'sampled' && !fresh.flexibility.audit.remaining_policy) return json(route, 409, errorBody('DECISIONS_OPEN', '1 decision to make first', { current: { decisions: [] } }));
      if (fresh.plan_hash !== plan.plan_hash) {
        const adopted = compute(draft);
        return json(route, 409, errorBody('PLAN_STALE', 'The plan changed. Review the changes.', {
          current: { plan: adopted, diff: { comparable: true, changes: [{ path: 'receptor.sha256', label: 'the protein file', before: 'c0ffee', after: 'deadbe', text: 'The protein file tr.pdb changed after this plan was made.' }] } },
        }));
      }
      const id = `run${String(runs.length + 1).padStart(9, '0')}`;
      runs.push({ id, plan_id });
      bump(draft, { status: 'started', run_id: id });
      return json(route, 201, { id, plan_id, record_url: `/api/runs/${id}/record`, events_url: `/api/runs/${id}/events` });
    }

    if (path === '/api/export/script' && method === 'POST') {
      record();
      const plan = plans.get((body as { plan_id: string }).plan_id);
      if (!plan) return json(route, 404, errorBody('E_NOT_FOUND', 'This plan is not here.'));
      return route.fulfill({ status: 200, contentType: 'text/plain; charset=utf-8', body: scriptFor(plan) });
    }

    if (path === '/api/engines' && method === 'GET') return json(route, 200, engines());
    const engineOne = m(/^\/api\/engines\/([^/]+)$/);
    if (engineOne && method === 'GET') {
      const doc = engines().find((e) => e.id === engineOne[1]);
      return doc ? json(route, 200, doc) : json(route, 404, errorBody('E_NOT_FOUND', 'There is no such engine.'));
    }
    const schemaOne = m(/^\/api\/engines\/([^/]+)\/schema$/);
    if (schemaOne && method === 'GET') {
      const id = schemaOne[1] as string;
      if (id === AD || id === 'gnina') return json(route, 200, f.engineSchema(id));
      return json(route, 200, { type: 'object', properties: {}, 'x-ligandry': { presets: [], groups: [], rules: [], managed: [] } });
    }
    // The server's own defaults (4.25): the page holds none, so every spec that shows a default needs them.
    if (path === '/api/defaults' && method === 'GET') return json(route, 200, f.defaultsDoc());
    if (path === '/api/consensus/presets' && method === 'GET') return json(route, 200, f.consensusPresets());
    if (path === '/api/devices' && method === 'GET') {
      return json(route, 200, {
        cpu: { affinity: 16, suggested_gnina_cpu: 8, threads: 16 },
        devices: [{ id: 'gpu-0', index: 0, name: 'RTX 5070 Laptop', memory_mb: 8192, memory_free_mb: 7065, driver: '575', compute_cap: '12.0', power_w: null, source: 'nvidia-smi', temperature_c: null, unavailable_reason: null, utilisation_pct: 2, uuid: null, allowed: true, index_for: { [AD]: 1, gnina: 0 } }],
        index_base: { [AD]: 1, gnina: 0 },
        sampled_at: stamp(),
      });
    }
    return route.fallback();
  });

  return {
    requests,
    drafts,
    runs,
    invalidateInputs: () => {
      inputsVersion += 1;
    },
    saveFromOtherTab: (patch) => {
      const first = [...drafts.values()][0] as Draft;
      return bump(first, patch);
    },
    failSaves: (count, mode = 'network') => {
      failing = count;
      failMode = mode;
    },
    setEngineState: (id, doc) => {
      engineOverrides[id] = { ...(engineOverrides[id] ?? {}), ...doc };
    },
    find: (method, pathPart) => requests.filter((r) => r.method === method && r.path.includes(pathPart)),
    lastPlan: () => last,
    delayPlans: (ms) => {
      planDelay = ms;
    },
    setReadiness: (key, status) => {
      readinessOverride[key] = status;
    },
    refuseNextStart: (decisions) => {
      refusal = decisions;
    },
  };
}
