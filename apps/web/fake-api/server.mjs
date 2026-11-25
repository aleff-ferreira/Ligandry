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
import { runsPage, runDoc, runTimeline, resultsPage, resultSummary, moleculeDoc, posesDoc, poseContactsDoc, poseMeta, poseFile, receptorFile, recordDoc, receiptsDoc, ledgerPage, compareDoc, exportJob, exportPreviewDoc, exportScriptText, runLog } from './data/runs.mjs';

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
  const pick = (name) => url.searchParams.get(name) ?? req.headers[`x-ligandry-${name}`] ?? c[`lg_${name}`] ?? DEFAULTS[name];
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
function fail(res, status, code, { title, cause = null, effect = null, fixes = [], raw = null, subject = null, current = undefined } = {}) {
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
    return send(res, 200, homeDoc(sc));
  }
  {
    const m = is('POST', '/api/home/attention/{id}/snooze');
    if (m) {
      const item = homeDoc(sc).attention.find((a) => a.id === m.id);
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
    if (m) return send(res, 200, { job_id: m.id, kind: 'doctor', status: 'finished', events_url: `/api/jobs/${m.id}/events`, result_url: null, created_at: new Date().toISOString(), started_at: new Date().toISOString(), finished_at: new Date().toISOString(), progress: { phase: null, done: 6, total: 6, indeterminate: false, elapsed_s: 4 }, result_ref: null, error: null, last_event_seq: 2, epoch: 1, cancellable: false });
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
      const pdbPath = m.id === 'tgt-cofactor' ? 'ligandry/samples/cofactor_fixture.pdb' : 'ligandry/samples/tr.pdb';
      return repoFile(res, pdbPath, 'chemical/x-pdb');
    }
  }
  {
    const m = is('GET', '/api/receptors/{id}');
    if (m) {
      const doc = receptorDoc(sc, m.id);
      return doc ? send(res, 200, doc) : fail(res, 404, 'E_NOT_FOUND', { title: 'This target is not here.' });
    }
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
    return send(res, 201, { id: 'run-new', name: 'Example: TR vs 6 molecules', status: 'queued', plan_id: plan.plan_id, events_url: '/api/runs/run-new/events' });
  }
  {
    const m = is('GET', '/api/runs/{id}/events');
    if (m) return stream(req, res, url, runTimeline(sc, m.id), { stepMs: 120 });
  }
  {
    const m = is('GET', '/api/runs/{id}/results.csv');
    if (m) {
      const rows = resultsPage(sc, m.id, {}).rows;
      const csv = ['ligand,status,adg_dg_kcal_mol,free_bonds', ...rows.map((r) => `${r.ligand},${r.status},${r.scores['adg.dg']?.value ?? ''},${r.flex?.free_bonds?.value ?? ''}`)].join('\n');
      return send(res, 200, csv, { 'content-type': MIME['.csv'] });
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
  if (is('GET', '/api/compare')) return send(res, 200, compareDoc(sc, q.get('a'), q.get('b'), q.get('mode') ?? 'screens', q.get('x'), q.get('y')));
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
    if (m) return send(res, 200, { ok: true, id: m.id, action, status: action === 'pause' ? 'paused' : action === 'resume' ? 'running' : 'stopped' });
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
