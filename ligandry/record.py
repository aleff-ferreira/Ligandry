"""The sealed Record and the Receipts of a screen (UX_SPEC 6.8, API_CONTRACT 7.11, 7.12, 7.13).

Start seals the Plan into the Record (`seal`): the Plan exactly as approved, the environment, the inputs with their
hashes, the planned commands and seeds, every Decision, acknowledgement and Policy with its time. The Record grows with
observations (`finish` adds the timeline, the effective seeds and the engine-confirmed counts) and gets its
`record_hash` when the run finishes: the sha256 of the canonical JSON of everything but the editable notes and the hash itself
(`HASH_RECIPE` says it in words; `verify_shipped` checks the record.json of an export zip against it).

Receipts answer "can I trust this run?": each is a claim the Plan made, the observation from the engine's own output and
a verdict (`confirmed`, `differs`, `not_verifiable` with the reason, `not_applicable`, `pending`). The free-bond receipt
compares the written `BRANCH` count with the DLG `Number of rotatable bonds` the engine printed (I2); GNINA prints none,
so its receipt says `not verifiable (GNINA does not report this)` instead of a plausible number (L7, L8).
"""

from __future__ import annotations

import functools
import hashlib
import importlib.metadata
import json
import os
import re
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Tuple

from .engines import REGISTRY
from .engines.base import known_version
from .engines.records import read_record
from .library import protonation_receipt
from .paths import get_data, get_home
from .prep.meeko_worker import canonical_json, safe_name

SCHEMA = 1
NOT_REPORTED = "{engine} does not report this"
CITATIONS = {
    "autodock-gpu": {"engine": "AutoDock-GPU", "text": "Santos-Martins D. et al. Accelerating AutoDock4 with GPUs and gradient-based local search. "
                     "J. Chem. Theory Comput. 17, 1060-1073 (2021).",
                     "bibtex": "@article{santosmartins2021autodockgpu, title={Accelerating AutoDock4 with GPUs and Gradient-Based Local Search}, "
                               "author={Santos-Martins, Diogo and others}, journal={J. Chem. Theory Comput.}, volume={17}, pages={1060--1073}, year={2021}}"},
    "gnina": {"engine": "GNINA", "text": "McNutt A. T., Li Y., Meli R., Aggarwal R., Koes D. R. GNINA 1.3: the next increment in molecular docking with deep learning. J. Cheminform. 17, 28 (2025). doi:10.1186/s13321-025-00973-x",
              "bibtex": "@article{mcnutt2025gnina, title={GNINA 1.3: the next increment in molecular docking with deep learning}, author={McNutt, Andrew T. and Li, Yanjing and Meli, Rocco and Aggarwal, Rishal and Koes, David Ryan}, "
                        "journal={J. Cheminform.}, volume={17}, pages={28}, year={2025}, doi={10.1186/s13321-025-00973-x}}"},
    "vina-gpu": {"engine": "AutoDock-Vina-GPU 2.1", "text": "Ding J. et al. Vina-GPU 2.0: further accelerating AutoDock Vina and its derivatives with graphics processing units. "
                 "J. Chem. Inf. Model. 63, 1982-1998 (2023).",
                 "bibtex": "@article{ding2023vinagpu2, title={Vina-GPU 2.0: Further Accelerating AutoDock Vina and Its Derivatives with Graphics Processing Units}, "
                           "author={Ding, Jiaying and Tang, Shidi and Mei, Zheming and Wang, Lingyue and Huang, Qinqin and Hu, Haifeng and Ling, Ming and Wu, Jiansheng}, "
                           "journal={J. Chem. Inf. Model.}, volume={63}, pages={1982--1998}, year={2023}}"},
    "boltz2": {"engine": "Boltz-2", "text": "Passaro S. et al. Boltz-2: towards accurate and efficient binding affinity prediction. bioRxiv (2025).",
               "bibtex": "@article{passaro2025boltz2, title={Boltz-2: Towards Accurate and Efficient Binding Affinity Prediction}, "
                         "author={Passaro, Saro and Wohlwend, Jeremy and Corso, Gabriele and others}, journal={bioRxiv}, year={2025}}"},
    "dynamicbind": {"engine": "DynamicBind", "text": "Lu W. et al. DynamicBind: predicting ligand-specific protein-ligand complex structure with a deep equivariant generative model. "
                    "Nat. Commun. 15, 1071 (2024).",
                    "bibtex": "@article{lu2024dynamicbind, title={DynamicBind: predicting ligand-specific protein-ligand complex structure with a deep equivariant generative model}, "
                              "author={Lu, Wei and Zhang, Jixian and Huang, Weifeng and others}, journal={Nat. Commun.}, volume={15}, pages={1071}, year={2024}}"},
    "cellgemma": {"engine": "CellGemma", "text": "Google DeepMind. CellGemma (cellgemma-e4b): a Gemma 4 E4B model that predicts cellular responses to perturbations. "
                  "Model card, Hugging Face (2026). https://huggingface.co/google/cellgemma-e4b (the card cites no paper).",
                  "bibtex": "@misc{googledeepmind2026cellgemma, title={CellGemma (cellgemma-e4b): predicting cellular responses to perturbations}, "
                            "author={{Google DeepMind}}, year={2026}, howpublished={https://huggingface.co/google/cellgemma-e4b}, note={Model card; no paper is cited on it}}"},
    "autogrid4": {"engine": "AutoGrid4", "text": "Morris G. M. et al. AutoDock4 and AutoDockTools4: automated docking with selective receptor flexibility. "
                  "J. Comput. Chem. 30, 2785-2791 (2009).",
                  "bibtex": "@article{morris2009autodock4, title={AutoDock4 and AutoDockTools4: Automated Docking with Selective Receptor Flexibility}, "
                            "author={Morris, Garrett M. and Huey, Ruth and Lindstrom, William and others}, journal={J. Comput. Chem.}, volume={30}, pages={2785--2791}, year={2009}}"},
    "pdb2pqr": {"engine": "PDB2PQR", "text": "Jurrus E. et al. Improvements to the APBS biomolecular solvation software suite. Protein Sci. 27, 112-128 (2018).",
                "bibtex": "@article{jurrus2018pdb2pqr, title={Improvements to the APBS Biomolecular Solvation Software Suite}, "
                          "author={Jurrus, Elizabeth and Engel, Dave and Star, Keith and others}, journal={Protein Sci.}, volume={27}, pages={112--128}, year={2018}}"},
    "propka": {"engine": "PROPKA", "text": "Olsson M. H. M., Søndergaard C. R., Rostkowski M., Jensen J. H. PROPKA3: consistent treatment of internal and surface "
                                          "residues in empirical pKa predictions. J. Chem. Theory Comput. 7, 525-537 (2011). doi:10.1021/ct100578z",
               "bibtex": "@article{olsson2011propka3, title={PROPKA3: Consistent Treatment of Internal and Surface Residues in Empirical pKa Predictions}, "
                         "author={Olsson, Mats H. M. and S{\\o}ndergaard, Chresten R. and Rostkowski, Michal and Jensen, Jan H.}, "
                         "journal={J. Chem. Theory Comput.}, volume={7}, number={2}, pages={525--537}, year={2011}, doi={10.1021/ct100578z}}"},
    "meeko": {"engine": "Meeko", "text": "Forli Lab. Meeko: preparation of small molecules for AutoDock. https://github.com/forlilab/Meeko",
              "bibtex": "@misc{meeko, title={Meeko}, author={{Forli Lab}}, howpublished={https://github.com/forlilab/Meeko}}"},
    "rdkit": {"engine": "RDKit", "text": "RDKit: Open-source cheminformatics. https://www.rdkit.org",
              "bibtex": "@misc{rdkit, title={RDKit: Open-source cheminformatics}, howpublished={https://www.rdkit.org}}"},
}


