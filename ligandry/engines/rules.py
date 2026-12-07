"""The rules the server enforces on engine settings, each producing a notice with a stable id (UX_SPEC 4.4, 4.8).

The browser renders what comes back; it holds none of these thresholds (L2, L11). Every rule reads its numbers from
engine metadata (the engine's own constants, the measured tables in engine-params.md) and says where they come from.
Notices are the one error object of 11.1 rule 2, built from the catalogue (`id` is the instance, `code` the stable
id), so the CLI and exports say the same words. `RULE_META` describes each rule for the schema root's
`x-ligandry.rules` (API_CONTRACT 4.17): severity, the fields it reads, and the values its sentence uses.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Sequence

from ..messages import load, notice
from .evidence import ENGINE_DOCS, ESTIMATE, NOTES_HOST, UNVERIFIED

# AutoDock-GPU: local-search methods that only refine (engine-params 3.1.1 `lsmet`), and the run-count rule.
ADG_REFINE_ONLY = ("sd", "fire", "adam")
ADG_RUNS_LOW_BELOW = 50                      # fewer runs than this with flexible molecules: ADG-RUNS-LOW
ADG_RUNS_LOW_FREE_BONDS = 10                 # ... where "flexible" means this many free bonds or more
ADG_NEV_WITHOUT_HEURISTICS = 2_500_000       # the engine's own budget once the automatic one is off
# GNINA: the names gnina 1.3.3 accepts for --cnn_scoring, and the slow modes with their measured or documented
# slowdown against `rescore` (engine-params 3.2.3). `metrics_rescore` / `metrics_refinement` were never valid (GN-CNN-INVALID).
GNINA_CNN_MODES = ("none", "rescore", "refinement", "metrorescore", "metrorefine", "all")
GNINA_SLOW_MODES: Dict[str, Optional[float]] = {"refinement": 64.0, "metrorescore": None, "metrorefine": None,
                                                "all": 1000.0}
GNINA_SLOW_EVIDENCE = {"refinement": ESTIMATE, "all": ENGINE_DOCS}
GNINA_BASE_SECONDS = 9.8                     # rescore, exhaustiveness 8, TR protein (notes, measured on similar)
# GNINA: exhaustiveness the upstream examples use per box volume (engine-params 3.2.1 [U][I]).
GNINA_EXHAUSTIVENESS_BY_VOLUME = ((27_000.0, 8), (64_000.0, 16), (216_000.0, 32), (None, 64))
# Boltz-2 affinity head: documented limits (engine-params 3.4 [U]).
BOLTZ_AFFINITY_MAX_ATOMS = 128
BOLTZ_AFFINITY_TRAINED_ATOMS = 56
# CellGemma: the whole model in bf16 needs about 15.4 GiB of graphics memory (docs/design/notes/cellgemma.md); below this the worker quantises.
CELLGEMMA_BF16_MIN_GB = 18
RIGID_ENGINES = "AutoDock-GPU, Vina-GPU and GNINA"


@dataclass
class Context:
    """What a rule may look at. Everything optional: a rule that lacks its inputs stays silent."""
    params: Dict[str, Any] = field(default_factory=dict)
    free_bonds: Sequence[int] = ()                 # written torsions per molecule, from the audit
    ligand_atoms: Sequence[int] = ()               # HEAVY atoms per molecule, for Boltz-2: it removes the hydrogens before it counts (schema.py)
    n_molecules: Optional[int] = None
    box_size: Optional[Sequence[float]] = None     # angstrom
    has_reference: bool = False                    # a reference molecule exists for autobox / flexdist
    receptor_chains: int = 1
    receptor_chain_used: Optional[str] = None
    workers: int = 1
    cpu_count: Optional[int] = None
    gpu_compute_capabilities: Sequence[str] = ()   # "12.0", ...
    gpu_memory_gb: Optional[float] = None          # the largest graphics memory on the host, in GB (1024 MB each); None: not detected
    opencl_available: Optional[bool] = None        # None: not detected
    wsl: bool = False
    online: bool = True                            # False while Settings, Network: Work offline is on (the contexts that read a draft set it)
    msa_choice: Optional[str] = None               # "server" | "file" | "empty" | None (not read from any parameters): what Boltz-2's alignment is

    @property
    def n(self) -> int:
        return self.n_molecules if self.n_molecules is not None else len(self.free_bonds)


Rule = Callable[[Context], Optional[Dict[str, Any]]]


def _subject(engine_id: str) -> Dict[str, str]:
    return {"kind": "engine", "id": engine_id}


# ---- AutoDock-GPU ------------------------------------------------------------------------------------------------------
def adg_ls_heur(ctx: Context) -> Optional[Dict[str, Any]]:
    """A refinement-only local search with the automatic budget aborts the whole batch (exit 255): block, with a fix."""
    lsmet = ctx.params.get("lsmet", "ad")
    if lsmet in ADG_REFINE_ONLY and ctx.params.get("heuristics", True):
        patch = [{"op": "replace", "path": "/heuristics", "value": False},
                 {"op": "replace", "path": "/nev", "value": ADG_NEV_WITHOUT_HEURISTICS}]
        return notice("ADG-LS-HEUR", "blocker", subject=_subject("autodock-gpu"), lsmet=lsmet,
                      nev=f"{ADG_NEV_WITHOUT_HEURISTICS:,}", fixes={"switch_budget_off": {"kind": "apply", "patch": patch}})
    return None


def adg_ls_not_docking(ctx: Context) -> Optional[Dict[str, Any]]:
    lsmet = ctx.params.get("lsmet", "ad")
    if lsmet in ("sd", "fire"):
        return notice("ADG-LS-NOT-DOCKING", "heads_up", subject=_subject("autodock-gpu"), evidence=ESTIMATE, lsmet=lsmet)
    return None


def adg_runs_low(ctx: Context) -> Optional[Dict[str, Any]]:
    nrun = int(ctx.params.get("nrun", 20) or 20)
    flexible = sum(1 for fb in ctx.free_bonds if fb >= ADG_RUNS_LOW_FREE_BONDS)
    if nrun < ADG_RUNS_LOW_BELOW and flexible:
        patch = [{"op": "replace", "path": "/nrun", "value": ADG_RUNS_LOW_BELOW}]
        return notice("ADG-RUNS-LOW", "heads_up", subject=_subject("autodock-gpu"), evidence=ESTIMATE, nrun=nrun,
                      runs=ADG_RUNS_LOW_BELOW, free_bonds=ADG_RUNS_LOW_FREE_BONDS, n=flexible,
                      fixes={"raise_runs": {"kind": "apply", "patch": patch}})
    return None


def x_rec_rigid(ctx: Context) -> Optional[Dict[str, Any]]:
    """Always: the docking engines hold the protein still (UX_SPEC 5.11); the engine card states it."""
    return notice("X-REC-RIGID", "info", evidence=ESTIMATE, persistent=True, engines=RIGID_ENGINES)


# ---- GNINA -------------------------------------------------------------------------------------------------------------
def gn_flex_pair(ctx: Context) -> Optional[Dict[str, Any]]:
    has_dist = ctx.params.get("flexdist") is not None
    has_ref = bool(ctx.params.get("flexdist_ligand"))
    if has_dist != has_ref:
        return notice("GN-FLEX-PAIR", "blocker", subject=_subject("gnina"), only=["set_both"],
                      missing="a reference molecule" if has_dist else "a distance")
    return None


def _duration(seconds: float) -> str:
    if seconds < 3600:
        return f"{seconds / 60:.0f} min"
    if seconds < 2 * 86400:
        return f"{seconds / 3600:.1f} h"
    return f"{seconds / 86400:.1f} days"


def gn_cnn_invalid(ctx: Context) -> Optional[Dict[str, Any]]:
    """A scoring mode GNINA does not know (`metrics_rescore`, `metrics_refinement`): it would stop at once (GN-CNN-INVALID)."""
    mode = ctx.params.get("cnn_scoring", "rescore")
    if mode in GNINA_CNN_MODES:
        return None
    patch = [{"op": "replace", "path": "/cnn_scoring", "value": "rescore"}]
    return notice("GN-CNN-INVALID", "blocker", subject=_subject("gnina"), value=mode,
                  fixes={"use_rescore": {"kind": "apply", "patch": patch}})


def gn_cnn_slow(ctx: Context) -> Optional[Dict[str, Any]]:
    mode = ctx.params.get("cnn_scoring", "rescore")
    if mode not in GNINA_SLOW_MODES:
        return None
    factor = GNINA_SLOW_MODES[mode]
    n = ctx.n or 1
    patch = [{"op": "replace", "path": "/cnn_scoring", "value": "rescore"}]
    fixes = {"use_rescore": {"kind": "apply", "patch": patch}}
    if factor is None:
        return notice("GN-CNN-SLOW", "heads_up", subject=_subject("gnina"), evidence=ESTIMATE, mode=mode,
                      estimate="its speed could not be measured: one molecule had not finished after 5 minutes",
                      basis=NOTES_HOST, fixes=fixes)
    projected = n * GNINA_BASE_SECONDS * factor
    return notice("GN-CNN-SLOW", "heads_up", subject=_subject("gnina"), evidence=GNINA_SLOW_EVIDENCE.get(mode, ESTIMATE),
                  mode=mode, estimate=f"about {factor:g} times slower here: {n:,} molecules would take about {_duration(projected)}",
                  basis=NOTES_HOST if mode == "refinement" else "upstream documentation", fixes=fixes)


def gn_cpu_oversub(ctx: Context) -> Optional[Dict[str, Any]]:
    if not ctx.cpu_count or ctx.workers <= 1 and ctx.params.get("cpu") is None:
        return None
    cpu = int(ctx.params.get("cpu") or ctx.cpu_count)
    if ctx.workers * cpu > ctx.cpu_count:
        suggested = max(1, ctx.cpu_count // ctx.workers)
        patch = [{"op": "replace", "path": "/cpu", "value": suggested}]
        return notice("GN-CPU-OVERSUB", "heads_up", subject=_subject("gnina"), evidence=ESTIMATE, workers=ctx.workers,
                      cpu=cpu, cores=ctx.cpu_count, suggested=suggested, fixes={"set_cpu": {"kind": "apply", "patch": patch}})
    return None


def gnina_exhaustiveness_for(volume: float) -> int:
    for limit, exhaustiveness in GNINA_EXHAUSTIVENESS_BY_VOLUME:
        if limit is None or volume <= limit:
            return exhaustiveness
    return GNINA_EXHAUSTIVENESS_BY_VOLUME[-1][1]


def gn_exh_box(ctx: Context) -> Optional[Dict[str, Any]]:
    if not ctx.box_size or len(ctx.box_size) != 3:
        return None
    volume = ctx.box_size[0] * ctx.box_size[1] * ctx.box_size[2]
    wanted = gnina_exhaustiveness_for(volume)
    have = int(ctx.params.get("exhaustiveness", 8) or 8)
    if have < wanted:
        patch = [{"op": "replace", "path": "/exhaustiveness", "value": wanted}]
        return notice("GN-EXH-BOX", "heads_up", subject=_subject("gnina"), evidence=UNVERIFIED, have=have, wanted=wanted,
                      volume=f"{volume:,.0f}", fixes={"raise_exhaustiveness": {"kind": "apply", "patch": patch}})
    return None


def gn_rank(ctx: Context) -> Optional[Dict[str, Any]]:
    return notice("GN-RANK", "info", subject=_subject("gnina"), evidence=ESTIMATE, persistent=True)


# ---- Vina-GPU ----------------------------------------------------------------------------------------------------------
def vg_no_opencl(ctx: Context) -> Optional[Dict[str, Any]]:
    if ctx.opencl_available is False:
        return notice("VG-NO-OPENCL", "blocker", subject=_subject("vina-gpu"), evidence=ESTIMATE, persistent=True,
                      wsl=" On WSL2 the NVIDIA driver offers CUDA only. Installing Vina-GPU from Ligandry adds an OpenCL runtime that runs on the card through CUDA." if ctx.wsl else "")
    return None


def vg_box(ctx: Context) -> Optional[Dict[str, Any]]:
    from .vina_gpu import BOX_LIMIT_A, VARIANTS

    if not ctx.box_size:
        return None
    variant = ctx.params.get("variant") or next(iter(VARIANTS))
    limit = BOX_LIMIT_A.get(variant)
    if limit and max(ctx.box_size) >= limit:
        return notice("VG-BOX", "blocker", subject=_subject("vina-gpu"), evidence=UNVERIFIED, variant=variant, limit=f"{limit:g}",
                      edge=f"{max(ctx.box_size):g}")
    return None


# ---- Boltz-2 -----------------------------------------------------------------------------------------------------------
def b2_chains(ctx: Context) -> Optional[Dict[str, Any]]:
    if ctx.receptor_chains > 1:
        chain = ctx.params.get("protein_chain") or ctx.receptor_chain_used or "the first chain"
        return notice("B2-CHAINS", "heads_up", subject=_subject("boltz2"), evidence=ENGINE_DOCS, chain=chain,
                      chains=ctx.receptor_chains)
    return None


def b2_lig_size(ctx: Context) -> Optional[Dict[str, Any]]:
    if not ctx.ligand_atoms or not ctx.params.get("predict_affinity", True):
        return None
    over = sum(1 for a in ctx.ligand_atoms if a > BOLTZ_AFFINITY_MAX_ATOMS)
    large = sum(1 for a in ctx.ligand_atoms if BOLTZ_AFFINITY_TRAINED_ATOMS < a <= BOLTZ_AFFINITY_MAX_ATOMS)
    if over:
        return notice("B2-LIG-SIZE", "blocker", subject=_subject("boltz2"), evidence=ENGINE_DOCS, n=over,
                      limit=BOLTZ_AFFINITY_MAX_ATOMS, trained=BOLTZ_AFFINITY_TRAINED_ATOMS)
    if large:
        return notice("B2-LIG-SIZE", "heads_up", subject=_subject("boltz2"), evidence=ENGINE_DOCS, n=large,
                      limit=BOLTZ_AFFINITY_MAX_ATOMS, trained=BOLTZ_AFFINITY_TRAINED_ATOMS)
    return None


def b2_not_docking(ctx: Context) -> Optional[Dict[str, Any]]:
    """Always: Boltz-2 predicts the complex from scratch; the box is a hint at most (engine-params 3.4.3)."""
    return notice("B2-NOT-DOCKING", "info", subject=_subject("boltz2"), evidence=ENGINE_DOCS, persistent=True)


def msa_choice_of(params: Dict[str, Any]) -> str:
    """What the alignment of a Boltz-2 run is, read from the parameters the adapter is given: `empty` when none is named (the adapter's default, whatever door
    the run came through: it sends nothing), `server` (the sequence is sent to the ColabFold server) or a file. Read as the adapter reads it (`msa or empty`), so a
    run that would send nothing is never refused for what it would send."""
    msa = params.get("msa") or "empty"
    return "server" if msa == "server" else "empty" if msa == "empty" else "file"


def b2_msa_offline(ctx: Context) -> Optional[Dict[str, Any]]:
    """Work offline is on and the alignment would come from the ColabFold server, which is sent the protein's sequence (UX_SPEC 7.4: Work
    offline stops every feature that contacts a host; the alignment is fetched by the engine itself, so only the plan can stop it)."""
    if ctx.online or ctx.msa_choice != "server":
        return None
    patch = [{"op": "replace", "path": "/msa", "value": "empty"}]
    return notice("B2-MSA-OFFLINE", "blocker", subject=_subject("boltz2"), fixes={"skip_alignment": {"kind": "apply", "patch": patch}})


def msa_server_decision(ctx: Context) -> Optional[Dict[str, Any]]:
    """The Boltz-2 alignment Decision (UX_SPEC 4.4): no default, three options, the server one disabled offline."""
    if ctx.msa_choice in ("server", "file", "empty"):
        return None
    cat = load()
    options = []
    for option_id, value in (("server", "server"), ("file", None), ("empty", "empty")):
        patch = [{"op": "replace", "path": "/msa", "value": value}] if value else [{"op": "replace", "path": "/msa", "value": "{file}"}]
        option = {"id": option_id, "label": cat.text(f"engines.msa_server.option.{option_id}.label"),
                  "consequence": cat.text(f"engines.msa_server.option.{option_id}.consequence"),
                  "patch": patch, "recommended": False, "needs_ack": False, "policy_answerable": True}
        if option_id == "server" and not ctx.online:
            option["available"] = False
            option["reason"] = cat.text("engines.msa_server.option.server.offline")
        options.append(option)
    return {"id": "msa_server", "kind": "msa_server", "question": cat.text("engines.msa_server.question"),
            "required": True, "options": options, "affects": {"ligands": ctx.n, "engines": ["boltz2"], "ligand_names": None},
            "step": "engines", "answered_by": None}


# ---- DynamicBind -------------------------------------------------------------------------------------------------------
def db_blind(ctx: Context) -> Optional[Dict[str, Any]]:
    """Always: DynamicBind searches the whole protein; the box is not used (engine-params 3.5.3)."""
    return notice("DB-BLIND", "info", subject=_subject("dynamicbind"), evidence=ENGINE_DOCS, persistent=True)


def db_no_relax(ctx: Context) -> Optional[Dict[str, Any]]:
    return notice("DB-NO-RELAX", "info", subject=_subject("dynamicbind"), evidence=ENGINE_DOCS, persistent=True)


def db_score_dir(ctx: Context) -> Optional[Dict[str, Any]]:
    return notice("DB-SCORE-DIR", "info", subject=_subject("dynamicbind"), persistent=True)


# ---- CellGemma ---------------------------------------------------------------------------------------------------------------
def cg_not_docking(ctx: Context) -> Optional[Dict[str, Any]]:
    """Always: CellGemma predicts how cells respond to a molecule; it does not dock, use the protein or make a pose."""
    return notice("CG-NOT-DOCKING", "info", subject=_subject("cellgemma"), evidence=ENGINE_DOCS, persistent=True)


def cg_research_only(ctx: Context) -> Optional[Dict[str, Any]]:
    """Always: the model card forbids clinical use and asks for laboratory validation of every prediction."""
    return notice("CG-RESEARCH-ONLY", "info", subject=_subject("cellgemma"), evidence=ENGINE_DOCS, persistent=True)


def cg_small_gpu(ctx: Context) -> Optional[Dict[str, Any]]:
    """A graphics card under 18 GB cannot hold the model in bf16: the worker quantises the layers to 4 bits (an estimate from the checkpoint's sizes)."""
    if ctx.gpu_memory_gb is not None and ctx.gpu_memory_gb < CELLGEMMA_BF16_MIN_GB:
        return notice("CG-SMALL-GPU", "heads_up", subject=_subject("cellgemma"), evidence=UNVERIFIED, persistent=True, gb=CELLGEMMA_BF16_MIN_GB,
                      have=f"{ctx.gpu_memory_gb:.0f}")
    return None


def cg_no_signature(ctx: Context) -> Optional[Dict[str, Any]]:
    """The signature readout scores the genes the person names; with none named there is nothing to score."""
    from ..cellgemma import parse_gene_list

    if ctx.params.get("readout") == "signature" and not (parse_gene_list(ctx.params.get("up_genes")) or parse_gene_list(ctx.params.get("down_genes"))):
        patch = [{"op": "replace", "path": "/readout", "value": "response_strength"}]
        return notice("CG-NO-SIGNATURE", "blocker", subject=_subject("cellgemma"), fixes={"use_response_strength": {"kind": "apply", "patch": patch}})
    return None


RULES: Dict[str, Sequence[Rule]] = {
    "autodock-gpu": (adg_ls_heur, adg_ls_not_docking, adg_runs_low, x_rec_rigid),
    "gnina": (gn_flex_pair, gn_cnn_invalid, gn_cnn_slow, gn_cpu_oversub, gn_exh_box, gn_rank, x_rec_rigid),
    "vina-gpu": (vg_no_opencl, vg_box, x_rec_rigid),
    "boltz2": (b2_chains, b2_lig_size, b2_msa_offline, b2_not_docking),
    "dynamicbind": (db_blind, db_no_relax, db_score_dir),
    "cellgemma": (cg_no_signature, cg_not_docking, cg_research_only, cg_small_gpu),
}
ALWAYS: Dict[str, Sequence[str]] = {          # notices that hold regardless of settings (shown on the engine card)
    "autodock-gpu": ("X-REC-RIGID",), "gnina": ("GN-RANK", "X-REC-RIGID"), "vina-gpu": ("X-REC-RIGID",),
    "boltz2": ("B2-NOT-DOCKING",), "dynamicbind": ("DB-BLIND", "DB-NO-RELAX", "DB-SCORE-DIR"),
    "cellgemma": ("CG-NOT-DOCKING", "CG-RESEARCH-ONLY", "CG-SMALL-GPU"),     # the last one only when the host card is small
}
# What each rule is, for the schema root (`x-ligandry.rules`): severity, the fields it reads, the sentence's values.
RULE_META: Dict[str, Dict[str, Any]] = {
    "ADG-LS-HEUR": {"engine": "autodock-gpu", "severity": "blocker", "fields": ["lsmet", "heuristics", "nev"],
                    "values": {"lsmet": "sd or fire", "nev": f"{ADG_NEV_WITHOUT_HEURISTICS:,}"}},
    "ADG-LS-NOT-DOCKING": {"engine": "autodock-gpu", "severity": "heads_up", "fields": ["lsmet"], "values": {"lsmet": "sd or fire"}},
    "ADG-RUNS-LOW": {"engine": "autodock-gpu", "severity": "heads_up", "fields": ["nrun"],
                     "values": {"runs": ADG_RUNS_LOW_BELOW, "free_bonds": ADG_RUNS_LOW_FREE_BONDS}},
    "ADG-BUDGET-CAP": {"engine": "autodock-gpu", "severity": "heads_up", "fields": ["heurmax", "nrun"], "values": {}},
    "GN-FLEX-PAIR": {"engine": "gnina", "severity": "blocker", "fields": ["flexdist", "flexdist_ligand"], "values": {}},
    "GN-CNN-INVALID": {"engine": "gnina", "severity": "blocker", "fields": ["cnn_scoring"], "values": {}},
    "GN-CNN-SLOW": {"engine": "gnina", "severity": "heads_up", "fields": ["cnn_scoring"],
                    "values": {"mode": "refinement, metrorescore, metrorefine or all"}},
    "GN-CPU-OVERSUB": {"engine": "gnina", "severity": "heads_up", "fields": ["cpu"], "values": {}},
    "GN-EXH-BOX": {"engine": "gnina", "severity": "heads_up", "fields": ["exhaustiveness"], "values": {}},
    "GN-RANK": {"engine": "gnina", "severity": "info", "fields": [], "values": {}},
    "VG-NO-OPENCL": {"engine": "vina-gpu", "severity": "blocker", "fields": [], "values": {"wsl": ""}},
    "VG-BOX": {"engine": "vina-gpu", "severity": "blocker", "fields": ["variant"], "values": {}},
    "B2-CHAINS": {"engine": "boltz2", "severity": "heads_up", "fields": ["protein_chain"], "values": {}},
    "B2-LIG-SIZE": {"engine": "boltz2", "severity": "blocker", "fields": ["predict_affinity"],
                    "values": {"limit": BOLTZ_AFFINITY_MAX_ATOMS, "trained": BOLTZ_AFFINITY_TRAINED_ATOMS}},
    "B2-MSA-OFFLINE": {"engine": "boltz2", "severity": "blocker", "fields": ["msa"], "values": {}},
    "DB-NO-RELAX": {"engine": "dynamicbind", "severity": "info", "fields": ["no_relax", "num_workers"], "values": {}},
    "DB-SCORE-DIR": {"engine": "dynamicbind", "severity": "info", "fields": [], "values": {}},
    "CG-NO-SIGNATURE": {"engine": "cellgemma", "severity": "blocker", "fields": ["readout", "up_genes", "down_genes"], "values": {}},
    "CG-NOT-DOCKING": {"engine": "cellgemma", "severity": "info", "fields": [], "values": {}},
    "CG-RESEARCH-ONLY": {"engine": "cellgemma", "severity": "info", "fields": [], "values": {}},
    "CG-SMALL-GPU": {"engine": "cellgemma", "severity": "heads_up", "fields": ["precision"], "values": {"gb": CELLGEMMA_BF16_MIN_GB}},
}
CARD_NOTICE_CODES = ("ADG-LS-HEUR", "ADG-LS-NOT-DOCKING", "GN-FLEX-PAIR", "GN-CNN-SLOW", "GN-CNN-INVALID", "GN-CPU-OVERSUB",
                     "ADG-RUNS-LOW", "GN-EXH-BOX", "VG-NO-OPENCL", "VG-BOX", "B2-CHAINS", "B2-LIG-SIZE",
                     "DB-NO-RELAX", "DB-SCORE-DIR", "GN-RANK", "CG-NO-SIGNATURE", "CG-NOT-DOCKING", "CG-RESEARCH-ONLY", "CG-SMALL-GPU")


def _applied(rule: Rule, ctx: Context) -> Optional[Dict[str, Any]]:
    try:
        return rule(ctx)
    except (TypeError, ValueError, ArithmeticError):
        return None                          # a value the rule cannot read (a word where it needs a number): the parameter check reports it


def check(engine_id: str, ctx: Context) -> List[Dict[str, Any]]:
    """Every notice the engine's rules raise for this context, blockers first, in a stable order."""
    found = [n for rule in RULES.get(engine_id, ()) for n in [_applied(rule, ctx)] if n]
    order = {"blocker": 0, "decision": 1, "failure": 2, "invalid": 3, "heads_up": 4, "info": 5}
    return sorted(found, key=lambda n: order.get(n["severity"], 9))


def decisions(engine_id: str, ctx: Context) -> List[Dict[str, Any]]:
    """Decisions an engine raises before Start (today only Boltz-2's alignment choice)."""
    if engine_id == "boltz2":
        d = msa_server_decision(ctx)
        return [d] if d else []
    return []


def blockers(engine_id: str, ctx: Context) -> List[Dict[str, Any]]:
    return [n for n in check(engine_id, ctx) if n["severity"] == "blocker"]


def rule_docs(engine_id: str) -> List[Dict[str, Any]]:
    """The engine's rules as the schema root lists them: `{id, severity, fields, text, fix}` (API_CONTRACT 4.17)."""
    cat = load()
    out = []
    for code, meta in RULE_META.items():
        if meta["engine"] != engine_id:
            continue
        found = cat.find(code)
        fields = found[1] if found else {}
        text = str(fields.get("title", code)).format_map(_Fill(meta["values"]))
        fixes = fields.get("fixes") or []
        fix = None
        if fixes:
            first = dict(fixes[0])
            first["label"] = str(first.get("label", "")).format_map(_Fill(meta["values"]))
            fix = first
        out.append({"id": code, "severity": meta["severity"], "fields": list(meta["fields"]), "text": text, "fix": fix})
    return out


class _Fill(dict):
    def __missing__(self, key: str) -> str:
        return "{" + key + "}"
