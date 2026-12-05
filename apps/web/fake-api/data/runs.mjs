// Screens, their event timelines, results, poses, the Record and the Receipts (API_CONTRACT 8, 9, 11.2).
// The result rows carry all eight Figure states and one ENGINE_DISAGREES row, so the grid, the molecule page and the
// honesty suite can see every rendering (HT01, 6.3). Poses and the receptor come from the repository's own fixtures:
// tests/data/gnina_benznidazole_out.sdf.gz (decompressed on the way out) and tests/data/receptor_fragment.pdb.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { planDoc, planLigandAudit } from './screens.mjs';

const iso = (offsetMs = 0) => new Date(Date.now() + offsetMs).toISOString();
const figure = (state, extra = {}) => ({
  state,
  value: null,
  unit: null,
  direction: null,
  reason: null,
  raw: null,
  code: null,
  uncertainty: null,
  evidence: null,
  ...extra,
});
const energy = (value, basis, extra = {}) =>
  figure("value", {
    value,
    unit: "kcal/mol",
    direction: "lower_better",
    basis,
    ...extra,
  });

const RUNS = {
  "run-finished": {
    name: "Example: TR vs 6 molecules",
    status: "done",
    stage: "finished",
    paused: false,
    problems: 2,
    is_example: true,
  },
  "run-running": {
    name: "Example: TR vs 6 molecules",
    status: "running",
    stage: "engine",
    paused: false,
    problems: 0,
    is_example: true,
  },
  "run-paused": {
    name: "When something is off",
    status: "running",
    stage: "engine",
    paused: true,
    problems: 1,
    is_example: false,
  },
  "run-interrupted": {
    name: "Example: TR vs 6 molecules",
    status: "interrupted",
    stage: "engine",
    paused: false,
    problems: 0,
    is_example: true,
  },
  "run-gated": {
    name: "Control-gated screen (low AUC)",
    status: "done",
    stage: "finished",
    paused: false,
    problems: 1,
    is_example: false,
  },
  "run-control-failed": {
    name: "Control-gated screen (failed control)",
    status: "done",
    stage: "finished",
    paused: false,
    problems: 1,
    is_example: false,
  },
  "run-controls": {
    name: "Controls-first screen",
    status: "running",
    stage: "controls_first",
    paused: false,
    problems: 0,
    is_example: false,
    controls_first: {
      enabled: true,
      phase: "controls",
      controls_done: 1,
      controls_total: 2,
      passed: null,
      failed_controls: [],
      roc_auc: null,
      by_engine: {
        "autodock-gpu": {
          enabled: true,
          phase: "controls",
          engine: "autodock-gpu",
          controls_done: 1,
          controls_total: 2,
          passed: null,
          failed_controls: [],
          roc_auc: null,
        },
      },
    },
  },
  "run-protomers": {
    name: "Quercetin protomers vs MMP-1",
    status: "done",
    stage: "finished",
    paused: false,
    problems: 0,
    is_example: false,
    receptor_id: "tgt-cofactor",
  },
  "run-clean": {
    name: "Clean converged screen",
    status: "done",
    stage: "finished",
    paused: false,
    problems: 0,
    is_example: false,
  },
};

const PROTOMER_RESULTS = [
  {
    ligand: "quercetin_neutral",
    status: "done",
    rank: 1,
    free: 6,
    adg: -7.6,
    gn: 6.1,
    flags: [],
    heavy: 22,
    logp: 1.99,
    formal_charge: 0,
    protonation: { parent: "Quercetin", label: "pH 7.4 · 0 · 32%", probability: 0.32, ph: 7.4 },
    chemotype: {
      cluster_id: 1,
      cluster_size: 2,
      protomer_count: 2,
      skeleton_count: 1,
      is_protomer_group: true,
      is_rep: true,
      representative: "quercetin_neutral",
      similarity_to_rep: 1.0,
    },
  },
  {
    ligand: "quercetin_4primeO",
    status: "done",
    rank: 2,
    free: 6,
    adg: -8.2,
    gn: 6.4,
    flags: [],
    heavy: 22,
    logp: 0.95,
    formal_charge: -1,
    protonation: { parent: "Quercetin", label: "pH 7.4 · −1 · 68%", probability: 0.68, ph: 7.4 },
    chemotype: {
      cluster_id: 1,
      cluster_size: 2,
      protomer_count: 2,
      skeleton_count: 1,
      is_protomer_group: true,
      is_rep: false,
      representative: "quercetin_neutral",
      similarity_to_rep: 1.0,
    },
  },
  {
    ligand: "apigenin",
    status: "done",
    rank: 3,
    free: 4,
    adg: -7.1,
    gn: 5.5,
    flags: [],
    heavy: 20,
    logp: 2.58,
    formal_charge: 0,
    chemotype: {
      cluster_id: 2,
      cluster_size: 1,
      protomer_count: 1,
      skeleton_count: 1,
      is_protomer_group: false,
      is_rep: true,
      representative: "apigenin",
      similarity_to_rep: 1.0,
    },
  },
  {
    ligand: "kaempferol",
    status: "done",
    rank: 4,
    free: 5,
    adg: -6.9,
    gn: 5.3,
    flags: [],
    heavy: 21,
    logp: 2.28,
    formal_charge: 0,
    chemotype: {
      cluster_id: 3,
      cluster_size: 1,
      protomer_count: 1,
      skeleton_count: 1,
      is_protomer_group: false,
      is_rep: true,
      representative: "kaempferol",
      similarity_to_rep: 1.0,
    },
  },
];

/** The six Example molecules plus the rows that show the remaining Figure states and an invalid score. */
const RESULTS = [
  {
    ligand: "benznidazole",
    status: "done",
    rank: 1,
    free: 5,
    adg: -8.4,
    gn: 6.21,
    flags: [],
    heavy: 19,
    logp: 1.25,
    chemotype: {
      cluster_id: 1,
      cluster_size: 2,
      is_rep: true,
      representative: "benznidazole",
      similarity_to_rep: 1.0,
    },
  },
  {
    ligand: "nifurtimox",
    status: "done",
    rank: 2,
    free: 4,
    adg: -7.9,
    gn: 5.87,
    flags: [],
    heavy: 19,
    logp: 0.44,
    chemotype: {
      cluster_id: 2,
      cluster_size: 1,
      is_rep: true,
      representative: "nifurtimox",
      similarity_to_rep: 1.0,
    },
  },
  {
    ligand: "fexinidazole",
    status: "done",
    rank: 3,
    free: 5,
    adg: -7.1,
    gn: 5.4,
    flags: [],
    heavy: 19,
    logp: 2.28,
    chemotype: {
      cluster_id: 1,
      cluster_size: 2,
      is_rep: false,
      representative: "benznidazole",
      similarity_to_rep: 0.68,
    },
  },
  {
    ligand: "clomipramine",
    status: "done",
    rank: 4,
    free: 3,
    adg: -6.8,
    gn: null,
    flags: [],
    gnState: "pending",
    heavy: 22,
    logp: 4.88,
    formal_charge: 1,
    chemotype: {
      cluster_id: 3,
      cluster_size: 2,
      is_rep: true,
      representative: "clomipramine",
      similarity_to_rep: 1.0,
    },
  },
  {
    ligand: "quinacrine",
    status: "done",
    rank: 5,
    free: 5,
    adg: -6.2,
    gn: null,
    flags: [],
    gnState: "missing",
    heavy: 29,
    logp: 5.15,
    chemotype: {
      cluster_id: 3,
      cluster_size: 2,
      is_rep: false,
      representative: "clomipramine",
      similarity_to_rep: 0.66,
    },
  },
  {
    ligand: "trypanothione-fragment",
    status: "done",
    rank: 6,
    free: 6,
    adg: 0,
    gn: 4.9,
    flags: [],
    adgZero: true,
    control: "binder",
    heavy: 26,
    logp: -1.4,
    formal_charge: -1,
    chemotype: {
      cluster_id: 4,
      cluster_size: 1,
      is_rep: true,
      representative: "trypanothione-fragment",
      similarity_to_rep: 1.0,
    },
  },
  {
    ligand: "adamantane",
    status: "done",
    rank: 7,
    free: 0,
    adg: -4.1,
    gn: null,
    flags: ["FREEZE_NOOP"],
    gnState: "not_applicable",
    heavy: 10,
    logp: 2.69,
    chemotype: {
      cluster_id: 5,
      cluster_size: 1,
      is_rep: true,
      representative: "adamantane",
      similarity_to_rep: 1.0,
    },
  },
  {
    ligand: "muscone",
    status: "done",
    rank: 8,
    free: 14,
    adg: -5.6,
    gn: 4.2,
    flags: ["MACRO_KEPT_RIGID", "TORSDOF_MISMATCH"],
    heavy: 17,
    logp: 5.02,
    chemotype: {
      cluster_id: 6,
      cluster_size: 1,
      is_rep: true,
      representative: "muscone",
      similarity_to_rep: 1.0,
    },
  },
  {
    ligand: "peptide-15mer",
    status: "failed",
    rank: null,
    free: 62,
    adg: null,
    gn: 3.1,
    flags: ["OVER_LIMIT"],
    adgState: "failed",
  },
  {
    ligand: "halogenated",
    status: "done",
    rank: 9,
    free: 1,
    adg: null,
    gn: 4.4,
    flags: [],
    adgState: "nonfinite",
  },
  {
    ligand: "supplied-rigid",
    status: "done",
    rank: 10,
    free: 0,
    adg: -5.2,
    gn: 4.0,
    flags: ["SUPPLIED_FILE_UNAUDITED", "RIGID_BODY"],
    invalid: null,
    stamp: "rigid_body",
  },
  // The row whose score is not valid: the engine used a different number of free bonds than the plan wrote (I10).
  {
    ligand: "disagreeing-molecule",
    status: "done",
    rank: null,
    free: 7,
    adg: -8.9,
    gn: 6.4,
    flags: ["ENGINE_DISAGREES"],
    invalid: "ENGINE_DISAGREES",
  },
];

function scoreCell(row) {
  const basis = `dlg:${row.ligand}.dlg line 412`;
  if (row.adgZero)
    return figure("zero", {
      value: 0,
      unit: "kcal/mol",
      direction: "lower_better",
      reason: "the torsional term of a rigid body",
      basis,
    });
  if (row.adgState === "failed")
    return figure("failed", {
      reason: `over the limit (${row.free} > 57)`,
      code: "ADG-REFUSED",
      raw: "Error: Ligand includes too many rotatable bonds (more than 57).",
      basis: "engine:autodock-gpu:log",
    });
  if (row.adgState === "nonfinite")
    return figure("nonfinite", { raw: "nan", basis });
  if (row.adg === null)
    return figure("missing", { reason: "engine did not report", basis });
  return energy(row.adg, basis, {
    uncertainty: { low: row.adg - 0.5, high: row.adg + 0.5 },
    evidence: "measured_here",
  });
}

/** The derived Ki (8.11): an estimate with a range, never a bare point value, and not applicable at all when the
 *  energy is not negative. This is the eighth Figure state the results grid has to render (HT01). */
