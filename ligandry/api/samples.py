"""The Example and the rehearsal set (API_CONTRACT 10; UX_SPEC 7.6, Home rule 7).

Three samples ship with the package under `ligandry/samples/` with a `manifest.json` of sha256 values:

* `example`: the thesis protein (trypanothione reductase, chains A and B, 14,938 atoms, no HETATM) with the thesis box
  as a named pocket, five trypanocidal drugs with RDKit-checked SMILES and the thesis control (trypanothione
  disulfide, docked exactly like the library);
* `rehearsal`: "When something is off", one molecule per Decision card (the 15-mer over the limit, muscone, adamantane,
  a PDBQT with 0 free bonds, a malformed SMILES, a 99-mer, a halogenated molecule) on the same protein;
* `cofactor_fixture`: a protein with FAD, NDP, additives, a zinc, waters and a selenomethionine, which raises the
  `hetero_group` and `nonstandard_residue` Decisions (TR has none).

`POST /api/samples/{id}/open` creates the target through `ligandry.targets` (the same analysis as an upload), the
molecule set through `libraries.save_library` (the same intake audit), the named pocket, and a draft with the ready
engines; everything is marked `is_example`. The Plan is computed when the planner can build one; otherwise the
answer says why (`plan_reason`) and the draft still exists. Durations are never printed before they were measured on
two machines (promise policy, 3.13): `duration` is null.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Literal, Optional

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .. import pocket, targets
from ..engines import REGISTRY
from ..library import ingest
from ..paths import get_data, get_home
from ..prep import receptor_analysis as ra
from . import capabilities, libraries
from .errors import Fix, LigandryError, Subject
from .problem import api_error

router = APIRouter(prefix="/api/samples", tags=["samples"])
SAMPLES_DIR = Path(__file__).resolve().parents[1] / "samples"
MANIFEST = SAMPLES_DIR / "manifest.json"
COMPONENT = "sample-data"
THESIS_BOX = {"name": "Thesis box", "center": [58.99, 58.47, 49.19], "size": [30.0, 26.25, 26.25],
              "note": "The thesis search box on trypanothione reductase: 80 x 70 x 70 intervals at 0.375 Å."}
SampleId = Literal["example", "rehearsal", "cofactor_fixture"]

CATALOGUE: Dict[str, Dict[str, Any]] = {
    "example": {
        "title": "The Example",
        "body": "Trypanothione reductase with five trypanocidal drugs and the thesis control, docked into the thesis box. "
                "A real screen on real engines, never a simulation.",
        "target_file": "tr.pdb", "target_name": "Trypanothione reductase (Example)",
        "molecule_files": ["example/drugs.smi"], "set_name": "Example drugs",
        "controls": {"ts2": "control_binder"}, "kinds": ["small molecules"], "pocket": THESIS_BOX,
        "engines_required": ["autodock-gpu"], "engines_optional": ["gnina"],
        "triggers": [],
        # Large rings stay as drawn (a visible rule in the Sentence: "1 rule changed"), as in the thesis. With Meeko's default the
        # disulfide ring of ts2 is opened (33 free bonds, "unreliable" above 25, against the 14 of the thesis control) and so is the
        # seven-membered ring of Clomipramine (8 free bonds against 4), which GNINA cannot bend: the first screen of a new user would
        # open with a Decision card the Example promises not to raise (`triggers: []`). The rehearsal set keeps the default on purpose:
        # muscone is there to raise that card.
        "flexibility": {"macrocycles": "rigid"},
        "provenance": "tr.pdb and the thesis box come from the Trypanosoma cruzi trypanothione reductase benchmark set. The drug SMILES were "
                      "rewritten and checked with RDKit 2026.09.1 (the previous set was mislabelled); ts2 is trypanothione disulfide, "
                      "the enzyme's substrate, written from its structure. Large rings are kept as drawn, as in the thesis (ts2 has "
                      "14 free bonds, not the 33 of an opened ring), so both engines move every molecule alike.",
    },
    "rehearsal": {
        "title": "When something is off",
        "body": "Molecules that each raise one card: over the limit, a large ring, nothing that twists, a file prepared rigid, "
                "a malformed SMILES, a 99-mer and a halogen. Practise the fixes on the Example protein.",
        "target_file": "tr.pdb", "target_name": "Trypanothione reductase (rehearsal)",
        "molecule_files": ["rehearsal/rehearsal.smi", "rehearsal/peptides.fasta", "rehearsal/rigid_benznidazole.pdbqt"],
        "set_name": "Rehearsal set", "controls": {}, "kinds": ["small molecules", "peptides", "a prepared PDBQT"], "pocket": THESIS_BOX,
        "engines_required": ["autodock-gpu"], "engines_optional": ["gnina"],
        "triggers": [
            {"name": "pep15_over_limit", "decision": "over_limit", "flag": "OVER_LIMIT", "why": "a 15-mer with 62 free bonds: over the AutoDock-GPU limit (flexibility.md Table A)"},
            {"name": "muscone", "decision": "engine_cannot_honour", "flag": "MACRO_KEPT_RIGID", "why": "a 15-membered ring Meeko opens (14 free bonds, TORSDOF 0); GNINA keeps it fixed"},
            {"name": "adamantane", "decision": None, "flag": None, "why": "no bond can rotate: rigid by chemistry, no flag and no card"},
            {"name": "rigid_benznidazole", "decision": "supplied_pdbqt", "flag": "SUPPLIED_FILE_UNAUDITED", "why": "a PDBQT with 0 free bonds and no SMILES, as a rigid converter writes it"},
            {"name": "broken_smiles", "decision": None, "flag": None, "why": "a malformed SMILES: a problem with its line number at intake, never a molecule"},
            {"name": "pep99", "decision": "over_limit", "flag": "OVER_LIMIT", "why": "a 99-mer, far over any engine's limit"},
            {"name": "fluoro_amide", "decision": None, "flag": None, "why": "a fluorine: needs its own affinity map (ATOMTYPE_NO_MAP pre-check)"},
        ],
        "provenance": "The fixtures of UX_SPEC 5.12 and flexibility.md Table A; the rigid PDBQT is the prepared benznidazole of the test "
                      "suite with its torsion tree removed; the 99-mer is the first 99 residues of the Example protein's chain A.",
    },
    "cofactor_fixture": {
        "title": "A protein with cofactors",
        "body": "A synthetic fixture with FAD, NADPH, a zinc, two additives, waters and a selenomethionine: every non-protein group "
                "asks you to decide, and the additives are removed by name.",
        "target_file": "cofactor_fixture.pdb", "target_name": "Cofactor fixture",
        "molecule_files": ["example/drugs.smi"], "set_name": "Example drugs (cofactor fixture)",
        "controls": {"ts2": "control_binder"}, "kinds": ["small molecules"], "pocket": None, "pocket_around": "FAD",
        "engines_required": ["autodock-gpu"], "engines_optional": ["gnina"],
        "triggers": [
            {"name": "FAD", "decision": "hetero_group", "flag": None, "why": "a cofactor: keep as part of the protein, or remove"},
            {"name": "NDP", "decision": "hetero_group", "flag": None, "why": "NADPH: keep or remove"},
            {"name": "ZN", "decision": "hetero_group", "flag": None, "why": "a metal ion: keep or remove"},
            {"name": "MSE", "decision": "nonstandard_residue", "flag": None, "why": "selenomethionine: treat as methionine, or remove"},
        ],
        "provenance": "Synthetic: real fragment coordinates with placeholder hetero groups (tests/data/cofactor_fixture.pdb).",
    },
}
_CACHE_LOCK = threading.Lock()
_ANALYSIS: Dict[str, Dict[str, Any]] = {}


# ---- models ---------------------------------------------------------------------------------------------
class PocketInfo(BaseModel):
    name: str
    center: List[float]
    size: List[float]
    source: str


class TargetInfo(BaseModel):
    name: str
    atoms: int
    chains: List[str]
    hetero: List[str]
    pocket: Optional[PocketInfo]


class Trigger(BaseModel):
    name: str
    decision: Optional[str]
    flag: Optional[str]
    why: str


class MoleculesInfo(BaseModel):
    count: int
    kinds: List[str]
    controls: int
    triggers: List[Trigger]


class Duration(BaseModel):
    seconds: Dict[str, float]
    machines: int
    evidence: Literal["measured_here"]


class Provenance(BaseModel):
    text: str
    files: List[Dict[str, Any]]


class LastRun(BaseModel):
    run_id: str
    finished_at: Optional[str]
    seconds: Optional[float]


class SampleDoc(BaseModel):
    id: SampleId
    title: str
    body: str
    installed: bool
    component: Literal["sample-data"] = COMPONENT
    install_fix: Optional[Fix]
    target: TargetInfo
    molecules: MoleculesInfo
    engines_required: List[str]
    engines_optional: List[str]
    engines_ready: List[str]
    runnable: bool
    reason: Optional[str]
    duration: Optional[Duration] = Field(None, description="printed only once measured on two machines (promise policy)")
    provenance: Provenance
    last_run: Optional[LastRun]


class SamplesOut(BaseModel):
    samples: List[SampleDoc]


class OpenIn(BaseModel):
    name: Optional[str] = None
    engines: Optional[List[str]] = None


class OpenOut(BaseModel):
    target_id: str
    library_id: str
    draft_id: str
    plan_id: Optional[str]
    plan_url: Optional[str]
    draft_url: str
    pocket_id: Optional[str]
    engines: List[str]
    plan_reason: Optional[str] = Field(None, description="why plan_id is null: no engine ready, or the planner's refusal")


# ---- helpers ----------------------------------------------------------------------------------------------
def _manifest() -> Dict[str, Dict[str, Any]]:
    try:
        doc = json.loads(MANIFEST.read_text())
    except (OSError, ValueError):
        return {}
    return {f["name"]: f for f in doc.get("files", [])}


def _files_of(sample: Dict[str, Any]) -> List[str]:
    return [sample["target_file"]] + list(sample["molecule_files"])


def _file_ok(name: str, manifest: Dict[str, Dict[str, Any]]) -> bool:
    path = SAMPLES_DIR / name
    entry = manifest.get(name)
    if not path.is_file() or entry is None:
        return False
    if path.stat().st_size != entry.get("bytes"):
        return False
    return hashlib.sha256(path.read_bytes()).hexdigest() == entry.get("sha256")


def _installed(sample: Dict[str, Any], manifest: Dict[str, Dict[str, Any]]) -> bool:
    return all(_file_ok(name, manifest) for name in _files_of(sample))


def bundled_samples_ok() -> bool:
    """Check the data shipped in the package for every workbench sample."""
    manifest = _manifest()
    return all(_installed(sample, manifest) for sample in CATALOGUE.values())


def _analysis(name: str) -> Dict[str, Any]:
    with _CACHE_LOCK:
        if name not in _ANALYSIS:
            try:
                _ANALYSIS[name] = ra.analyse_file(SAMPLES_DIR / name)
            except (OSError, ra.Unreadable):
                _ANALYSIS[name] = {}
        return _ANALYSIS[name]


def _molecule_count(sample: Dict[str, Any]) -> int:
    import tempfile
    with tempfile.TemporaryDirectory(prefix="ligandry-sample-") as tmp:
        try:
            lib = ingest([SAMPLES_DIR / f for f in sample["molecule_files"]], Path(tmp) / "staged")
        except Exception:                                                 # noqa: BLE001  a damaged sample counts as empty
            return 0
        return len(lib.ligands)


def _ready_engines(ids: List[str]) -> List[str]:
    prefix = get_home()
    out = []
    for eid in ids:
        engine = REGISTRY.get(eid)
        if engine is None:
            continue
        try:
            if engine.detect(prefix).installed:
                out.append(eid)
        except Exception:                                                 # noqa: BLE001  an engine that cannot say is not ready
            continue
    return out


def _last_run(sample_id: str) -> Optional[Dict[str, Any]]:
    try:
        runs = targets.run_configs()
    except Exception:                                                     # noqa: BLE001  no run store yet
        return None
    done = [r for r in runs if (r.get("config") or {}).get("sample_id") == sample_id and r.get("status") == "done"]
    if not done:
        return None
    run = max(done, key=lambda r: r.get("finished") or 0)
    finished = run.get("finished")
    started = run.get("started") or run.get("created")
    return {"run_id": run["id"], "finished_at": time.strftime("%Y-%m-%dT%H:%M:%S%z", time.localtime(finished)) if finished else None,
            "seconds": round(max(0.0, finished - started), 1) if finished and started else None}       # two wall-clock readings: never negative


def _doc(sample_id: str, manifest: Dict[str, Dict[str, Any]]) -> Dict[str, Any]:
    sample = CATALOGUE[sample_id]
    installed = _installed(sample, manifest)
    a = _analysis(sample["target_file"]) if installed else {}
    ready = _ready_engines(sample["engines_required"] + sample["engines_optional"])
    required_ready = [e for e in sample["engines_required"] if e in ready]
    runnable = installed and bool(required_ready)
    reason = None
    if not installed:
        reason = "The sample files are not installed."
    elif not required_ready:
        reason = f"Set up Ligandry first: {', '.join(REGISTRY[e].name for e in sample['engines_required'] if e in REGISTRY)} is not installed."
    pocket_doc = None
    if sample.get("pocket"):
        pocket_doc = {"name": sample["pocket"]["name"], "center": sample["pocket"]["center"], "size": sample["pocket"]["size"], "source": "sample"}
    elif sample.get("pocket_around"):
        pocket_doc = {"name": f"Around {sample['pocket_around']}", "center": [], "size": [], "source": "ligand"}
        groups = {g["resname"]: g for g in a.get("hetero_groups", [])}
        if sample["pocket_around"] in groups:
            pocket_doc["center"] = groups[sample["pocket_around"]]["centroid"]
    hetero = [g["resname"] for g in a.get("hetero_groups", [])] + [g["resname"] for g in a.get("ions", [])]
    return {
        "id": sample_id, "title": sample["title"], "body": sample["body"], "installed": installed, "component": COMPONENT,
        "install_fix": None if installed else Fix(id="install_samples", label="Install the sample data", kind="install", component=COMPONENT),
        "target": {"name": sample["target_name"], "atoms": (a.get("atoms") or {}).get("total", 0), "chains": [c["id"] for c in a.get("chains", [])],
                   "hetero": hetero, "pocket": pocket_doc},
        "molecules": {"count": _molecule_count(sample) if installed else 0, "kinds": sample["kinds"], "controls": len(sample["controls"]),
                      "triggers": sample["triggers"]},
        "engines_required": sample["engines_required"], "engines_optional": sample["engines_optional"], "engines_ready": ready,
        "runnable": runnable, "reason": reason, "duration": None,
        "provenance": {"text": sample["provenance"], "files": [{"name": f, "sha256": manifest.get(f, {}).get("sha256")} for f in _files_of(sample)]},
        "last_run": _last_run(sample_id),
    }


# ---- endpoints ---------------------------------------------------------------------------------------------
@router.get("", response_model=SamplesOut)
def list_samples() -> Dict[str, Any]:
    """The Example, the rehearsal set and the cofactor fixture. Never empty: a missing file shows `installed: false`
    with the install fix; `runnable` says whether a required engine is installed; no duration until measured."""
    manifest = _manifest()
    return {"samples": [_doc(sample_id, manifest) for sample_id in CATALOGUE]}


def _compute_plan(draft_id: str) -> tuple:
    """(plan_id, reason): the Plan of the sample's draft, or why there is none.

    It goes through `POST /api/plan` itself (`ligandry.api.plan.post_plan`), so what is stored is what a client's own
    request would have stored: the draft and the private facts the Start gate and the run read, the link from the draft
    to its plan, and above all the audit job. It used to call the planner directly with `start_jobs=False` and drop the
    private facts: the Plan it returned stayed `audit: pending, can_start: false` for ever and `POST /api/runs {plan_id}`
    could not start from it (found by the PROVE run on the real engines)."""
    try:
        from ..plan.models import PlanRequest
        from .plan import post_plan
    except Exception as exc:                                              # noqa: BLE001  the planner has not landed
        return None, f"The planner is not available: {exc}"
    try:
        return post_plan(PlanRequest(draft_id=draft_id))["plan_id"], None
    except LigandryError as exc:                                          # the planner's refusal is reported, never hidden
        return None, f"The planner could not build a Plan for this draft: {exc.error.title}"
    except Exception as exc:                                              # noqa: BLE001
        return None, f"The planner could not build a Plan for this draft: {type(exc).__name__}: {str(exc)[:300]}"


@router.post("/{sample_id}/open", status_code=201, response_model=OpenOut)
def open_sample(sample_id: str, body: Optional[OpenIn] = None) -> Dict[str, Any]:
    """Create the target, the molecule set, the named pocket and a draft from the sample's files (the same code paths
    as an upload), marked `is_example`, with the ready engines; then compute the Plan when the planner can."""
    if sample_id not in CATALOGUE:
        raise api_error(404, "E_NOT_FOUND", f"No sample '{sample_id}' exists.", subject=Subject(kind="draft", id=sample_id))
    sample = CATALOGUE[sample_id]
    manifest = _manifest()
    if not _installed(sample, manifest):
        raise api_error(409, "NOT_INSTALLED", "The sample files are not installed.", effect="Nothing was created.",
                        fixes=[Fix(id="install_samples", label="Install the sample data", kind="install", component=COMPONENT)])
    body = body or OpenIn()
    ready = _ready_engines(sample["engines_required"] + sample["engines_optional"])
    if body.engines:
        missing = [e for e in body.engines if e not in ready]
        if missing:
            raise api_error(409, "NO_ENGINE", f"{', '.join(missing)} {'is' if len(missing) == 1 else 'are'} not ready on this computer.",
                            effect="Nothing was created.", fixes=[Fix(id=f"install_{e}", label=f"Install {REGISTRY[e].name if e in REGISTRY else e}",
                                                                        kind="install", component=REGISTRY[e].component if e in REGISTRY else e) for e in missing])
        engines = list(body.engines)
    else:
        engines = ready
    label = body.name or sample["title"]
    # the target, through the same analysis as an upload
    target_path = SAMPLES_DIR / sample["target_file"]
    try:
        target_doc = targets.create(target_path.name, target_path.read_bytes(), {"kind": "sample", "sample_id": sample_id, "filename": target_path.name},
                                    name=sample["target_name"], is_example=True, keep_blocked=True)
    except targets.TargetError as exc:
        raise api_error(exc.status, exc.code, exc.title, cause=exc.cause, effect=exc.effect)
    # the named pocket: the thesis box, or a box around the cofactor
    pocket_id = None
    box_center, box_size, way = None, None, None
    if sample.get("pocket"):
        p = sample["pocket"]
        size, _ = pocket.snap_size(p["size"], pocket.DEFAULT_SPACING)
        saved = targets.add_box(target_doc, p["name"], list(p["center"]), size, pocket.DEFAULT_SPACING, "sample", p.get("note"),
                                size_as_given=list(p["size"]))
        pocket_id, box_center, box_size, way = saved["id"], saved["center"], saved["size"], "sample"
    elif sample.get("pocket_around") and target_doc.get("analysis"):
        try:
            s = pocket.suggest(targets.atom_table(target_doc), "ligand", group=sample["pocket_around"])
            saved = targets.add_box(target_doc, f"Around {sample['pocket_around']}", s.center, s.size, pocket.DEFAULT_SPACING, "ligand",
                                    s.rationale, padding=s.padding)
            pocket_id, box_center, box_size, way = saved["id"], saved["center"], saved["size"], "ligand"
        except pocket.BoxError:
            pass
    # the molecule set, through the same intake audit as an upload
    d = libraries._new_dir()
    uploads = d / "uploads"
    uploads.mkdir()
    files = []
    for name in sample["molecule_files"]:
        dest = uploads / Path(name).name
        shutil.copy2(SAMPLES_DIR / name, dest)
        files.append(dest)
    lib = ingest(files, d / "staged")
    libraries.save_library(lib, sample["set_name"], d, source={"kind": "sample", "sample_id": sample_id, "files": [Path(f).name for f in sample["molecule_files"]]},
                           is_example=True, wait=True)
    store = libraries._store(d)
    for name, role in sample["controls"].items():
        if store.exists(name):
            store.update(name, role=role)
    libraries._seal(d, store)                                              # the controls changed nothing the check reads
    # the draft
    draft_doc = {"name": label, "is_example": True, "derived_from": {"sample_id": sample_id},
                 "target": {"receptor_id": target_doc["id"]},
                 "pocket": ({"box": {"center": box_center, "size": box_size}, "name": sample["pocket"]["name"] if sample.get("pocket") else f"Around {sample.get('pocket_around')}",
                             "way": way, "source": {"way": way, "pocket_id": pocket_id}} if box_center else {}),
                 "molecules": {"library_id": d.name, "controls": sorted(sample["controls"])},
                 "engines": [{"id": e, "use": True, "preset": "balanced"} for e in engines],
                 **({"flexibility": dict(sample["flexibility"])} if sample.get("flexibility") else {})}
    try:
        from ..plan.store import DraftStore
        draft, _ = DraftStore(get_data()).create(draft_doc)
        draft_id = draft["id"]
    except Exception as exc:                                              # noqa: BLE001  the draft store has not landed: keep the draft with the target
        draft_id = "draft_" + target_doc["id"]
        (targets.root() / target_doc["id"] / "draft.json").write_text(json.dumps({**draft_doc, "id": draft_id, "error": str(exc)}))
    plan_id, reason = (None, "No engine is ready on this computer; the draft exists and can be planned once one is installed.") if not engines \
        else _compute_plan(draft_id)
    return {"target_id": target_doc["id"], "library_id": d.name, "draft_id": draft_id, "plan_id": plan_id,
            "plan_url": f"/api/plan/{plan_id}" if plan_id else None, "draft_url": f"/api/drafts/{draft_id}", "pocket_id": pocket_id,
            "engines": engines, "plan_reason": reason}


capabilities.enable("samples")
