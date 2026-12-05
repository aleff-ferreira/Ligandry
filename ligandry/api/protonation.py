"""Local protonation analyses and exports. The source library is read-only throughout."""

from __future__ import annotations

import csv
import hashlib
import io
import json
import math
import os
import re
import subprocess
import tempfile
import threading
import uuid
from pathlib import Path
from typing import Any, Literal

from fastapi import APIRouter, Query
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, ConfigDict, Field

from ..csvtext import csv_text_cell
from ..library import with_selection_coverage
from ..paths import get_data, get_home
from . import libraries
from .problem import api_error

router = APIRouter(prefix="/api/protonation", tags=["protonation"])
VERSION = "0.6.5"
SCHEMA = 2
WORKER = Path(__file__).resolve().parents[1] / "prep" / "protonation_worker.py"
PROFILES = WORKER.with_name("protonation_profiles.py")
SLOT = threading.BoundedSemaphore(1)
SAVE_LOCK = threading.Lock()


class MeasuredPkaStep(BaseModel):
    from_charge: int = Field(ge=-10, le=10)
    to_charge: int = Field(ge=-10, le=10)
    pka: float = Field(ge=0, le=14, allow_inf_nan=False)
    sd: float | None = Field(None, ge=0, le=5, allow_inf_nan=False)


class Analyze(BaseModel):
    structure: str = Field(default="", max_length=250_000)
    format: Literal["smiles", "mol"] = "smiles"
    name: str = Field(default="Ligand", max_length=80)
    library_id: str | None = Field(None, pattern=r"^[0-9a-f]{12}$")
    ligand: str | None = Field(None, max_length=250)
    ph: float = Field(7.4, ge=0, le=14, allow_inf_nan=False)
    lower: float = Field(0, ge=0, le=14, allow_inf_nan=False)
    upper: float = Field(14, ge=0, le=14, allow_inf_nan=False)
    step: Literal[0.25, 0.5, 1.0] = 0.5
    population_basis: Literal["auto", "model", "titration25", "custom"] = "auto"
    conditional_ph: float = Field(7.5, ge=0, le=14, allow_inf_nan=False)
    measured_pkas: list[MeasuredPkaStep] | None = Field(None, max_length=20)
    measurement_conditions: str | None = Field(None, max_length=300)
    measurement_source: str | None = Field(None, max_length=500)
    site_order: list[int] | None = Field(None, max_length=20)


class Selection(BaseModel):
    ph: float = Field(ge=0, le=14, allow_inf_nan=False)
    states: list[str] = Field(min_length=1, max_length=512)


class Save(Selection):
    name: str = Field(min_length=1, max_length=120)
    request_id: uuid.UUID


class ProtonationStatus(BaseModel):
    available: bool
    component: str
    version: str


class PhRange(BaseModel):
    lower: float
    upper: float
    step: float


class AnalysisSummary(BaseModel):
    id: str
    name: str
    ph: float
    states: int
    parent: str
    charge: int
    range: PhRange
    source: dict[str, Any] | None
    basis: str = "model"
    conditional_ph: float | None = None
    mixed_scale: bool = False


class ProtonationState(BaseModel):
    model_config = ConfigDict(extra="allow")
    id: str
    smiles: str
    charge: int
    supplied: bool
    changes: list[dict[str, Any]]
    populations: list[float | None]


class AnalysisResult(BaseModel):
    # Archived worker versions can supply additional chemistry and provenance fields.
    model_config = ConfigDict(extra="allow")
    id: str
    name: str
    ph: float
    range: PhRange
    parent_smiles: str
    points: list[float]
    states: list[ProtonationState]
    charge_totals: list[dict[str, Any]] | None = None
    coverage: list[float]
    rejected: int
    state_cap: int
    method: dict[str, Any]
    reference: dict[str, Any] | None
    site_pkas: list[dict[str, Any]]
    macro: list[dict[str, Any]]
    source: dict[str, Any] | None


class SavedStateSet(BaseModel):
    id: str
    name: str