function kiCell(row) {
  const basis = `derived:ki:${row.ligand}`;
  if (row.adg === null || row.adgState)
    return figure("missing", {
      reason: "there is no energy to derive it from",
      basis,
    });
  if (row.adg >= 0)
    return figure("not_applicable", {
      reason: "the energy is not negative, so no Ki follows from it",
      basis,
    });
  const nM = Math.exp((row.adg * 1000) / (1.9872 * 298.15)) * 1e9;
  return figure("estimated", {
    value: nM,
    unit: "nM",
    direction: "lower_better",
    uncertainty: { low: nM / 30, high: nM * 30 },
    evidence: "estimate",
    basis,
  });
}

function gninaCell(row) {
  const basis = `engine:gnina:tag=CNNaffinity:${row.ligand}`;
  if (row.gnState === "pending")
    return figure("pending", { reason: "GNINA", basis: "run:queue" });
  if (row.gnState === "missing")
    return figure("missing", { reason: "engine did not report", basis });
  if (row.gnState === "not_applicable")
    return figure("not_applicable", {
      reason: "GNINA did not run in this screen",
      basis,
    });
  if (row.gn === null)
    return figure("missing", { reason: "engine did not report", basis });
  return figure("value", {
    value: row.gn,
    unit: "",
    direction: "higher_better",
    basis,
    evidence: "measured_here",
  });
}

function resultRow(row) {
  const audit = planLigandAudit({ engines: [] }, row.ligand);
  const validNeg =
    typeof row.adg === "number" &&
    row.adg < 0 &&
    !row.adgState &&
    !row.invalid &&
    typeof row.heavy === "number";
  const leFig = validNeg
    ? figure("value", {
        value: Number((-row.adg / row.heavy).toFixed(3)),
        unit: "kcal/(mol·atom)",
        direction: "higher_better",
        evidence: "estimate",
        basis: `derived:le:${row.ligand}`,
      })
    : null;
  const lleFig =
    validNeg && typeof row.logp === "number"
      ? figure("value", {
          value: Number((-row.adg / 1.36429 - row.logp).toFixed(2)),
          unit: "pKd − logP",
          direction: "higher_better",
          evidence: "estimate",
          basis: `derived:lle:${row.ligand}`,
        })
      : null;
  return {
    rank: row.rank,
    ligand: row.ligand,
    smiles: null,
    heavy_atoms: row.heavy ?? null,
    formal_charge: row.formal_charge ?? 0,
    protonation: row.protonation ?? null,
    ligand_efficiency: leFig,
    lle: lleFig,
    chemotype: row.chemotype ?? null,
    status: row.status,
    control: row.control ?? null,
    flags: row.flags,
    flex: {
      mode:
        row.ligand === "supplied-rigid"
          ? "supplied"
          : row.free === 0
            ? "chemistry_rigid"
            : "flexible",
      free: row.free,
      free_bonds: figure("value", {
        value: row.free,
        unit: "free bonds",
        basis: "audit:branch",
      }),
      rdkit: figure(row.ligand === "supplied-rigid" ? "missing" : "value", {
        value: row.ligand === "supplied-rigid" ? null : row.free,
        unit: "free bonds",
        reason:
          row.ligand === "supplied-rigid"
            ? "this file came prepared, so there is no molecular graph to count"
            : null,
        basis: "audit:rdkit",
      }),
      rdkit_strict: audit?.counts.rdkit_strict ?? null,
      frozen_by_user: 0,
      engine_confirmed:
        row.ligand === "disagreeing-molecule"
          ? { "autodock-gpu": { value: 5, basis: "engine" } }
          : row.ligand === "benznidazole"
            ? { "autodock-gpu": { value: 5, basis: "engine" } }
            : null,
      basis: "engine",
      torsional_term: figure(row.free === 0 ? "zero" : "value", {
        value: Number((row.free * 0.2983).toFixed(2)),
        unit: "kcal/mol",
        reason: row.free === 0 ? "the torsional term of a rigid body" : null,
        basis: "audit:penalty",
      }),
      flags: row.flags,
      options_hash: "opt0001",
      label:
        row.ligand === "supplied-rigid"
          ? "Rigid body (your choice)"
          : row.free === 0
            ? "No bond can rotate"
            : `${row.free} free bonds`,
    },
    scores: {
      "adg.dg": scoreCell(row),
      "gn.cnnaffinity": gninaCell(row),
      "adg.ki": kiCell(row),
    },
    invalid: row.invalid ?? null,
    stamp: row.stamp ?? null,
    error:
      row.adgState === "failed"
        ? {
            code: "ADG-REFUSED",
            message:
              "Error: Ligand includes too many rotatable bonds (more than 57).",
            engine: "autodock-gpu",
          }
        : null,
  };
}

export function runsPage(sc, { paged } = {}) {
  const rows = sc.runs.map((id) => {
    const r = RUNS[id];
    return {
      id,
      name: r.name,
      status: r.status,
      created: Date.now() / 1000 - 7200,
      finished: r.status === "done" ? Date.now() / 1000 - 3600 : null,
      created_at: iso(-7200_000),
      finished_at: r.status === "done" ? iso(-3600_000) : null,
      stage: r.stage,
      paused: r.paused,
      target: { id: "tgt-tr", name: "tr.pdb" },
      molecules: 6,
      engines: ["autodock-gpu", "gnina"],
      duration_s: r.status === "done" ? 86 : null,
      flags: r.problems,
      record_hash:
        r.status === "done"
          ? "a3f9c2e1b70d4455aa1c93e2f0b8d7c6a3f9c2e1b70d4455aa1c93e2f0b8d7c6"
          : null,
      is_example: r.is_example,
      tags: [],
      starred: false,
    };
  });
  return paged
    ? {
        rows,
        next_cursor: null,
        total: rows.length,
        total_is_estimate: false,
        applied: { sort: "", filter: "", q: "" },
      }
    : rows;
}

export function runDoc(sc, id) {
  const r = RUNS[id];
  if (!r) return null;
  const plan = planDoc(sc, r.is_example ? "drf-example" : "drf-rehearsal");
  const done = r.status === "done" ? 10 : 4;
  return {
    id,
    name: r.name,
    status: r.status,
    // As the server says it (API_CONTRACT 8.3): a screen with no process that can start again from its plan (the page offers Continue, not Resume).
    resumable: ["interrupted", "stopped", "failed"].includes(r.status),
    config: { receptor_id: r.receptor_id ?? (id === "run-finished" ? "tgt-cofactor" : "tgt-tr") },
    ...(r.controls_first ? { controls_first: r.controls_first } : {}),
    created: Date.now() / 1000 - 7200,
    finished: r.status === "done" ? Date.now() / 1000 - 3600 : null,
    counts: {
      done,
      failed: r.status === "done" ? 1 : 0,
      skipped: r.status === "done" ? 1 : 0,
    },
    active: r.status === "running",
    created_at: iso(-7200_000),
    started_at: iso(-7100_000),
    finished_at: r.status === "done" ? iso(-3600_000) : null,
    updated_at: iso(-60_000),
    plan_id: plan.plan_id,
    plan_hash: plan.plan_hash,
    record_hash:
      r.status === "done"
        ? "a3f9c2e1b70d4455aa1c93e2f0b8d7c6a3f9c2e1b70d4455aa1c93e2f0b8d7c6"
        : null,
    draft_id: plan.draft_id,
    is_example: r.is_example,
    is_trust_check: false,
    replicate_group: null,
    stage: r.stage,
    current_engine: r.status === "running" ? "autodock-gpu" : null,
    paused: r.paused,
    pausing: null,
    stopping: false,
    reconciled:
      id === "run-interrupted"
        ? {
            at: iso(-1800_000),
            from: "running",
            to: "stopped",
            reason:
              "Ligandry was not running any more when it was found in this state",
          }
        : null,
    expected: {
      ligands: 12,
      pairs: 24,
      per_engine: { "autodock-gpu": 12, gnina: 12 },
    },
    engines: [
      {
        id: "autodock-gpu",
        status: r.status === "done" ? "done" : "running",
        expected: 12,
        done,
        failed: 1,
        skipped: 1,
        pending: 12 - done - 2,
        batches: { done: 2, total: 3, current_started_at: iso(-30_000) },
        rate_per_s: 0.4,
        eta_s: r.status === "done" ? null : 300,
        eta_evidence: "measured_here",
        source: "engine_log",
        message: null,
        seeds: [8415],
        version: "1.6.0",
        device: "gpu-0",
        score_meta: {
          label: "AutoDock-GPU binding energy",
          unit: "kcal/mol",
          direction: "lower_better",
        },
      },
      {
        id: "gnina",
        status: r.status === "done" ? "done" : "waiting",
        expected: 12,
        done: r.status === "done" ? 9 : 0,
        failed: 0,
        skipped: 1,
        pending: r.status === "done" ? 2 : 12,
        batches: null,
        rate_per_s: null,
        eta_s: null,
        eta_evidence: null,
        source: "plan",
        message: null,
        seeds: [8415],
        version: "1.3.3",
        device: "gpu-0",
        score_meta: {
          label: "CNNaffinity",
          unit: "",
          direction: "higher_better",
        },
      },
    ],
    funnel: {
      input: 12,
      prepared: 11,
      prep_failed: 1,
      docked: done,
      failed: 1,
      skipped: 1,
      not_attempted: 12 - done - 2,
    },
    sentence: plan.sentence,
    sentence_plain: plan.sentence_plain,
    banner: {
      protein: 'Protein held rigid',
      molecules: 'all free to bend (median 5 free bonds, longest 14)',
      seed: '8415',
      skipped: r.problems > 0 ? '1 skipped by your choice' : null,
      policies: [],
      plan_short: createHash('sha256').update(String(plan.plan_hash ?? id)).digest('hex').slice(0, 6),
      stamp: id === 'run-paused' ? 'rigid_body' : null,
      engine_changes: id === 'run-paused' ? ['1 large ring is fixed in GNINA'] : [],
    },
    flexibility: {
      mode: "flexible",
      ack: null,
      headline_plain: "All molecules are free to bend.",
      options_hash: "opt0001",
    },
    versions: {
      "autodock-gpu": "1.6.0",
      gnina: "1.3.3",
      meeko: "0.8.0",
      rdkit: "2024.03.5",
    },
    host: {
      glibc: "2.39",
      arch: "x86_64",
      gpus: ["NVIDIA GeForce RTX 5070 Laptop GPU"],
      driver: "592.02",
      prefix: "~/.ligandry",
      distro_version: "24.04",
    },
    device: { id: "gpu-0", name: "NVIDIA GeForce RTX 5070 Laptop GPU" },
    notices: r.problems > 0 ? plan.notices : [],
    // Always empty, as the server sends it: no Decision opens while a screen runs (API_CONTRACT 8.6), a paused screen included.
    decisions_open: [],
    problems: r.problems,
    last_event_seq: id === "run-controls" ? 0 : r.status === "running" ? 6 : 24,
    epoch: 1,
    events_persisted: true,
    urls: {
      events: `/api/runs/${id}/events`,
      results: `/api/runs/${id}/results`,
      ledger: `/api/runs/${id}/ledger`,
      log: `/api/runs/${id}/log`,
      record: `/api/runs/${id}/record`,
      receipts: `/api/runs/${id}/receipts`,
      report: `/api/runs/${id}/report`,
    },
    summary:
      r.status === "done"
        ? "Finished: 10 of 12 molecules docked by AutoDock-GPU, 9 by GNINA. 2 have problems."
        : null,
  };
}

