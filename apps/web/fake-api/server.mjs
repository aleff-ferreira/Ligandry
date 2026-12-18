#!/usr/bin/env node
// The fake API (UX_SPEC 10.2, 10.3 rule 5, 13.1): a dependency-free Node server that answers every P0 endpoint of
// docs/API_CONTRACT.md with canned data, so every web stream can build and every journey can be driven by Playwright
// before the Python side exists. It is a test double, never a second implementation: it holds no rules, it replays
// recorded shapes.
//
//   node fake-api/server.mjs [--port 8001] [--static ../../ligandry/web] [--host HF02] [--state ready] [--fault disk_full]
//
// Scenario selectors (the three that every fixture needs), read from the query string of any request, then kept in
// cookies so the single-page app inherits them on its own calls:
//   ?host=HF01..HF14   the simulated machine (e2e/fixtures/hosts/HF##.json is the one source, UX_SPEC 3.12)
//   ?state=<scenario>  which situation the server is in (data/scenarios.mjs; it decides the Home rule of 2.5)
//   ?fault=a,b         injected failures (data/scenarios.mjs FAULTS)
// `POST /__fake/select {host,state,fault}` switches them at runtime and `GET /__fake/state` reports them.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { FAULTS, SCENARIOS, scenario } from './data/scenarios.mjs';
import { hostFixture, hostIds, systemDoc, statusDoc, devicesDoc, networkDoc, storageDoc, preflightDoc, profilesDoc, componentsDoc, doctorReport } from './data/system.mjs';
import { enginesList, engineDoc, engineSchema, engineHealth, consensusPresets, messagesDoc } from './data/engines.mjs';
import { installPlan, installState, installTimeline } from './data/install.mjs';
import { samplesDoc, receptorsPage, receptorDoc, librariesPage, libraryDoc, libraryLigands, draftDoc, planDoc, planLigands, planLigandAudit, settingsDoc, policiesDoc, homeDoc } from './data/screens.mjs';
import { validityDoc, validityReference } from './data/validity.mjs';
import { aggregatesDoc } from './data/aggregates.mjs';
import { defaultsDoc } from './data/defaults.mjs';
import { capabilities as cabsCapabilities, cancelStudy, deleteStudy, estimateRequest, fileOf, jobDoc, jobEvents, jobIdOf, listStudies, modelTarget, publicStudy, resultOf, structureOfTarget, studyDoc, studyName, studyOfJob, startStudy, summaryOf } from './data/cabs.mjs';
import { hold, hostedRoutes, screenEstimate } from './data/hosted.mjs';
import { registerTarget } from './data/screens.mjs';
import { runsPage, runDoc, runTimeline, resultsPage, resultSummary, moleculeDoc, posesDoc, poseContactsDoc, poseMeta, poseFile, receptorFile, recordDoc, receiptsDoc, ledgerPage, compareDoc, exportJob, exportPreviewDoc, exportScriptText, runLog, campaignsListDoc, campaignPreflightDoc, createCampaignDoc, campaignDetailDoc, rescoresListDoc, createRescoreDoc, runReportHtml } from './data/runs.mjs';

const here = resolve(fileURLToPath(import.meta.url), '..');
const repoRoot = resolve(here, '../../..');
const VERSION = JSON.parse(readFileSync(resolve(here, '../package.json'), 'utf8')).version;

// ---- arguments ---------------------------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback;
};
const PORT = Number(arg('port', process.env.FAKE_API_PORT ?? 8001));
// Relative to the working directory, so `--static ../../ligandry/web` from apps/web means the build output.
const STATIC_DIR = arg('static', null) ? resolve(process.cwd(), arg('static')) : null;
const DEFAULTS = {
  host: arg('host', 'HF02'),
  state: arg('state', 'ready'),
  fault: arg('fault', ''),
};

// ---- small http helpers ------------------------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.pdb': 'chemical/x-pdb',
  '.sdf': 'chemical/x-mdl-sdfile',
  '.pdbqt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
};

function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k) out[k] = decodeURIComponent(v.join('='));
  }
  return out;
}

/** The scenario of this request: query wins, then the cookies the first page load set, then the command line. */
function selection(req, url) {
  const c = cookies(req);
  // The gateway's own lists take a `state` filter of their own (`/api/submissions?state=open`): on those paths the query is not a scenario.
  const ownQuery = /^\/api\/(submissions|operator)(\/|$)/.test(url.pathname);
  const pick = (name) => (ownQuery ? null : url.searchParams.get(name)) ?? req.headers[`x-ligandry-${name}`] ?? c[`lg_${name}`] ?? DEFAULTS[name];
  const host = hostIds().includes(pick('host')) ? pick('host') : DEFAULTS.host;
  const state = SCENARIOS[pick('state')] ? pick('state') : DEFAULTS.state;
  const faults = String(pick('fault') ?? '')
    .split(',')
    .map((f) => f.trim())
    .filter((f) => FAULTS.includes(f));
  // A stable id per browser (not per session): a test can set its appearance before it signs in, and two windows of
  // the same browser share one settings document the way they would on the real server.
  const client = c.lg_client ?? Math.random().toString(16).slice(2, 10);
  return { host, state, faults, sid: c.ligandry_sid ?? null, client, clientIsNew: !c.lg_client };
}

function setSelectionCookies(res, sel) {
  const parts = [
    `lg_client=${sel.client}; Path=/; SameSite=Strict`,
    `lg_host=${sel.host}; Path=/; SameSite=Strict`,
    `lg_state=${sel.state}; Path=/; SameSite=Strict`,
    `lg_fault=${sel.faults.join(',')}; Path=/; SameSite=Strict`,
  ];
  const existing = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', [...(Array.isArray(existing) ? existing : existing ? [existing] : []), ...parts]);
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-ligandry-request-id': Math.random().toString(16).slice(2, 10),
    ...headers,
  });
  res.end(payload);
}

/** The one error object of API_CONTRACT 1.2: `detail` for the legacy clients, `error` for the interface. */
function fail(res, status, code, { title, cause = null, effect = null, fixes = [], raw = null, subject = null, current = undefined, fields = undefined } = {}) {
  const error = {
    code,
    severity: status >= 500 ? 'failure' : status === 409 || status === 412 ? 'blocker' : 'failure',
    title: title ?? code,
    cause,
    effect,
    fixes,
    raw,
    subject,
    request_id: Math.random().toString(16).slice(2, 10),
    ...(fields ? { fields } : {}),
  };
  send(res, status, { detail: error.title, error, ...(current === undefined ? {} : { current }) });
}