def _download(media_type: str) -> dict:
    return {200: {"content": {media_type: {"schema": {"type": "string", "format": "binary"}}}}}


def _runtime():
    return get_home() / "envs" / "ligand-protonation" / "bin" / "python"


def _root():
    return get_data() / "protonation"


def _folder(key):
    if not re.fullmatch(r"[0-9a-f]{24}", key):
        raise api_error(404, "E_PROTONATION_GONE", "This protonation analysis could not be found.")
    path = _root() / key
    if not (path / "result.json").is_file():
        raise api_error(404, "E_PROTONATION_GONE", "This protonation analysis could not be found.")
    return path


def _charge_totals(doc):
    points = doc.get("points") or []
    states = doc.get("states") or []
    charges = sorted({s["charge"] for s in states}, reverse=True)
    out = []
    for q in charges:
        q_states = [s for s in states if s["charge"] == q]
        pops = []
        for i in range(len(points)):
            vals = [s["populations"][i] for s in q_states if i < len(s["populations"]) and s["populations"][i] is not None]
            pops.append(math.fsum(vals) if vals else None)
        out.append({"charge": q, "states": len(q_states), "populations": pops})
    return out


def _result(key):
    doc = json.loads((_folder(key) / "result.json").read_text(encoding="utf-8"))
    if "charge_totals" not in doc:
        doc["charge_totals"] = _charge_totals(doc)
    return doc


def _source(body):
    if not body.library_id:
        if not body.structure.strip():
            raise api_error(
                422, "E_PROTONATION_INPUT", "Enter a SMILES, draw a molecule, or choose a structure file."
            )
        return body.structure, body.format, body.name.strip() or "Ligand", None
    directory = libraries._dir(body.library_id)
    row = libraries._store(directory).get(body.ligand or "")
    if not row:
        raise api_error(422, "E_PROTONATION_INPUT", "Choose a molecule from this set.")
    source = {"library_id": body.library_id, "ligand": row["name"]}
    kept = row["largest"] if row.get("salt_choice") == "largest" and row.get("largest") else None     # the piece the user chose to keep
    value = kept or row.get("smiles_as_written") or row.get("smiles") or row.get("canonical")
    if value:
        return value, "smiles", row["name"], source
    files = row.get("files") or {}
    for fmt in ("sdf", "mol", "pdbqt"):
        if fmt not in files:
            continue
        path = (directory / files[fmt]).resolve()
        if (
            not path.is_relative_to(directory.resolve())
            or not path.is_file()
            or path.stat().st_size > 250_000
        ):
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        if fmt != "pdbqt":
            return text, "mol", row["name"], source
        for line in text.splitlines():
            if line.startswith("REMARK SMILES ") and not line.startswith("REMARK SMILES IDX "):
                return line[14:].strip(), "smiles", row["name"], source
    raise api_error(
        422,
        "E_PROTONATION_INPUT",
        "This entry has no molecular graph with bond orders. Open a SMILES or an SDF for this ligand.",
    )


@router.get("/status", response_model=ProtonationStatus)
def status():
    return {
        "available": os.access(_runtime(), os.X_OK),
        "component": "ligand-protonation",
        "version": VERSION,
    }


def _summary(doc):
    parent = next(state for state in doc["states"] if state["supplied"])
    basis = doc["method"].get("population_basis", {})
    return dict(
        id=doc["id"],
        name=doc["name"],
        ph=doc["ph"],
        states=len(doc["states"]),
        parent=doc["parent_smiles"],
        charge=parent["charge"],
        range=doc["range"],
        source=doc["source"],
        basis=basis.get("id", "model"),
        conditional_ph=basis.get("conditional_ph"),
        mixed_scale=bool(basis.get("mixed_scale", False)),
    )


