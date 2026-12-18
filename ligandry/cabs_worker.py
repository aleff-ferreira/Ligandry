"""Run one CABS-flex job in the CABS environment and write what Ligandry shows.

    python cabs_worker.py job.json     run the job; events on stdout, one JSON object per line
    python cabs_worker.py --probe      print what this environment can do, as one JSON line

The host (`ligandry.cabs`) builds the whole CABS command line from a validated request and writes it, with the folders to use, into
`job.json`. This file only runs it: it makes CABS importable without MODELLER, points CABS at an engine that was built elsewhere (the
hosted workstation runs nothing it wrote itself), reports progress, and turns CABS's output folder into `result.json` plus tidy model
files. It runs under the CABS environment's own Python (3.10) with numpy and CABS and nothing of Ligandry's: `cabs_build.py` and
`cabs_analysis.py` beside it are loaded by path.

Events (`event`): `stage` (`stage`, `label`), `progress` (`stage`, `fraction` or `done`/`total`), `log` (`line`), `notice` (`line`),
`result` (`path`), `error` (`code`, `message`, `tail`).
"""

from __future__ import annotations

import glob
import hashlib
import importlib.util
import json
import os
import re
import shlex
import shutil
import sys
import tarfile
import tempfile
import threading
import time
import types
from pathlib import Path
from typing import Any, Dict, List, Optional

HERE = Path(__file__).resolve().parent
SCHEMA = 1
ANSI = re.compile(r"\x1b\[[0-9;]*m")
STAMP = re.compile(r"\s*\(\d\d:\d\d:\d\d\)\s*$")
HARMLESS = ("IEEE_DENORMAL", "Possibly overwriting", "already exists", "Output data will be overwritten", "Output data will be")
_events = None
_events_lock = threading.Lock()


def open_events() -> None:
    """Keep the real stdout for events and send everything else that is printed (CABS, torch) to stderr."""
    global _events
    _events = os.fdopen(os.dup(1), "w", buffering=1, encoding="utf-8")
    os.dup2(2, 1)
    sys.stdout = sys.stderr


def emit(event: str, **payload: Any) -> None:
    line = json.dumps({"event": event, **payload}, separators=(",", ":"))
    with _events_lock:
        out = _events or sys.__stdout__
        out.write(line + "\n")
        out.flush()