/** The run timeline: running to finished with problems, and a paused one (UX_SPEC 6.1, 13.5). */
export function runTimeline(sc, id) {
  const r = RUNS[id] ?? RUNS["run-finished"];
  const events = [];
  let seq = 0;
  const push = (type, extra) =>
    events.push({
      seq: seq++,
      ts: iso(),
      scope: "run",
      type,
      run_id: id,
      ...extra,
    });
  push("run.started", {
    plan_id: "pln-example",
    engines: ["autodock-gpu", "gnina"],
    total: 12,
    expected: { "autodock-gpu": 12, gnina: 12 },
    epoch_reason: "start",
  });
  if (id === "run-controls") {
    push("run.stage", {
      stage: "controls_first",
      state: "failed",
      engine: "autodock-gpu",
      counts: { done: 2, total: 2 },
      controls_passed: false,
      failed_controls: ["apigenin"],
      roc_auc: 0.30,
    });
    push("log.batch", {
      engine: "autodock-gpu",
      ligand: null,
      stream: "stdout",
      offset: 0,
      lines: ["Controls-first: apigenin failed control check (ROC-AUC 0.30)"],
    });
    return events;
  }
  push("run.stage", {
    stage: "prep",
    state: "running",
    engine: null,
    counts: { input: 12 },
  });
  push("prep.started", { ligands: 12, receptor: true, maps: "build" });
  push("prep.receptor", {
    status: "done",
    hydrogens: "added",
    seconds: 6.1,
    sha256: "d41d8cd9".repeat(8),
    error: null,
  });
  for (const row of RESULTS.slice(0, 4)) {
    push("prep.ligand", {
      name: row.ligand,
      safe_name: row.ligand,
      ok: true,
      free_bonds: row.free,
      flags: row.flags,
      seconds: 0.4,
      error: null,
      source: "smiles",
      chunk: 1,
    });
  }
  push("prep.maps", {
    status: "built",
    key: "maps-1",
    seconds: 23,
    bytes: 240 * 1024 ** 2,
    error: null,
  });
  push("prep.finished", {
    ligand_errors: 1,
    engine_errors: {},
    by_reason: [{ code: "OVER_LIMIT", count: 1 }],
    flagged: 3,
    rigid_bodies: 1,
    seconds: 31,
  });
  push("run.stage", {
    stage: "engine",
    state: "running",
    engine: "autodock-gpu",
    counts: { prepared: 11 },
  });
  push("engine.started", {
    engine: "autodock-gpu",
    total: 12,
    pending: 12,
    batches: 3,
    version: "1.6.0",
    device: "gpu-0",
    seeds: [8415],
  });
  let done = 0;
  for (const row of RESULTS.slice(
    0,
    r.status === "running" ? 4 : RESULTS.length,
  )) {
    done += 1;
    push("engine.progress", {
      engine: "autodock-gpu",
      done,
      total: 12,
      failed: 0,
      skipped: 0,
      batch: { index: 1, count: 3, started_at: iso(-10_000) },
      rate_per_s: 0.4,
      eta_s: 30,
      source: "engine_log",
    });
    push("result", {
      engine: "autodock-gpu",
      ligand: row.ligand,
      status: row.status,
      score: row.adg,
      score_figure: scoreCell(row),
      error:
        row.adgState === "failed"
          ? "Error: Ligand includes too many rotatable bonds (more than 57)."
          : null,
      code: row.adgState === "failed" ? "ADG-REFUSED" : null,
      flex: {
        free_bonds: row.free,
        engine_confirmed: row.free,
        basis: "engine",
      },
      invalid: row.invalid ?? null,
    });
    if (typeof row.gn === "number" && !row.gnState) {
      push("result", {
        engine: "gnina",
        ligand: row.ligand,
        status: "done",
        score: row.gn,
        score_figure: { ...gninaCell(row), label: "CNNaffinity" },
        error: null,
        code: null,
        flex: {
          free_bonds: row.free,
          engine_confirmed: null,
          basis: "n/a",
        },
        invalid: row.invalid ?? null,
      });
    }
  }
  if (id === "run-paused") {
    push("decision.opened", {
      decision: planDoc(sc, "drf-rehearsal").decisions[0],
    });
    push("run.pausing", {
      reason: "decision",
      waiting_for: { engine: "autodock-gpu", batch: 2, ligand: "muscone" },
      eta_s: 12,
    });
    push("run.paused", {});
    return events;
  }
  if (r.status === "running") {
    push("log.batch", {
      engine: "autodock-gpu",
      ligand: null,
      stream: "stdout",
      offset: 0,
      lines: ["Job #4 took 0.42 s", "Job #5 took 0.39 s"],
    });
    return events;
  }
  push("notice", { notice: planDoc(sc, "drf-rehearsal").notices[0] });
  push("engine.finished", {
    engine: "autodock-gpu",
    status: "done",
    message: null,
    seconds: 24,
    counts: { done: 10, failed: 1, skipped: 1 },
  });
  push("engine.started", {
    engine: "gnina",
    total: 12,
    pending: 12,
    batches: null,
    version: "1.3.3",
    device: "gpu-0",
    seeds: [8415],
  });
  push("engine.progress", {
    engine: "gnina",
    done: 9,
    total: 12,
    failed: 0,
    skipped: 1,
    batch: null,
    rate_per_s: 0.2,
    eta_s: 10,
    source: "per_ligand",
  });
  push("engine.finished", {
    engine: "gnina",
    status: "done",
    message: null,
    seconds: 62,
    counts: { done: 9, failed: 0, skipped: 1 },
  });
  push("run.finished", {
    status: "done",
    counts: {
      input: 12,
      prepared: 11,
      prep_failed: 1,
      docked: 10,
      failed: 1,
      skipped: 1,
      not_attempted: 0,
    },
    error: null,
    record_hash:
      "a3f9c2e1b70d4455aa1c93e2f0b8d7c6a3f9c2e1b70d4455aa1c93e2f0b8d7c6",
    summary:
      "Finished: 10 of 12 molecules docked by AutoDock-GPU, 9 by GNINA. 2 have problems.",
  });
  return events;
}

export function resultsPage(
  sc,
  id,
  { cursor, limit = 200, sort, filter, q } = {},
) {
  const start = cursor
    ? Number(Buffer.from(cursor, "base64").toString("utf8"))
    : 0;
  const sourceRows = id === "run-protomers" ? PROTOMER_RESULTS : RESULTS;
  let rows = sourceRows.map(resultRow);
  if (q)
    rows = rows.filter((r) => r.ligand.toLowerCase().includes(q.toLowerCase()));
  const page = rows.slice(start, start + limit);
  return {
    rows: page,
    next_cursor:
      start + limit < rows.length
        ? Buffer.from(String(start + limit), "utf8").toString("base64")
        : null,
    total: rows.length,
    total_is_estimate: false,
    applied: { sort: sort ?? "", filter: filter ?? "", q: q ?? "" },
    columns: [
      {
        id: "rank",
        engine: "consensus",
        label: "Rank",
        unit: "",
        direction: "lower_better",
        kind: "count",
        primary: false,
      },
      {
        id: "adg.dg",
        engine: "ad",
        label: "Estimated free energy of binding",
        unit: "kcal/mol",
        direction: "lower_better",
        kind: "energy",
        primary: true,
      },
      {
        id: "gn.cnnaffinity",
        engine: "gn",
        label: "CNNaffinity",
        unit: "",
        direction: "higher_better",
        kind: "affinity",
        primary: false,
      },
      {
        id: "adg.ki",
        engine: "ad",
        label: "Ki (derived)",
        unit: "nM",
        direction: "lower_better",
        kind: "ki",
        primary: false,
      },
    ],
  };
}