def _iso(ts: Optional[float] = None) -> str:
    return datetime.fromtimestamp(ts if ts is not None else time.time(), timezone.utc).isoformat(timespec="seconds")


def content_hash(doc: Any) -> str:
    return hashlib.sha256(canonical_json(doc).encode()).hexdigest()


def run_dir(run_id: str) -> Path:
    """The same folder as `ligandry.api.runstate.run_dir`: the data folder (API_CONTRACT 1.9), not the install prefix."""
    return get_data() / "runs" / run_id


def record_path(run_id: str) -> Path:
    return run_dir(run_id) / "record.json"


def write_record_file(path: Path, record: Dict[str, Any]) -> None:
    """Atomically write `record.json` so readers never observe truncated JSON on crash."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".tmp.{os.getpid()}")
    data = json.dumps(record, default=str).encode("utf-8")
    with tmp.open("wb") as fh:
        fh.write(data)
        fh.flush()
        os.fsync(fh.fileno())
    os.replace(tmp, path)


def _file_sha256(path: Optional[Path]) -> Optional[str]:
    if path is None or not path.is_file():
        return None
    try:
        h = hashlib.sha256()
        with path.open("rb") as fh:
            for chunk in iter(lambda: fh.read(65536), b""):
                h.update(chunk)
        return h.hexdigest()
    except OSError:
        return None


def _redact(value: Any, roots: List[Tuple[str, str]]) -> Any:
    if isinstance(value, str):
        for root, placeholder in roots:
            if root and root in value:
                value = value.replace(root, placeholder)
        return value
    if isinstance(value, list):
        return [_redact(v, roots) for v in value]
    if isinstance(value, dict):
        return {k: _redact(v, roots) for k, v in value.items()}
    return value


def _roots() -> List[Tuple[str, str]]:
    """The folders to hide, the longest first. A folder that is the root itself (a home of `/`, as in some containers) would rewrite every path and
    URL of a document, so it is not one."""
    found = {(str(get_data()), "<ligandry>"), (str(get_home()), "<ligandry>"), (str(Path.home()), "<home>")}
    return sorted((pair for pair in found if len(pair[0]) > 1), key=lambda pair: -len(pair[0]))


def redact(value: Any) -> Any:
    """Server paths out of anything public (UX_SPEC 11.1 rule 3)."""
    return _redact(value, _roots())


def public(record: Dict[str, Any]) -> Dict[str, Any]:
    """The Record as the API sends it: the server's folders (`<ligandry>`, `<home>`) in place of the real ones in every field but the
    notes, which are the person's own words. What is stored is redacted when a screen ends (`runstore.finalize_record`), so for a new
    Record this changes nothing; a Record stored before that still names them in `observed`, and the hash it was sealed with covers
    them. The hash and the `integrity` verdict belong to the content as sealed: they are computed before this and left as they are."""
    roots = _roots()
    return {k: v if k == "notes" else _redact(v, roots) for k, v in record.items()}


def past_tense(tokens: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The approved Sentence, said afterwards (UX_SPEC 2.8, HT10): the same tokens, the same slots, the verbs moved."""
    out = []
    for i, tok in enumerate(tokens):
        text = tok.get("text", "")
        ref = tok.get("ref") or {}
        if ref.get("step") == "review" and ref.get("field") == "estimate":
            continue                                               # the estimate is a promise, not an observation
        if i == 0 and text.startswith("Docking "):
            text = "Docked " + text[len("Docking "):]
        text = text.replace(" is held ", " was held ").replace(" are removed.", " were removed.").replace(" is removed.", " was removed.")
        text = text.replace(" are kept ", " were kept ").replace(" is kept ", " was kept ")
        text = text.replace("Every result will carry", "Every result carries")
        out.append({**tok, "text": text})
    return out


GNINA_1_0_CITATION: Dict[str, str] = {
    "engine": "GNINA",
    "text": "McNutt A. T. et al. GNINA 1.0: molecular docking with deep learning. J. Cheminform. 13, 43 (2021).",
    "bibtex": "@article{mcnutt2021gnina, title={GNINA 1.0: molecular docking with deep learning}, author={McNutt, Andrew T. and others}, "
              "journal={J. Cheminform.}, volume={13}, pages={43}, year={2021}}",
}


def _gnina_citation(version: Optional[str] = None) -> Dict[str, str]:
    m = re.search(r"(\d+)\.(\d+)", str(version or ""))
    if m and (int(m.group(1)), int(m.group(2))) < (1, 3):
        return dict(GNINA_1_0_CITATION)
    return dict(CITATIONS["gnina"])


