"""CellGemma adapter, batch-oriented.

CellGemma (Google DeepMind, Gemma 4 E4B) predicts how the gene expression of a human cell changes when a perturbation is applied:
here, a small molecule at a stated concentration. It is not a docking engine. It reads the molecule's SMILES and name as text, never
a structure; it ignores the protein and the box; it makes no pose. The score is a readout of the predicted change of the cell's
transcriptome: the strength of the response (root mean square of the log-fold change over all genes) or how well the change matches
a gene signature the person gives. Higher is more of that quantity; neither says whether the molecule binds anything.

The model is loaded once per batch by `cellgemma_worker.py` (run under the engine's own environment), which writes one folder per
molecule: `response.json`, `predicted_lfc.csv`, or `error.json`. This adapter writes the request, builds the command and reads
those files back. The plain logic (prompt, parser, decoder, readouts) lives in `ligandry/cellgemma.py`.

Never run on a Ligandry computer with the real weights: the card says so (`unverified`), no time is estimated, and the component
is marked `verified = false`. docs/design/notes/cellgemma.md lists what to check on the first real run.
"""

from __future__ import annotations

import json
import math
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Set

from .. import cellgemma as cg
from ..messages import load as _catalogue
from .annotations import annotate
from .base import HONOUR_KINDS, BatchEngine, BatchSpec, EngineStatus, JobSpec, Result, register
from .evidence import ENGINE_DOCS

WORKER = Path(__file__).with_name("cellgemma_worker.py")
ENV_NAME = "cellgemma"
READOUTS = ("response_strength", "signature")
DEFAULTS: Dict[str, Any] = {
    "dataset": cg.DEFAULT_DATASET, "concentration": cg.DEFAULT_CONCENTRATION_UM, "cell_index": 0, "baseline_file": None,
    "readout": "response_strength", "up_genes": None, "down_genes": None, "n_samples": 1, "temperature": cg.DEFAULT_TEMPERATURE,
    "max_new_tokens": cg.DEFAULT_MAX_NEW_TOKENS, "seed": None, "precision": "auto", "max_gpu_memory_gb": None, "device": 0,
    "save_expression": True,
}
_PROBE = ("import importlib.metadata as m, torch, transformers; "
          "print('CellGemma runtime: torch', m.version('torch'), 'transformers', m.version('transformers'))")
_RE_RUNTIME = re.compile(r"torch (\S+) transformers (\S+)")


@dataclass
class LogEvent:
    """What the runner reads from a batch's output: the same shape as AutoDock-GPU's `LogEvent` (kind, ligand, seconds)."""
    kind: str                                    # started | finished | error
    ligand: Optional[str] = None
    seconds: Optional[float] = None
    notice: Optional[Dict[str, Any]] = None
    text: Optional[str] = None


class BatchLog:
    """Reads the worker's JSON lines as they arrive, so each molecule counts when it is done instead of when the batch ends."""

    def __init__(self) -> None:
        self.current_ligand: Optional[str] = None
        self.warnings: List[str] = []

    def feed(self, line: str) -> List[LogEvent]:
        text = line.strip()
        if not text.startswith("{"):
            return []
        try:
            event = json.loads(text)
        except ValueError:
            return []
        kind, name = event.get("event"), event.get("ligand")
        if kind == "ligand_start":
            self.current_ligand = name
            return [LogEvent("started", name)]
        if kind == "ligand_done":
            return [LogEvent("finished", name, seconds=event.get("seconds"))]
        if kind == "ligand_error":
            return [LogEvent("finished", name, seconds=event.get("seconds"), text=event.get("error"))]
        if kind == "warning":
            self.warnings.append(str(event.get("message")))
        return []