export function resultSummary(sc, id) {
  if (id === "run-control-failed") {
    const reason =
      "Hit calls withheld: designated positive control trypanothione-fragment failed docking.";
    const hitGate = {
      gated: true,
      reason_code: "HIT_GATED_CONTROL_FAILED",
      reason,
      auc: 0.62,
      auc_threshold: 0.5,
      raw_hits: 2,
      raw_hit_names: ["benznidazole", "nifurtimox"],
      failed_controls: ["trypanothione-fragment"],
    };
    return {
      run_id: id,
      text: `0 validated hits (2 candidates withheld). ${reason}`,
      hits: 0,
      hit_names: [],
      hit_gated: true,
      hit_gate: hitGate,
      found: {
        text: `0 validated hits (2 candidates withheld). ${reason}`,
        hits: 0,
        hit_names: [],
        hit_gated: true,
        hit_gate: hitGate,
        rule: { kind: "beats_control", applicable: true, text: "better than the control (trypanothione-fragment)" },
        comparable: { protein: true, box: true, flexibility: true, engine_versions: true, seeds: true, text: ["same protein", "same box"] },
      },
      counts: { docked: 10, failed: 1, skipped: 1, invalid: 1 },
      comparable: ["same protein", "same box", "same seeds", "same engine versions"],
      not_comparable: [],
      top: [],
      histogram: { bins: [-9, -8, -7, -6, -5, -4], counts: [1, 2, 2, 2, 2, 1] },
      enrichment: null,
      diversity: { clusters: 6, clustered: 8, cutoff_tanimoto: 0.65 },
    };
  }
  if (id === "run-protomers") {
    return {
      run_id: id,
      text: "Finished: 4 of 4 protomers/molecules docked by AutoDock-GPU and GNINA.",
      hits: 1,
      hit_names: ["quercetin_neutral"],
      hit_gated: false,
      found: {
        text: "Finished: 4 of 4 protomers/molecules docked by AutoDock-GPU and GNINA.",
        hits: 1,
        hit_names: ["quercetin_neutral"],
        hit_gated: false,
        rule: {
          kind: "top_percent",
          small_set: true,
          effective_fraction: 0.25,
          text: "top 5% (effective 25%: rank 1 of 4)",
        },
        comparable: { protein: true, box: true, flexibility: true, engine_versions: true, seeds: true, text: ["same protein", "same box"] },
      },
      counts: { docked: 4, failed: 0, skipped: 0, invalid: 0 },
      comparable: ["same protein", "same box", "same seeds", "same engine versions"],
      not_comparable: [],
      cofactor_warnings: [
        { engine: "boltz2", receptor_mode: "sequence_only", cofactors_excluded: true, excluded_cofactors: ["ZN"], waters_excluded: true },
        { engine: "dynamicbind", receptor_mode: "protein_only", cofactors_excluded: true, excluded_cofactors: ["ZN"], waters_excluded: true },
      ],
      top: PROTOMER_RESULTS.slice(0, 2).map((r) => ({ ligand: r.ligand, score: scoreCell(r) })),
      histogram: { bins: [-9, -8, -7, -6], counts: [1, 2, 1, 0] },
      enrichment: null,
      diversity: { clusters: 3, clustered: 4, cutoff_tanimoto: 0.65 },
    };
  }
  if (id === "run-gated") {
    const reason =
      "Hit calls withheld: control ROC-AUC is 0.42 (<= 0.50 threshold; control separation is no better than random).";
    const hitGate = {
      gated: true,
      reason_code: "HIT_GATED_LOW_AUC",
      reason,
      auc: 0.42,
      auc_threshold: 0.5,
      raw_hits: 3,
      raw_hit_names: ["benznidazole", "nifurtimox", "mepacrine"],
      failed_controls: [],
    };
    return {
      run_id: id,
      text: `0 validated hits (3 candidates withheld). ${reason}`,
      hits: 0,
      hit_names: [],
      hit_gated: true,
      hit_gate: hitGate,
      found: {
        text: `0 validated hits (3 candidates withheld). ${reason}`,
        hits: 0,
        hit_names: [],
        hit_gated: true,
        hit_gate: hitGate,
        rule: { kind: "beats_control", applicable: true, text: "better than the control (nifurtimox)" },
        comparable: { protein: true, box: true, flexibility: true, engine_versions: true, seeds: true, text: ["same protein", "same box"] },
      },
      counts: { docked: 10, failed: 1, skipped: 1, invalid: 1 },
      comparable: ["same protein", "same box", "same seeds", "same engine versions"],
      not_comparable: ["2 engines on different torsion models (info)"],
      top: [],
      histogram: { bins: [-9, -8, -7, -6, -5, -4], counts: [1, 2, 2, 2, 2, 1] },
      enrichment: {
        n_actives: 3,
        n_total: 10,
        roc_auc: figure("value", { value: 0.42, unit: "0 to 1", direction: "higher_better", basis: "derived:enrichment" }),
        bedroc_20: figure("value", { value: 0.31, unit: "0 to 1", direction: "higher_better", basis: "derived:enrichment:alpha=20" }),
        ef_1pct: figure("value", { value: 0.5, unit: "× random", direction: "higher_better", basis: "derived:enrichment:top_1pct" }),
        ef_5pct: figure("value", { value: 0.5, unit: "× random", direction: "higher_better", basis: "derived:enrichment:top_5pct" }),
        ef_10pct: figure("value", { value: 0.5, unit: "× random", direction: "higher_better", basis: "derived:enrichment:top_10pct" }),
        curve: [
          { x: 0.0, y: 0.0 },
          { x: 0.5, y: 0.3333 },
          { x: 1.0, y: 1.0 },
        ],
      },
      diversity: { clusters: 6, clustered: 8, cutoff_tanimoto: 0.65 },
    };
  }
  return {
    run_id: id,
    text: "Finished: 10 of 12 molecules docked by AutoDock-GPU, 9 by GNINA. 2 have problems.",
    hits: 3,
    hit_names: ["benznidazole", "nifurtimox", "mepacrine"],
    hit_gated: false,
    counts: { docked: 10, failed: 1, skipped: 1, invalid: 1 },
    comparable: [
      "same protein",
      "same box",
      "same seeds",
      "same engine versions",
    ],
    not_comparable: ["2 engines on different torsion models (info)"],
    top: RESULTS.slice(0, 3).map((r) => ({
      ligand: r.ligand,
      score: scoreCell(r),
    })),
    histogram: { bins: [-9, -8, -7, -6, -5, -4], counts: [1, 2, 2, 2, 2, 1] },
    enrichment: {
      n_actives: 3,
      n_total: 10,
      roc_auc: figure("value", {
        value: 0.905,
        unit: "0 to 1",
        direction: "higher_better",
        basis: "derived:enrichment",
      }),
      bedroc_20: figure("value", {
        value: 0.831,
        unit: "0 to 1",
        direction: "higher_better",
        basis: "derived:enrichment:alpha=20",
      }),
      ef_1pct: figure("value", {
        value: 3.33,
        unit: "× random",
        direction: "higher_better",
        basis: "derived:enrichment:top_1pct",
      }),
      ef_5pct: figure("value", {
        value: 3.33,
        unit: "× random",
        direction: "higher_better",
        basis: "derived:enrichment:top_5pct",
      }),
      ef_10pct: figure("value", {
        value: 3.33,
        unit: "× random",
        direction: "higher_better",
        basis: "derived:enrichment:top_10pct",
      }),
      curve: [
        { x: 0.0, y: 0.0 },
        { x: 0.1, y: 0.3333 },
        { x: 0.2, y: 0.6667 },
        { x: 0.3, y: 0.6667 },
        { x: 0.4, y: 1.0 },
        { x: 1.0, y: 1.0 },
      ],
    },
    diversity: { clusters: 6, clustered: 8, cutoff_tanimoto: 0.65 },
  };
}

export function moleculeDoc(sc, id, ligand) {
  const row = (id === "run-protomers" ? PROTOMER_RESULTS : RESULTS).find((r) => r.ligand === ligand) ?? RESULTS.find((r) => r.ligand === ligand);
  if (!row) return null;
  const dg = typeof row.adg === "number" ? row.adg : null;
  const torsPenalty = Math.round((row.free ?? 0) * 0.2983 * 100) / 100;
  const interMol =
    dg !== null ? Math.round((dg - torsPenalty) * 100) / 100 : null;
  const energy_terms =
    dg !== null && interMol !== null
      ? [
          {
            term: "Estimated free energy of binding (dG)",
            value: figure("value", {
              value: dg,
              unit: "kcal/mol",
              basis: `dlg:${ligand}.dlg`,
            }),
          },
          {
            term: "Final intermolecular energy",
            value: figure("value", {
              value: interMol,
              unit: "kcal/mol",
              basis: `dlg:${ligand}.dlg`,
            }),
          },
          {
            term: "vdW + H-bond + desolvation energy",
            value: figure("value", {
              value: Math.round(interMol * 0.88 * 100) / 100,
              unit: "kcal/mol",
              basis: `dlg:${ligand}.dlg`,
            }),
          },
          {
            term: "Electrostatic energy",
            value: figure("value", {
              value: Math.round(interMol * 0.12 * 100) / 100,
              unit: "kcal/mol",
              basis: `dlg:${ligand}.dlg`,
            }),
          },
          {
            term: "Torsional free energy penalty",
            value: figure("value", {
              value: torsPenalty,
              unit: "kcal/mol",
              basis: `dlg:${ligand}.dlg`,
            }),
          },
        ]
      : [];
  const contacts =
    row.status === "done"
      ? [
          {
            residue: "A:LEU399",
            atoms: "CD1 — C8",
            distance_A: 3.31,
            interaction: "hydrophobic",
          },
          {
            residue: "A:TRP21",
            atoms: "NE1 — O3",
            distance_A: 3.44,
            interaction: "hbond",
          },
          {
            residue: "A:MET113",
            atoms: "SD — C10",
            distance_A: 3.62,
            interaction: "hydrophobic",
          },
          {
            residue: "B:HIS461",
            atoms: "ND1 — N14",
            distance_A: 3.74,
            interaction: "hbond",
          },
          {
            residue: "B:GLU466",
            atoms: "OE1 — N1",
            distance_A: 3.89,
            interaction: "salt_bridge",
          },
        ]
      : [];
  return {
    run_id: id,
    ...resultRow(row),
    energy_terms,
    contacts,
    medchem: {
      heavy_atoms: row.heavy_atoms ?? 19,
      mw: ligand === "benznidazole" ? 260.25 : 287.3,
      logp: ligand === "benznidazole" ? 0.91 : 1.84,
      tpsa: ligand === "benznidazole" ? 92.74 : 78.4,
      hbd: 1,
      hba: 5,
      rotatable_bonds: row.free ?? 5,
      aromatic_rings: 2,
      fsp3: 0.17,
      lipinski_passes: 4,
      veber_ok: true,
      qed_estimate: ligand === "benznidazole" ? 0.642 : 0.781,
      qed_figure: figure("value", {
        value: ligand === "benznidazole" ? 0.642 : 0.781,
        unit: null,
        direction: "higher_better",
        evidence: "estimate",
        basis: "derived:smiles_qed",
      }),
      alerts:
        ligand === "benznidazole" || ligand === "nifurtimox"
          ? [{ id: "nitro_aromatic", category: "warhead_or_redox" }]
          : [],
    },
    sar_neighbors: RESULTS.filter(
      (cand) => cand.ligand !== ligand && typeof cand.adg === "number",
    )
      .slice(0, 3)
      .map((cand, idx) => {
        const sim = Number((0.68 - idx * 0.14).toFixed(2));
        const delta =
          dg !== null ? Math.round((cand.adg - dg) * 100) / 100 : null;
        const sali =
          delta !== null
            ? Math.round((Math.abs(delta) / (1 - sim)) * 100) / 100
            : null;
        return {
          ligand: cand.ligand,
          rank: cand.rank ?? idx + 1,
          tanimoto: sim,
          score: cand.adg,
          delta_score: delta,
          sali,
          favorable_vs_current: delta !== null ? delta < 0 : null,
          is_cliff: Boolean(sim >= 0.5 && sali !== null && sali >= 2.5),
          engine: "autodock-gpu",
          score_figure: figure("value", {
            value: cand.adg,
            unit: "kcal/mol",
            direction: "lower_better",
            basis: "results:autodock-gpu",
          }),
          delta_figure:
            delta !== null
              ? figure("value", {
                  value: delta,
                  unit: "kcal/mol",
                  direction: "lower_better",
                  basis: "derived:sar_delta:autodock-gpu",
                })
              : null,
        };
      }),
    // The real document names the routes that hold the rest of it, and carries neither the audit nor the energy terms inline: the audit is GET .../flex
    // (the molecule page asks for it when its Flexibility tab opens, N046).
    urls: {
      poses: `/api/runs/${id}/results/${ligand}/poses`,
      flex: `/api/runs/${id}/results/${ligand}/flex`,
      energy: `/api/runs/${id}/results/${ligand}/energy`,
      contacts: `/api/runs/${id}/results/${ligand}/contacts`,
      log: `/api/runs/${id}/log`,
    },
    poses_url: `/api/runs/${id}/results/${ligand}/poses`,
    energy_url: `/api/runs/${id}/results/${ligand}/energy`,
    contacts_url: `/api/runs/${id}/results/${ligand}/contacts`,
    ...(ligand === "nifurtimox"
      ? {
          engines: {
            boltz2: {
              status: "done",
              receptor_mode: "sequence_only",
              cofactors_excluded: true,
              excluded_cofactors: ["ZN", "CA"],
              waters_excluded: true,
            },
            dynamicbind: {
              status: "done",
              receptor_mode: "protein_only",
              cofactors_excluded: true,
              excluded_cofactors: ["ZN"],
              waters_excluded: true,
            },
          },
        }
      : {}),
    explain: {
      "adg.dg": {
        what: "The energy AutoDock-GPU estimated for the best pose.",
        how: "From the DLG of this molecule, the lowest-energy cluster.",
        how_sure:
          "The stated uncertainty of this scoring function is about 2 kcal/mol.",
        compare: "Compare it with the control molecule of this screen.",
        source: `dlg:${ligand}.dlg line 412`,
      },
    },
  };
}