def _read_build_info(pkg_dir: Path) -> Optional[Dict[str, Any]]:
    info_path = pkg_dir / "_build_info.json"
    if not info_path.is_file():
        return None
    try:
        data = json.loads(info_path.read_text(encoding="utf-8", errors="ignore"))
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def _package_tree_sha256(pkg_dir: Path) -> Optional[str]:
    if not pkg_dir.is_dir():
        return None
    h = hashlib.sha256()
    count = 0
    for path in sorted(pkg_dir.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(pkg_dir).as_posix()
        if "__pycache__/" in rel or rel.endswith(".pyc") or rel == "_build_info.json":
            continue
        h.update(rel.encode("utf-8"))
        h.update(b"\0")
        h.update(path.read_bytes())
        h.update(b"\0")
        count += 1
    return h.hexdigest() if count else None


def _record_manifest_sha256(dist: importlib.metadata.Distribution) -> Optional[str]:
    try:
        record_text = dist.read_text("RECORD")
    except OSError:
        return None
    if not record_text:
        return None
    rows: List[str] = []
    for line in record_text.splitlines():
        line = line.strip()
        if not line:
            continue
        rel = line.split(",", 1)[0]
        if ".dist-info/" in rel:
            continue
        rows.append(line)
    if not rows:
        return None
    rows.sort()
    return hashlib.sha256("\n".join(rows).encode("utf-8")).hexdigest()


def ligandry_component(root: Optional[Path] = None) -> Dict[str, Any]:
    """Ligandry itself, as the first line of the Record's environment: the version that sealed the record and, when it runs from a git
    checkout, the commit it was built from (and whether tracked files were modified). An unpacked source tree identifies
    its package bytes. An installed wheel uses its build or RECORD sha256."""
    from . import __version__

    entry: Dict[str, Any] = {"id": "ligandry", "version": __version__, "sha256": None, "source": "installed package"}
    root = root or Path(__file__).resolve().parents[1]
    pkg_dir = root / "ligandry" if (root / "ligandry").is_dir() else root
    build_info = _read_build_info(pkg_dir)
    if build_info and build_info.get("kind") == "hosted-source":
        # Stations can read only their immutable package, never .git. Check its bytes once per process
        # before attributing a run to the release. A directory name alone is not proof of a build.
        try:
            entry["sha256"] = _package_tree_sha256(pkg_dir)
        except OSError:
            pass
        commit = build_info.get("commit")
        if (isinstance(commit, str) and re.fullmatch(r"[0-9a-f]{40}", commit) and commit == root.name
                and build_info.get("version") == __version__ and entry["sha256"] and entry["sha256"] == build_info.get("sha256")):
            entry["source"] = f"hosted release (git {commit})"
        else:
            entry["source"] = "hosted package (unverified build)"
        return entry
    if (root / ".git").exists():
        try:
            head = subprocess.run(["git", "-C", str(root), "rev-parse", "HEAD"], capture_output=True, text=True, timeout=5, check=False).stdout.strip()
            changed = subprocess.run(["git", "-C", str(root), "status", "--porcelain", "--untracked-files=no"],
                                     capture_output=True, text=True, timeout=5, check=False).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            return entry
        if re.fullmatch(r"[0-9a-f]{40}", head):
            entry["source"] = f"git checkout {head[:12]}" + (" with uncommitted changes" if changed else "")
        return entry

    # Editable installs of exported sources can leave .egg-info next to pyproject.toml.
    # Distribution.discover() finds that metadata even though these files came from no wheel.
    if build_info is None and (root / "pyproject.toml").is_file() and (root / "ligandry" / "__init__.py").is_file():
        entry["source"] = "source tree"
        try:
            entry["sha256"] = _package_tree_sha256(pkg_dir)
        except OSError:
            pass
        return entry

    dist: Optional[importlib.metadata.Distribution] = None
    try:
        dists = list(importlib.metadata.Distribution.discover(path=[str(root)], name="ligandry"))
        dist = dists[0] if dists else None
    except Exception:                                              # noqa: BLE001
        dist = None
    if build_info is None and dist is None:
        return entry

    sha256: Optional[str] = None
    source = "installed wheel"
    if dist is not None:
        try:
            direct_raw = dist.read_text("direct_url.json")
            if direct_raw:
                direct = json.loads(direct_raw)
                archive_sha = ((direct.get("archive_info") or {}).get("hashes") or {}).get("sha256")
                vcs_commit = (direct.get("vcs_info") or {}).get("commit_id")
                if isinstance(archive_sha, str) and re.fullmatch(r"[0-9a-fA-F]{64}", archive_sha):
                    sha256 = archive_sha.lower()
                if isinstance(vcs_commit, str) and vcs_commit:
                    source = f"installed wheel ({vcs_commit[:12]})"
        except (OSError, ValueError):
            pass
    if build_info:
        bsha = build_info.get("sha256") or build_info.get("package_sha256")
        if sha256 is None and isinstance(bsha, str) and re.fullmatch(r"[0-9a-fA-F]{64}", bsha):
            sha256 = bsha.lower()
        commit = build_info.get("commit")
        dirty = bool(build_info.get("dirty"))
        if isinstance(commit, str) and commit:
            source = f"installed wheel (git {commit[:12]}{' with uncommitted changes' if dirty else ''})"
    if sha256 is None and dist is not None:
        sha256 = _record_manifest_sha256(dist)
    if sha256 is None:
        sha256 = _package_tree_sha256(pkg_dir)
    entry["sha256"] = sha256
    entry["source"] = source
    return entry


@functools.lru_cache(maxsize=1)
def _this_build() -> str:
    """The component line is looked up once per process: a running server is one build, and `git status` is not free."""
    return json.dumps(ligandry_component())


def _valid_engine_version(engine_or_comp: str, val: Any) -> Optional[str]:
    kv = known_version(val)
    if not kv:
        return None
    if engine_or_comp == "boltz2" and kv.strip().lower().startswith("torch "):
        return None
    return kv


def _target_preparation(plan: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """What the plan's receptor says about its own preparation: whether PDB2PQR and PROPKA added the hydrogens (the Methods say so),
    at which pH, with which versions, and the warnings the preparation raised (a kept metal scored as a plain ion). None when the receptor
    is not a saved target or has been prepared again since the plan, which hashed the preparation it used: the target's card is then not the plan's."""
    receptor_id = ((plan.get("inputs") or {}).get("receptor") or {}).get("id") or (plan.get("target") or {}).get("receptor_id")
    if not receptor_id:
        return None
    try:
        from . import targets
        prepared = targets.load(str(receptor_id)).get("prepared") or {}
    except Exception:                                              # noqa: BLE001  the target was deleted, or its document cannot be read
        return None
    planned_sha = ((plan.get("target") or {}).get("prepared") or {}).get("sha256")
    if prepared.get("state") != "done" or (planned_sha and prepared.get("sha256") != planned_sha):
        return None
    planned_tools = {k: v for k, v in (((plan.get("target") or {}).get("prepared") or {}).get("tool_versions") or {}).items() if v}   # what the plan saw of the card (N045)
    return {"hydrogens_added": bool(prepared.get("hydrogens_added")), "ph": prepared.get("ph_used"),
            "tool_versions": {**{k: v for k, v in (prepared.get("tool_versions") or {}).items() if v}, **planned_tools},
            "metal_warnings": [w["text"] for w in prepared.get("metal_warnings") or [] if isinstance(w, dict) and w.get("text")]}


def _environment(plan: Dict[str, Any], preparation: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    try:
        from .runner import host_fingerprint, host_info
        host = host_info()
        fingerprint = host_fingerprint(host) or {}
    except Exception:                                              # noqa: BLE001  the host card is a convenience
        host, fingerprint = {}, {}
    prefix = get_home()
    data_dir = get_data()
    components_lock: Dict[str, Any] = {}
    state_file = prefix / "state.json"
    if state_file.is_file():
        try:
            raw_state = json.loads(state_file.read_text(errors="ignore"))
            if isinstance(raw_state, dict):
                components_lock = redact(raw_state.get("components") if isinstance(raw_state.get("components"), dict) else raw_state)
        except ValueError:
            components_lock = {}
    probe_versions: Dict[str, str] = {}
    for ep in plan.get("engines", []):
        eid = ep["id"]
        for rec_name in ("health", "selftest"):
            rec = read_record(eid, rec_name, data_dir)
            if not isinstance(rec, dict):
                continue
            kv = _valid_engine_version(eid, rec.get("version")) or _valid_engine_version(eid, rec.get("engine_version"))
            if kv:
                probe_versions[eid] = kv
                break
    for probe_name in ("health.json", "selftest.json"):
        probe_file = prefix / probe_name
        if not probe_file.is_file():
            continue
        try:
            raw_probe = json.loads(probe_file.read_text(errors="ignore"))
        except ValueError:
            continue
        if isinstance(raw_probe, dict):
            eng_map = raw_probe.get("engines") if isinstance(raw_probe.get("engines"), dict) else raw_probe
            for k, v in eng_map.items():
                val = v.get("version") if isinstance(v, dict) else (v if isinstance(v, str) else None)
                kv = _valid_engine_version(k, val)
                if kv and k not in probe_versions:
                    probe_versions[k] = kv
    versions = (plan.get("reproducibility") or {}).get("versions") or {}
    engines = []
    components = [json.loads(_this_build())]
    for ep in plan.get("engines", []):
        reg = REGISTRY.get(ep["id"])
        version = None
        exe_sha = None
        if reg is not None:
            try:
                det = reg.detect(prefix)
                version = det.version
                exe_sha = _file_sha256(det.executable)
            except Exception:                                      # noqa: BLE001
                version = None
        version = known_version(version, versions.get(f"engine:{ep['id']}"))
        comp_id = getattr(reg, "component", ep["id"])
        locked = components_lock.get(comp_id) if isinstance(components_lock, dict) else None
        if exe_sha is None and isinstance(locked, dict):
            exe_sha = locked.get("sha256")
        if version is None and isinstance(locked, dict):
            version = _valid_engine_version(comp_id, locked.get("version"))
        if version is None:
            version = _valid_engine_version(ep["id"], probe_versions.get(ep["id"])) or _valid_engine_version(
                comp_id, probe_versions.get(comp_id)
            )
        engines.append({"id": ep["id"], "version": version, "limits": ep.get("limits")})
        components.append({"id": comp_id, "version": version, "sha256": exe_sha, "source": "installed"})
    for tool in ("meeko", "rdkit", "autogrid4", "pdb2pqr"):
        if versions.get(tool):
            components.append({"id": tool, "version": versions[tool], "sha256": None,
                               "source": "rdkit-meeko environment" if tool in ("meeko", "rdkit") else "installed"})
    if preparation and preparation.get("hydrogens_added"):         # the protein's hydrogens came from these two tools, as the Methods say
        for tool in ("pdb2pqr", "propka"):
            if not any(c["id"] == tool for c in components):
                components.append({"id": tool, "version": (preparation.get("tool_versions") or {}).get(tool), "sha256": None,
                                   "source": "target preparation"})
    # The contract's HostFingerprint (API_CONTRACT 2.8): `gpus` are names, `driver` is the first GPU's, `distro_version` is the version.
    # The detection document's own GPU objects (memory, compute capability) stay beside them as `gpus_detail`.
    return {"host": {**{k: v for k, v in host.items() if k not in ("gpus", "gpus_detail")}, "os": host.get("os", "linux"),
                     "distro_version": fingerprint.get("distro_version"), "wsl_kind": host.get("wsl_kind") or ("wsl2" if host.get("wsl") else None),
                     "glibc": host.get("glibc"), "arch": host.get("arch", "x86_64"), "gpus": fingerprint.get("gpus", []),
                     "gpus_detail": host.get("gpus", []), "driver": fingerprint.get("driver"), "prefix": "<ligandry>"},
            "components": components, "engines": engines, "components_lock": components_lock}


def seal(plan: Optional[Dict[str, Any]], run_id: str, config: Dict[str, Any], run_folder: Optional[Path] = None) -> Dict[str, Any]:
    """Seal the approved Plan into the Record at Start (`POST /api/runs`). Written to `<run folder>/record.json` too."""
    legacy = plan is None
    plan = dict(plan or {})
    inputs_plan = plan.get("inputs") or {}
    receptor_in = inputs_plan.get("receptor") or {}
    molecules_in = inputs_plan.get("molecules") or {}
    receptor_path = config.get("receptor")
    receptor_sha = receptor_in.get("sha256")
    if receptor_sha is None and receptor_path and Path(receptor_path).is_file():
        receptor_sha = hashlib.sha256(Path(receptor_path).read_bytes()).hexdigest()
    target = plan.get("target") or {}
    flex = dict(plan.get("flexibility") or {})
    audit_hash = content_hash({"options": (flex.get("options") or {}), "audit": stable_audit(plan.get("audit") or {})})
    sentence = plan.get("sentence") or []
    plan_doc = redact({k: v for k, v in plan.items()}) if plan else {"legacy": True, "config": redact({k: v for k, v in config.items() if k != "notes"})}
    plan_hash = plan.get("plan_hash") or config.get("plan_hash") or content_hash(plan_doc)
    from .plan.planner import conformer_seed_of
    conformer_seed = conformer_seed_of(config.get("conformer_seed"), (plan.get("molecules") or {}).get("shape_seed"))    # the seed the molecules were prepared with
    preparation = _target_preparation(plan)
    env_doc = _environment(plan, preparation)
    env_versions = {e["id"]: e.get("version") for e in env_doc.get("engines") or [] if isinstance(e, dict)}
    record = {
        "schema": SCHEMA, "run_id": run_id, "plan_id": plan.get("plan_id") or config.get("plan_id"), "plan_hash": plan_hash,
        "record_hash": None, "sealed_at": _iso(), "finished_at": None,
        "is_example": bool(config.get("is_example")), "is_trust_check": bool(config.get("is_trust_check")), "replicate_group": None,
        "sentence": past_tense(sentence), "sentence_plain": plan.get("sentence_past") or "".join(t.get("text", "") for t in past_tense(sentence)),
        "sentence_as_approved": sentence, "sentence_as_approved_plain": plan.get("sentence_plain", ""),
        "plan": plan_doc,
        "environment": env_doc,
        "inputs": {"receptor": {"id": receptor_in.get("id"), "filename": receptor_in.get("name") or (Path(receptor_path).name if receptor_path else None),
                                "sha256": receptor_sha, "prepared_sha256": (target.get("prepared") or {}).get("sha256") if target else None,
                                "atoms": None, "retained": False, "verify_url": f"/api/runs/{run_id}/record/verify"},
                   "library": {"id": molecules_in.get("id") or config.get("library_id"), "name": molecules_in.get("name"),
                               "sha256": molecules_in.get("sha256"), "total": (plan.get("molecules") or {}).get("total"),
                               "selected": (plan.get("molecules") or {}).get("selected")},
                   "selection": (plan.get("molecules") or {}).get("selection")},
        "commands": [{"engine": c.get("engine"), "batch": None, "argv": redact(c.get("argv") or []), "cwd": "<run>", "env_keys": list(c.get("env") or [])}
                     for c in plan.get("commands") or []],
        "seeds": plan.get("seeds") or {}, "effective_seeds": {}, "conformer_seed": conformer_seed, "timeline": [],
        "receipts_summary": {"confirmed": 0, "differs": 0, "not_verifiable": 0, "not_applicable": 0, "pending": 0},
        "decisions": plan.get("decisions") or [], "acks": [flex["ack"]] if flex.get("ack") else [],
        "policies": [{"decision_id": p.get("decision_id"), "policy": {"id": p.get("policy_id"), "name": p.get("policy_name"), "option": p.get("option")}}
                     for p in plan.get("policies_applied") or []],
        "failures": [], "failures_url": f"/api/runs/{run_id}/ledger",
        "flexibility": {**flex, "audit_hash": audit_hash, "engine_confirmed_summary": {}},
        "notes": {"text": "", "tags": [], "updated_at": None},
        "methods": plan.get("methods", ""), "citations": _citations(plan, engine_versions=env_versions, preparation=preparation),
        "hashes": {"plan": plan_hash, "result": None, "audit": audit_hash},
        "legacy": legacy, "sealed_by": "ligandry.record.seal",
    }
    if preparation is not None:
        record["inputs"]["receptor"]["preparation"] = preparation
    protonation = protonation_receipt(get_data(), record["inputs"]["library"]["id"])
    if protonation is not None:
        record["inputs"]["library"]["protonation"] = protonation
    folder = Path(run_folder) if run_folder else run_dir(run_id)
    try:
        write_record_file(folder / "record.json", record)
    except OSError:
        pass                                                       # the database copy is the one the API reads
    return record


AUDIT_HASHED = ("status", "audited", "of", "method", "seed", "remaining_policy", "pending", "failed")


def stable_audit(audit: Dict[str, Any]) -> Dict[str, Any]:
    """What an audit covered, without which job ran it, how long it took (a wall-clock difference) or the message it ended with: two
    identical audits by different jobs have the same `audit_hash`, so screens can be compared by it."""
    return {k: audit.get(k) for k in AUDIT_HASHED}


def _citations(plan: Dict[str, Any], engine_versions: Optional[Dict[str, Any]] = None,
               preparation: Optional[Dict[str, Any]] = None) -> List[Dict[str, str]]:
    out = []
    seen = set()
    versions = (plan.get("reproducibility") or {}).get("versions") or {}
    for ep in plan.get("engines", []):
        eid = ep["id"]
        if eid == "gnina" and eid not in seen:
            gnina_ver = (engine_versions or {}).get("gnina") or ep.get("version") or versions.get("engine:gnina")
            out.append(_gnina_citation(gnina_ver))
            seen.add(eid)
        elif eid in CITATIONS and eid not in seen:
            out.append(CITATIONS[eid])
            seen.add(eid)
        if eid == "autodock-gpu" and "autogrid4" not in seen:
            out.append(CITATIONS["autogrid4"])
            seen.add("autogrid4")
    for tool in ("meeko", "rdkit", "pdb2pqr"):
        if versions.get(tool) and tool not in seen:
            out.append(CITATIONS[tool])
            seen.add(tool)
    if preparation and preparation.get("hydrogens_added"):         # the hydrogens were added by PDB2PQR with PROPKA's pKa values
        for tool in ("pdb2pqr", "propka"):
            if tool not in seen:
                out.append(CITATIONS[tool])
                seen.add(tool)
    return out


def hash_of(record: Dict[str, Any]) -> str:
    """The record hash: everything but the editable notes, the hash itself and the verdict of comparing it (`integrity`, API_CONTRACT 7.11), in
    canonical JSON."""
    body = {k: v for k, v in record.items() if k not in ("notes", "record_hash", "integrity")}
    return content_hash(body)


EXPORT_KEYS = ("exported_at", "export")          # what an export adds to the record.json it ships: never part of a record's hash
HASH_RECIPE = ("record_hash is the sha256 of the canonical JSON (keys sorted, separators ',' and ':', non-ASCII escaped, UTF-8) of the "
               "record without 'notes' and 'record_hash'. A record.json taken from an export zip is first stripped of what the export added "
               f"({', '.join(repr(k) for k in EXPORT_KEYS)}).")


def _without_export(doc: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in doc.items() if k not in EXPORT_KEYS}


def _changed_paths(before: Any, after: Any, path: str = "") -> List[str]:
    """The JSON pointers of the values of `before` that `after` replaced (the two come from one redaction: same keys, same list lengths)."""
    if isinstance(before, dict) and isinstance(after, dict):
        return [p for k in before for p in _changed_paths(before[k], after.get(k), f"{path}/{str(k).replace('~', '~0').replace('/', '~1')}")]
    if isinstance(before, list) and isinstance(after, list) and len(before) == len(after):
        return [p for i, (x, y) in enumerate(zip(before, after)) for p in _changed_paths(x, y, f"{path}/{i}")]
    return [path] if before != after else []


def export_hashes(sealed: Dict[str, Any], shipped: Dict[str, Any]) -> Dict[str, Any]:
    """What an export says about the hash of the record.json it ships (`export.hashes` in that file): the recipe, the sealed record's hash
    (the one the Record page shows), the hash of the file as shipped by the same recipe, whether the two differ and, when they do, which
    fields differ (at most 100 JSON pointers). They differ when the export replaced the server's folders (`<ligandry>`, `<home>`,
    UX_SPEC 11.1), which the sealed record on the machine that made it still names."""
    content = hash_of(_without_export(shipped))
    changed = _changed_paths(_without_export(sealed), _without_export(shipped))
    return {"recipe": HASH_RECIPE, "record_hash": sealed.get("record_hash"), "content_hash": content,
            "redacted": content != hash_of(_without_export(sealed)), "redacted_fields": changed[:100]}


def verify_shipped(doc: Dict[str, Any]) -> Dict[str, Any]:
    """Check a record.json taken out of an export zip (`python -m ligandry.record record.json` prints this).

    `matches_declared`: the file still is what the export wrote (its content re-hashes to `export.hashes.content_hash`).
    `matches_record_hash`: it also re-hashes to `record_hash`, so it is the sealed record itself; it is false when the export replaced
    folders of the server, and `export.hashes.redacted` says so."""
    recomputed = hash_of(_without_export(doc))
    export = doc.get("export") if isinstance(doc.get("export"), dict) else {}
    declared = (export.get("hashes") or {}).get("content_hash")
    return {"recipe": HASH_RECIPE, "record_hash": doc.get("record_hash"), "recomputed": recomputed, "declared": declared,
            "matches_declared": declared is not None and recomputed == declared, "matches_record_hash": recomputed == doc.get("record_hash")}


def main(argv: Optional[List[str]] = None) -> int:
    import sys

    args = sys.argv[1:] if argv is None else argv
    if len(args) != 1:
        print("usage: python -m ligandry.record <record.json from an export zip>", file=sys.stderr)
        return 2
    verdict = verify_shipped(json.loads(Path(args[0]).read_text(encoding="utf-8")))
    print(json.dumps(verdict, indent=2))
    return 0 if verdict["matches_declared"] else 1


def finish(record: Dict[str, Any], run: Dict[str, Any], results: Iterable[Dict[str, Any]]) -> Dict[str, Any]:
    """Grow the Record with what the run observed and, when the run is over, seal the hash (API_CONTRACT 7.11)."""
    rows = sorted(results, key=lambda r: (str(r.get("engine") or ""), str(r.get("ligand") or "")))
    meta = run.get("meta") or {}
    record = dict(record)
    record["effective_seeds"] = {eid: [s.get("value")] if isinstance(s, dict) and s.get("value") is not None else []
                                 for eid, s in (meta.get("seeds") or {}).items()}
    timeline = []
    if meta.get("started"):
        timeline.append({"stage": "prep", "engine": None, "started_at": _iso(meta["started"]), "finished_at": None,
                         "seconds": (meta.get("prep") or {}).get("seconds")})
    for eid, state in (meta.get("engines") or {}).items():
        timeline.append({"stage": "engine", "engine": eid, "started_at": _iso(state["started"]) if state.get("started") else None,
                         "finished_at": _iso(state["finished"]) if state.get("finished") else None, "seconds": state.get("seconds")})
    record["timeline"] = timeline
    failures = []
    for r in rows:
        if r.get("status") in ("failed", "skipped"):
            failures.append({"ligand": r["ligand"], "engine": r["engine"], "status": r["status"], "code": r.get("code"),
                             "message": (r.get("error") or "")[:300]})
    record["failures"] = failures[:1000]
    confirmed: Dict[str, Dict[str, int]] = {}
    for r in rows:
        flex = r.get("flex") or {}
        c = confirmed.setdefault(r["engine"], {"confirmed": 0, "differs": 0, "not_verifiable": 0})
        ec = flex.get("engine_confirmed") or {}
        if r.get("status") != "done":
            continue
        if ec.get("basis") == "engine":
            c["differs" if flex.get("valid") is False else "confirmed"] += 1
        else:
            c["not_verifiable"] += 1
    record.setdefault("flexibility", {})["engine_confirmed_summary"] = confirmed
    receipts, summary = receipts_for(run, rows, record)
    record["receipts_summary"] = summary
    if isinstance(record.get("citations"), list):
        gnina_ver = (meta.get("versions") or {}).get("gnina")
        if not gnina_ver:
            gnina_ver = next(
                ((r.get("meta") or {}).get("engine_version") for r in rows if r.get("engine") == "gnina" and (r.get("meta") or {}).get("engine_version")),
                None,
            )
        if not gnina_ver:
            gnina_ver = next(
                (e.get("version") for e in (record.get("environment") or {}).get("engines") or [] if isinstance(e, dict) and e.get("id") == "gnina"),
                None,
            )
        updated_cits = []
        for cit in record["citations"]:
            if isinstance(cit, dict) and cit.get("engine") == "GNINA":
                updated_cits.append(_gnina_citation(gnina_ver))
            else:
                updated_cits.append(cit)
        record["citations"] = updated_cits
    terminal = run.get("status") in ("done", "failed", "stopped")
    if terminal:
        record["finished_at"] = _iso(run.get("finished")) if run.get("finished") else _iso()
        record["hashes"]["result"] = content_hash([{k: r.get(k) for k in ("ligand", "engine", "status", "score", "code")} for r in rows])
        record["record_hash"] = hash_of(record)
    return record


# ---- receipts (UX_SPEC 6.8; API_CONTRACT 7.12) -------------------------------------------------------------------------------
def _figure(value: Any, unit: Optional[str], basis: str, state: Optional[str] = None) -> Dict[str, Any]:
    if value is None:
        return {"state": state or "missing", "value": None, "unit": unit, "direction": None, "reason": None, "raw": None, "code": None,
                "uncertainty": None, "evidence": None, "basis": basis}
    return {"state": "zero" if value == 0 else "value", "value": value, "unit": unit, "direction": None, "reason": None, "raw": None,
            "code": None, "uncertainty": None, "evidence": "measured_here", "basis": basis}


def _receipt(claim: str, ligand: Optional[str], engine: Optional[str], planned: Any, observed: Any, verdict: str,
             reason: Optional[str] = None, source: Optional[Dict[str, Any]] = None, flag: Optional[str] = None) -> Dict[str, Any]:
    ident = ":".join(p for p in (claim, engine or "", ligand or "") if p)
    return {"id": ident, "claim": claim, "subject": {"ligand": ligand, "engine": engine, "batch": None}, "planned": planned,
            "observed": observed, "verdict": verdict, "reason": reason,
            "source": source or {"file": None, "line": None, "field": None}, "flag": flag}


def receipts_for(run: Dict[str, Any], results: Iterable[Dict[str, Any]], record: Dict[str, Any]) -> Tuple[List[Dict[str, Any]], Dict[str, int]]:
    """Every receipt of a run, in the build order of UX_SPEC 6.8: free bonds first, then box, seed, version, stop reason,
    command, protein, device, frozen bonds, pose inside the box, files."""
    rows = list(results)
    meta = run.get("meta") or {}
    plan = record.get("plan") or {}
    engine_plans = {ep["id"]: ep for ep in plan.get("engines", []) if isinstance(ep, dict) and "id" in ep}
    out: List[Dict[str, Any]] = []
    engines_seen = sorted({r["engine"] for r in rows} | set(engine_plans))
    for r in rows:
        eid, ligand = r["engine"], r["ligand"]
        name = REGISTRY[eid].name if eid in REGISTRY else eid
        flex = r.get("flex") or {}
        written = flex.get("free_bonds")
        confirmed = flex.get("engine_confirmed") or {}
        planned = _figure(written, "free bonds", f"audit:{safe_name(ligand)}.flex.json#counts.free")
        dlg = f"{safe_name(ligand)}.dlg" if eid == "autodock-gpu" else None
        if r.get("status") == "skipped":
            out.append(_receipt("free_bonds", ligand, eid, planned, None, "not_applicable", "skipped by your choice: never docked"))
        elif r.get("status") != "done" and r.get("status") != "failed":
            out.append(_receipt("free_bonds", ligand, eid, planned, None, "pending"))
        elif r.get("status") == "failed":
            out.append(_receipt("free_bonds", ligand, eid, planned, None, "not_verifiable", "the engine produced no result for this molecule",
                                flag=None))
        elif written is None:
            out.append(_receipt("free_bonds", ligand, eid, planned, None, "not_applicable", "this engine decides how the molecule moves"))
        elif confirmed.get("basis") == "engine":
            observed = _figure(confirmed.get("value"), "free bonds", f"dlg:{dlg}#Number of rotatable bonds" if dlg else f"engine:{eid}")
            same = int(confirmed.get("value")) == int(written)
            out.append(_receipt("free_bonds", ligand, eid, planned, observed, "confirmed" if same else "differs",
                                None if same else f"the engine used {confirmed.get('value')} free bonds; Ligandry wrote {written}",
                                {"file": dlg, "line": None, "field": "Number of rotatable bonds"}, None if same else "ENGINE_DISAGREES"))
        else:
            out.append(_receipt("free_bonds", ligand, eid, planned, None, "not_verifiable", NOT_REPORTED.format(engine=name)))
    for eid in engines_seen:
        name = REGISTRY[eid].name if eid in REGISTRY else eid
        ep = engine_plans.get(eid) or {}
        engine_rows = [r for r in rows if r["engine"] == eid and r.get("status") == "done"]
        box = plan.get("box") or (run.get("config") or {}).get("box")
        observed_boxes = {(tuple(r["meta"].get("grid_center") or ()), tuple(r["meta"].get("grid_size") or ())) for r in engine_rows
                          if isinstance(r.get("meta"), dict) and r["meta"].get("grid_center")}
        if box:
            if observed_boxes:
                center, size = next(iter(observed_boxes))
                planned_size = box.get("size_snapped") or box.get("size")
                ok = (all(abs(a - b) < 0.05 for a, b in zip(center, box["center"])) and all(abs(a - b) < 0.5 for a, b in zip(size, planned_size)))
                out.append(_receipt("box", None, eid, {"center": box["center"], "size": planned_size}, {"center": list(center), "size": list(size)},
                                    "confirmed" if ok else "differs", None if ok else "the engine's grid differs from the planned box",
                                    {"file": "dlg", "line": None, "field": "grid center / size"}, None if ok else "POSE_OUTSIDE_BOX"))
            elif eid == "autodock-gpu" and engine_rows:
                out.append(_receipt("box", None, eid, {"center": box["center"], "size": box.get("size")}, None, "pending"))
            else:
                out.append(_receipt("box", None, eid, {"center": box["center"], "size": box.get("size")}, None, "not_verifiable",
                                    f"{name}'s output does not echo the box" if engine_rows else "no finished molecule yet"))
        planned_seeds = (record.get("seeds") or {}).get(eid) or list(((meta.get("seeds") or {}).get(eid) or {}).get("planned") or [])
        observed_seeds = sorted({s for r in engine_rows for s in (r["meta"].get("seeds") or []) if isinstance(r.get("meta"), dict)})
        if not planned_seeds:
            run_seed = ((meta.get("seeds") or {}).get(eid) or {})
            if run_seed.get("value") is not None:
                planned_seeds = [run_seed["value"]]
        if planned_seeds:
            if observed_seeds:
                ok = all(s in planned_seeds for s in observed_seeds)
                out.append(_receipt("seed", None, eid, planned_seeds, observed_seeds, "confirmed" if ok else "differs",
                                    None if ok else "the engine printed a seed the plan did not name", {"file": "dlg", "line": None, "field": "Random seed"}))
            elif engine_rows:
                out.append(_receipt("seed", None, eid, planned_seeds, None, "not_verifiable", NOT_REPORTED.format(engine=name)))
            else:
                out.append(_receipt("seed", None, eid, planned_seeds, None, "pending"))
        sealed_engine = next((e for e in (record.get("environment") or {}).get("engines", []) if e.get("id") == eid), {})
        limits = sealed_engine.get("limits") or {}
        measured = limits.get("engine_version") if limits.get("verified") and limits.get("source") == "probe" else None
        planned_version = known_version((plan.get("reproducibility", {}).get("versions") or {}).get(f"engine:{eid}"),
                                        sealed_engine.get("version"), measured)
        observed_versions = sorted({r["meta"].get("engine_version") for r in engine_rows if isinstance(r.get("meta"), dict) and r["meta"].get("engine_version")})
        if observed_versions:
            def version_key(value: str) -> str:
                adapter = REGISTRY.get(eid)
                parsed = (adapter.parse_version(value) if adapter is not None else None) or value
                return parsed[1:] if parsed[:1].lower() == "v" and parsed[1:2].isdigit() else parsed

            if planned_version is None:
                verdict, reason = "not_verifiable", "The sealed plan contains no measured engine version."
            elif all(version_key(v) == version_key(planned_version) for v in observed_versions):
                verdict, reason = "confirmed", None
            else:
                verdict, reason = "differs", f"The plan expected {planned_version}. The engine reported {', '.join(observed_versions)}."
            out.append(_receipt("engine_version", None, eid, planned_version, observed_versions, verdict, reason,
                                {"file": "dlg" if eid == "autodock-gpu" else None, "line": None, "field": "engine version"}))
        elif engine_rows:
            out.append(_receipt("engine_version", None, eid, planned_version, None, "not_verifiable", NOT_REPORTED.format(engine=name)))
        stops = [r["meta"].get("stop") for r in engine_rows if isinstance(r.get("meta"), dict) and r["meta"].get("stop")]
        nrun = (ep.get("params") or {}).get("nrun")
        # an engine whose Plan showed different values per band of free bonds, and whose screen ran them (`observed.buckets`): what was planned and what
        # was run are said band by band; a screen that ran before the bands were applied has none, and is read as it always was
        bands_run = {int(i): info for i, info in ((meta.get("bucket_runs") or {}).get(eid) or {}).items() if isinstance(info, dict)}
        plan_bands = {i: b for i, b in enumerate(ep.get("buckets") or []) if isinstance(b, dict)}
        band_label = lambda i: (plan_bands.get(i) or {}).get("label") or f"band {i}"          # noqa: E731
        if nrun is not None:
            planned_runs = {"nrun": nrun, "autostop": (ep.get("params") or {}).get("autostop", True)}
            per_band_runs = {band_label(i): (plan_bands.get(i) or {}).get("nrun") for i in sorted(bands_run)}
            if len(set(per_band_runs.values())) > 1:
                planned_runs["nrun"] = per_band_runs
            if stops:
                known = [s for s in stops if s.get("reason") != "unknown"]
                out.append(_receipt("runs_and_stop_reason", None, eid, planned_runs,
                                    {"stop_reasons": sorted({s.get("text", "") for s in known})}, "confirmed" if known else "not_verifiable",
                                    None if known else "the DLG has no evaluation counters", {"file": "dlg", "line": None, "field": "Number of energy evaluations performed"}))
            elif engine_rows:
                out.append(_receipt("runs_and_stop_reason", None, eid, {"nrun": planned_runs["nrun"]}, None, "not_verifiable", NOT_REPORTED.format(engine=name)))
        planned_cmd = next((c.get("argv") for c in record.get("commands", []) if c.get("engine") == eid), None)
        executed = (meta.get("commands") or {}).get(eid)

        def tokens(argv: List[str]) -> List[str]:
            return [t for t in argv if not t.startswith("<") and "/" not in t and "\\" not in t]

        planned_bands = {i: b["command"] for i, b in plan_bands.items() if b.get("command")}
        if planned_cmd is not None and bands_run and planned_bands:
            ran = sorted(bands_run)                                  # each band ran the command the Plan showed for it, which is what is compared
            wrong = [band_label(i) for i in ran if tokens(planned_bands.get(i) or []) != tokens(list(bands_run[i].get("command") or []))]
            out.append(_receipt("command", None, eid, {band_label(i): planned_bands.get(i) for i in ran},
                                {band_label(i): redact(list(bands_run[i].get("command") or [])) for i in ran}, "differs" if wrong else "confirmed",
                                f"the executed argument list differs from the planned one beyond file paths: {', '.join(wrong)}" if wrong else None))
        elif planned_cmd is not None:
            if executed:
                ok = tokens(planned_cmd) == tokens(list(executed))
                out.append(_receipt("command", None, eid, planned_cmd, redact(list(executed)), "confirmed" if ok else "differs",
                                    None if ok else "the executed argument list differs from the planned one beyond file paths"))
            else:
                out.append(_receipt("command", None, eid, planned_cmd, None, "pending" if run.get("status") in ("queued", "running") else "not_verifiable",
                                    None if run.get("status") in ("queued", "running") else "no command was recorded for this engine"))
        out.append(_receipt("device", None, eid, (ep.get("device") or {}).get("id"), None, "not_verifiable",
                            "the engine log is not parsed for the device in this version"))
        out.append(_receipt("frozen_bonds_held", None, eid, "declared frozen bonds stay within 1 degree", None, "not_verifiable",
                            "the Record holds no measurement of the poses: each molecule's poses are measured against its audit when its page is opened (I11)"))
        out.append(_receipt("pose_inside_box", None, eid, "poses inside the box", None, "not_verifiable", "pose centroids are not checked in this version"))
        expected_rows = [r for r in rows if r["engine"] == eid and r.get("status") != "skipped"]       # a molecule skipped by choice has no output to expect
        if expected_rows:
            complete = sum(1 for r in expected_rows if r.get("status") == "done")
            truncated = [r["ligand"] for r in expected_rows if r.get("code") == "ADG-DLG-TRUNCATED"]
            missing = len(expected_rows) - complete
            reason = None
            if missing:                                              # every output that is not a finished result is said, not only the truncated ones
                reason = f"{missing} of {len(expected_rows)} expected output file(s) are missing or incomplete"
                if truncated:
                    reason += f"; {len(truncated)} flagged as ending before the closing line (ADG-DLG-TRUNCATED)"
            out.append(_receipt("files", None, eid, {"expected": len(expected_rows)}, {"complete": complete, "truncated": len(truncated)},
                                "differs" if missing else "confirmed", reason))
    prepared_sha = ((record.get("inputs") or {}).get("receptor") or {}).get("prepared_sha256")
    folder = run_dir(run["id"]) / "prep" / "receptor"
    observed_sha = None
    if folder.is_dir():
        pdbqt = next(iter(sorted(folder.glob("*.pdbqt"))), None)
        if pdbqt is not None:
            observed_sha = hashlib.sha256(pdbqt.read_bytes()).hexdigest()
    if prepared_sha or observed_sha:
        if prepared_sha and observed_sha:
            ok = prepared_sha == observed_sha
            out.append(_receipt("protein_used", None, None, prepared_sha, observed_sha, "confirmed" if ok else "differs",
                                None if ok else "the prepared protein in the run folder is not the one the plan hashed", {"file": "prep/receptor", "line": None, "field": "sha256"}))
        else:
            out.append(_receipt("protein_used", None, None, prepared_sha, observed_sha, "not_verifiable",
                                "the plan did not hash a prepared protein" if not prepared_sha else "no prepared protein in the run folder"))
    summary = {"confirmed": 0, "differs": 0, "not_verifiable": 0, "not_applicable": 0, "pending": 0}
    for receipt in out:
        summary[receipt["verdict"]] += 1
    return out, summary


# ---- the molecule's audit after the run (API_CONTRACT 7.13) --------------------------------------------------------------------
def flex_after_run(run: Dict[str, Any], ligand: str, results: Iterable[Dict[str, Any]], audit: Optional[Dict[str, Any]],
                   frozen_verified: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    """The FlexAudit with `engine_confirmed` and `frozen_verified` filled from the results. `frozen_verified` is the measured verdict
    over the molecule's poses (`poses.frozen_verified`, I11); without one the field says it was not measured."""
    rows = [r for r in results if r["ligand"] == ligand]
    if audit is None and not rows:
        return None
    doc = dict(audit or {"schema": SCHEMA, "ligand": ligand, "safe_name": safe_name(ligand), "counts": {}, "bonds": [], "flags": [],
                         "source": {"kind": "supplied_pdbqt", "file": None, "conformer": "supplied PDBQT", "input_sha": None}})
    confirmed: Dict[str, Dict[str, Any]] = {}
    for r in rows:
        ec = (r.get("flex") or {}).get("engine_confirmed") or {}
        basis = ec.get("basis") or "n/a"
        confirmed[r["engine"]] = {"value": ec.get("value"), "basis": basis if basis in ("engine", "estimated") else "n/a",
                                  "source": "dlg:Number of rotatable bonds" if basis == "engine" else (ec.get("reason") or None)}
    doc["engine_confirmed"] = confirmed
    doc["frozen_verified"] = frozen_verified or {"state": "not_verifiable", "reason": "the poses of this molecule were not measured against its audit"}
    doc["results"] = [{"engine": r["engine"], "status": r.get("status"), "flags": list((r.get("flex") or {}).get("flags") or []),
                       "valid": (r.get("flex") or {}).get("valid")} for r in rows]
    return doc


if __name__ == "__main__":
    raise SystemExit(main())