@router.get("/analyses", response_model=list[AnalysisSummary])
def recent():
    paths = sorted(_root().glob("*/summary.json"), key=lambda p: p.stat().st_mtime, reverse=True)
    seen = set()
    rows = []
    for path in paths:
        summary = json.loads(path.read_text(encoding="utf-8"))
        if "parent" not in summary or (summary.get("basis", "model") != "model" and "conditional_ph" not in summary):
            summary = _summary(_result(summary["id"]))
        inputs = json.dumps([summary[k] for k in ("name", "parent", "ph", "range", "source")]
                            + [summary.get("basis", "model"), summary.get("conditional_ph")], sort_keys=True)
        if inputs not in seen:
            seen.add(inputs)
            rows.append(summary)
            if len(rows) == 8:
                break
    return rows


@router.post("/analyses", response_model=AnalysisResult, response_model_exclude_unset=True)
def calculate(body: Analyze):
    if body.lower >= body.upper or not body.lower <= body.ph <= body.upper:
        raise api_error(
            422, "E_PROTONATION_PH", "The pH range must include the selected pH and span at least two values."
        )
    if body.population_basis == "custom" and not body.measured_pkas:
        raise api_error(
            422, "E_PROTONATION_INPUT", "Enter at least one measured pKa transition for a custom profile."
        )
    if body.measured_pkas:
        seen_pairs: set[tuple[int, int]] = set()
        for step in body.measured_pkas:
            if step.to_charge != step.from_charge - 1:
                raise api_error(
                    422,
                    "E_PROTONATION_INPUT",
                    f"Measured pKa transition {step.from_charge} -> {step.to_charge} must change charge by -1.",
                )
            pair = (step.from_charge, step.to_charge)
            if pair in seen_pairs:
                raise api_error(
                    422,
                    "E_PROTONATION_INPUT",
                    f"Duplicate measured pKa transition {step.from_charge} -> {step.to_charge}.",
                )
            seen_pairs.add(pair)
    if body.site_order is not None:
        if any(a < 1 for a in body.site_order) or len(set(body.site_order)) != len(body.site_order):
            raise api_error(
                422,
                "E_PROTONATION_INPUT",
                "Site order must list distinct positive 1-based atom indices.",
            )
    structure, fmt, name, source = _source(body)
    n = int((body.upper - body.lower) / body.step + 1e-9)
    points = sorted({round(body.lower + i * body.step, 8) for i in range(n + 1)} | {body.ph, body.upper})
    request: dict[str, Any] = {
        "structure": structure,
        "format": fmt,
        "points": points,
        "population_basis": body.population_basis,
        "conditional_ph": body.conditional_ph,
    }
    if body.measured_pkas:
        request["measured_pkas"] = [step.model_dump(exclude_none=True) for step in body.measured_pkas]
        request["name"] = name
    if body.measurement_conditions and body.measurement_conditions.strip():
        request["measurement_conditions"] = body.measurement_conditions.strip()
    if body.measurement_source and body.measurement_source.strip():
        request["measurement_source"] = body.measurement_source.strip()
    if body.site_order:
        request["site_order"] = list(body.site_order)
    identity = [
        SCHEMA,
        VERSION,
        hashlib.sha256(WORKER.read_bytes()).hexdigest(),
        hashlib.sha256(PROFILES.read_bytes()).hexdigest(),
        request,
        name,
        source,
        body.ph,
        [body.lower, body.upper, body.step],
    ]
    key = hashlib.sha256(json.dumps(identity, sort_keys=True).encode()).hexdigest()[:24]
    root = _root()
    root.mkdir(parents=True, exist_ok=True)
    target = root / key
    if (target / "result.json").is_file():
        return _result(key)
    if not status()["available"]:
        raise api_error(
            409,
            "E_PROTONATION_INSTALL",
            "Install Ligand protonation in Engines to calculate a new distribution.",
        )
    if not SLOT.acquire(timeout=1):
        raise api_error(
            409,
            "E_PROTONATION_BUSY",
            "Another protonation calculation is running. Try again when it finishes.",
        )
    try:
        if (target / "result.json").is_file():
            return _result(key)
        with tempfile.TemporaryDirectory(dir=root, prefix=".calculating-") as tmp:
            folder = Path(tmp) / "analysis"
            folder.mkdir()
            try:
                proc = subprocess.run(
                    [_runtime(), "-B", WORKER, folder],
                    input=json.dumps(request),
                    text=True,
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.PIPE,
                    timeout=150,
                )
            except subprocess.TimeoutExpired:
                raise api_error(
                    422,
                    "E_PROTONATION_TIME",
                    "This calculation exceeded 150 seconds. Narrow the pH range or increase the pH step.",
                ) from None
            if proc.returncode or not (folder / "result.json").exists():
                info = folder / "error.json"
                message = (
                    json.loads(info.read_text())["message"]
                    if info.is_file()
                    else "The prediction worker did not finish. Check the component in Engines."
                )
                raise api_error(
                    422, "E_PROTONATION_INPUT", message or "The predictor could not process this molecule."
                )
            result = json.loads((folder / "result.json").read_text())
            result.update(
                id=key,
                name=name,
                source=source,
                ph=body.ph,
                range={"lower": body.lower, "upper": body.upper, "step": body.step},
            )
            (folder / "result.json").write_text(json.dumps(result, allow_nan=False), encoding="utf-8")
            (folder / "summary.json").write_text(
                json.dumps(_summary(result)),
                encoding="utf-8",
            )
            try:
                folder.rename(target)
            except OSError:
                if not (target / "result.json").is_file():
                    raise
            return result
    finally:
        SLOT.release()