def load(name: str):
    """A sibling module of this file, by path (the CABS environment does not have the `ligandry` package)."""
    spec = importlib.util.spec_from_file_location(name, HERE / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


# ---- the environment CABS runs in -------------------------------------------------------------------------------------------
def prepare_environment(job: Dict[str, Any]) -> None:
    threads = str(max(1, int(job.get("threads") or 1)))
    for name in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS", "VECLIB_MAXIMUM_THREADS"):
        os.environ[name] = threads
    os.environ.setdefault("DGL_DISABLE_GRAPHBOLT", "1")                      # its loader fails against the pinned torch; unused here
    os.environ.setdefault("DGLBACKEND", "pytorch")                           # so DGL does not write ~/.dgl/config.json
    os.environ.setdefault("MPLBACKEND", "Agg")
    os.environ.setdefault("PYTHONHASHSEED", "0")
    cg2all = job.get("cg2all_bin")
    if cg2all:                                                               # CABS calls `convert_cg2all` by name when no prefix is given
        os.environ["PATH"] = f"{cg2all}{os.pathsep}{os.environ.get('PATH', '')}"


def stub_modeller() -> bool:
    """CABS imports MODELLER when it loads, whether or not a job needs it, and MODELLER is licensed to academic non-profit use, so it is
    not part of this installation. Without it CABS cannot even start; with these empty modules it starts, and a job that really needs
    MODELLER (a disulfide or a cyclic peptide) is refused by the host before it begins. Returns whether a real MODELLER was found."""
    try:
        import modeller  # noqa: F401
        return True
    except Exception:                                                        # noqa: BLE001  not installed, or installed without a key
        for name in ("modeller", "modeller.automodel"):
            module = types.ModuleType(name)
            module.__all__ = []
            sys.modules[name] = module
        return False


def install_engine_hook() -> bool:
    """Make CABS run an engine that `cabs_build` built, instead of compiling one into the job's folder. False when no toolchain is set up
    (then CABS does what it always did)."""
    build = load("cabs_build")
    if not (os.environ.get(build.ENV_SOCKET) or (os.environ.get(build.ENV_COMPILER) and os.environ.get(build.ENV_BUILDS))):
        return False
    from CABS.core.cabs import CabsRun

    def build_exe(params, src, exe="cabs", build_command="gfortran -O2", destination="."):
        flags = shlex.split(build_command)[1:]
        try:
            return str(build.from_environment(params, flags, Path(src)))
        except build.BuildError as exc:
            raise Exception(f"The CABS engine could not be built: {exc}. {exc.detail}".strip()) from exc

    CabsRun.build_exe = staticmethod(build_exe)
    return True


def install_cg2all_hook(job: Dict[str, Any]) -> bool:
    """Make CABS run cg2all through `cabs_cg2all_shim.py` (see there for why), by the cg2all environment's own Python. A command that is not
    `convert_cg2all` passes through untouched. False when the job names no cg2all environment."""
    cg2all_bin = job.get("cg2all_bin")
    if not cg2all_bin:
        return False
    import CABS.reconstruction.cg2all as module
    real = module.subprocess
    python = str(Path(cg2all_bin) / "python")
    shim = str(HERE / "cabs_cg2all_shim.py")

    class _Subprocess:
        def __getattr__(self, name):
            return getattr(real, name)

        def run(self, command, *args, **kwargs):
            if isinstance(command, (list, tuple)) and command and command[0] == "convert_cg2all":
                command = [python, "-I", shim, *command[1:]]
            return real.run(command, *args, **kwargs)

    module.subprocess = _Subprocess()
    return True


def versions() -> Dict[str, Any]:
    out: Dict[str, Any] = {"python": ".".join(str(n) for n in sys.version_info[:3])}
    for module, key in (("CABS", "cabs"), ("openmm", "openmm"), ("numpy", "numpy"), ("mdtraj", "mdtraj")):
        try:
            mod = __import__(module)
            out[key] = getattr(mod, "__version__", None) or getattr(getattr(mod, "version", None), "version", None)
        except Exception:                                                    # noqa: BLE001
            out[key] = None
    return out


def probe() -> Dict[str, Any]:
    """What this environment can do, for the host to decide what to offer."""
    real = stub_modeller()
    ok, why = True, None
    try:
        import CABS.__main__  # noqa: F401
    except BaseException as exc:                                             # noqa: BLE001  CABS exits the interpreter when a part is missing
        ok, why = False, repr(exc)
    build = load("cabs_build")
    return {"ok": ok, "why": why, "versions": versions(), "modeller": real,
            "engine": bool(os.environ.get(build.ENV_SOCKET) or (os.environ.get(build.ENV_COMPILER) and os.environ.get(build.ENV_BUILDS))),
            "cg2all": bool(shutil.which("convert_cg2all"))}


# ---- progress ---------------------------------------------------------------------------------------------------------------
STAGES = (("setup", "Reading the structure"), ("build", "Preparing the simulation engine"), ("sampling", "Sampling conformations"),
          ("cluster", "Selecting representative models"), ("reconstruct", "Rebuilding all atoms"), ("analyse", "Analysing the ensemble"),
          ("done", "Finished"))
LABEL = dict(STAGES)


class Monitor(threading.Thread):
    """Reads CABS's log and its progress file while it runs, and says where it is."""

    def __init__(self, work: Path, models: int):
        super().__init__(daemon=True)
        self.work, self.models = work, max(1, models)
        self.stop_flag = threading.Event()
        self.stage = ""
        self.started = time.monotonic()
        self.at: Dict[str, float] = {}
        self.notices: List[str] = []
        self.tail: List[str] = []
        self._offset = 0
        self._last_fraction = -1.0
        self._pending = ""

    def enter(self, stage: str) -> None:
        if stage != self.stage:
            self.stage = stage
            self.at.setdefault(stage, time.monotonic() - self.started)
            emit("stage", stage=stage, label=LABEL[stage])

    def line(self, raw: str) -> None:
        text = STAMP.sub("", ANSI.sub("", raw)).rstrip()
        if not text.strip():
            return
        self.tail = (self.tail + [text])[-40:]
        if "Setting up CABS simulation" in text:
            self.enter("build")
        elif "CABS simulation running" in text:
            self.enter("sampling")
        elif "CABS simulation done" in text:
            self.enter("cluster")
        elif "Reconstructing model_" in text:
            found = re.search(r"Reconstructing model_(\d+)", text)
            self.enter("reconstruct")
            if found:
                emit("progress", stage="reconstruct", done=int(found.group(1)), total=self.models)
        elif "Simulation completed successfully" in text:
            emit("progress", stage="reconstruct", done=self.models, total=self.models)
        if text.startswith(("[WARNING]", "[ERROR]", "[CRITICAL]")) and not any(h in text for h in HARMLESS) and text not in self.notices:
            self.notices.append(text)
            emit("notice", line=re.sub(r"^\[\w+\]\s+\w+:\s*", "", text))

    def poll_log(self) -> None:
        path = self.work / "CABS.log"
        try:
            with open(path, "rb") as handle:
                handle.seek(self._offset)
                chunk = handle.read()
                self._offset = handle.tell()
        except OSError:
            return
        # CABS wraps a long record over several lines and puts its time stamp on the last one, so a record is joined before it is read
        for raw in chunk.decode("utf-8", "replace").splitlines():
            clean = ANSI.sub("", raw)
            if re.match(r"\[\w+\]", clean):
                if self._pending:
                    self.line(self._pending)
                self._pending = clean.rstrip()
            elif self._pending and clean.strip():
                self._pending += " " + clean.strip()
            if self._pending and STAMP.search(self._pending):
                self.line(self._pending)
                self._pending = ""

    def poll_progress(self) -> None:
        if self.stage != "sampling":
            return
        for path in glob.glob(str(self.work / ".*" / "PROGRESS")):
            try:
                fraction = max(0.0, min(1.0, float(Path(path).read_text().strip()) / 100.0))
            except (OSError, ValueError):
                continue
            if abs(fraction - self._last_fraction) >= 0.005:
                self._last_fraction = fraction
                emit("progress", stage="sampling", fraction=round(fraction, 4))
            return

    def run(self) -> None:
        self.enter("setup")
        while not self.stop_flag.wait(0.5):
            self.poll_log()
            self.poll_progress()
        self.poll_log()
        if self._pending:
            self.line(self._pending)
            self._pending = ""

    def finish(self) -> None:
        self.stop_flag.set()
        self.join(timeout=5)


# ---- running CABS ---------------------------------------------------------------------------------------------------------
def run_cabs(job: Dict[str, Any], monitor: Monitor) -> int:
    from CABS.__main__ import run_dock, run_flex
    runner = run_dock if job["kind"] == "dock" else run_flex
    try:
        runner(list(job["argv"]))
        return 0
    except SystemExit as exc:                                                # CABS ends the interpreter on a refusal
        return int(exc.code) if isinstance(exc.code, int) else (0 if exc.code in (None, "") else 1)


# ---- turning CABS's folder into the result -----------------------------------------------------------------------------------
def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def numbered(files: List[Path], stem: str) -> List[Path]:
    def index(p: Path) -> int:
        found = re.search(rf"{stem}_(\d+)", p.name)
        return int(found.group(1)) if found else 10 ** 9
    return sorted(files, key=index)


def ensemble_text(texts: List[str]) -> str:
    out: List[str] = []
    for n, text in enumerate(texts, 1):
        out.append(f"MODEL     {n:>4}")
        out.extend(line for line in text.splitlines() if line.startswith(("ATOM", "HETATM", "TER")))
        out.append("ENDMDL")
    out.append("END")
    return "\n".join(out) + "\n"


def read_landscape(work: Path, structures, models, peptide_chains, analysis, notices) -> Optional[Dict[str, Any]]:
    """The docking landscape from the saved trajectory (`.cbs`: one C-alpha per residue for every snapshot of every replica, with its energies):
    where each snapshot's peptide sits against the top model and what the simulation scored it. None, with a notice, when it cannot be read."""
    import numpy as np

    archives = sorted(work.glob("*.cbs"))
    if not archives:
        notices.append("The docking landscape was not drawn: CABS-flex saved no trajectory.")
        return None
    try:
        from CABS.core.trajectory import Trajectory
        with tempfile.TemporaryDirectory(dir=str(work)) as scratch:
            with tarfile.open(archives[0]) as tar:
                for member in ("TRAF", "SEQ"):
                    tar.extract(member, scratch, filter="data")
            trajectory = Trajectory.read_trajectory(str(Path(scratch) / "TRAF"), str(Path(scratch) / "SEQ"))
        first = structures[0]
        indices, alpha = first.ca()
        peptide = np.array([first.residues[i][0] in peptide_chains for i in indices])
        reference_receptor, reference_peptide = alpha[~peptide], alpha[peptide]
        replicas, frames, atoms, _ = trajectory.coordinates.shape
        if atoms != len(alpha):
            notices.append("The docking landscape was not drawn: the trajectory and the models do not hold the same residues.")
            return None
        energies = [float(h.get_energy("interaction", len(peptide_chains))) for h in trajectory.headers]
        landscape = analysis.peptide_landscape(trajectory.coordinates.reshape(replicas * frames, atoms, 3), len(reference_receptor), reference_receptor,
                                               reference_peptide, energies, [h.replica for h in trajectory.headers])
        if not landscape:
            return None
        placed = []
        for rec in models:
            spot = analysis.place_model(landscape, rec.get("peptide_rmsd_to_first_A") or 0.0)
            if spot:
                placed.append({"n": rec["n"], **spot})
        landscape["models"] = placed
        landscape.pop("_rmsds", None)
        landscape.pop("_energy", None)
        return landscape
    except Exception as exc:                                                  # noqa: BLE001  the landscape is an extra: a study never fails for it
        notices.append(f"The docking landscape was not drawn: {type(exc).__name__}: {exc}"[:300])
        return None


def normalise(job: Dict[str, Any], monitor: Monitor, started: float, engine_built: bool, modeller_real: bool) -> Dict[str, Any]:
    analysis = load("cabs_analysis")
    kind = job["kind"]
    work = Path(job["work_dir"])
    out = Path(job["results_dir"])
    models_dir = out / "models"
    models_dir.mkdir(parents=True, exist_ok=True)
    pdbs = work / "output_pdbs"

    model_files = numbered(list(pdbs.glob("model_*.pdb")), "model")
    if not model_files:
        raise RuntimeError("CABS-flex finished but wrote no model")
    structures = [analysis.read_pdb(f) for f in model_files]
    first = structures[0]
    reference = None
    input_path = job.get("input_structure")
    if input_path and Path(input_path).is_file():
        reference = analysis.read_pdb(Path(input_path))
    peptide_chains = list(job.get("peptide_chains") or [])

    rmsf = analysis.read_rmsf(work / "plots" / "RMSF.csv")
    labels = first.labels()
    residues = []
    ss_input = None
    if kind == "flex" and input_path:
        ss_input = analysis.secondary_structure(Path(input_path), len(reference.residues) if reference else None)
    where_ss = {}
    if ss_input and reference is not None and len(ss_input) == len(reference.residues):
        where_ss = {reference.label(i): ss_input[i] for i in range(len(ss_input))}
    for i, (chain, number, icode, name) in enumerate(first.residues):
        label = labels[i]
        item = {"chain": chain, "number": number, "icode": icode, "name": name, "label": label, "rmsf_A": rmsf.get(label)}
        if label in where_ss:
            item["ss"] = where_ss[label]
        if chain in peptide_chains:
            item["peptide"] = True
        residues.append(item)

    populations = []
    for k in range(len(model_files)):
        populations.append(analysis.count_models(pdbs / f"cluster_{k}.pdb"))
    total = sum(populations) or None

    models = []
    first_ca = {}
    for k, s in enumerate(structures):
        rec = {"n": k + 1, "file": f"models/model_{k + 1:02d}.pdb"}
        if reference is not None and kind == "flex":
            a, b, _ = analysis.common_ca(s, reference)
            rec["ca_rmsd_to_input_A"] = round(analysis.fitted_rmsd(a, b), 3)
        if k > 0 or kind == "dock":
            a, b, _ = analysis.common_ca(s, first)
            rec["ca_rmsd_to_first_A"] = round(analysis.fitted_rmsd(a, b) if kind != "dock" else analysis.rmsd(a, b), 3)
        idx, ca = s.ca()
        rec["radius_of_gyration_A"] = round(analysis.radius_of_gyration(ca), 3)
        if total and populations[k]:
            rec["cluster_size"] = populations[k]
            rec["cluster_fraction"] = round(populations[k] / total, 4)
        if kind == "peptide":
            rec["end_to_end_A"] = round(analysis.end_to_end(s), 3)
        models.append(rec)
        first_ca[k] = ca

    # interface of a docked peptide: per model, and how often each receptor residue is in it
    docking = None
    if kind == "dock" and peptide_chains:
        per_model = [analysis.interface(s, peptide_chains) for s in structures]
        frequency: Dict[str, int] = {}
        for k, itf in enumerate(per_model):
            models[k]["interface_residues"] = len(itf["receptor_residues"])
            models[k]["contacts"] = len(itf["pairs"])
            models[k]["closest_A"] = itf["pairs"][0][2] if itf["pairs"] else None
            for label in itf["receptor_residues"]:
                frequency[label] = frequency.get(label, 0) + 1
        docking = {"peptide_chains": peptide_chains,
                   "receptor_chains": [c for c in first.chains() if c not in peptide_chains],
                   "per_model": [{"n": k + 1, **itf} for k, itf in enumerate(per_model)],
                   "hotspots": [{"label": label, "fraction": round(n / len(structures), 3)}
                                for label, n in sorted(frequency.items(), key=lambda kv: (-kv[1], kv[0]))]}
        for k, s in enumerate(structures):                                    # peptide Cα RMSD to the top model, in the receptor's frame
            pa = [i for i, r in enumerate(s.residues) if r[0] in peptide_chains]
            pb = [i for i, r in enumerate(first.residues) if r[0] in peptide_chains]
            ia, xa = s.ca()
            ib, xb = first.ca()
            ca_a = [x for r, x in zip(ia, xa) if r in pa]
            ca_b = [x for r, x in zip(ib, xb) if r in pb]
            if ca_a and len(ca_a) == len(ca_b):
                import numpy as np
                models[k]["peptide_rmsd_to_first_A"] = round(analysis.rmsd(np.array(ca_a), np.array(ca_b)), 3)

    contacts = None
    if kind in ("flex", "peptide"):
        contacts = analysis.contact_frequencies(structures, reference=reference if kind == "flex" else None)

    # files
    values = {label: v for label, v in rmsf.items()}
    header = [f"Ligandry CABS-flex {kind} model", "The B-factor column holds the per-residue RMSF in angstroms (0.00 where CABS-flex gives none)."]
    texts: List[str] = []
    for k, f in enumerate(model_files):
        text = f.read_text(encoding="utf-8", errors="replace")
        body = analysis.with_bfactors(text, values, header + [f"Model {k + 1} of {len(model_files)}"]) if kind != "dock" else \
            "\n".join([f"REMARK Ligandry CABS-flex dock model {k + 1} of {len(model_files)}"] + text.splitlines()) + "\n"
        (models_dir / f"model_{k + 1:02d}.pdb").write_text(body, encoding="utf-8")
        texts.append(body)
    (out / "ensemble.pdb").write_text(ensemble_text(texts), encoding="utf-8")
    files = [{"name": "ensemble.pdb", "kind": "ensemble", "bytes": (out / "ensemble.pdb").stat().st_size}]
    files += [{"name": r["file"], "kind": "model", "bytes": (out / r["file"]).stat().st_size} for r in models]
    if reference is not None and input_path:
        text = Path(input_path).read_text(encoding="utf-8", errors="replace")
        (out / "input.pdb").write_text(text, encoding="utf-8")
        (out / "input_rmsf.pdb").write_text(analysis.with_bfactors(text, values, header + ["Input structure."]), encoding="utf-8")
        files += [{"name": "input.pdb", "kind": "input", "bytes": (out / "input.pdb").stat().st_size},
                  {"name": "input_rmsf.pdb", "kind": "rmsf", "bytes": (out / "input_rmsf.pdb").stat().st_size}]
    if values:
        lines = ["label\tresidue\trmsf_A"] + [f"{r['label']}\t{r['name']}\t{r['rmsf_A']}" for r in residues if r["rmsf_A"] is not None]
        (out / "rmsf.tsv").write_text("\n".join(lines) + "\n", encoding="utf-8")
        files.append({"name": "rmsf.tsv", "kind": "table", "bytes": (out / "rmsf.tsv").stat().st_size})
    cbs = sorted(work.glob("*.cbs"))
    if cbs:
        shutil.copy2(cbs[0], out / "trajectory.cbs")
        files.append({"name": "trajectory.cbs", "kind": "trajectory", "bytes": (out / "trajectory.cbs").stat().st_size})

    seconds = monitor.at
    order = [name for name, _ in STAGES]
    marks = [(name, seconds[name]) for name in order if name in seconds]
    timings = {name: round((marks[i + 1][1] if i + 1 < len(marks) else time.monotonic() - monitor.started) - t, 1) for i, (name, t) in enumerate(marks)}
    result = {
        "schema": SCHEMA, "kind": kind,
        "versions": {**versions(), "modeller": modeller_real, "engine_prebuilt": engine_built,
                     "cg2all_checkpoint": job.get("cg2all_checkpoint")},
        "input": {"sha256": sha256_of(Path(input_path)) if input_path and Path(input_path).is_file() else None,
                  "residues": len(reference.residues) if reference is not None else None,
                  "chains": reference.chains() if reference is not None else None},
        "settings": job.get("settings") or {},
        "command": job.get("argv"),
        "timings_s": timings, "total_s": round(time.monotonic() - started, 1),
        "residues": residues, "rmsf": analysis.describe([r["rmsf_A"] for r in residues if r["rmsf_A"] is not None]),
        "models": models, "contacts": contacts, "docking": docking, "files": files, "notices": monitor.notices,
    }
    if kind == "dock":
        result["landscape"] = read_landscape(work, structures, models, peptide_chains, analysis, monitor.notices) if peptide_chains else None
    return result


def tidy(work: Path, keep: bool) -> None:
    """The replica trajectories and cluster files are the bulk of CABS's output (20 MB for a small protein) and the result already has what they
    held. The `.cbs` archive is kept by the caller when asked for."""
    if keep:
        return
    pdbs = work / "output_pdbs"
    for pattern in ("replica*.pdb", "cluster_*.pdb", "top1000.pdb", "start_all.pdb", "dssp_topology.pdb"):
        for path in pdbs.glob(pattern):
            path.unlink(missing_ok=True)


def run(job_file: Path) -> int:
    job = json.loads(Path(job_file).read_text(encoding="utf-8"))
    started = time.monotonic()
    work = Path(job["work_dir"])
    work.mkdir(parents=True, exist_ok=True)
    Path(job["results_dir"]).mkdir(parents=True, exist_ok=True)
    prepare_environment(job)
    modeller_real = stub_modeller()
    try:
        engine_built = install_engine_hook()
        import CABS.__main__  # noqa: F401
        install_cg2all_hook(job)
    except BaseException as exc:                                              # noqa: BLE001
        emit("error", code="E_CABS_IMPORT", message="CABS-flex could not be loaded in its environment.", tail=[repr(exc)])
        return 3
    monitor = Monitor(work, int(job.get("models") or 10))
    monitor.start()
    try:
        code = run_cabs(job, monitor)
    except BaseException as exc:                                              # noqa: BLE001
        monitor.finish()
        emit("error", code="E_CABS_FAILED", message=str(exc) or "CABS-flex stopped.", tail=monitor.tail[-12:])
        return 4
    monitor.finish()
    if code != 0:
        emit("error", code="E_CABS_FAILED", message="CABS-flex stopped before it finished.", tail=monitor.tail[-12:])
        return 4
    monitor.enter("analyse")
    try:
        result = normalise(job, monitor, started, engine_built, modeller_real)
        tidy(work, bool(job.get("keep_raw")))
        monitor.enter("done")
        Path(job["result_path"]).write_text(json.dumps(result, separators=(",", ":")), encoding="utf-8")
    except Exception as exc:                                                  # noqa: BLE001
        emit("error", code="E_CABS_RESULT", message=f"CABS-flex finished but its result could not be read: {exc}", tail=monitor.tail[-12:])
        return 5
    emit("result", path=str(job["result_path"]))
    return 0


def main(argv: List[str]) -> int:
    open_events()
    if len(argv) >= 2 and argv[1] == "--probe":
        emit("probe", **probe())
        return 0
    if len(argv) != 2:
        print(__doc__, file=sys.stderr)
        return 2
    return run(Path(argv[1]))


if __name__ == "__main__":
    sys.exit(main(sys.argv))