class CellGemma(BatchEngine):
    id = "cellgemma"
    name = "CellGemma"
    short = "cg"
    component = "cellgemma"
    capabilities = frozenset({"cell_response", "needs_smiles", "batch"})
    uses_cuda = True
    device_param, device_index_base, device_kind = "device", 0, "index"
    HONOURS = {kind: "not_applicable" for kind in HONOUR_KINDS}
    # ---- card facts (API_CONTRACT 4.16); none of them verified on a Ligandry computer ----
    runtime_model = "batch"
    needs_box = "none"                            # the protein and the box are not used
    protein_treatment = "not_used"
    molecule_treatment = "smiles_text"            # the SMILES is written into a text prompt; no structure is built
    pose_format, pose_collected = "none", False
    citation_url = cg.MODEL_CARD_URL

    # ---- where it lives ----------------------------------------------------------------------------------------
    @staticmethod
    def model_dir(prefix: Path) -> Path:
        return Path(prefix) / "components" / "cellgemma" / "model"

    def detect(self, prefix: Path) -> EngineStatus:
        prefix = Path(prefix)
        python = prefix / "envs" / ENV_NAME / "bin" / "python"
        if not python.exists():
            return EngineStatus(False, message="component not installed")
        problems = cg.check_model_dir(self.model_dir(prefix), cg.expected_files())
        if problems:
            return EngineStatus(False, executable=python, message="model files missing or incomplete: " + cg.summarize_problems(problems))
        return EngineStatus(True, executable=python, version=cg.MODEL_VERSION)

    def environment(self, prefix: Path) -> Dict[str, str]:
        """No network (the model is read from disk; molecules never leave this computer), quiet tokenizers, a kinder allocator."""
        return {"HF_HUB_OFFLINE": "1", "TRANSFORMERS_OFFLINE": "1", "HF_HUB_DISABLE_TELEMETRY": "1", "TOKENIZERS_PARALLELISM": "false",
                "PYTORCH_CUDA_ALLOC_CONF": "expandable_segments:True", "OMP_NUM_THREADS": os.environ.get("OMP_NUM_THREADS", "4")}

    def probe_command(self, executable: Path) -> List[str]:
        return [str(executable), "-c", _PROBE]

    def parse_version(self, first_line: Optional[str]) -> Optional[str]:
        m = _RE_RUNTIME.search(first_line or "")
        return f"{cg.MODEL_VERSION} (torch {m.group(1)}, transformers {m.group(2)})" if m else None

    # ---- what it says about itself ----------------------------------------------------------------------------------
    def scores(self) -> List[Dict[str, Any]]:
        return [{"key": "score", "unit": "log-fold change", "direction": "higher_better", "primary": True, "typical": None,
                 "uncertainty_note": "one sampled answer is noisy: average several (not measured here); not a binding score and not comparable with docking scores"},
                {"key": "response_strength", "unit": "log-fold change", "direction": "higher_better", "primary": False, "typical": None,
                 "uncertainty_note": "a magnitude only: it says nothing about which genes move or in which direction"},
                {"key": "signature_score", "unit": "log-fold change", "direction": "higher_better", "primary": False, "typical": None,
                 "uncertainty_note": "only as good as the signature you give; a gene the dataset does not have is left out"}]

    def constraints(self) -> List[Dict[str, Any]]:
        return [{"id": "box", "max": None, "source": "engine_docs", "evidence": ENGINE_DOCS, "basis": "the protein and the box are not used"},
                {"id": "poses", "collected": False, "source": "adapter", "evidence": ENGINE_DOCS,
                 "basis": "the model predicts gene expression, not a structure"}]

    def schema(self) -> Dict[str, Any]:
        d = DEFAULTS
        return annotate(self.id, {"type": "object", "properties": {
            "dataset": {"type": "string", "enum": list(cg.SMALL_MOLECULE_DATASETS), "default": d["dataset"], "title": "Cell dataset"},
            "concentration": {"type": "number", "default": d["concentration"], "exclusiveMinimum": 0, "title": "Concentration (µM)"},
            "cell_index": {"type": "integer", "default": d["cell_index"], "minimum": 0, "title": "Example control cell (0-based)"},
            "baseline_file": {"type": "string", "title": "Baseline cell file (CSV: gene,expression)"},
            "readout": {"type": "string", "enum": list(READOUTS), "default": d["readout"], "title": "Readout"},
            "up_genes": {"type": "string", "title": "Genes that should go up (signature readout)"},
            "down_genes": {"type": "string", "title": "Genes that should go down (signature readout)"},
            "n_samples": {"type": "integer", "default": d["n_samples"], "minimum": 1, "maximum": 100, "title": "Sampled answers per molecule"},
            "temperature": {"type": "number", "default": d["temperature"], "exclusiveMinimum": 0, "maximum": 2, "title": "Sampling temperature"},
            "max_new_tokens": {"type": "integer", "default": d["max_new_tokens"], "minimum": 1, "maximum": 14000, "title": "Longest answer (tokens)"},
            "seed": {"type": "integer"},
            "precision": {"type": "string", "enum": list(cg.PRECISIONS), "default": d["precision"], "title": "Numeric precision"},
            "max_gpu_memory_gb": {"type": "number", "exclusiveMinimum": 0, "title": "Graphics memory to use at most (GB)"},
            "device": {"type": "integer", "default": d["device"], "title": "GPU index (0-based)"},
            "save_expression": {"type": "boolean", "default": d["save_expression"], "title": "Keep the predicted expression of every gene"},
        }})

    def rule_covers(self, problem: str, rule_codes: Set[str]) -> bool:
        """`CG-NO-SIGNATURE` says "a signature readout needs at least one gene" with a fix that goes back to the response strength."""
        return "CG-NO-SIGNATURE" in rule_codes and "needs at least one gene" in problem

    def check_params(self, params: Dict[str, Any]) -> List[str]:
        """Why a screen with these settings cannot run, one sentence each; empty when it can. The planner makes them blockers."""
        p = {**DEFAULTS, **{k: v for k, v in params.items() if v is not None}}          # None means "the default"
        problems: List[str] = []
        if p["dataset"] not in cg.SMALL_MOLECULE_DATASETS:
            problems.append(f"CellGemma builds small-molecule prompts for the datasets {', '.join(cg.SMALL_MOLECULE_DATASETS)}, not '{p['dataset']}'.")
        try:
            cg.format_concentration(p["concentration"])
        except cg.RequestError as exc:
            problems.append(f"{exc}.")
        if not isinstance(p["cell_index"], int) or isinstance(p["cell_index"], bool) or p["cell_index"] < 0:
            problems.append("The example cell number must be 0 or more.")
        if p["baseline_file"] and not Path(str(p["baseline_file"])).is_file():
            problems.append(f"The baseline cell file '{p['baseline_file']}' was not found on this computer.")
        if p["readout"] not in READOUTS:
            problems.append(f"The readout must be one of {', '.join(READOUTS)}.")
        elif p["readout"] == "signature" and not (cg.parse_gene_list(p["up_genes"]) or cg.parse_gene_list(p["down_genes"])):
            problems.append("A signature readout needs at least one gene that should go up or one that should go down.")
        if not isinstance(p["n_samples"], int) or isinstance(p["n_samples"], bool) or p["n_samples"] < 1:
            problems.append("The number of sampled answers must be 1 or more.")
        if not isinstance(p["temperature"], (int, float)) or isinstance(p["temperature"], bool) or not 0 < p["temperature"] <= 2:
            problems.append("The sampling temperature must be above 0 and at most 2.")
        if not isinstance(p["max_new_tokens"], int) or isinstance(p["max_new_tokens"], bool) or p["max_new_tokens"] < 1:
            problems.append("The longest answer must be 1 token or more.")
        if p["precision"] not in cg.PRECISIONS:
            problems.append(f"The precision must be one of {', '.join(cg.PRECISIONS)}.")
        cap = p["max_gpu_memory_gb"]
        if cap is not None and (not isinstance(cap, (int, float)) or isinstance(cap, bool) or not cap > 0):
            problems.append("The graphics memory limit must be a number above 0.")
        return problems

    # ---- batch API ------------------------------------------------------------------------------------------------
    def _settings(self, params: Dict[str, Any]) -> Dict[str, Any]:
        p = {**DEFAULTS, **{k: v for k, v in params.items() if k in DEFAULTS and v is not None}}
        return {"schema": 1, "dataset": p["dataset"], "concentration": p["concentration"], "concentration_unit": "uM", "cell_index": p["cell_index"],
                "baseline_file": str(p["baseline_file"]) if p["baseline_file"] else None, "readout": p["readout"],
                "up_genes": cg.parse_gene_list(p["up_genes"]), "down_genes": cg.parse_gene_list(p["down_genes"]), "temperature": p["temperature"],
                "max_new_tokens": p["max_new_tokens"], "n_samples": p["n_samples"], "seed": p["seed"], "precision": p["precision"],
                "max_gpu_memory_gb": p["max_gpu_memory_gb"], "device": p["device"], "save_expression": bool(p["save_expression"])}

    @staticmethod
    def _folders(batch: BatchSpec) -> List[Path]:
        return [batch.workdir / name for name in cg.ligand_dirnames([lig.name for lig in batch.ligands])]

    def prepare_batch(self, batch: BatchSpec) -> None:
        """Writes `request.json` and clears whatever an earlier attempt left for these molecules, so a resumed batch never reads an old answer."""
        problems = self.check_params(batch.params)
        if problems:
            raise ValueError(" ".join(problems))
        batch.workdir.mkdir(parents=True, exist_ok=True)
        for folder in self._folders(batch):
            for stale in (cg.RESPONSE_FILE, cg.LFC_FILE, cg.ERROR_FILE):
                (folder / stale).unlink(missing_ok=True)
        request = {**self._settings(batch.params), "ligands": [{"name": lig.name, "smiles": lig.smiles} for lig in batch.ligands]}
        (batch.workdir / cg.REQUEST_FILE).write_text(json.dumps(request, indent=1) + "\n", encoding="utf-8")

    def build_batch_command(self, batch: BatchSpec, executable: Path) -> List[str]:
        """`executable` is the engine environment's Python: `<prefix>/envs/cellgemma/bin/python`."""
        parents = executable.parents
        prefix = parents[3] if len(parents) > 3 else Path("<prefix>")
        return [str(executable), str(WORKER), "--request", str(batch.workdir / cg.REQUEST_FILE), "--workdir", str(batch.workdir),
                "--model-dir", str(self.model_dir(prefix))]

    def log_reader(self) -> BatchLog:
        return BatchLog()

    def parse_batch(self, batch: BatchSpec, stdout: str, log: Optional[BatchLog] = None) -> List[Result]:
        return [self._result(batch, lig.name, folder) for lig, folder in zip(batch.ligands, self._folders(batch))]

    def parse_partial(self, batch: BatchSpec, log: Optional[BatchLog] = None) -> List[Result]:
        """After a stop or a crash: the molecules whose answer was completely written. The rest stay pending."""
        return [self._result(batch, lig.name, folder) for lig, folder in zip(batch.ligands, self._folders(batch))
                if (folder / cg.RESPONSE_FILE).is_file() or (folder / cg.ERROR_FILE).is_file()]

    def _result(self, batch: BatchSpec, name: str, folder: Path) -> Result:
        error_path, response_path = folder / cg.ERROR_FILE, folder / cg.RESPONSE_FILE
        if error_path.is_file():
            doc = _read_json(error_path) or {}
            return Result(name, self.id, error=str(doc.get("error") or "CellGemma could not predict this molecule"),
                          extras={"_details": {"code": str(doc.get("code") or "ENGINE_EXCEPTION"), "raw": "\n".join(doc.get("traceback_tail") or []) or None,
                                               "engine_version": cg.MODEL_VERSION}})
        if not response_path.is_file():
            return Result(name, self.id, error="CellGemma wrote no answer for this molecule: see the engine log",
                          extras={"_details": {"code": "NO_OUTPUT"}})
        doc = _read_json(response_path)
        if not isinstance(doc, dict) or not isinstance(doc.get("readouts"), dict):
            return Result(name, self.id, error="CellGemma's answer file for this molecule is damaged", extras={"_details": {"code": "BAD_OUTPUT"}})
        readout = (batch.params.get("readout") or DEFAULTS["readout"])
        key = "signature_score" if readout == "signature" else "response_strength"
        scores = doc["readouts"]
        value = scores.get(key)
        if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(float(value)):
            return Result(name, self.id, error=f"CellGemma did not report the {readout.replace('_', ' ')} readout for this molecule",
                          extras={"_details": {"code": "NO_READOUT"}})
        extras: Dict[str, Any] = {k: float(scores[k]) for k in ("n_up", "n_down", "n_samples", "response_strength") if isinstance(scores.get(k), (int, float))}
        if isinstance(scores.get("signature_score"), (int, float)):
            extras["signature_score"] = float(scores["signature_score"])
        extras["seconds"] = float(doc.get("seconds") or 0.0)
        extras["precision_used"] = str(doc.get("precision") or "unknown")        # text: the store keeps it with the result's details
        details: Dict[str, Any] = {"engine_version": cg.MODEL_VERSION, "dataset": doc.get("dataset"), "concentration_uM": doc.get("concentration"),
                                   "cell": doc.get("cell"), "readout": readout, "stub": bool(doc.get("stub")),
                                   "n_empty_samples": scores.get("n_empty_samples", 0), "seeds": [s.get("seed") for s in doc.get("samples") or []],
                                   "finish": [s.get("finish") for s in doc.get("samples") or []], "response": f"{folder.name}/{cg.RESPONSE_FILE}"}
        if doc.get("stub"):
            cat = _catalogue()
            details["notices"] = [{"id": "CG-STUB", "severity": "heads_up", "subject": {"kind": "ligand", "id": name}, "title": cat.text("engines.CG-STUB.title"),
                                   "cause": cat.text("engines.CG-STUB.cause"), "effect": cat.text("engines.CG-STUB.effect"), "fixes": [], "persistent": True}]
        extras["_details"] = details
        return Result(name, self.id, score=float(value), score_direction="higher_better", pose_path=None, extras=extras)

    # ---- single-ligand API (satisfies Engine; a batch of one) -------------------------------------------------------------
    def _single(self, job: JobSpec) -> BatchSpec:
        return BatchSpec(job.receptor, [job.ligand], job.workdir, job.box, dict(job.params))

    def prepare(self, job: JobSpec) -> None:
        self.prepare_batch(self._single(job))

    def build_command(self, job: JobSpec, executable: Path) -> List[str]:
        return self.build_batch_command(self._single(job), executable)

    def parse(self, job: JobSpec, stdout: str) -> Result:
        return self.parse_batch(self._single(job), stdout)[0]


def _read_json(path: Path) -> Optional[Any]:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


register(CellGemma())