@router.get("/analyses/{key}", response_model=AnalysisResult, response_model_exclude_unset=True)
def analysis(key: str):
    return _result(key)


@router.get("/analyses/{key}/sites.png", response_class=FileResponse, responses=_download("image/png"))
def sites_image(key: str):
    return FileResponse(_folder(key) / "sites.png", media_type="image/png")


@router.get("/analyses/{key}/structures/{state}.png", response_class=FileResponse, responses=_download("image/png"))
def structure_image(key: str, state: str):
    if not re.fullmatch(r"[0-9a-f]{16}", state):
        raise api_error(404, "E_PROTONATION_STATE", "This structure could not be found.")
    path = _folder(key) / (state + ".png")
    if not path.is_file():
        raise api_error(404, "E_PROTONATION_STATE", "This structure could not be found.")
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "private, max-age=86400"})


@router.get("/analyses/{key}/structures/{state}.mol", response_class=FileResponse, responses=_download("chemical/x-mdl-molfile"))
def molecule_file(key: str, state: str):
    if not re.fullmatch(r"[0-9a-f]{16}", state):
        raise api_error(404, "E_PROTONATION_STATE", "This structure could not be found.")
    path = _folder(key) / (state + ".mol")
    if not path.is_file():
        raise api_error(404, "E_PROTONATION_STATE", "This structure could not be found.")
    return FileResponse(path, media_type="chemical/x-mdl-molfile")


def _selection(doc, selection):
    if selection.ph not in doc["points"]:
        raise api_error(422, "E_PROTONATION_PH", "Choose a calculated pH before saving.")
    lookup = {s["id"]: s for s in doc["states"]}
    if len(set(selection.states)) != len(selection.states) or any(
        key not in lookup for key in selection.states
    ):
        raise api_error(422, "E_PROTONATION_STATE", "Choose distinct states from this analysis.")
    index = doc["points"].index(selection.ph)
    prefix = re.sub(r"[^A-Za-z0-9_-]+", "_", doc["name"]).strip("_")[:60] or "ligand"
    rows = []
    used_names = set()
    for key in selection.states:
        state = lookup[key]
        if state["supplied"]:
            label = "supplied"
        else:
            labels = [c.get("site") or (c["element"] + str(c["atom"])) for c in state["changes"]]
            label = "_".join(labels).replace("′", "prime").replace("-", "") or "state"
        name = f"{prefix}_{label}"
        if name in used_names:
            name += "_" + key
        used_names.add(name)
        rows.append(
            dict(
                id=key,
                name=name,
                smiles=state["smiles"],
                charge=state["charge"],
                supplied=state["supplied"],
                changes=state["changes"],
                probability=state["populations"][index],
            )
        )
    return rows


