// `GET /api/runs/{id}/results/aggregates` (API_CONTRACT 8.10): the chart numbers, computed from the same rows the results
// grid shows, so a chart can never disagree with its table. One shape: `distribution`, `size`, `agreement`, `matrix` and
// `overlap`, each with the molecule names beside the numbers. A section that `charts` does not list is omitted; no
// `charts` means every section. `profile` and `stability` are reserved and empty today.
import { resultsPage } from './runs.mjs';

const ENGINES = [
  { id: 'autodock-gpu', key: 'adg.dg', unit: 'kcal/mol', direction: 'lower_better', width: 0.5, slope: { value: 0.2983, basis: 'the torsional free-energy coefficient of the AutoDock4 scoring function, per free bond' } },
  { id: 'gnina', key: 'gn.cnnaffinity', unit: null, direction: 'higher_better', width: 0.5, slope: null },
];

const SECTIONS = ['distribution', 'size', 'agreement', 'matrix', 'overlap', 'profile', 'stability'];

// A `zero` figure is a rigid body's torsional term, not a measured score, so it is not counted; neither is a row the
// engine and the plan disagree about (ENGINE_DISAGREES).
const valueOf = (row, key) => {
  const fig = row.scores?.[key];
  return fig && (fig.state === 'value' || fig.state === 'estimated') && typeof fig.value === 'number' && row.invalid === null ? fig.value : null;
};

function histogram(values, width) {
  if (values.length === 0) return { edges: [], counts: [] };
  const lo = Math.floor(Math.min(...values) / width) * width;
  const hi = Math.max(lo + width, Math.ceil(Math.max(...values) / width) * width);
  const n = Math.round((hi - lo) / width);
  const edges = Array.from({ length: n + 1 }, (_, i) => Number((lo + i * width).toFixed(6)));
  const counts = Array.from({ length: n }, () => 0);
  for (const v of values) counts[Math.min(n - 1, Math.floor((v - lo) / width))] += 1;
  return { edges, counts };
}

/** Average ranks, 1 = best for the engine's direction. */
function ranks(values, direction) {
  const order = values.map((v, i) => [v, i]).sort((a, b) => (direction === 'lower_better' ? a[0] - b[0] : b[0] - a[0]));
  const out = Array(values.length).fill(0);
  let i = 0;
  while (i < order.length) {
    let j = i;
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j += 1;
    for (let k = i; k <= j; k += 1) out[order[k][1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return out;
}

function pearson(a, b) {
  const n = a.length;
  if (n < 3) return null;
  const ma = a.reduce((s, v) => s + v, 0) / n;
  const mb = b.reduce((s, v) => s + v, 0) / n;
  let cov = 0;
  let va = 0;
  let vb = 0;
  for (let i = 0; i < n; i += 1) {
    cov += (a[i] - ma) * (b[i] - mb);
    va += (a[i] - ma) ** 2;
    vb += (b[i] - mb) ** 2;
  }
  return va === 0 || vb === 0 ? null : cov / Math.sqrt(va * vb);
}

export function aggregatesDoc(sc, id, { charts = null, topN = 20 } = {}) {
  const rows = resultsPage(sc, id, {}).rows;
  const wanted = new Set(charts ? String(charts).split(',').map((c) => c.trim()).filter((c) => SECTIONS.includes(c)) : SECTIONS);
  const top = Number.isFinite(topN) && topN > 0 ? Math.floor(topN) : 20;

  const per = Object.fromEntries(ENGINES.map((e) => [e.id, new Map(rows.map((r) => [r.ligand, valueOf(r, e.key)]).filter(([, v]) => v !== null))]));
  const control = rows.find((r) => r.control === 'binder');
  const doc = { engines: ENGINES.map((e) => e.id), n: rows.length, top_n: top, row_cap: 20000 };

  if (wanted.has('distribution')) {
    doc.distribution = {};
    for (const e of ENGINES) {
      const h = histogram([...per[e.id].values()], e.width);
      const c = control ? (control.scores?.[e.key]?.value ?? null) : null;
      doc.distribution[e.id] = { ...h, n: per[e.id].size, unit: e.unit, direction: e.direction, control: typeof c === 'number' ? c : null, control_band: null };
    }
  }

  if (wanted.has('size')) {
    doc.size = {};
    for (const e of ENGINES) {
      const named = [...per[e.id].entries()].map(([ligand, score]) => [ligand, rows.find((r) => r.ligand === ligand)?.flex?.free ?? 0, score]);
      doc.size[e.id] = { n: named.length, points: named.map(([, free, score]) => [free, score]), names: named.map(([ligand]) => ligand), bins2d: null, slope_per_bond: e.slope };
    }
  }

  const [a, b] = ENGINES;
  const common = [...per[a.id].keys()].filter((l) => per[b.id].has(l));
  const ra = ranks(common.map((l) => per[a.id].get(l)), a.direction);
  const rb = ranks(common.map((l) => per[b.id].get(l)), b.direction);
  const rho = pearson(ra, rb);

  if (wanted.has('agreement')) {
    doc.agreement = [{ x: a.id, y: b.id, n: common.length, spearman: rho, rank_points: common.map((_, i) => [ra[i], rb[i]]), names: common, bins2d: null }];
  }

  if (wanted.has('matrix')) {
    doc.matrix = {
      engines: [a.id, b.id],
      spearman: [[1, rho], [rho, 1]],
      n: [[per[a.id].size, common.length], [common.length, per[b.id].size]],
    };
  }

  if (wanted.has('overlap')) {
    const best = (e) => new Set([...per[e.id].entries()].sort((x, y) => (e.direction === 'lower_better' ? x[1] - y[1] : y[1] - x[1])).slice(0, top).map(([l]) => l));
    const tops = Object.fromEntries(ENGINES.map((e) => [e.id, best(e)]));
    const sets = {};
    const members = {};
    // Exactly one combination per molecule: the engines whose best-N lists hold it, sorted and joined with `&`.
    for (const ligand of new Set(ENGINES.flatMap((e) => [...tops[e.id]]))) {
      const key = ENGINES.map((e) => e.id).filter((eid) => tops[eid].has(ligand)).sort().join('&');
      sets[key] = (sets[key] ?? 0) + 1;
      (members[key] ??= []).push(ligand);
    }
    for (const key of Object.keys(members)) members[key].sort();
    doc.overlap = { n: top, sets, members };
  }

  if (wanted.has('profile')) doc.profile = {};
  if (wanted.has('stability')) doc.stability = null;
  return doc;
}