/**
 * The rest of a 40-run AutoDock-GPU search for the two fixture molecules that show how decisive rank 1 is (the pose landscape on the
 * molecule page): clomipramine has several different binding modes scoring within the docking error of rank 1, quinacrine has none.
 * Every other molecule keeps its single AutoDock-GPU pose, as before.
 */
const SEARCH_SHAPES = {
  // Many different modes inside the docking error: the landscape says rank 1 is one of several.
  clomipramine: { gap: 0, step: 0.026, far: [3, 9, 14, 22, 31] },
  // A clear gap after rank 1: it stands apart.
  quinacrine: { gap: 1.2, step: 0.05, far: [] },
};
function searchPoses(id, ligand, row, checks) {
  const shape = SEARCH_SHAPES[ligand];
  if (!shape || typeof row.adg !== "number") return [];
  return Array.from({ length: 39 }, (_, k) => {
    const n = k + 2;
    const far = shape.far.includes(n);
    // Every pose is at or above the molecule's own rank-1 score, so rank 1 stays the best.
    const energy = Math.round((row.adg + shape.gap + shape.step * (n - 1)) * 100) / 100;
    return {
      pose_id: `${ligand}-ad-${n}`,
      engine: "autodock-gpu",
      rank: n,
      score: figure("value", {
        value: energy,
        unit: "kcal/mol",
        direction: "lower_better",
        evidence: "measured_here",
        basis: `dlg:${ligand}.dlg run ${n}`,
      }),
      rmsd_to_best: figure("value", {
        value: far ? 4 + (n % 5) * 0.7 : 0.5 + (n % 7) * 0.12,
        unit: "A",
        basis: "computed:rmsd",
      }),
      cluster_size: far ? 3 : 9,
      url: `/api/runs/${id}/poses/${ligand}-ad-${n}`,
      format: "sdf",
      checks,
    };
  });
}

export function posesDoc(sc, id, ligand) {
  const row = RESULTS.find((r) => r.ligand === ligand);
  if (!row)
    return { poses: [], receptor_url: `/api/runs/${id}/receptor`, box: null };
  const checks = {
    passed: true,
    passed_count: 4,
    total_checks: 4,
    bond_lengths_ok: true,
    intramolecular_clash_free: true,
    intramolecular_clashes: 0,
    intermolecular_clash_free: true,
    intermolecular_clashes: 0,
    in_box: true,
  };
  return {
    receptor_url: `/api/runs/${id}/receptor`,
    box: { center: [58.99, 58.47, 49.19], size: [30.0, 26.25, 26.25] },
    poses: [
      {
        pose_id: `${ligand}-1`,
        engine: "autodock-gpu",
        rank: 1,
        score: scoreCell(row),
        rmsd_to_best: figure("zero", {
          value: 0,
          unit: "A",
          basis: "dlg:cluster",
        }),
        cluster_size: 7,
        url: `/api/runs/${id}/poses/${ligand}-1`,
        format: "sdf",
        checks,
      },
      ...searchPoses(id, ligand, row, checks),
      {
        pose_id: `${ligand}-2`,
        engine: "gnina",
        rank: 2,
        score: gninaCell(row),
        rmsd_to_best: figure("value", {
          value: 1.4,
          unit: "A",
          basis: "computed:rmsd",
        }),
        cluster_size: 2,
        url: `/api/runs/${id}/poses/${ligand}-2`,
        format: "sdf",
        checks,
      },
    ],
    ...(ligand === "nifurtimox"
      ? {
          engines: {
            dynamicbind: {
              available: true,
              reason: null,
              native_format: "sdf",
              frame: "receptor",
              receptor_mode: "protein_only",
              cofactors_excluded: true,
              excluded_cofactors: ["ZN"],
              waters_excluded: true,
              best_pose_id: `${ligand}-3`,
              engine_top_pose_id: `${ligand}-3`,
              poses: [
                {
                  pose_id: `${ligand}-3`,
                  engine: "dynamicbind",
                  rank: 1,
                  index: 1,
                  checks_frame: "paired_receptor",
                  checks: {
                    passed: false,
                    passed_count: 3,
                    total_checks: 4,
                    bond_lengths_ok: true,
                    intramolecular_clash_free: true,
                    intramolecular_clashes: 0,
                    min_intra_distance_A: null,
                    intermolecular_clash_free: false,
                    intermolecular_clashes: 1,
                    min_inter_distance_A: 1.48,
                    in_box: true,
                  },
                },
              ],
            },
          },
        }
      : {}),
    cross_engine_rmsd_A: {
      "autodock-gpu:gnina": figure("value", {
        value: 1.42,
        unit: "Å",
        direction: "lower_better",
        basis: `poses:cross_rmsd:${ligand}:autodock-gpu:gnina`,
      }),
    },
    interaction_consensus: {
      engines: ["autodock-gpu", "gnina"],
      cutoff_A: 4.0,
      conserved_residues: 4,
      residues: [
        {
          residue: "B:GLU466",
          chain: "B",
          resnum: "466",
          resname: "GLU",
          engines_count: 2,
          total_engines: 2,
          primary_interaction: "salt_bridge",
          min_distance_A: 3.12,
          by_engine: {
            "autodock-gpu": {
              primary: "salt_bridge",
              kinds: ["salt_bridge", "hbond"],
              min_distance_A: 3.12,
            },
            gnina: {
              primary: "salt_bridge",
              kinds: ["salt_bridge"],
              min_distance_A: 3.24,
            },
          },
        },
        {
          residue: "B:HIS461",
          chain: "B",
          resnum: "461",
          resname: "HIS",
          engines_count: 2,
          total_engines: 2,
          primary_interaction: "hbond",
          min_distance_A: 3.38,
          by_engine: {
            "autodock-gpu": {
              primary: "hbond",
              kinds: ["hbond"],
              min_distance_A: 3.38,
            },
            gnina: {
              primary: "hbond",
              kinds: ["hbond", "pi_stacking"],
              min_distance_A: 3.45,
            },
          },
        },
        {
          residue: "A:TRP21",
          chain: "A",
          resnum: "21",
          resname: "TRP",
          engines_count: 2,
          total_engines: 2,
          primary_interaction: "hbond",
          min_distance_A: 3.44,
          by_engine: {
            "autodock-gpu": {
              primary: "hbond",
              kinds: ["hbond"],
              min_distance_A: 3.44,
            },
            gnina: {
              primary: "pi_stacking",
              kinds: ["pi_stacking"],
              min_distance_A: 3.61,
            },
          },
        },
        {
          residue: "A:LEU399",
          chain: "A",
          resnum: "399",
          resname: "LEU",
          engines_count: 2,
          total_engines: 2,
          primary_interaction: "hydrophobic",
          min_distance_A: 3.31,
          by_engine: {
            "autodock-gpu": {
              primary: "hydrophobic",
              kinds: ["hydrophobic"],
              min_distance_A: 3.31,
            },
            gnina: {
              primary: "hydrophobic",
              kinds: ["hydrophobic"],
              min_distance_A: 3.52,
            },
          },
        },
      ],
      ifp_tanimoto: {
        "autodock-gpu:gnina": figure("value", {
          value: 0.778,
          unit: "0 to 1",
          direction: "higher_better",
          evidence: "estimate",
          basis: `derived:plif_tanimoto:${ligand}:autodock-gpu_vs_gnina`,
        }),
      },
    },
  };
}

export function poseContactsDoc(sc, id, ligand, poseId, cutoff) {
  const pose = posesDoc(sc, id, ligand).poses.find(({ pose_id }) => !poseId || pose_id === poseId);
  if (!pose) return null;

  // The fake API serves the same coordinates for both displayed poses.
  const contacts = moleculeDoc(sc, id, ligand).contacts.filter((contact) => contact.distance_A <= cutoff);
  const pairs = contacts.map(({ residue, atoms, distance_A }, index) => {
    const [chain, label] = residue.split(":");
    const [receptorAtom, ligandAtom] = atoms.split(" — ");
    return {
      chain,
      resname: label.slice(0, 3),
      resnum: label.slice(3),
      receptor_atom: receptorAtom,
      ligand_atom: ligandAtom,
      ligand_atom_index: index,
      distance_angstrom: distance_A,
    };
  });
  if (ligand === "nifurtimox" && cutoff >= 2.5) {
    pairs.push(
      {
        chain: "M",
        resname: "ZN",
        resnum: "301",
        receptor_atom: "ZN",
        receptor_element: "ZN",
        ligand_atom: "O17",
        ligand_element: "O",
        ligand_atom_index: 98,
        distance_angstrom: 2.15,
        is_metal_donor: true,
        non_donor_metal_clash: false,
        non_donor_metal_cutoff_A: 2.8,
        covalent_metal_clash: false,
        covalent_limit_A: 2.574,
      },
      {
        chain: "M",
        resname: "ZN",
        resnum: "301",
        receptor_atom: "ZN",
        receptor_element: "ZN",
        ligand_atom: "C9",
        ligand_element: "C",
        ligand_atom_index: 99,
        distance_angstrom: 2.42,
        is_metal_donor: false,
        non_donor_metal_clash: true,
        non_donor_metal_cutoff_A: 2.8,
        covalent_metal_clash: true,
        covalent_limit_A: 2.574,
      },
    );
  }
  return {
    method: "distance_only",
    pose_id: pose.pose_id,
    cutoff_A: cutoff,
    note: "Distances only",
    residues: pairs.map((pair) => ({
      chain: pair.chain,
      resname: pair.resname,
      resnum: Number(pair.resnum),
      icode: null,
      min_distance_A: pair.distance_angstrom,
      atoms_within: 1,
      ligand_atoms: [pair.ligand_atom_index],
    })),
    pairs,
  };
}

/**
 * `GET /api/runs/{id}/poses/{poseId}?meta=1` (contract 9.2). `bond-roles.json` holds the answers the real server gives, made by
 * `ligandry.poses.bond_roles` and `ligandry.poses.frozen_check` and held to them by tests/test_poses.py. The fake serves one pose file
 * for every molecule (the repository's GNINA benznidazole), so only benznidazole's pose has a drawing that fits it: AutoDock-GPU's pose
 * gets the roles the matcher places and the measured check of the repository's real AutoDock-GPU run (the numbers are that run's: the
 * chip prints no atom numbers, so they need not index the served file; with the `frozen_moved` fault the amide is turned 38 degrees, the
 * case of an engine that ignored a freeze); GNINA, which read the SDF in this example, is told it chose its own bonds; any other
 * molecule has no audit here.
 */