/** The optional pose-validity component is not installed (contract 9.6): the 503 with its install fix. */
function validityMissing(res) {
  return fail(res, 503, 'E_VALIDITY_TOOL_MISSING', {
    title: 'The pose-validity tool is not installed.',
    cause: 'pose-validity not found: install it with `ligandry install --with pose-validity`',
    effect: 'Nothing was changed. Results, rankings and exports are not affected.',
    fixes: [{ id: 'install', label: 'Install the pose-validity checks', kind: 'install', component: 'pose-validity' }],
    subject: { kind: 'ligand', id: 'molecule' },
  });
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

// ---- server-sent events ------------------------------------------------------------------------------------------
/**
 * Replays a timeline as a v2 stream (API_CONTRACT 1.6): `id: <epoch>.<seq>`, `event: <type>`, a keepalive comment
 * every 15 s, `reset` when the asked-for position was evicted, `end` when nothing is left, and the response closed
 * right after a terminal event. `?after=` and `Last-Event-ID` both resume.
 */
function stream(req, res, url, events, { epoch = 1, stepMs = 120 } = {}) {
  const lastEventId = req.headers['last-event-id'];
  const fromHeader = lastEventId ? Number(String(lastEventId).split('.').pop()) : null;
  const after = Number(url.searchParams.get('after') ?? (fromHeader ?? -1));
  const askedEpoch = Number(url.searchParams.get('epoch') ?? epoch);
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  const write = (event) => {
    res.write(`id: ${epoch}.${event.seq}\n`);
    res.write(`event: ${event.type}\n`);
    res.write(`data: ${JSON.stringify({ ...event, epoch, v: 2 })}\n\n`);
  };
  const last = events[events.length - 1];
  if (askedEpoch !== epoch) {
    res.write(`id: ${epoch}.${after}\nevent: reset\ndata: ${JSON.stringify({ type: 'reset', seq: after, as_of: after, epoch, v: 2 })}\n\n`);
  }
  if (last && after >= last.seq) {
    res.write(`id: ${epoch}.${last.seq}\nevent: end\ndata: ${JSON.stringify({ type: 'end', seq: last.seq, epoch, v: 2 })}\n\n`);
    res.end();
    return;
  }
  const pending = events.filter((e) => e.seq > after);
  const keepalive = setInterval(() => res.write(': keepalive\n\n'), 15_000);
  let i = 0;
  const tick = () => {
    if (res.writableEnded) return;
    const event = pending[i++];
    if (!event) {
      clearInterval(keepalive);
      res.end();
      return;
    }
    write(event);
    if (['run.finished', 'install.finished', 'job.finished', 'plan.audit.finished'].includes(event.type)) {
      clearInterval(keepalive);
      res.end();
      return;
    }
    timer = setTimeout(tick, stepMs);
  };
  let timer = setTimeout(tick, 10);
  req.on('close', () => {
    clearTimeout(timer);
    clearInterval(keepalive);
  });
}

// ---- static files (the built interface, so Playwright drives the real bundle) -------------------------------------
function serveStatic(req, res, url) {
  if (!STATIC_DIR) return false;
  const pathname = decodeURIComponent(url.pathname);
  const candidate = resolve(join(STATIC_DIR, pathname));
  if (!candidate.startsWith(STATIC_DIR)) return false;
  if (existsSync(candidate) && statSync(candidate).isFile()) {
    const ext = extname(candidate);
    const immutable = /-[A-Za-z0-9_]{8,}\./.test(candidate);
    res.writeHead(200, {
      'content-type': MIME[ext] ?? 'application/octet-stream',
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    createReadStream(candidate).pipe(res);
    return true;
  }
  // SPA fallback: every unknown non-API path is the page (UX_SPEC 2.3, tests/test_web_hosting.py).
  const index = join(STATIC_DIR, 'index.html');
  if (!pathname.startsWith('/api/') && existsSync(index)) {
    res.writeHead(200, { 'content-type': MIME['.html'], 'cache-control': 'no-cache' });
    res.end(readFileSync(index));
    return true;
  }
  return false;
}

function repoFile(res, relative, contentType) {
  const path = resolve(repoRoot, relative);
  if (!existsSync(path)) return fail(res, 404, 'E_NOT_FOUND', { title: `no fixture at ${relative}` });
  const bytes = relative.endsWith('.gz') ? gunzipSync(readFileSync(path)) : readFileSync(path);
  res.writeHead(200, { 'content-type': contentType, 'cache-control': 'no-store' });
  res.end(bytes);
}

// ---- routes -------------------------------------------------------------------------------------------------------
const started = Date.now();
const receptorStore = new Map();
const prepareJobs = new Map();
const redockJobs = new Map();
const protonationAnalyses = new Map();

function buildFakeProtonation(body = {}) {
  const name = String(body.name || 'Ligand');
  const ph = Number(body.ph ?? 7.4);
  const lower = Number(body.lower ?? 0);
  const upper = Number(body.upper ?? 14);
  const step = Number(body.step ?? 0.5);
  const points = [ph === 7.5 ? 7.5 : ph];
  if (!points.includes(7.5)) points.push(7.5);
  points.sort((a, b) => a - b);
  const phIndex = points.indexOf(ph);
  const basisReq = body.population_basis ?? 'auto';
  const measured = Array.isArray(body.measured_pkas) ? body.measured_pkas : [];
  const rawMacro = [
    { from_charge: 0, to_charge: -1, pka: 5.33, source: 'model' },
    { from_charge: -1, to_charge: -2, pka: 8.85, source: 'model' },
  ];
  let macro = rawMacro;
  let basisId = 'model';
  let mixedScale = false;
  let reference = null;
  if (basisReq === 'custom' && measured.length > 0) {
    basisId = 'custom';
    const byPair = new Map(rawMacro.map((m) => [`${m.from_charge}:${m.to_charge}`, { ...m }]));
    for (const s of measured) {
      byPair.set(`${s.from_charge}:${s.to_charge}`, {
        from_charge: Number(s.from_charge),
        to_charge: Number(s.to_charge),
        pka: Number(s.pka),
        ...(s.sd != null ? { sd: Number(s.sd) } : {}),
        source: 'measurement',
      });
    }
    macro = [...byPair.values()].sort((a, b) => b.from_charge - a.from_charge);
    mixedScale = macro.some((m) => m.source === 'measurement') && macro.some((m) => m.source === 'model');
    const first = [...measured].sort((a, b) => Number(b.from_charge) - Number(a.from_charge))[0];
    reference = {
      name,
      pka: Number(first.pka),
      sd: first.sd != null ? Number(first.sd) : null,
      from_charge: Number(first.from_charge),
      to_charge: Number(first.to_charge),
      measured_steps: measured,
      conditions: body.measurement_conditions || 'User-supplied measurement',
      source: body.measurement_source || null,
      url: typeof body.measurement_source === 'string' && /^https?:\/\//.test(body.measurement_source) ? body.measurement_source : null,
      site_order: Array.isArray(body.site_order) ? body.site_order : null,
      mixed_scale: mixedScale,
    };
  }
  const popsFor = (charge) =>
    points.map((p) => {
      const pka1 = macro[0]?.pka ?? 5.33;
      const pka2 = macro[1]?.pka ?? 8.85;
      const w0 = 1;
      const w1 = 10 ** (p - pka1);
      const w2 = 10 ** (2 * p - pka1 - pka2);
      const sum = w0 + w1 + w2;
      if (charge === 0) return w0 / sum;
      if (charge === -1) return w1 / sum;
      return w2 / sum;
    });
  const prefix = basisId === 'custom' ? 'c0' : 'a0';
  const pkaDigits = String(Math.abs(Math.round((macro[0]?.pka ?? 5.33) * 100))).padStart(6, '0');
  const id = (prefix + pkaDigits).padEnd(24, '0').slice(0, 24);
  const states = [
    { id: '1'.repeat(16), smiles: body.structure || 'Oc1ccccc1O', charge: 0, supplied: true, changes: [], populations: popsFor(0) },
    { id: '2'.repeat(16), smiles: 'Oc1ccccc1[O-]', charge: -1, supplied: false, changes: [{ atom: 1, element: 'O', site: null, before_h: 1, after_h: 0, before_q: 0, after_q: -1 }], populations: popsFor(-1) },
    { id: '3'.repeat(16), smiles: '[O-]c1ccccc1[O-]', charge: -2, supplied: false, changes: [{ atom: 1, element: 'O', site: null, before_h: 1, after_h: 0, before_q: 0, after_q: -1 }, { atom: 8, element: 'O', site: null, before_h: 1, after_h: 0, before_q: 0, after_q: -1 }], populations: popsFor(-2) },
  ];
  const doc = {
    id,
    name,
    ph: points[phIndex] ?? ph,
    points,
    range: { lower, upper, step },
    parent_smiles: body.structure || 'Oc1ccccc1O',
    supplied_id: '1'.repeat(16),
    states,
    coverage: points.map(() => 1),
    returned: points.map(() => states.length),
    rejected: 0,
    state_cap: 128,
    source: null,
    site_pkas: [{ atom: 1, element: 'O', site: null, kind: 'acid', pka: 5.33, hbond: false }],
    macro,
    reference,
    method: {
      predictor: 'pKasso',
      version: '0.6.5',
      model: 'MolGpKa',
      rdkit: '2024.03.5',
      torch: '2.5.0',
      population_basis: {
        id: basisId,
        raw_macro: rawMacro,
        conditional_ph: Number(body.conditional_ph ?? 7.5),
        mixed_scale: mixedScale,
        conditions: reference?.conditions ?? null,
        source: reference?.source ?? null,
        site_order: reference?.site_order ?? null,
        reference: reference ?? undefined,
      },
    },
  };
  protonationAnalyses.set(id, doc);
  return doc;
}

function getClientReceptor(sc, client, id) {
  const key = `${client}:${id}`;
  if (receptorStore.has(key)) return receptorStore.get(key);
  const base = receptorDoc(sc, id);
  if (!base) return null;
  const copy = structuredClone(base);
  const keptChains = Array.isArray(copy.chains) ? copy.chains.filter((c) => c.keep !== false).map((c) => c.id) : [];
  copy.version = 1;
  copy.choices = {
    chains: keptChains,
    model: copy.model_chosen ?? 1,
    altloc: 'highest_occupancy',
    waters: typeof copy.waters === 'object' && copy.waters ? copy.waters.choice : 'remove',
    additives: {},
    hetero: {},
    nonstandard: {},
    ph: copy.ph ?? 7.4,
    histidines: {},
  };
  if (Array.isArray(copy.hetero)) {
    copy.hetero = copy.hetero.filter((h) => !h.chain || keptChains.includes(h.chain));
  }
  if (Array.isArray(copy.histidines)) {
    copy.histidines = copy.histidines.filter((h) => !h.chain || keptChains.includes(h.chain));
  }
  copy.prepared_state = copy.prepared ? { state: 'done', text: null, error: null, job_id: null } : { state: 'none', text: null, error: null, job_id: null };
  receptorStore.set(key, copy);
  return copy;
}

async function api(req, res, url, sel) {
  const p = url.pathname;
  const q = url.searchParams;
  const method = req.method ?? 'GET';
  const sc = scenario(sel);
  const match = (pattern) => {
    const names = [];
    const rx = new RegExp(
      `^${pattern.replace(/\{(\w+)\}/g, (_, name) => {
        names.push(name);
        return '([^/]+)';
      })}$`,
    );
    const m = p.match(rx);
    if (!m) return null;
    return Object.fromEntries(names.map((name, i) => [name, decodeURIComponent(m[i + 1])]));
  };
  const is = (m, pattern) => (method === m ? match(pattern) : null);

  // ---- session, system, status (contract 4.1 to 4.4) -------------------------------------------------------------
  if (is('GET', '/api/health')) return send(res, 200, { status: 'ok', version: VERSION, web: STATIC_DIR ? 'built' : 'missing', uptime_s: (Date.now() - started) / 1000 });
  if (is('POST', '/api/session')) {
    const body = await readJson(req);
    if (sc.faults.includes('token_used')) return fail(res, 401, 'E_NOT_SIGNED_IN', { title: 'This window is not signed in.' });
    res.setHeader('Set-Cookie', `ligandry_sid=${(body.token ?? 'fake').slice(0, 32)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`);
    return send(res, 201, { ok: true, signed_in: true, expires_at: new Date(Date.now() + 2592000_000).toISOString(), lan_enabled: false, version: VERSION });
  }
  if (is('DELETE', '/api/session')) return send(res, 200, { ok: true, signed_in: false, stopping: true });
  if (sc.faults.includes('no_session') && !sel.sid && p !== '/api/messages') {
    return fail(res, 401, 'E_NOT_SIGNED_IN', { title: 'This window is not signed in.' });
  }
  if (is('GET', '/api/system')) return send(res, 200, systemDoc(sc, VERSION));
  if (is('POST', '/api/system/update-check')) {
    if (sc.faults.includes('net_down')) return fail(res, 409, 'E_OFFLINE', { title: 'GitHub Releases could not be reached to check for updates.' });
    return send(res, 200, {
      current_version: VERSION,
      latest_version: VERSION,
      tag_name: `v${VERSION}`,
      update_available: false,
      published_at: '2026-11-11T00:00:00Z',
      html_url: 'https://github.com/aleff-ferreira/Ligandry/releases',
      wheel_url: null,
      sha256_url: null,
      checked_at: new Date().toISOString(),
      note: null,
    });
  }
  if (is('GET', '/api/status')) return send(res, 200, statusDoc(sc));
  if (is('GET', '/api/devices')) return send(res, 200, devicesDoc(sc));
  if (is('GET', '/api/network')) return send(res, 200, networkDoc(sc));
  if (is('POST', '/api/network/test')) return send(res, 200, networkDoc(sc).hosts ? { hosts: networkDoc(sc).hosts } : { hosts: [] });
  if (is('GET', '/api/storage')) return send(res, 200, storageDoc(sc));
  if (is('GET', '/api/messages')) return send(res, 200, messagesDoc(repoRoot, q.get('domain')), { 'cache-control': 'max-age=300' });
  if (is('GET', '/api/defaults')) return send(res, 200, defaultsDoc(sc));
  if (is('GET', '/api/settings')) return send(res, 200, settingsDoc(sc, undefined, sel.client));
  if (is('PUT', '/api/settings')) {
    const patch = await readJson(req);
    return send(res, 200, settingsDoc(sc, patch, sel.client));
  }
  if (is('GET', '/api/settings/policies')) return send(res, 200, policiesDoc(sc));
  if (is('GET', '/api/home')) {
    if (sc.faults.includes('home_down')) return fail(res, 500, 'E_INTERNAL', { title: 'Something unexpected happened', cause: 'The fake API was asked for the home_down fault.' });
    return send(res, 200, homeDoc(sc, sel.client));
  }
  // The notices bell lists every item that is not snoozed (H3): in the fake, Home's own list is that whole list (it never holds more than three). Resetting the snoozes brings none back here.
  if (is('GET', '/api/home/attention')) return send(res, 200, { items: homeDoc(sc, sel.client).attention });
  if (is('DELETE', '/api/home/attention/snoozes')) return send(res, 200, { ok: true, cleared: 0 });
  {
    const m = is('POST', '/api/home/attention/{id}/snooze');
    if (m) {
      const item = homeDoc(sc, sel.client).attention.find((a) => a.id === m.id);
      if (item?.blocking) return fail(res, 409, 'BLOCKING', { title: 'This one cannot be snoozed.', cause: 'It blocks what you asked for.' });
      return send(res, 200, { ok: true, snoozed_until: new Date(Date.now() + 7 * 86400_000).toISOString() });
    }
  }

  // ---- preflight, profiles, components, install (contract 4.5 to 4.13) ------------------------------------------
  if (is('GET', '/api/preflight') || is('POST', '/api/preflight/recheck')) return send(res, 200, preflightDoc(sc));
  if (is('GET', '/api/profiles')) return send(res, 200, profilesDoc(sc));
  if (is('GET', '/api/components')) return send(res, 200, componentsDoc(sc));
  if (is('POST', '/api/install/plan')) {
    const body = await readJson(req);
    return send(res, 200, installPlan(sc, body));
  }
  if (is('POST', '/api/install')) {
    const body = await readJson(req);
    return send(res, 202, { install_id: 'inst01', status: 'running', events_url: '/api/install/inst01/events', selected: body.components ?? [], dry_run: Boolean(body.dry_run) });
  }
  if (is('GET', '/api/install/current')) return send(res, 200, { install: installState(sc) });
  {
    const m = is('GET', '/api/install/{id}/events');
    if (m) return stream(req, res, url, installTimeline(sc), { stepMs: 120 });
  }
  {
    const m = is('GET', '/api/install/{id}/log');
    if (m) return send(res, 200, { lines: installTimeline(sc).filter((e) => e.type === 'step.log').flatMap((e) => e.lines), offset: 0, total: 0 });
  }
  {
    const m = is('GET', '/api/install/{id}');
    if (m) return send(res, 200, installState(sc) ?? { id: m.id, status: 'done' });
  }
  for (const action of ['pause', 'resume', 'cancel', 'retry-step', 'skip', 'cleanup']) {
    const m = is('POST', `/api/install/{id}/${action}`);
    if (m) return send(res, 200, { ok: true, install_id: m.id, action });
  }

  // ---- engines, doctor, jobs (contract 4.14 to 4.21) -------------------------------------------------------------
  if (is('GET', '/api/engines')) return send(res, 200, enginesList(sc));
  {
    const m = is('GET', '/api/engines/{id}/schema');
    if (m) {
      const doc = engineSchema(sc, m.id);
      return doc ? send(res, 200, doc) : fail(res, 404, 'E_NOT_FOUND', { title: `There is no engine with the id ${m.id}.` });
    }
  }
  {
    const m = is('GET', '/api/engines/{id}/health');
    if (m) {
      const doc = engineHealth(sc, m.id);
      return doc ? send(res, 200, doc) : fail(res, 404, 'E_NOT_FOUND', { title: `There is no engine with the id ${m.id}.` });
    }
  }
  for (const [m2, action] of [['POST', 'selftest'], ['POST', 'probe-limits']]) {
    const m = is(m2, `/api/engines/{id}/${action}`);
    if (m) return send(res, 202, { job_id: `job-${action}`, kind: action === 'selftest' ? 'engine.selftest' : 'engine.probe_limits', status: 'running', events_url: `/api/jobs/job-${action}/events`, result_url: `/api/engines/${m.id}` });
  }
  {
    const m = is('GET', '/api/engines/{id}');
    if (m) {
      const doc = engineDoc(sc, m.id);
      return doc ? send(res, 200, doc) : fail(res, 404, 'E_NOT_FOUND', { title: `There is no engine with the id ${m.id}.` });
    }
  }
  if (is('POST', '/api/doctor')) return send(res, 202, { job_id: 'job-doctor', kind: 'doctor', status: 'running', events_url: '/api/jobs/job-doctor/events', result_url: '/api/doctor/report' });
  if (is('GET', '/api/doctor/report')) return send(res, 200, doctorReport(sc));
  if (is('GET', '/api/consensus/presets')) return send(res, 200, consensusPresets());
  // ---- CABS-flex (API_CONTRACT 10A) ---------------------------------------------------------------------------------------------------------------
  const cabsLookup = (id) => receptorDoc(sc, id);
  const cabsRefusal = (error) => fail(res, error.status ?? 422, error.code ?? 'E_VALIDATION', { title: error.title, effect: 'Nothing was changed.', fields: error.fields });
  if (is('GET', '/api/cabs/capabilities')) return send(res, 200, cabsCapabilities(sc));
  if (is('POST', '/api/cabs/estimate')) {
    const out = estimateRequest(await readJson(req), sc, cabsLookup);
    return out.error ? cabsRefusal(out.error) : send(res, 200, out.estimate);
  }
  if (is('GET', '/api/cabs/studies')) return send(res, 200, listStudies(q));
  if (is('POST', '/api/cabs/studies')) {
    const caps = cabsCapabilities(sc);
    if (!caps.ready) return fail(res, 503, 'E_CABS_TOOL_MISSING', { title: caps.reason?.title ?? 'CABS-flex is not installed.', cause: caps.reason?.cause, effect: 'Nothing was changed.', fixes: caps.fixes });
    const body = await readJson(req);
    const out = estimateRequest(body, sc, cabsLookup);
    if (out.error) return cabsRefusal(out.error);
    // A tester's request is held for the operator: 202 with the submission in place of the job. An operator's is not.
    const held = hold(sc, { kind: `cabs.${out.plan.kind}`, title: studyName(out.plan, body.name), summary: out.estimate.summary, estimate: out.estimate, plan: out.plan });
    if (held) return send(res, 202, held);
    const study = startStudy(out.plan, out.estimate, body.name);
    return send(res, 202, { job_id: jobIdOf(study.id), kind: `cabs.${study.kind}`, status: 'running', events_url: `/api/jobs/${jobIdOf(study.id)}/events`, result_url: `/api/cabs/studies/${study.id}`, study_id: study.id, study: summaryOf(study) });
  }
  {
    const file = method === 'GET' ? p.match(/^\/api\/cabs\/studies\/([^/]+)\/files\/(.+)$/) : null;
    if (file) {
      const name = decodeURIComponent(file[2]);
      const text = fileOf(decodeURIComponent(file[1]), name);
      if (text === null) return fail(res, 404, 'E_NOT_FOUND', { title: 'There is no such file in this study.' });
      const attachment = q.get('download') === '1' ? { 'content-disposition': `attachment; filename="cabs-${file[1].slice(0, 6)}-${name.split('/').pop()}"` } : {};
      return send(res, 200, text, { 'content-type': name.endsWith('.tsv') ? 'text/tab-separated-values' : 'chemical/x-pdb', ...attachment });
    }
  }
  {
    const m = is('GET', '/api/cabs/studies/{id}/result');
    if (m) {
      const study = studyDoc(m.id);
      if (!study) return fail(res, 404, 'E_NOT_FOUND', { title: 'There is no such study.' });
      if (study.status !== 'done') return fail(res, 409, 'E_CABS_NO_RESULT', { title: 'This study has no result yet.', cause: `Its status is ${study.status}.`, effect: 'Nothing was changed.' });
      return send(res, 200, resultOf(m.id));
    }
  }
  {
    const m = is('POST', '/api/cabs/studies/{id}/cancel');
    if (m) {
      const study = studyDoc(m.id);
      if (!study) return fail(res, 404, 'E_NOT_FOUND', { title: 'There is no such study.' });
      if (study.status !== 'running' && study.status !== 'queued') return fail(res, 409, 'E_CONFLICT', { title: 'This study is not running.', cause: `Its status is ${study.status}.`, effect: 'Nothing was changed.' });
      cancelStudy(m.id);
      return send(res, 202, { state: 'stopping', message: 'CABS-flex is being stopped. Nothing of the unfinished run is kept.' });
    }
  }
  {
    const m = is('DELETE', '/api/cabs/studies/{id}');
    if (m) {
      const study = studyDoc(m.id);
      if (!study) return fail(res, 404, 'E_NOT_FOUND', { title: 'There is no such study.' });
      if (study.status === 'running' || study.status === 'queued') return fail(res, 409, 'E_CONFLICT', { title: 'Stop this study before deleting it.', effect: 'Nothing was changed.' });
      return send(res, 200, deleteStudy(m.id));
    }
  }
  {
    const m = method === 'POST' ? p.match(/^\/api\/cabs\/studies\/([^/]+)\/models\/(\d+)\/target$/) : null;
    if (m) {
      const out = modelTarget(decodeURIComponent(m[1]), Number(m[2]), registerTarget);
      return out.error ? fail(res, out.error.status, out.error.code, { title: out.error.title, effect: 'Nothing was changed.' }) : send(res, 201, receptorDoc(sc, out.doc.id));
    }
  }
  {
    const m = is('GET', '/api/cabs/studies/{id}');
    if (m) {
      const study = studyDoc(m.id);
      return study ? send(res, 200, publicStudy(study)) : fail(res, 404, 'E_NOT_FOUND', { title: 'There is no such study.' });
    }
  }
  // The job of a study: its document and its events, as any job's.
  {
    const m = is('GET', '/api/jobs/{id}/events');
    if (m && studyOfJob(m.id)) return stream(req, res, url, jobEvents(m.id), { stepMs: 1000 });
  }
  {
    const m = is('GET', '/api/jobs/{id}');
    if (m && studyOfJob(m.id)) {
      const doc = jobDoc(m.id);
      return doc ? send(res, 200, doc) : fail(res, 404, 'E_JOB_GONE', { title: 'The server has no such job.' });
    }
  }
  // ---- the hosted workstation: the gateway's own endpoints (only in the hosted scenarios; a local program has none of them) -----------------------------
  if (await hostedRoutes({ sc, is, q, res, readBody: () => readJson(req), send, fail })) return undefined;

  {
    const m = is('GET', '/api/jobs/{id}/events');
    if (m) return stream(req, res, url, [
      { seq: 0, ts: new Date().toISOString(), scope: 'job', type: 'job.started', job_id: m.id, kind: 'doctor', started_at: new Date().toISOString(), cancellable: true },
      { seq: 1, ts: new Date().toISOString(), scope: 'job', type: 'job.progress', job_id: m.id, kind: 'doctor', phase: 'checking', done: 1, total: 6, indeterminate: false, elapsed_s: 1, eta_s: 5, label: 'Checking this computer' },
      { seq: 2, ts: new Date().toISOString(), scope: 'job', type: 'job.finished', job_id: m.id, kind: 'doctor', status: 'finished', result_ref: null, error: null, duration_s: 4 },
    ]);
  }
  {
    const m = is('GET', '/api/jobs/{id}');
    if (m) {
      const pj = prepareJobs.get(m.id);
      if (pj) {
        pj.polls += 1;
        if (!pj.finished && (Date.now() - pj.createdAt >= 150 || pj.polls >= 2)) {
          pj.finished = true;
          const doc = getClientReceptor(sc, pj.client, pj.targetId);
          if (doc) {
            doc.version = (doc.version ?? 1) + 1;
            doc.etag = `"${doc.id}-${doc.version}"`;
            doc.updated_at = new Date().toISOString();
            doc.prepare_job = null;
            doc.prepared_state = { state: 'done', text: null, error: null, job_id: null };
            doc.prepared = {
              ok: true,
              at: doc.updated_at,
              sha256: `${doc.sha256.slice(0, 56)}${String(doc.version).padStart(8, '0')}`,
              actions: [`added hydrogens at pH ${doc.ph}`],
              text: `Prepared protein sha256 ${doc.sha256.slice(0, 8)}...`,
            };
            if (Array.isArray(doc.histidines)) {
              doc.histidines = doc.histidines.map((h) => (h.id === 'M:222' ? { ...h, propka: 'HID' } : h));
            }
          }
        }
        return send(res, 200, {
          job_id: m.id,
          id: m.id,
          kind: 'receptor.prepare',
          title: `Preparing ${pj.targetId}`,
          status: pj.finished ? 'finished' : 'running',
          events_url: `/api/jobs/${m.id}/events`,
          result_url: `/api/receptors/${pj.targetId}`,
          created_at: new Date(pj.createdAt).toISOString(),
          started_at: new Date(pj.createdAt).toISOString(),
          finished_at: pj.finished ? new Date().toISOString() : null,
          progress: { phase: 'preparing', done: pj.finished ? 1 : 0, total: 1, indeterminate: false, elapsed_s: 0.2 },
          result_ref: pj.finished ? { kind: 'target', id: pj.targetId } : null,
          error: null,
          last_event_seq: pj.finished ? 2 : 0,
          epoch: 1,
          cancellable: false,
        });
      }
      const rj = redockJobs.get(m.id);
      if (rj) {
        rj.polls += 1;
        if (!rj.finished && (Date.now() - rj.createdAt >= 100 || rj.polls >= 1)) {
          rj.finished = true;
          const doc = getClientReceptor(sc, rj.client, rj.targetId);
          if (doc) {
            doc.redock = {
              run_id: `run-redock-${rj.targetId}`,
              pose_id: 'redock01-1',
              rmsd_A: { state: 'value', value: 1.14, unit: 'Å', direction: 'lower_better', basis: 'redock:symmetry_rmsd' },
              threshold_A: { value: 2.0, source: 'Pose redocking standard (< 2.0 Å)' },
              pass: true,
              seconds: 1.2,
              engine: rj.engine,
              sentence: `Re-docked ${rj.refLabel} with ${rj.engine}: top pose RMSD is 1.14 Å (within the 2 Å standard).`,
              hetero_key: rj.heteroKey ?? null,
              reference_file_id: rj.referenceFileId ?? null,
            };
          }
        }
        return send(res, 200, {
          job_id: m.id,
          id: m.id,
          kind: 'receptor.redock',
          title: `Re-docking ${rj.refLabel} in ${rj.targetId}`,
          status: rj.finished ? 'finished' : 'running',
          events_url: `/api/jobs/${m.id}/events`,
          result_url: `/api/receptors/${rj.targetId}/redock`,
          created_at: new Date(rj.createdAt).toISOString(),
          started_at: new Date(rj.createdAt).toISOString(),
          finished_at: rj.finished ? new Date().toISOString() : null,
          progress: { phase: 'redocking', done: rj.finished ? 1 : 0, total: 1, indeterminate: false, elapsed_s: 0.2 },
          result_ref: rj.finished ? { kind: 'target', id: rj.targetId } : null,
          error: null,
          last_event_seq: rj.finished ? 2 : 0,
          epoch: 1,
          cancellable: false,
        });
      }
      return send(res, 200, { job_id: m.id, kind: 'doctor', status: 'finished', events_url: `/api/jobs/${m.id}/events`, result_url: null, created_at: new Date().toISOString(), started_at: new Date().toISOString(), finished_at: new Date().toISOString(), progress: { phase: null, done: 6, total: 6, indeterminate: false, elapsed_s: 4 }, result_ref: null, error: null, last_event_seq: 2, epoch: 1, cancellable: false });
    }
  }

  // ---- samples, receptors, libraries (contract 5, 6, 10) ---------------------------------------------------------
  if (is('GET', '/api/samples')) return send(res, 200, samplesDoc(sc));
  {
    const m = is('POST', '/api/samples/{id}/open');
    if (m) {
      if (!samplesDoc(sc).samples.some((s) => s.id === m.id)) return fail(res, 404, 'E_NOT_FOUND', { title: `There is no example with the id ${m.id}.` });
      if (!sc.engines.some((e) => e.state === 'ready')) return fail(res, 409, 'NOT_INSTALLED', { title: 'No engine is ready yet.', fixes: [{ id: 'setup', label: 'Set up Ligandry', kind: 'navigate', to: '/setup/check' }] });
      return send(res, 201, { target_id: 'tgt-tr', library_id: 'lib-example', draft_id: 'drf-example', plan_id: 'pln-example', plan_url: '/api/plan/pln-example', draft_url: '/api/drafts/drf-example' });
    }
  }
  if (is('GET', '/api/receptors')) return send(res, 200, receptorsPage(sc));
  {
    const m = is('GET', '/api/receptors/{id}/structure');
    if (m) {
      const doc = receptorDoc(sc, m.id);
      if (!doc) return fail(res, 404, 'E_NOT_FOUND', { title: 'This target is not here.' });
      const own = structureOfTarget(m.id);
      if (own) return send(res, 200, own, { 'content-type': 'chemical/x-pdb' });
      const pdbPath = m.id === 'tgt-cofactor' ? 'ligandry/samples/cofactor_fixture.pdb' : 'ligandry/samples/tr.pdb';
      return repoFile(res, pdbPath, 'chemical/x-pdb');
    }
  }
  {
    const m = is('POST', '/api/receptors/{id}/prepare');
    if (m) {
      const doc = getClientReceptor(sc, sel.client, m.id);
      if (!doc) return fail(res, 404, 'E_NOT_FOUND', { title: 'This target is not here.' });
      await readJson(req);
      const jobId = `job-prep-${m.id}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 6)}`;
      const ref = { job_id: jobId, kind: 'receptor.prepare', status: 'running', events_url: `/api/jobs/${jobId}/events`, result_url: `/api/receptors/${m.id}` };
      doc.prepare_job = ref;
      doc.prepared_state = { state: 'running', text: null, error: null, job_id: jobId };
      prepareJobs.set(jobId, { client: sel.client, targetId: m.id, createdAt: Date.now(), polls: 0, finished: false });
      return send(res, 202, ref);
    }
  }
  {
    const m = is('PATCH', '/api/receptors/{id}');
    if (m) {
      const doc = getClientReceptor(sc, sel.client, m.id);
      if (!doc) return fail(res, 404, 'E_NOT_FOUND', { title: 'This target is not here.' });
      const ifMatch = req.headers['if-match'];
      const patch = await readJson(req);
      const norm = (s) => String(s).trim().replace(/^W\//, '').replace(/^"|"$/g, '');
      if (ifMatch && norm(ifMatch) !== norm(doc.etag)) {
        return fail(res, 412, 'E_PRECONDITION', { title: 'The target changed since this page loaded.', cause: 'Its version is not the one this tab last read.', current: doc });
      }
      if (typeof patch.name === 'string' && patch.name) doc.name = patch.name.slice(0, 120);
      if (Array.isArray(patch.chains)) {
        doc.choices.chains = patch.chains;
        doc.chains = doc.chains.map((c) => ({ ...c, keep: patch.chains.includes(c.id) }));
        const base = receptorDoc(sc, m.id);
        if (base && Array.isArray(base.hetero)) {
          doc.hetero = structuredClone(base.hetero)
            .filter((h) => !h.chain || patch.chains.includes(h.chain))
            .map((h) => {
              const key = h.key ?? h.code ?? h.resname;
              return doc.choices.hetero[key] ? { ...h, choice: doc.choices.hetero[key] } : h;
            });
        }
        if (base && Array.isArray(base.histidines)) {
          doc.histidines = structuredClone(base.histidines)
            .filter((h) => !h.chain || patch.chains.includes(h.chain))
            .map((h) => (Object.prototype.hasOwnProperty.call(doc.choices.histidines, h.id) ? { ...h, choice: doc.choices.histidines[h.id] } : h));
        }
      }
      if (typeof patch.ph === 'number') {
        doc.ph = patch.ph;
        doc.choices.ph = patch.ph;
      }
      if (patch.waters === 'keep' || patch.waters === 'remove') {
        doc.choices.waters = patch.waters;
        doc.waters = typeof doc.waters === 'object' && doc.waters ? { ...doc.waters, choice: patch.waters } : { count: Number(doc.waters ?? 0), choice: patch.waters };
      }
      if (typeof patch.model === 'number') {
        doc.model_chosen = patch.model;
        doc.choices.model = patch.model;
      }
      if (typeof patch.altloc === 'string') {
        doc.choices.altloc = patch.altloc;
      }
      if (patch.hetero && typeof patch.hetero === 'object') {
        doc.choices.hetero = { ...doc.choices.hetero, ...patch.hetero };
        doc.hetero = doc.hetero.map((h) => {
          const key = h.key ?? h.code ?? h.resname;
          return patch.hetero[key] ? { ...h, choice: patch.hetero[key] } : h;
        });
      }
      if (patch.histidines && typeof patch.histidines === 'object') {
        for (const [hid, state] of Object.entries(patch.histidines)) {
          if (state === null) delete doc.choices.histidines[hid];
          else doc.choices.histidines[hid] = state;
        }
        doc.histidines = doc.histidines.map((h) => (Object.prototype.hasOwnProperty.call(patch.histidines, h.id) ? { ...h, choice: patch.histidines[h.id] } : h));
      }
      doc.version = (doc.version ?? 1) + 1;
      doc.etag = `"${doc.id}-${doc.version}"`;
      doc.updated_at = new Date().toISOString();
      doc.prepared = null;
      doc.prepared_state = { state: 'stale', text: 'The choices changed after the protein was prepared. Prepare it again.', error: null, job_id: null };
      return send(res, 200, doc, { etag: doc.etag });
    }
  }
  {
    const m = is('POST', '/api/receptors/{id}/redock');
    if (m) {
      const doc = getClientReceptor(sc, sel.client, m.id);
      if (!doc) return fail(res, 404, 'E_NOT_FOUND', { title: 'This target is not here.' });
      const body = await readJson(req);
      const refLabel = body?.hetero_key || (body?.reference_file_id ? 'reference' : doc.hetero?.[0]?.key || 'FAD');
      const jobId = `job-redock-${m.id}-${Date.now().toString(36)}-${Math.random().toString(16).slice(2, 6)}`;
      redockJobs.set(jobId, {
        client: sel.client,
        targetId: m.id,
        refLabel,
        heteroKey: body?.hetero_key ?? null,
        referenceFileId: body?.reference_file_id ?? null,
        engine: body?.engine ?? 'autodock-gpu',
        createdAt: Date.now(),
        polls: 0,
        finished: false,
      });
      return send(res, 202, {
        job_id: jobId,
        kind: 'receptor.redock',
        status: 'running',
        events_url: `/api/jobs/${jobId}/events`,
        result_url: `/api/receptors/${m.id}/redock`,
      });
    }
  }
  {
    const m = is('GET', '/api/receptors/{id}/redock');
    if (m) {
      const doc = getClientReceptor(sc, sel.client, m.id);
      if (!doc) return fail(res, 404, 'E_NOT_FOUND', { title: 'This target is not here.' });
      if (!doc.redock) return fail(res, 404, 'E_NOT_FOUND', { title: 'No cognate redock check has been run on this target yet.' });
      return send(res, 200, doc.redock);
    }
  }
  {
    const m = is('GET', '/api/receptors/{id}');
    if (m) {
      const doc = getClientReceptor(sc, sel.client, m.id);
      return doc ? send(res, 200, doc, { etag: doc.etag }) : fail(res, 404, 'E_NOT_FOUND', { title: 'This target is not here.' });
    }
  }
  if (is('POST', '/api/libraries/lookup')) {
    const body = await readJson(req);
    const q = String(body?.query ?? '').trim();
    if (!q) {
      return fail(res, 422, 'E_VALIDATION', { title: 'Enter a compound name, CAS number, or PubChem CID.' });
    }
    if (sc.faults.includes('net_down') || q.toLowerCase() === 'offline') {
      return fail(res, 409, 'E_OFFLINE', { title: 'Needs the internet.', cause: 'PubChem could not be reached.', effect: 'Nothing was added.' });
    }
    const key = q.toLowerCase();
    const compounds = {
      quercetin: { cid: 5280343, name: 'Quercetin', smiles: 'O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12', inchikey: 'REFJWTPEDVJJIY-UHFFFAOYSA-N', formula: 'C15H10O7', mw: 302.23 },
      '5280343': { cid: 5280343, name: 'Quercetin', smiles: 'O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12', inchikey: 'REFJWTPEDVJJIY-UHFFFAOYSA-N', formula: 'C15H10O7', mw: 302.23 },
      '117-39-5': { cid: 5280343, name: 'Quercetin', smiles: 'O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12', inchikey: 'REFJWTPEDVJJIY-UHFFFAOYSA-N', formula: 'C15H10O7', mw: 302.23 },
      aspirin: { cid: 2244, name: 'Aspirin', smiles: 'CC(=O)Oc1ccccc1C(=O)O', inchikey: 'BSYNRYMUTXBXSQ-UHFFFAOYSA-N', formula: 'C9H8O4', mw: 180.16 },
      '2244': { cid: 2244, name: 'Aspirin', smiles: 'CC(=O)Oc1ccccc1C(=O)O', inchikey: 'BSYNRYMUTXBXSQ-UHFFFAOYSA-N', formula: 'C9H8O4', mw: 180.16 },
      '50-78-2': { cid: 2244, name: 'Aspirin', smiles: 'CC(=O)Oc1ccccc1C(=O)O', inchikey: 'BSYNRYMUTXBXSQ-UHFFFAOYSA-N', formula: 'C9H8O4', mw: 180.16 },
    };
    const hit = compounds[key];
    if (!hit) {
      return fail(res, 404, 'E_NOT_FOUND', { title: 'Not found', cause: `No compound matching '${q}' was found in PubChem.`, effect: 'Nothing was added.' });
    }
    return send(res, 200, { query: q, ...hit, source: 'pubchem' });
  }
  if (is('GET', '/api/libraries')) return send(res, 200, librariesPage(sc));
  {
    const m = is('GET', '/api/libraries/{id}/ligands') ?? is('GET', '/api/libraries/{id}');
    if (m) {
      const doc = libraryDoc(sc, m.id);
      if (!doc) return fail(res, 404, 'E_NOT_FOUND', { title: 'This molecule set is not here.' });
      if (p.endsWith('/ligands') || q.has('cursor') || q.has('limit')) {
        return send(res, 200, libraryLigands(doc, { cursor: q.get('cursor'), limit: Number(q.get('limit') ?? 200), q: q.get('q') }));
      }
      return send(res, 200, doc);
    }
  }

  // ---- protonation workbench -----------------------------------------------------------------------------------
  if (is('GET', '/api/protonation/status')) return send(res, 200, { available: true, component: 'ligand-protonation', version: '0.6.5' });
  if (is('GET', '/api/protonation/analyses')) return send(res, 200, [...protonationAnalyses.values()].slice(0, 8).map((d) => ({ id: d.id, name: d.name, ph: d.ph, states: d.states.length, parent: d.parent_smiles, charge: 0, range: d.range, source: d.source, basis: d.method.population_basis.id, conditional_ph: d.method.population_basis.conditional_ph, mixed_scale: d.method.population_basis.mixed_scale })));
  if (is('POST', '/api/protonation/analyses')) {
    const body = await readJson(req);
    return send(res, 200, buildFakeProtonation(body));
  }
  {
    const m = is('GET', '/api/protonation/analyses/{key}');
    if (m) {
      const doc = protonationAnalyses.get(m.key) ?? buildFakeProtonation({});
      return send(res, 200, doc);
    }
  }
  {
    const m = is('GET', '/api/protonation/analyses/{key}/populations.csv');
    if (m) {
      return send(res, 200, 'formal_charge,pH,pooled_fraction\n0,7.4,0.1\n-1,7.4,0.9\n', { 'content-type': MIME['.csv'] });
    }
  }
  {
    const m = is('GET', '/api/protonation/analyses/{key}/sites.png') ?? is('GET', '/api/protonation/analyses/{key}/structures/{state}.png');
    if (m) {
      const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');
      return send(res, 200, png1x1, { 'content-type': MIME['.png'] });
    }
  }
  {
    const m = is('GET', '/api/protonation/analyses/{key}/structures/{state}.mol');
    if (m) {
      return send(res, 200, 'Ligand\n  FakeAPI\n\n  1  0  0  0  0  0  0  0  0  0999 V2000\n    0.0000    0.0000    0.0000 C   0  0  0  0  0  0  0  0  0  0  0  0\nM  END\n', { 'content-type': 'chemical/x-mdl-molfile' });
    }
  }

  // ---- drafts and the Plan (contract 7) -------------------------------------------------------------------------
  if (is('POST', '/api/drafts')) {
    const doc = draftDoc(sc, 'drf-example');
    return send(res, 201, doc, { etag: doc.etag });
  }
  if (is('GET', '/api/drafts')) {
    const rows = sc.drafts.map((id) => draftDoc(sc, id)).filter(Boolean);
    return send(res, 200, { rows, next_cursor: null, total: rows.length, total_is_estimate: false, applied: { sort: '', filter: '', q: '' } });
  }
  {
    const m = match('/api/drafts/{id}');
    if (m && ['GET', 'PATCH', 'PUT'].includes(method)) {
      const doc = draftDoc(sc, m.id);
      if (!doc) return fail(res, 404, 'E_NOT_FOUND', { title: 'This draft is not here.' });
      if (method !== 'GET') {
        const ifMatch = req.headers['if-match'];
        await readJson(req);
        if (ifMatch && ifMatch !== doc.etag) {
          return fail(res, 412, 'E_ETAG', { title: 'This draft changed in another tab.', cause: 'Its version is not the one this tab last read.', current: doc });
        }
      }
      return send(res, 200, doc, { etag: doc.etag });
    }
    if (m && method === 'DELETE') return send(res, 200, { ok: true });
  }
  if (is('POST', '/api/plan')) {
    const body = await readJson(req);
    return send(res, 200, planDoc(sc, body.draft_id ?? 'drf-example'));
  }
  {
    const m = is('GET', '/api/plan/{id}/ligands');
    if (m) return send(res, 200, planLigands(sc, m.id, { cursor: q.get('cursor'), limit: Number(q.get('limit') ?? 200) }));
  }
  {
    const m = is('GET', '/api/plan/{id}/ligands/{name}/audit');
    if (m) {
      const doc = planLigandAudit(sc, m.name);
      return doc ? send(res, 200, doc) : fail(res, 404, 'E_NOT_FOUND', { title: `There is no audit for ${m.name}.` });
    }
  }
  {
    const m = is('GET', '/api/plan/{id}');
    if (m) return send(res, 200, planDoc(sc, m.id === 'pln-rehearsal' ? 'drf-rehearsal' : 'drf-example', m.id));
  }

  // ---- runs, results, poses, record (contract 8, 9) -------------------------------------------------------------
  if (is('GET', '/api/runs')) return send(res, 200, runsPage(sc, { paged: q.has('cursor') || q.has('limit') }));
  if (is('POST', '/api/runs')) {
    const body = await readJson(req);
    // Which plan is being started: the posted plan_id, else the draft this scenario has open (FX-7, one door).
    const draftId = body.plan_id === 'pln-rehearsal' || sc.drafts.includes('drf-rehearsal') ? 'drf-rehearsal' : 'drf-example';
    const plan = planDoc(sc, draftId);
    const open = plan.decisions.filter((d) => d.required && !d.answered_by);
    if (open.length > 0) {
      return fail(res, 409, 'DECISIONS_OPEN', {
        title: `${open.length} decisions to make first`,
        cause: 'The plan has questions only you can answer.',
        effect: 'Nothing started.',
        fixes: [{ id: 'open', label: 'Answer each open Decision, then press Start again.', kind: 'navigate', to: '/screens/new/review' }],
        current: { decisions: open },
      });
    }
    if (body.plan_id && body.plan_id !== plan.plan_id) {
      return fail(res, 409, 'PLAN_STALE', { title: 'The plan changed. Review the changes.', cause: 'An input changed after this plan was computed.', current: plan });
    }
    // A tester's screen is held for the operator (202 with the submission); an operator's starts.
    const estimate = screenEstimate({ molecules: plan.molecules?.selected ?? 1204, engines: (plan.engines ?? []).filter((e) => e.use !== false).map((e) => e.id), title: 'Screen' });
    const held = hold(sc, { kind: 'screen', title: `Screen: ${plan.molecules?.name ?? 'molecules'}`, summary: estimate.summary, estimate });
    if (held) return send(res, 202, held);
    return send(res, 201, { id: 'run-new', name: 'Example: TR vs 6 molecules', status: 'queued', plan_id: plan.plan_id, events_url: '/api/runs/run-new/events' });
  }
  if (is('POST', '/api/runs/estimate')) {
    // The checks of Start, and nothing started (API_CONTRACT 8.18).
    const body = await readJson(req);
    const draftId = body.plan_id === 'pln-rehearsal' || sc.drafts.includes('drf-rehearsal') ? 'drf-rehearsal' : 'drf-example';
    const plan = planDoc(sc, draftId);
    const open = plan.decisions.filter((d) => d.required && !d.answered_by);
    if (open.length > 0) {
      return fail(res, 409, 'DECISIONS_OPEN', { title: `${open.length} decisions to make first`, cause: 'The plan has questions only you can answer.', effect: 'Nothing started.', fixes: [{ id: 'open', label: 'Answer each open Decision, then press Start again.', kind: 'navigate', to: '/screens/new/review' }], current: { decisions: open } });
    }
    if (body.plan_id && body.plan_id !== plan.plan_id) return fail(res, 409, 'PLAN_STALE', { title: 'The plan changed. Review the changes.', cause: 'An input changed after this plan was computed.', current: plan });
    return send(res, 200, screenEstimate({ molecules: plan.molecules?.selected ?? 1204, engines: (plan.engines ?? []).filter((e) => e.use !== false).map((e) => e.id), title: 'Screen' }));
  }
  {
    const m = is('GET', '/api/runs/{id}/events');
    if (m) return stream(req, res, url, runTimeline(sc, m.id), { stepMs: 120 });
  }
  {
    const m = is('GET', '/api/runs/{id}/results.csv');
    if (m) {
      const rows = resultsPage(sc, m.id, {}).rows;
      const csv = ['ligand,status,adg_dg_kcal_mol,free_bonds,stop_reason,control_role,formal_charge,receptor_mode,waters_excluded', ...rows.map((r) => `${r.ligand},${r.status},${r.scores['adg.dg']?.value ?? ''},${r.flex?.free_bonds?.value ?? ''},autostop,${r.control ?? ''},${r.formal_charge ?? 0},holo,true`)].join('\n');
      const payload = q.get('bom') === '1' || q.get('bom') === 'true' ? '\ufeff' + csv : csv;
      return send(res, 200, payload, { 'content-type': MIME['.csv'] });
    }
  }
  {
    const m = is('GET', '/api/runs/{id}/results.xlsx');
    if (m) {
      return send(res, 200, Buffer.from('PK\x03\x04ligandry-xlsx-mock'), {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'content-disposition': `attachment; filename="ligandry_${m.id}.xlsx"`,
      });
    }
  }
  {
    const m = is('GET', '/api/runs/{id}/results/summary');
    if (m) return send(res, 200, resultSummary(sc, m.id));
  }
  {
    const m = is('GET', '/api/runs/{id}/results/aggregates');
    if (m) return send(res, 200, aggregatesDoc(sc, m.id, { charts: q.get('charts'), topN: q.has('top_n') ? Number(q.get('top_n')) : 20 }));
  }
  {
    const m = is('GET', '/api/runs/{id}/results/{ligand}/poses');
    if (m) return send(res, 200, posesDoc(sc, m.id, m.ligand));
  }
  {
    const m = is('GET', '/api/runs/{id}/results/{ligand}/energy');
    if (m) {
      const row = moleculeDoc(sc, m.id, m.ligand);
      if (!row) return fail(res, 404, 'E_NOT_FOUND', { title: 'The requested molecule was not found.' });
      const engine = q.get('engine') || 'autodock-gpu';
      const pose = q.get('pose_id');
      if (pose && !posesDoc(sc, m.id, m.ligand).poses.some(p => p.engine === engine && p.pose_id === pose)) {
        return fail(res, 404, 'E_NOT_FOUND', { title: 'The requested pose was not found.' });
      }
      // These UI fixtures contain no raw docking log for the analysis endpoint.
      return send(res, 200, { available: false, engine, reason: 'The example has no saved energy breakdown for this pose.' });
    }
  }
  {
    const m = is('GET', '/api/runs/{id}/results/{ligand}/contacts');
    if (m) {
      const contacts = poseContactsDoc(sc, m.id, m.ligand, q.get('pose_id'), Number(q.get('cutoff_A') ?? 4));
      return contacts ? send(res, 200, contacts) : fail(res, 404, 'E_NOT_FOUND', { title: 'The requested pose was not found.' });
    }
  }
  {
    const m = is('GET', '/api/runs/{id}/results/{ligand}/validity');
    if (m) {
      if (!sc.features.pose_validity) return validityMissing(res);
      return send(res, 200, validityDoc(sc, m.id, m.ligand, q.get('scope') ?? 'top'));
    }
  }
  {
    const m = is('GET', '/api/runs/{id}/poses/{poseId}/validity');
    if (m) {
      if (!sc.features.pose_validity) return validityMissing(res);
      const ligand = String(m.poseId).replace(/-\d+$/, '');
      return send(res, 200, validityDoc(sc, m.id, ligand, 'top'));
    }
  }
  {
    const m = is('GET', '/api/validity/reference');
    if (m) return send(res, 200, validityReference());
  }
  {
    const m = is('GET', '/api/runs/{id}/results/{ligand}/flex');
    if (m) {
      const audit = planLigandAudit(sc, m.ligand);
      return audit ? send(res, 200, audit) : fail(res, 404, 'E_NOT_FOUND', { title: `There is no audit for ${m.ligand}.` });
    }
  }
  {
    const m = is('GET', '/api/runs/{id}/results/{ligand}');
    if (m) {
      const doc = moleculeDoc(sc, m.id, m.ligand);
      return doc ? send(res, 200, doc) : fail(res, 404, 'E_NOT_FOUND', { title: `${m.ligand} is not in this screen.` });
    }
  }
  {
    const m = is('GET', '/api/runs/{id}/results');
    if (m) return send(res, 200, resultsPage(sc, m.id, { cursor: q.get('cursor'), limit: Number(q.get('limit') ?? 200), sort: q.get('sort'), filter: q.get('filter'), q: q.get('q') }));
  }
  {
    const m = is('GET', '/api/runs/{id}/poses/{poseId}');
    if (m && q.get('meta') === '1') return send(res, 200, poseMeta(sc, m.id, m.poseId));
    if (m) return poseFile(res, repoFile, m.poseId);
  }
  {
    const m = is('GET', '/api/runs/{id}/receptor');
    if (m) return receptorFile(res, repoFile);
  }
  {
    const m = is('GET', '/api/runs/{id}/record');
    if (m) return send(res, 200, recordDoc(sc, m.id));
  }
  {
    const m = is('GET', '/api/runs/{id}/receipts');
    if (m) return send(res, 200, receiptsDoc(sc, m.id));
  }
  {
    const m = is('GET', '/api/runs/{id}/ledger');
    if (m) return send(res, 200, ledgerPage(sc, m.id, { cursor: q.get('cursor'), limit: Number(q.get('limit') ?? 200) }));
  }
  {
    const m = is('GET', '/api/runs/{id}/log');
    if (m) return send(res, 200, runLog(sc, m.id));
  }
  {
    const m = is('GET', '/api/runs/{id}/report');
    if (m) {
      const html = runReportHtml(sc, m.id);
      return html ? send(res, 200, html, { 'content-type': MIME['.html'] }) : fail(res, 404, 'E_NOT_FOUND', { title: 'This screen is not here.' });
    }
  }
  if (is('GET', '/api/compare')) return send(res, 200, compareDoc(sc, q.get('a'), q.get('b'), q.get('mode') ?? 'screens', q.get('x'), q.get('y')));
  if (is('GET', '/api/campaigns')) return send(res, 200, campaignsListDoc());
  if (is('POST', '/api/campaigns/preflight')) {
    const body = await readJson(req);
    return send(res, 200, campaignPreflightDoc(body));
  }
  if (is('POST', '/api/campaigns')) {
    const body = await readJson(req);
    return send(res, 201, createCampaignDoc(body));
  }
  {
    const m = is('GET', '/api/campaigns/{id}');
    if (m) {
      const doc = campaignDetailDoc(m.id);
      return doc ? send(res, 200, doc) : fail(res, 404, 'E_NOT_FOUND', { title: 'Campaign not found.' });
    }
  }
  {
    const m = is('DELETE', '/api/campaigns/{id}');
    if (m) return send(res, 200, { ok: true, id: m.id });
  }
  {
    const m = is('POST', '/api/receptors/{id}/variants');
    if (m) {
      const body = await readJson(req);
      return send(res, 200, {
        target_id: m.id,
        variant_id: 'var-mock01',
        waters: body.waters ?? 'remove',
        selected_waters: body.selected_waters ?? [],
        waters_kept: body.waters === 'remove' ? 0 : (body.selected_waters?.length || 12),
        waters_removed: body.waters === 'keep' ? 0 : 12,
        has_pdbqt: true,
        cached: false,
      });
    }
  }
  {
    const m = is('POST', '/api/runs/{id}/rescore');
    if (m) {
      const body = await readJson(req);
      if (body.rescore_engine && body.rescore_engine !== 'gnina') {
        return fail(res, 422, 'E_RESCORE_UNSUPPORTED', { title: `Fixed-pose rescoring is not supported for '${body.rescore_engine}'.` });
      }
      return send(res, 200, createRescoreDoc(m.id, body));
    }
  }
  {
    const m = is('GET', '/api/runs/{id}/rescores');
    if (m) return send(res, 200, rescoresListDoc(m.id, q.get('ligand')));
  }
  {
    const m = is('POST', '/api/runs/{id}/exports/preview');
    if (m) {
      const body = await readJson(req);
      return send(res, 200, exportPreviewDoc(sc, m.id, body));
    }
  }
  {
    const m = is('POST', '/api/runs/{id}/exports');
    if (m) {
      const body = await readJson(req);
      return send(res, 202, { ...exportJob(sc, m.id), preview: exportPreviewDoc(sc, m.id, body) });
    }
  }
  if (is('POST', '/api/export/script')) {
    const body = await readJson(req);
    return send(res, 200, exportScriptText(body), { 'content-type': MIME['.txt'] });
  }
  {
    const m = is('GET', '/api/exports/{id}');
    if (m) return send(res, 200, { ...exportJob(sc, 'run-finished'), status: 'finished', download_url: `/api/exports/${m.id}/download` });
  }
  {
    const m = is('GET', '/api/exports/{id}/download');
    if (m) return send(res, 200, 'ligandry export (fake)\n', { 'content-type': MIME['.txt'] });
  }
  for (const action of ['stop', 'pause', 'resume', 'restart', 'duplicate', 'followup', 'retry']) {
    const m = is('POST', `/api/runs/{id}/${action}`);
    // The answer of a control carries the words the page prints (API_CONTRACT 8.6): what Stop discards, what Pause waits for.
    const message = action === 'stop' ? 'The molecule in progress is discarded and will be redone if you continue. Finished molecules are kept.' : action === 'pause' ? 'Pausing: the molecule in progress is finished first.' : undefined;
    if (m) return send(res, 200, { ok: true, id: m.id, action, status: action === 'pause' ? 'paused' : action === 'resume' ? 'running' : 'stopped', ...(message ? { message } : {}) });
  }
  {
    const m = is('GET', '/api/runs/{id}');
    if (m) {
      const doc = runDoc(sc, m.id);
      return doc ? send(res, 200, doc) : fail(res, 404, 'E_NOT_FOUND', { title: 'This screen is not here.' });
    }
  }

  return fail(res, 404, 'E_NOT_FOUND', { title: `The fake API has no route for ${method} ${p}.`, effect: 'Nothing was changed.' });
}

// ---- the server ----------------------------------------------------------------------------------------------------
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
  const sel = selection(req, url);
  void (async () => {
    try {
      if (url.pathname === '/__fake/state') return send(res, 200, { ...sel, scenarios: Object.keys(SCENARIOS), faults: FAULTS, hosts: hostIds() });
      if (url.pathname === '/__fake/select') {
        const body = req.method === 'POST' ? await readJson(req) : {};
        const next = {
          host: hostIds().includes(body.host) ? body.host : sel.host,
          state: SCENARIOS[body.state] ? body.state : sel.state,
          faults: Array.isArray(body.fault) ? body.fault : String(body.fault ?? sel.faults.join(',')).split(',').filter(Boolean),
        };
        setSelectionCookies(res, next);
        return send(res, 200, next);
      }
      if (url.pathname === '/__fake/host') return send(res, 200, hostFixture(sel.host));
      if (url.pathname.startsWith('/api/')) {
        // The selectors are kept in cookies, so the page's own calls inherit the scenario the test asked for.
        if (sel.clientIsNew || url.searchParams.has('host') || url.searchParams.has('state') || url.searchParams.has('fault')) setSelectionCookies(res, sel);
        return await api(req, res, url, sel);
      }
      setSelectionCookies(res, sel);
      if (serveStatic(req, res, url)) return;
      return send(res, 404, { detail: 'not found', error: { code: 'E_NOT_FOUND', severity: 'failure', title: 'not found', cause: null, effect: null, fixes: [], raw: null, subject: null, request_id: '0' } });
    } catch (error) {
      console.error('[fake-api]', error);
      if (!res.headersSent) fail(res, 500, 'E_INTERNAL', { title: 'The fake API hit a fault it did not expect.', raw: String(error?.stack ?? error) });
    }
  })();
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[fake-api] http://127.0.0.1:${PORT}  host=${DEFAULTS.host} state=${DEFAULTS.state} fault=${DEFAULTS.fault || 'none'}${STATIC_DIR ? ` static=${STATIC_DIR}` : ''}`);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