@router.get("/analyses/{key}/populations.csv", response_class=Response, responses=_download("text/csv"))
def populations(key: str, group: Literal["state", "charge"] = Query("state")):
    data = _result(key)
    basis = data["method"].get("population_basis", {})
    ref = basis.get("reference") or data.get("reference") or {}
    source_val = csv_text_cell(ref.get("url") or ref.get("source") or basis.get("source") or "")        # what the person typed (the source, the conditions, the
    conditions_val = csv_text_cell(ref.get("conditions") or basis.get("conditions") or "")             # molecule's SMILES) is text a spreadsheet must not run
    mixed_val = bool(basis.get("mixed_scale", ref.get("mixed_scale", False)))
    site_order_val = ",".join(str(a) for a in (basis.get("site_order") or ref.get("site_order") or []))
    out = io.StringIO()
    writer = csv.writer(out)
    if group == "charge":
        writer.writerow(
            ["formal_charge", "states_in_charge", "pH", "pooled_fraction", "model", "version",
             "population_basis", "mixed_scale", "measurement_conditions", "measurement_source",
             "site_order", "analysis_id", "within_charge_reference_pH"]
        )
        for row in data.get("charge_totals") or _charge_totals(data):
            for ph, value in zip(data["points"], row["populations"]):
                writer.writerow(
                    [
                        row["charge"],
                        row["states"],
                        ph,
                        value,
                        "MolGpKa",
                        VERSION,
                        csv_text_cell(basis.get("id", "model")),
                        mixed_val,
                        conditions_val,
                        source_val,
                        site_order_val,
                        key,
                        basis.get("conditional_ph"),
                    ]
                )
        return Response(
            out.getvalue(),
            media_type="text/csv",
            headers={"Content-Disposition": 'attachment; filename="protonation-charge-populations.csv"'},
        )
    writer.writerow(
        ["state", "smiles", "formal_charge", "supplied", "pH", "predicted_fraction", "model", "version",
         "population_basis", "measurement_source", "analysis_id", "within_charge_reference_pH",
         "mixed_scale", "measurement_conditions", "site_order"]
    )
    for state in data["states"]:
        for ph, value in zip(data["points"], state["populations"]):
            writer.writerow(
                [
                    csv_text_cell(state["id"]),
                    csv_text_cell(state["smiles"]),
                    state["charge"],
                    state["supplied"],
                    ph,
                    value,
                    "MolGpKa",
                    VERSION,
                    csv_text_cell(basis.get("id", "model")),
                    source_val,
                    key,
                    basis.get("conditional_ph"),
                    mixed_val,
                    conditions_val,
                    site_order_val,
                ]
            )
    return Response(
        out.getvalue(),
        media_type="text/csv",
        headers={"Content-Disposition": 'attachment; filename="protonation-populations.csv"'},
    )


def _sdf_text(value) -> str:
    """One line for the value of an SDF data field. A data item ends at a blank line and a record at `$$$$`, and a line that starts
    with `>` opens the next item, so free text (a pasted citation, the measurement conditions) is made one line: every run of
    white space or control characters becomes a single space, and a line that would start like a header or a record end is kept
    apart by a leading space."""
    text = " ".join("".join(" " if ord(c) < 32 or c == "\x7f" else c for c in str(value)).split())
    return " " + text if text.startswith((">", "$")) else text