const BOND_ROLES = JSON.parse(readFileSync(fileURLToPath(new URL('./bond-roles.json', import.meta.url)), 'utf8'));
export function poseMeta(sc, id, poseId) {
  const ligand = poseId.replace(/-\d+$/, '');
  const engine = poseId.endsWith('-2') ? 'gnina' : 'autodock-gpu';
  const placed = ligand === 'benznidazole' && engine !== 'gnina';
  const roles = ligand !== 'benznidazole' ? BOND_ROLES.NO_AUDIT : engine === 'gnina' ? BOND_ROLES.ENGINE_CHOSE : BOND_ROLES.placed;
  const measured = !placed
    ? BOND_ROLES.frozen[ligand !== 'benznidazole' ? 'NO_AUDIT' : 'ENGINE_CHOSE']
    : sc.faults.includes('frozen_moved') ? BOND_ROLES.frozen.violated
    : sc.faults.includes('frozen_unmeasured') ? BOND_ROLES.frozen.NO_PREPARED
    : BOND_ROLES.frozen.verified;
  return {
    pose_id: poseId, ligand, engine, index: 1, format_native: engine === 'gnina' ? 'sdf' : 'pdbqt', frame: 'receptor', scores: {},
    atoms: 21, sha256: 'e3b0c442'.repeat(8), source: { file: `${ligand}.sdf.gz`, model: null }, centroid: [0, 0, 0], in_box: true,
    moved_bonds: structuredClone(measured.moved), bond_roles: structuredClone(roles), frozen_check: structuredClone(measured.check),
    url: `/api/runs/${id}/poses/${poseId}`,
  };
}

/** The pose file: the repository's own GNINA output, decompressed on the way out (tests/data). */
export function poseFile(res, repoFile) {
  return repoFile(
    res,
    "tests/data/gnina_benznidazole_out.sdf.gz",
    "chemical/x-mdl-sdfile",
  );
}
export function receptorFile(res, repoFile) {
  return repoFile(res, "ligandry/samples/tr.pdb", "chemical/x-pdb");
}

export function recordDoc(sc, id) {
  const plan = planDoc(sc, "drf-example");
  return {
    run_id: id,
    record_hash:
      "a3f9c2e1b70d4455aa1c93e2f0b8d7c6a3f9c2e1b70d4455aa1c93e2f0b8d7c6",
    sealed_at: iso(-3600_000),
    is_example: true,
    label: "Example",
    plan: {
      plan_id: plan.plan_id,
      plan_hash: plan.plan_hash,
      sentence_plain: plan.sentence_plain,
    },
    sentence: plan.sentence,
    sentence_past: plan.sentence_plain.replace("Docking", "Docked"),
    // As the server seals it at Start: written from the plan, so the molecule-building sentence can still name two ways.
    methods:
      "Molecules were prepared with Meeko 0.8.0 and RDKit 2026.09.1 (your 3D file, or ETKDGv3 seed 42 + MMFF94; flexibility: Meeko defaults). " +
      "The protein tr.pdb was held rigid. The search box was 30.0 × 26.3 × 26.3 Å at 58.99, 58.47, 49.19 (0.375 Å grid spacing). " +
      "Docking used AutoDock-GPU (Max accuracy: nrun 100, seed 8415, stopstd 0.05). Random seed 8415.",
    citations: [
      {
        engine: "AutoDock-GPU",
        text: "Santos-Martins D. et al. Accelerating AutoDock4 with GPUs and gradient-based local search. J. Chem. Theory Comput. 17, 1060-1073 (2021).",
        bibtex: "@article{santosmartins2021autodockgpu, title={Accelerating AutoDock4 with GPUs and Gradient-Based Local Search}, journal={J. Chem. Theory Comput.}, volume={17}, pages={1060--1073}, year={2021}}",
      },
      {
        engine: "GNINA",
        text: "McNutt A. T., Li Y., Meli R., Aggarwal R., Koes D. R. GNINA 1.3: the next increment in molecular docking with deep learning. J. Cheminform. 17, 28 (2025). doi:10.1186/s13321-025-00973-x",
        bibtex: "@article{mcnutt2025gnina, title={GNINA 1.3: the next increment in molecular docking with deep learning}, author={McNutt, Andrew T. and Li, Yanjing and Meli, Rocco and Aggarwal, Rishal and Koes, David Ryan}, journal={J. Cheminform.}, volume={17}, pages={28}, year={2025}, doi={10.1186/s13321-025-00973-x}}",
      },
      {
        engine: "Meeko",
        text: "Forli Lab. Meeko: preparation of small molecules for AutoDock. https://github.com/forlilab/Meeko",
        bibtex: "@misc{meeko, title={Meeko}, author={{Forli Lab}}, howpublished={https://github.com/forlilab/Meeko}}",
      },
    ],
    environment: {
      components: [
        { id: "ligandry", version: "0.3.6", sha256: "b1c2d3e4".repeat(8), source: "installed wheel" },
        { id: "autodock-gpu", version: "1.6.0", sha256: null, source: "installed" },
        { id: "gnina", version: "v1.3.3", sha256: null, source: "installed" },
        { id: "boltz2", version: "Boltz 2.2.1", sha256: null, source: "installed" },
      ],
    },
    observed: {
      versions: {
        gnina: "v1.3.3",
        boltz2: "Boltz 2.2.1",
        tools: { meeko: "0.8.0", rdkit: "2024.03.5" },
        autogrid: { version: "4.2.6" },
      },
    },
    inputs: {
      target: { id: "tgt-tr", name: "tr.pdb", sha256: "d41d8cd9".repeat(8) },
      library: {
        id: "lib-example",
        name: "Example molecules",
        sha256: "lib-example".padEnd(64, "0"),
      },
    },
    flexibility: {
      mode: "flexible",
      ack: null,
      options_hash: "opt0001",
      per_ligand_url: `/api/runs/${id}/ledger`,
    },
    decisions: [],
    policies_applied: [],
    seeds: [
      {
        engine: "autodock-gpu",
        value: 8415,
        source: "chosen",
        planned: [8415],
      },
    ],
    versions: {
      "autodock-gpu": "1.6.0",
      gnina: "1.3.3",
      meeko: "0.8.0",
      rdkit: "2024.03.5",
    },
    host: {
      glibc: "2.39",
      arch: "x86_64",
      gpus: ["NVIDIA GeForce RTX 5070 Laptop GPU"],
      driver: "592.02",
      prefix: "~/.ligandry",
      distro_version: "24.04",
    },
    files: [{ name: "record.json", sha256: "a3f9c2e1".repeat(8) }],
    verify_url: `/api/runs/${id}/record/verify`,
  };
}

export function receiptsDoc(sc, id) {
  return {
    run_id: id,
    summary: { claims: 6, matched: 4, differs: 1, not_verifiable: 1 },
    receipts: [
      {
        id: "r1",
        claim: "The protein is held rigid",
        observed: "no flexible residue lines in any DLG",
        verdict: "matched",
        basis: "dlg:scan",
        engine: "autodock-gpu",
      },
      {
        id: "r2",
        claim: "benznidazole was docked with 5 free bonds",
        observed: "the DLG reports 5 active torsions",
        verdict: "matched",
        basis: "dlg:benznidazole.dlg line 42",
        engine: "autodock-gpu",
      },
      {
        id: "r3",
        claim: "Seed 8415",
        observed: "the command line recorded for every batch",
        verdict: "matched",
        basis: "record:seeds",
        engine: "autodock-gpu",
      },
      {
        id: "r4",
        claim: "muscone kept its 14 free bonds",
        observed: "GNINA prints no torsion count",
        verdict: "not_verifiable",
        basis: "engine:gnina",
        engine: "gnina",
      },
      {
        id: "r5",
        claim: "disagreeing-molecule was docked with 7 free bonds",
        observed: "the DLG reports 5 active torsions",
        verdict: "differs",
        basis: "dlg:disagreeing-molecule.dlg line 42",
        engine: "autodock-gpu",
      },
      {
        id: "r6",
        claim: "Every molecule of the set was attempted",
        observed: "11 of 12 prepared, 1 refused by the engine",
        verdict: "matched",
        basis: "run:funnel",
        engine: null,
      },
    ],
  };
}

export function ledgerPage(sc, id, { cursor, limit = 200 } = {}) {
  const start = cursor
    ? Number(Buffer.from(cursor, "base64").toString("utf8"))
    : 0;
  const rows = RESULTS.slice(start, start + limit).map((row) => ({
    ligand: row.ligand,
    status: row.status,
    free_bonds: figure("value", {
      value: row.free,
      unit: "free bonds",
      basis: "audit:branch",
    }),
    flags: row.flags,
    engine_confirmed: row.ligand === "disagreeing-molecule" ? 5 : row.free,
    reason: row.adgState === "failed" ? "over the limit (62 > 57)" : null,
    audit_url: `/api/runs/${id}/results/${row.ligand}/flex`,
  }));
  return {
    rows,
    next_cursor:
      start + limit < RESULTS.length
        ? Buffer.from(String(start + limit), "utf8").toString("base64")
        : null,
    total: RESULTS.length,
    total_is_estimate: false,
    applied: { sort: "", filter: "", q: "" },
  };
}

export function runLog() {
  return {
    lines: [
      "Job #1 took 0.42 s",
      "Job #2 took 0.39 s",
      "Error: Ligand includes too many rotatable bonds (more than 57).",
    ],
    offset: 0,
    total: 3,
  };
}

export function compareDoc(sc, a, b, mode = "screens", x = null, y = null) {
  const isEngines = mode === "engines";
  const isReplicates = mode === "replicates";
  const isPoses = mode === "poses";
  const engX = x || "autodock-gpu";
  const engY = y || (isEngines ? "gnina" : "autodock-gpu");
  const permutedRanks = [1, 4, 2, 5, 3, 6];
  const selectivities = [
    "shared_top",
    "selective_a",
    "shared_top",
    "neutral",
    "selective_b",
    "neutral",
  ];
  const rows = RESULTS.slice(0, 6).map((row, idx) => {
    const rA = row.rank;
    const rB = row.rank === null ? null : (permutedRanks[idx] ?? row.rank);
    return {
      ligand: row.ligand,
      a: scoreCell(row),
      b: isEngines
        ? figure("value", {
            value: row.cnn_aff ?? 6.2,
            unit: "pK",
            direction: "higher_better",
            basis: "results:gnina",
          })
        : scoreCell({
            ...row,
            adg:
              row.adg === null
                ? null
                : Number((row.adg + (idx % 2 === 0 ? 0.35 : -0.25)).toFixed(2)),
          }),
      rank_a: rA,
      rank_b: rB,
      rank_change: rA !== null && rB !== null ? rA - rB : null,
      selectivity_class: selectivities[idx] ?? "neutral",
      changed: rB !== rA,
    };
  });
  const baseDoc = {
    mode,
    available_engines: {
      a: ["autodock-gpu", "gnina"],
      b: ["autodock-gpu", "gnina"],
    },
    a: {
      id: a ?? "run-finished",
      run_id: a ?? "run-finished",
      name: isEngines
        ? `Example: TR vs 6 molecules (${engX})`
        : "Example: TR vs 6 molecules (Seed 8415)",
      engine: engX,
    },
    b: {
      id: (isEngines ? a : b) ?? "run-paused",
      run_id: (isEngines ? a : b) ?? "run-paused",
      name: isEngines
        ? `Example: TR vs 6 molecules (${engY})`
        : "Replicate screen (Seed 9021)",
      engine: engY,
    },
    comparable: isReplicates,
    replicates: isReplicates,
    why_not: isReplicates
      ? []
      : [
          isEngines
            ? "Two engines score on different scales: showing ranks only."
            : "The two screens used different seeds and molecule options, so only the shared molecules are compared.",
        ],
    differences: isEngines
      ? [{ field: "engine", a: engX, b: engY }]
      : [
          { field: "seed", a: "8415", b: "9021" },
          {
            field: "flexibility",
            a: "all free to bend",
            b: "1 rigid body (your choice)",
          },
        ],
    // The table is a page inside the document, as the server sends it (API_CONTRACT 1.4): the page reads the cursor to the end.
    rows: { rows, next_cursor: null, total: rows.length, total_is_estimate: false, applied: { sort: "rank_a", filter: "", q: "" } },
    summary: {
      spearman: 0.886,
      kendall_tau: 0.733,
      n: 6,
      top20_overlap: 6,
      top20_jaccard: 1.0,
      selective_a_count: 1,
      selective_b_count: 1,
      shared_top_count: 2,
      only_a: 0,
      only_b: 0,
    },
    movers: [
      { ligand: "nifurtimox", rank_change: -2 },
      { ligand: "fexinidazole", rank_change: 2 },
    ],
    spearman: figure("value", {
      value: 0.886,
      unit: "",
      basis: "computed:spearman",
    }),
  };
  if (isReplicates) {
    baseDoc.replicate_group = "cmp-demo:dry__autodock-gpu";
    baseDoc.replicate_summary = {
      seed_runs: [
        { run_id: a ?? "run-finished", name: "Seed 42", status: "done" },
        { run_id: b ?? "run-paused", name: "Seed 43", status: "done" },
        { run_id: "run-seed-44", name: "Seed 44", status: "done" },
      ],
      per_ligand: RESULTS.slice(0, 4).map((r, idx) => ({
        ligand: r.ligand,
        engine: engX,
        n_seeds: 3,
        n_converged: 3,
        convergence_rate: 1.0,
        mean: Number(((r.adg ?? -7.0) + 0.08).toFixed(2)),
        sd: Number((0.14 + idx * 0.05).toFixed(2)),
        median: r.adg ?? -7.0,
        iqr: 0.21,
        pose_stability_rate: idx === 0 ? 1.0 : 0.67,
        median_pairwise_rmsd_A: Number((0.62 + idx * 0.45).toFixed(2)),
      })),
      summary: {
        n_runs: 3,
        n_ligands: 4,
        mean_convergence_rate: 1.0,
        mean_pose_stability_rate: 0.75,
        median_pairwise_rmsd_A: 1.18,
        rmsd_cutoff_A: 2.0,
      },
    };
  }
  if (isPoses) {
    baseDoc.pose_rescores = {
      a: rescoresListDoc(a ?? "run-finished").rows,
      b: [],
    };
  }
  return baseDoc;
}

export function exportJob(sc, id) {
  return {
    job_id: `exp-${id}`,
    kind: "export",
    status: "running",
    events_url: `/api/jobs/exp-${id}/events`,
    result_url: `/api/exports/exp-${id}`,
    created_at: iso(),
    started_at: iso(),
    finished_at: null,
    progress: {
      phase: "writing",
      done: 1,
      total: 4,
      indeterminate: false,
      elapsed_s: 1,
    },
    result_ref: { kind: "run", id },
    error: null,
    last_event_seq: 1,
    epoch: 1,
    cancellable: true,
    includes: ["results.csv", "poses.sdf", "record.json", "methods.txt"],
  };
}

export function exportPreviewDoc(_sc, id, body = {}) {
  const include = body.include ?? {};
  const what = body.what ?? { kind: "all" };
  const folder = `ligandry_${String(id || "run_finished").replace(/[^A-Za-z0-9_.-]/g, "_")}`;
  const mols = what.kind === "top" ? Math.max(1, Number(what.n ?? 6)) : 6;
  const cells = mols * 2;
  const files = [];
  const caps = [];
  if (include.table_csv !== false) {
    files.push({ path: `${folder}/table.csv`, bytes_estimate: 400 * mols, count: mols });
  }
  if (include.record_json !== false) {
    files.push({ path: `${folder}/record.json`, bytes_estimate: 20_000, count: null });
  }
  if (include.table_xlsx !== false) {
    files.push({ path: `${folder}/table.xlsx`, bytes_estimate: 6_000 + 400 * mols, count: mols });
  }
  if (include.best_pose_sdf !== false) {
    files.push({ path: `${folder}/poses/`, bytes_estimate: 6_000 * cells, count: cells });
  }
  if (include.complexes_pdb) {
    files.push({ path: `${folder}/complexes/`, bytes_estimate: 60_000 * cells, count: cells });
  }
  if (include.viewer_script) {
    const ext = include.viewer_script === "pymol" ? "pml" : "cxc";
    const loaded = Math.min(30, cells);
    files.push({ path: `${folder}/complexes/load.${ext}`, bytes_estimate: 2_000, count: loaded });
    if (cells > 30) {
      caps.push({
        item: "viewer_script",
        cap: 30,
        of: cells,
        text: `The ${include.viewer_script === "pymol" ? "PyMOL" : "ChimeraX"} script loads 30 of ${cells} complexes; every complex is still in complexes/.`,
      });
    }
  }
  if (include.report_html) {
    files.push({ path: `${folder}/report.html`, bytes_estimate: 60_000, count: null });
  }
  if (include.script) {
    const fmt = include.script.format === "slurm" ? "sbatch" : "sh";
    files.push({ path: `${folder}/run.${fmt}`, bytes_estimate: 60_000, count: null });
  }
  if (include.flex_audit_json !== false) {
    files.push({ path: `${folder}/flexibility/`, bytes_estimate: 4_000 * mols, count: mols });
  }
  if (include.citations_bibtex) {
    files.push({ path: `${folder}/citations.bib`, bytes_estimate: 2_000, count: null });
  }
  if (include.figures) {
    files.push({ path: `${folder}/figures/`, bytes_estimate: 60_000, count: 4 });
  }
  return {
    files,
    total_bytes_estimate: files.reduce((acc, f) => acc + f.bytes_estimate, 0),
    caps,
    molecules: mols,
  };
}

export function exportScriptText(body = {}) {
  const fmt = body.format === "slurm" ? "slurm" : "bash";
  const target = body.run_id ?? body.plan_id ?? "ligandry-screen";
  if (fmt === "slurm") {
    return [
      "#!/usr/bin/env bash",
      `#SBATCH --job-name="ligandry-${target}"`,
      "#SBATCH --nodes=1",
      "#SBATCH --gres=gpu:1",
      "#SBATCH --cpus-per-task=8",
      "#SBATCH --time=04:00:00",
      "# Ligandry reproducible HPC SLURM docking pipeline",
      "set -euo pipefail",
      'WORKDIR="./ligandry_run"',
      'AUTODOCK_GPU="${AUTODOCK_GPU:-autodock_gpu}"',
      'echo "Running Ligandry SLURM pipeline in $WORKDIR"',
    ].join("\n");
  }
  return [
    "#!/usr/bin/env bash",
    `# Ligandry reproducible local Bash pipeline (${target})`,
    "set -euo pipefail",
    'WORKDIR="./ligandry_run"',
    'AUTODOCK_GPU="${AUTODOCK_GPU:-autodock_gpu}"',
    'echo "Running Ligandry Bash pipeline in $WORKDIR"',
  ].join("\n");
}

// ---- Campaign Matrix & Saved-Pose Rescoring (O9e) ------------------------------------------------------------------
const FAKE_CAMPAIGNS = new Map();
const FAKE_RESCORES = new Map();

function buildApplicability(treatments = [], engines = []) {
  const first = new Map();
  const out = [];
  for (const t of treatments) {
    for (const eid of engines) {
      const cellId = `${t.id}__${eid}`;
      const ins = eid === "boltz2" || eid === "dynamicbind";
      if (ins && first.has(eid)) {
        out.push({
          cell_id: cellId,
          treatment_id: t.id,
          treatment_label: t.label || t.id,
          waters: t.waters || "remove",
          selected_waters: t.selected_waters || [],
          engine_id: eid,
          active: false,
          deduplicated_to: first.get(eid),
          sensitivity_mode: eid === "boltz2" ? "sequence_only" : "protein_only",
          rationale:
            eid === "boltz2"
              ? "Boltz-2 reads only polymer sequence and ignores crystallographic waters; collapsed."
              : "DynamicBind uses polymer heavy atoms only and strips waters; collapsed.",
          status: "deduplicated (done)",
          run_ids: [],
        });
      } else {
        if (ins) first.set(eid, cellId);
        out.push({
          cell_id: cellId,
          treatment_id: t.id,
          treatment_label: t.label || t.id,
          waters: t.waters || "remove",
          selected_waters: t.selected_waters || [],
          engine_id: eid,
          active: true,
          deduplicated_to: null,
          sensitivity_mode: ins ? (eid === "boltz2" ? "sequence_only" : "protein_only") : "water_sensitive",
          rationale: "Coordinate-based docking engine; runs independently for each water treatment.",
          status: "done",
          run_ids: ["run-finished", "run-paused"],
        });
      }
    }
  }
  return out;
}

function defaultCampaignDetail() {
  const treatments = [
    { id: "dry", label: "Dry (no waters)", waters: "remove", selected_waters: [] },
    { id: "hydrated", label: "All crystallographic waters", waters: "keep", selected_waters: [] },
  ];
  const engines = ["autodock-gpu", "gnina", "boltz2"];
  const cells = buildApplicability(treatments, engines);
  return {
    id: "cmp-mmp1-demo",
    name: "Quercetin MMP-1 water matrix",
    status: "done",
    base_receptor_id: "tgt-tr",
    library_id: "lib-example",
    replicates: 3,
    seed_base: 42,
    created_at: iso(-3600_000),
    treatments,
    engines: [
      { engine: "autodock-gpu", label: "AutoDock-GPU", unit: "kcal/mol", direction: "lower_better" },
      { engine: "gnina", label: "GNINA", unit: "kcal/mol", direction: "lower_better" },
      { engine: "boltz2", label: "Boltz-2", unit: "probability", direction: "higher_better" },
    ],
    cells,
    matrix_rows: [
      {
        treatment_id: "dry",
        treatment_label: "Dry (no waters)",
        waters: "remove",
        ligand: "benznidazole",
        engines: {
          "autodock-gpu": {
            cell_id: "dry__autodock-gpu",
            active: true,
            status: "done",
            unit: "kcal/mol",
            stats: { median: -7.82, mean: -7.79, sd: 0.14, convergence_rate: 1.0, pose_stability_rate: 1.0, median_pairwise_rmsd_A: 0.72 },
          },
          gnina: {
            cell_id: "dry__gnina",
            active: true,
            status: "done",
            unit: "kcal/mol",
            stats: { median: -7.45, mean: -7.41, sd: 0.18, convergence_rate: 1.0, pose_stability_rate: 0.67, median_pairwise_rmsd_A: 1.35 },
          },
          boltz2: {
            cell_id: "dry__boltz2",
            active: true,
            status: "done",
            unit: "probability",
            stats: { median: 0.84, mean: 0.83, sd: 0.02, convergence_rate: 1.0, pose_stability_rate: 1.0, median_pairwise_rmsd_A: 0.48 },
          },
        },
      },
      {
        treatment_id: "hydrated",
        treatment_label: "All crystallographic waters",
        waters: "keep",
        ligand: "benznidazole",
        engines: {
          "autodock-gpu": {
            cell_id: "hydrated__autodock-gpu",
            active: true,
            status: "done",
            unit: "kcal/mol",
            stats: { median: -7.12, mean: -7.08, sd: 0.22, convergence_rate: 1.0, pose_stability_rate: 0.67, median_pairwise_rmsd_A: 1.62 },
          },
          gnina: {
            cell_id: "hydrated__gnina",
            active: true,
            status: "done",
            unit: "kcal/mol",
            stats: { median: -6.95, mean: -6.91, sd: 0.19, convergence_rate: 1.0, pose_stability_rate: 0.67, median_pairwise_rmsd_A: 1.44 },
          },
          boltz2: {
            cell_id: "hydrated__boltz2",
            active: false,
            deduplicated_to: "dry__boltz2",
            status: "deduplicated (done)",
            unit: "probability",
            stats: { median: 0.84, mean: 0.83, sd: 0.02, convergence_rate: 1.0, pose_stability_rate: 1.0, median_pairwise_rmsd_A: 0.48 },
          },
        },
      },
    ],
  };
}