@router.post("/analyses/{key}/sdf", response_class=Response, responses=_download("chemical/x-mdl-sdfile"))
def export_sdf(key: str, body: Selection):
    doc = _result(key)
    basis = doc["method"].get("population_basis", {})
    ref = basis.get("reference") or doc.get("reference") or {}
    source_val = ref.get("url") or ref.get("source") or basis.get("source")
    conditions_val = ref.get("conditions") or basis.get("conditions")
    site_order_list = basis.get("site_order") or ref.get("site_order")
    mixed_val = basis.get("mixed_scale")
    blocks = []
    for row in _selection(doc, body):
        block = (_folder(key) / (row["id"] + ".mol")).read_text().split("\n", 1)[1].rstrip()
        fields = {
            "SMILES": row["smiles"],
            "FORMAL_CHARGE": row["charge"],
            "PH": body.ph,
            "PREDICTED_FRACTION": row["probability"],
            "PREDICTOR": "pKasso " + VERSION + " / MolGpKa",
            "POPULATION_BASIS": basis.get("id", "model"),
            "MEASUREMENT_SOURCE": source_val,
            "MEASUREMENT_CONDITIONS": conditions_val,
            "MIXED_SCALE": str(bool(mixed_val)).lower() if mixed_val is not None else None,
            "SITE_ORDER": ",".join(str(a) for a in site_order_list) if site_order_list else None,
            "WITHIN_CHARGE_REFERENCE_PH": basis.get("conditional_ph"),
            "ANALYSIS_ID": key,
        }
        props = "".join(f">  <{k}>\n{_sdf_text(v)}\n\n" for k, v in fields.items() if v is not None)
        blocks.append(row["name"] + "\n" + block + "\n" + props + "$$$$\n")
    return Response(
        "".join(blocks),
        media_type="chemical/x-mdl-sdfile",
        headers={"Content-Disposition": 'attachment; filename="protonation-states.sdf"'},
    )


@router.post("/analyses/{key}/libraries", status_code=201, response_model=SavedStateSet)
def save_set(key: str, body: Save):
    doc = _result(key)
    states = _selection(doc, body)
    basis = doc.get("method", {}).get("population_basis", {})
    receipt = dict(
        kind="protonation",
        analysis_id=key,
        parent=doc["parent_smiles"],
        parent_name=doc["name"],
        source=doc["source"],
        ph=body.ph,
        range=doc["range"],
        model=doc["method"],
        reference=doc["reference"],
        macro=doc["macro"],
        site_pkas=doc["site_pkas"],
        mixed_scale=bool(basis.get("mixed_scale", False)),
        charge_totals=doc.get("charge_totals") or _charge_totals(doc),
        retained_population=doc["coverage"][doc["points"].index(body.ph)],
        state_cap=doc["state_cap"],
        rejected_structures=doc["rejected"],
        selected=states,
    )
    fingerprint = hashlib.sha256(json.dumps([body.name, receipt], sort_keys=True).encode()).hexdigest()
    # Preserve the identity of retries made with earlier versions of the workbench.
    receipt = with_selection_coverage(receipt)
    # The same client operation always addresses the same set, including after a service restart.
    library_id = hashlib.sha256((key + body.request_id.hex).encode()).hexdigest()[:12]
    root = libraries._root()
    root.mkdir(parents=True, exist_ok=True)
    target = root / library_id

    def existing():
        marker = target / "protonation-save.json"
        if not marker.is_file() or json.loads(marker.read_text()).get("fingerprint") != fingerprint:
            raise api_error(
                409, "E_PROTONATION_SAVE", "This save request already belongs to a different selection."
            )
        return {"id": library_id, "name": body.name.strip()}

    with SAVE_LOCK:
        if target.exists():
            return existing()
        # Intake writes paths relative to the library directory. Publish it once every file and the SQLite store are ready.
        with tempfile.TemporaryDirectory(dir=root, prefix=".protonation-") as temp:
            directory = Path(temp) / library_id
            uploads = directory / "uploads"
            uploads.mkdir(parents=True)
            path = uploads / "protonation-states.smi"
            path.write_text("".join(row["smiles"] + " " + row["name"] + "\n" for row in states))
            (directory / "protonation.json").write_text(json.dumps(receipt, indent=2), encoding="utf-8")
            try:
                libraries._ingest_into(directory, [path], body.name.strip(), source=receipt)
            finally:
                libraries._close(directory)
            (directory / "protonation-save.json").write_text(json.dumps({"fingerprint": fingerprint}))
            try:
                directory.rename(target)
            except OSError:
                if not target.exists():
                    raise
                return existing()
        return {"id": library_id, "name": body.name.strip()}