export function campaignsListDoc() {
  if (!FAKE_CAMPAIGNS.has("cmp-mmp1-demo")) {
    FAKE_CAMPAIGNS.set("cmp-mmp1-demo", defaultCampaignDetail());
  }
  const rows = [...FAKE_CAMPAIGNS.values()].map((c) => {
    const activeCells = c.cells.filter((x) => x.active);
    return {
      id: c.id,
      name: c.name,
      status: c.status,
      base_receptor_id: c.base_receptor_id,
      library_id: c.library_id,
      replicates: c.replicates,
      n_treatments: c.treatments.length,
      n_engines: c.engines.length,
      n_active_cells: activeCells.length,
      n_deduplicated_cells: c.cells.length - activeCells.length,
      n_runs: activeCells.length * c.replicates,
      created_at: c.created_at,
    };
  });
  return { rows };
}

export function campaignPreflightDoc(body = {}) {
  const treatments = body.treatments ?? [];
  const engines = body.engines ?? [];
  const replicates = Number(body.replicates ?? 3);
  const matrix = buildApplicability(treatments, engines);
  const active = matrix.filter((c) => c.active).length;
  return {
    n_treatments: treatments.length,
    n_engines: engines.length,
    n_total_cells: matrix.length,
    n_active_cells: active,
    n_deduplicated_cells: matrix.length - active,
    replicates,
    n_runs_to_launch: active * replicates,
    n_ligands: 6,
    applicability: matrix,
  };
}

export function createCampaignDoc(body = {}) {
  const id = `cmp-${Math.random().toString(16).slice(2, 10)}`;
  const treatments = body.treatments ?? [{ id: "dry", label: "Dry (no waters)", waters: "remove", selected_waters: [] }];
  const engines = body.engines ?? ["autodock-gpu", "gnina"];
  const replicates = Number(body.replicates ?? 3);
  const cells = buildApplicability(treatments, engines);
  const engineMeta = engines.map((eid) => ({
    engine: eid,
    label: eid,
    unit: eid === "boltz2" ? "probability" : "kcal/mol",
    direction: eid === "boltz2" ? "higher_better" : "lower_better",
  }));
  const matrixRows = treatments.map((t, tIdx) => {
    const rowEngs = {};
    for (const eid of engines) {
      const cell = cells.find((c) => c.treatment_id === t.id && c.engine_id === eid);
      rowEngs[eid] = {
        cell_id: cell.cell_id,
        active: cell.active,
        deduplicated_to: cell.deduplicated_to,
        status: cell.status,
        unit: eid === "boltz2" ? "probability" : "kcal/mol",
        stats: {
          median: eid === "boltz2" ? 0.84 : Number((-7.6 + tIdx * 0.45).toFixed(2)),
          mean: eid === "boltz2" ? 0.83 : Number((-7.55 + tIdx * 0.45).toFixed(2)),
          sd: eid === "boltz2" ? 0.02 : 0.16,
          convergence_rate: 1.0,
          pose_stability_rate: 0.83,
          median_pairwise_rmsd_A: 0.94,
        },
      };
    }
    return {
      treatment_id: t.id,
      treatment_label: t.label || t.id,
      waters: t.waters || "remove",
      ligand: "benznidazole",
      engines: rowEngs,
    };
  });
  const doc = {
    id,
    name: body.name || "Campaign matrix",
    status: "done",
    base_receptor_id: body.base_receptor_id || "tgt-tr",
    library_id: body.library_id || "lib-example",
    replicates,
    seed_base: Number(body.seed_base ?? 42),
    created_at: iso(),
    treatments,
    engines: engineMeta,
    cells,
    matrix_rows: matrixRows,
  };
  FAKE_CAMPAIGNS.set(id, doc);
  return doc;
}

export function campaignDetailDoc(id) {
  if (!FAKE_CAMPAIGNS.has("cmp-mmp1-demo")) {
    FAKE_CAMPAIGNS.set("cmp-mmp1-demo", defaultCampaignDetail());
  }
  return FAKE_CAMPAIGNS.get(id) ?? null;
}

export function rescoresListDoc(runId, ligand = null) {
  const base = FAKE_RESCORES.get(runId) ?? [
    {
      rescore_id: "rsc-demo001",
      run_id: runId,
      ligand: "benznidazole",
      source_engine: "autodock-gpu",
      pose_rank: 1,
      pose_id: "benznidazole-1",
      rescore_engine: "gnina",
      cnn_scoring: "rescore",
      minimize: false,
      fixed_geometry: true,
      created_at: iso(-120_000),
      treatments: [
        {
          id: "dry",
          label: "Dry (no waters)",
          waters: "remove",
          selected_waters: [],
          status: "done",
          vina_affinity: figure("value", { value: -7.42, unit: "kcal/mol", direction: "lower_better", basis: "rescore:gnina" }),
          cnn_score: figure("value", { value: 0.781, unit: "0 to 1", direction: "higher_better", basis: "rescore:gnina" }),
          cnn_affinity: figure("value", { value: 6.14, unit: "pK", direction: "higher_better", basis: "rescore:gnina" }),
          delta_vina_kcal: 0.0,
          water_contacts: { water_count: 0, min_water_dist_A: null, nearest_water_id: null, clash_count: 0, hbond_candidate_count: 0 },
        },
        {
          id: "hydrated",
          label: "All crystallographic waters",
          waters: "keep",
          selected_waters: [],
          status: "done",
          vina_affinity: figure("value", { value: -5.85, unit: "kcal/mol", direction: "lower_better", basis: "rescore:gnina" }),
          cnn_score: figure("value", { value: 0.412, unit: "0 to 1", direction: "higher_better", basis: "rescore:gnina" }),
          cnn_affinity: figure("value", { value: 5.31, unit: "pK", direction: "higher_better", basis: "rescore:gnina" }),
          delta_vina_kcal: 1.57,
          water_contacts: { water_count: 112, min_water_dist_A: 1.78, nearest_water_id: "HOH:A:70", clash_count: 2, hbond_candidate_count: 1 },
        },
      ],
    },
  ];
  return {
    run_id: runId,
    rows: ligand ? base.filter((r) => r.ligand === ligand) : base,
  };
}

export function createRescoreDoc(runId, body = {}) {
  const rescoreId = `rsc-${Math.random().toString(16).slice(2, 10)}`;
  const treatments = (body.treatments ?? []).map((t, idx) => {
    const dry = t.waters === "remove";
    const vina = dry ? -7.42 : Number((-7.42 + idx * 1.45).toFixed(2));
    return {
      id: t.id,
      label: t.label || t.id,
      waters: t.waters || "remove",
      selected_waters: t.selected_waters || [],
      status: "done",
      vina_affinity: figure("value", { value: vina, unit: "kcal/mol", direction: "lower_better", basis: "rescore:gnina" }),
      cnn_score: figure("value", { value: dry ? 0.781 : 0.435, unit: "0 to 1", direction: "higher_better", basis: "rescore:gnina" }),
      cnn_affinity: figure("value", { value: dry ? 6.14 : 5.42, unit: "pK", direction: "higher_better", basis: "rescore:gnina" }),
      delta_vina_kcal: Number((vina - -7.42).toFixed(2)),
      water_contacts: dry
        ? { water_count: 0, min_water_dist_A: null, nearest_water_id: null, clash_count: 0, hbond_candidate_count: 0 }
        : { water_count: (t.selected_waters?.length || 12), min_water_dist_A: 1.84, nearest_water_id: t.selected_waters?.[0] ?? "HOH:A:70", clash_count: 1, hbond_candidate_count: 1 },
    };
  });
  const doc = {
    rescore_id: rescoreId,
    run_id: runId,
    ligand: body.ligand || "benznidazole",
    source_engine: body.source_engine || "autodock-gpu",
    pose_rank: Number(body.pose_rank ?? 1),
    pose_id: `${body.ligand || "benznidazole"}-${Number(body.pose_rank ?? 1)}`,
    rescore_engine: body.rescore_engine || "gnina",
    cnn_scoring: body.cnn_scoring || "rescore",
    minimize: Boolean(body.minimize),
    fixed_geometry: !body.minimize,
    created_at: iso(),
    treatments,
  };
  const existing = FAKE_RESCORES.get(runId) ?? [];
  FAKE_RESCORES.set(runId, [doc, ...existing]);
  return doc;
}

export function runReportHtml(sc, id) {
  const r = RUNS[id];
  if (!r) return null;
  if (id === "run-clean") {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Ligandry report: ${r.name}</title></head><body><header><h1>${r.name}</h1><div class="muted">Status: done. Finished: 6 of 6 molecules docked by AutoDock-GPU. No problems.</div></header><p class="muted">0 molecule(s) have problems.</p></body></html>`;
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Ligandry report: ${r.name}</title></head><body><header><h1>${r.name}</h1><div class="muted">Status: ${r.status}. No execution failures (see cautions below).</div><div class="warn-box" role="alert" data-hit-gated="true"><strong>Hit calls withheld (0 validated hits):</strong> Control ROC-AUC 0.42 (&lt;= 0.50).</div><div class="warn-box" role="alert" data-metal-clash-warning="true"><strong>Non-donor metal clash detected (1 pose(s)):</strong> nifurtimox (autodock-gpu): C9 to ZN 2.42 Å (&lt; 2.8 Å).</div></header><p class="warn" data-honest-problems="true">0 execution or flexibility failures, but scientific cautions apply: searches stopped at the search budget limit before convergence; hit calls are withheld by control validation.</p></body></html>`;
}


