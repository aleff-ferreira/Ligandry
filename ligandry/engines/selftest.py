"""Real self-tests: an engine is only "ready" once it has docked something on this computer (UX_SPEC 3.6 SETUP.TEST).

`--version` starts fine on a binary built for another GPU generation or missing its CUDA kernels; the failure comes
at the first kernel launch (engine-params 5, item 16). So AutoDock-GPU docks a small molecule (benznidazole, 5
free bonds) into the 99-atom receptor fragment in a fraction of a second and then has its limits probed
(`ligandry.plan.limits`), and GNINA docks the same molecule from its SDF while `nvidia-smi` is sampled for GPU use
(GNINA itself never says which device it used). Boltz-2 and DynamicBind cannot be run here; their test checks that
the installed PyTorch carries kernels for this GPU, which is what their first prediction would otherwise fail on.
The result is recorded with the engine (`records.py`) and summarised in one sentence from the catalogue; a failure
carries the error object and the engine's last lines, never a tick. The installer runs the same tests through the
named verifiers of its manifests (`autodock-gpu-dock`, `gnina-dock`).
"""

from __future__ import annotations

import json
import re
import shutil
import subprocess
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

from ..dlg import parse_dlg
from ..messages import load, notice
from ..paths import get_data
from ..prep.grid import GridSpec, ensure_grid, pdbqt_atom_types
from ..prep.tools import PrepError, find_tool
from ..runtime import cudart_probe
from . import adg_log
from .base import REGISTRY, BatchSpec, Box, Engine, JobSpec, Ligand, limits_from_plan
from .health import diagnose
from .records import now, write_record

DATA = Path(__file__).parent / "selftest"
RECEPTOR = DATA / "receptor_fragment.pdbqt"           # 10-residue fragment, heavy atoms + polar H, Meeko-typed
LIGAND_PDBQT = DATA / "benznidazole.pdbqt"             # Meeko 0.8.0: 5 BRANCH records, 21 atoms
LIGAND_SDF = DATA / "benznidazole.sdf"                 # the same molecule as 3D SDF with hydrogens (GNINA's input)
LIGAND = "benznidazole"
BOX_EDGE_A = 14.0
ADG_PARAMS = {"nrun": 3, "nev": 50_000, "heuristics": False, "autostop": False, "seed": 7}
GNINA_PARAMS = {"exhaustiveness": 1, "num_modes": 1, "cnn_scoring": "rescore", "seed": 7}
VERIFIER_NAMES = {"autodock-gpu-dock": "autodock-gpu", "gnina-dock": "gnina"}     # manifest `selftest` -> engine
_RE_GNINA_VERSION = re.compile(r"gnina (v?[\d.]+)")
_RE_DEVICE_ID = re.compile(r"^(?:gpu-)?(\d+)(?:-[0-9a-f]+)?$")                     # 'gpu-0', 'gpu-0-ab12cd34' or '0'
_TORCH_ENV = {"boltz2": "boltz2", "dynamicbind": "dynamicbind", "cellgemma": "cellgemma"}
SELFTEST_ENGINES = ("autodock-gpu", "gnina", *_TORCH_ENV)                          # the engines `run_selftest` has a test for
Log = Callable[[str], None]


def has_selftest(engine_id: str) -> bool:
    """Whether a self-test exists for the engine. The others (Vina-GPU) answer E_SELFTEST_UNAVAILABLE: not a verdict on the
    engine, so the answer is never recorded as its self-test and never makes it Needs repair."""
    return engine_id in SELFTEST_ENGINES


def centroid(pdbqt: Path) -> tuple:
    xyz = [(float(l[30:38]), float(l[38:46]), float(l[46:54])) for l in pdbqt.read_text().splitlines()
           if l.startswith(("ATOM", "HETATM"))]
    return tuple(round(sum(c) / len(xyz), 2) for c in zip(*xyz))


def fragment_box() -> Box:
    return Box(centroid(RECEPTOR), (BOX_EDGE_A, BOX_EDGE_A, BOX_EDGE_A))


def written_free_bonds(pdbqt: Path) -> int:
    return sum(1 for line in pdbqt.read_text().splitlines() if line.startswith("BRANCH"))


def _run(cmd: List[str], cwd: Path, env: Dict[str, str], timeout: float) -> subprocess.CompletedProcess:
    import os
    return subprocess.run([str(c) for c in cmd], cwd=cwd, env={**os.environ, **env}, capture_output=True, text=True,
                          timeout=timeout, stdin=subprocess.DEVNULL)


def _tail(text: str, n: int = 40) -> List[str]:
    return text.strip().splitlines()[-n:]


class _GpuSampler:
    """Samples `nvidia-smi` memory and utilisation while a command runs. WSL2 cannot attribute a process to the GPU,
    but a rise in used memory and utilisation during a 4 s docking is the evidence the research notes used too."""

    QUERY = ["nvidia-smi", "--query-gpu=memory.used,utilization.gpu", "--format=csv,noheader,nounits"]

    def __init__(self) -> None:
        self.available = shutil.which("nvidia-smi") is not None
        self.samples: List[tuple] = []
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None

    def _sample(self) -> Optional[tuple]:
        try:
            out = subprocess.run(self.QUERY, capture_output=True, text=True, timeout=5).stdout.strip().splitlines()
            used, util = [p.strip() for p in out[0].split(",")][:2]
            return int(float(used)), int(float(util))
        except (OSError, subprocess.SubprocessError, ValueError, IndexError):
            return None

    def _loop(self) -> None:
        while not self._stop.is_set():
            s = self._sample()
            if s:
                self.samples.append(s)
            self._stop.wait(0.25)

    def __enter__(self) -> "_GpuSampler":
        if self.available:
            first = self._sample()
            if first:
                self.samples.append(first)
            self._thread = threading.Thread(target=self._loop, daemon=True)
            self._thread.start()
        return self

    def __exit__(self, *exc: Any) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=5)

    def verdict(self) -> Dict[str, Any]:
        cat = load()
        if not self.available or not self.samples:
            return {"state": "not_verifiable", "detail": cat.text("engines.gpu_use.not_verifiable"), "samples": len(self.samples)}
        rise = max(s[0] for s in self.samples) - self.samples[0][0]
        util = max(s[1] for s in self.samples)
        if rise > 0 or util > 0:
            return {"state": "observed", "memory_rise_mb": rise, "utilisation_max_pct": util, "samples": len(self.samples),
                    "detail": cat.text("engines.gpu_use.observed", mb=rise, pct=util)}
        return {"state": "not_observed", "memory_rise_mb": 0, "utilisation_max_pct": util, "samples": len(self.samples),
                "detail": cat.text("engines.gpu_use.not_observed")}


def _doc(engine: Engine) -> Dict[str, Any]:
    return {"engine": engine.id, "ok": False, "started_at": now(), "_t0": time.monotonic(), "engine_version": None,
            "device": None, "sentence": None, "error": None, "log_tail": [], "scope": None}


def _finish(doc: Dict[str, Any], record: bool, data_dir: Optional[Path]) -> Dict[str, Any]:
    doc["finished_at"] = now()
    doc["seconds"] = round(time.monotonic() - doc.pop("_t0"), 3)
    if record:
        write_record(doc["engine"], "selftest", doc, data_dir)
    return doc


def _fail(doc: Dict[str, Any], code: str, raw: Optional[str] = None, **values: Any) -> Dict[str, Any]:
    doc["ok"] = False
    doc["error"] = notice(code, "failure", subject={"kind": "engine", "id": doc["engine"]}, raw=raw, **values)
    doc["sentence"] = doc["error"]["title"]
    return doc


def _workdir(data_dir: Path, engine_id: str) -> Path:
    tmp = Path(data_dir) / "tmp"
    tmp.mkdir(parents=True, exist_ok=True)
    return Path(tempfile.mkdtemp(prefix=f"selftest-{engine_id}-", dir=tmp))


def _limits(engine: Engine, prefix: Path, data_dir: Path, workdir: Path) -> Dict[str, Any]:
    """The planner's probe (`plan.limits`), which stores the result where `describe()` reads it; returned as the
    contract's `Limits` (API_CONTRACT 2.5)."""
    from ..plan import limits as plan_limits

    Path(workdir).mkdir(parents=True, exist_ok=True)       # the probe makes its temporary folder inside it
    found = plan_limits.engine_limits(prefix, data_dir, engine.id, probe=True, workdir=workdir)
    if found is None:
        raise plan_limits.ProbeFailed("the probe returned nothing and no headers or table apply")
    return limits_from_plan(found.to_dict())


def engine_seconds(run_time_s: Optional[float]) -> Optional[float]:
    """The time the engine says its job took, or None when that is not a duration. AutoDock-GPU times a job with the wall clock, which a WSL2 host steps back by
    seconds: a job a step lands in is written as `Run time -0.034 sec` (dlg.py). A negative number is no time at all, so none is reported; `seconds` beside it
    is Ligandry's own measure of the same docking, taken with a monotonic clock."""
    return run_time_s if run_time_s is not None and run_time_s >= 0 else None


def device_params(engine: Engine, device: Optional[str]) -> Dict[str, Any]:
    """The engine's device parameter for a device id the interface stores (`gpu-<index>`), in the engine's own base."""
    if not device or engine.device_param is None or engine.device_index_base is None:
        return {}
    m = _RE_DEVICE_ID.match(device.strip())
    if not m:
        raise ValueError(f"unknown device id {device!r}")
    return {engine.device_param: engine.to_engine_index(int(m.group(1)))}


def _autodock(engine: Engine, prefix: Path, data_dir: Path, exe: Path, doc: Dict[str, Any], probe_limits: bool,
              timeout: float, log: Log, device: Dict[str, Any]) -> Dict[str, Any]:
    from ..plan import limits as plan_limits

    cat = load()
    try:
        autogrid = find_tool(prefix, "autogrid4")
    except PrepError as exc:
        return _fail(doc, "E_SELFTEST_UNAVAILABLE", engine=engine.name, reason=str(exc), component="autogrid4")
    box = fragment_box()
    try:
        maps = ensure_grid(RECEPTOR, GridSpec.from_box(box), data_dir / "cache" / "grids", autogrid,
                           extra_types=pdbqt_atom_types(LIGAND_PDBQT), log=log, timeout=timeout)
    except PrepError as exc:
        return _fail(doc, "E_SELFTEST_FAILED", raw=str(exc), engine=engine.name, step="building the scoring maps")
    workdir = _workdir(data_dir, engine.id)
    env = engine.environment(prefix)
    try:
        batch = BatchSpec(RECEPTOR, [Ligand(LIGAND, path=LIGAND_PDBQT)], workdir / "dock", box,
                          {"maps_fld": str(maps.fld), **ADG_PARAMS, **device})
        engine.prepare_batch(batch)
        t0 = time.monotonic()
        proc = _run(engine.build_batch_command(batch, exe), workdir / "dock", env, timeout)
        docking_seconds = round(time.monotonic() - t0, 3)
        output = (proc.stdout or "") + (proc.stderr or "")
        doc["log_tail"] = _tail(output)
        doc["engine_version"] = adg_log.version(output)
        device_name = adg_log.device(output)
        doc["device"] = {"name": device_name, "source": "the engine's own log"} if device_name else None
        dlg = workdir / "dock" / f"{LIGAND}.dlg"
        parsed = parse_dlg(dlg) if dlg.is_file() else None
        if proc.returncode != 0 or parsed is None or not parsed.complete:
            errors = adg_log.error_lines(output)
            return _fail(doc, "E_SELFTEST_FAILED", raw="\n".join(errors or doc["log_tail"][-5:]), engine=engine.name,
                         step="docking the test molecule")
        written = written_free_bonds(LIGAND_PDBQT)
        confirmed = parsed.rotatable_bonds
        doc["docking"] = {"ligand": LIGAND, "seconds": docking_seconds, "engine_seconds": engine_seconds(parsed.run_time_s),
                          "score": parsed.best_energy, "unit": "kcal/mol", "direction": "lower_better", "runs": parsed.n_runs,
                          "free_bonds": {"written": written, "engine_confirmed": confirmed,
                                         "verdict": "confirmed" if confirmed == written else "differs"},
                          "box_edge_A": BOX_EDGE_A, "maps": {"ligand_types": list(maps.ligand_types)}}
        doc["scope"] = "docking"
        doc["ok"] = doc["docking"]["free_bonds"]["verdict"] == "confirmed"
        if not doc["ok"]:
            return _fail(doc, "E_SELFTEST_FAILED", raw="\n".join(doc["log_tail"][-5:]), engine=engine.name,
                         step=f"confirming the free bonds ({confirmed} reported, {written} written)")
        doc["limits"] = None
        if probe_limits:
            try:
                doc["limits"] = _limits(engine, prefix, data_dir, workdir / "limits")
            except plan_limits.ProbeFailed as exc:
                doc["limits_error"] = notice("E_LIMITS_PROBE_FAILED", "failure", subject={"kind": "engine", "id": engine.id},
                                             raw=str(exc), engine=engine.name, reason=str(exc))
        lim = doc["limits"] or {}
        if lim.get("max_torsions"):
            doc["sentence"] = cat.text("engines.selftest.adg.ok", s=f"{docking_seconds:.1f}", gpu=device_name or "GPU",
                                       torsions=lim["max_torsions"], atoms=lim["max_atoms"])
        else:
            doc["sentence"] = cat.text("engines.selftest.adg.ok_no_limits", s=f"{docking_seconds:.1f}", gpu=device_name or "GPU")
        return doc
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def _gnina(engine: Engine, prefix: Path, data_dir: Path, exe: Path, doc: Dict[str, Any], timeout: float,
           device: Dict[str, Any]) -> Dict[str, Any]:
    cat = load()
    workdir = _workdir(data_dir, engine.id)
    env = engine.environment(prefix)
    try:
        job = JobSpec(RECEPTOR, Ligand(LIGAND, path=LIGAND_SDF), workdir, fragment_box(), {**GNINA_PARAMS, **device})
        cmd = engine.build_command(job, exe)
        t0 = time.monotonic()
        with _GpuSampler() as sampler:
            proc = _run(cmd, workdir, env, timeout)
        docking_seconds = round(time.monotonic() - t0, 3)
        output = (proc.stdout or "") + (proc.stderr or "")
        doc["log_tail"] = _tail(output)
        m = _RE_GNINA_VERSION.search(output)
        doc["engine_version"] = m.group(1) if m else None
        doc["gpu_use"] = sampler.verdict()
        result = engine.parse(job, output)
        if proc.returncode != 0 or result.error:
            return _fail(doc, "E_SELFTEST_FAILED", raw=result.error or "\n".join(doc["log_tail"][-5:]), engine=engine.name,
                         step="docking the test molecule")
        doc["docking"] = {"ligand": LIGAND, "seconds": docking_seconds, "score": result.score, "unit": "kcal/mol",
                          "direction": "lower_better", "extras": dict(result.extras), "box_edge_A": BOX_EDGE_A,
                          "free_bonds": {"written": None, "engine_confirmed": None, "verdict": "not_verifiable",
                                         "reason": cat.text("engines.selftest.gn.free_bonds_not_reported")}}
        doc["scope"] = "docking"
        doc["ok"] = True
        key = "engines.selftest.gn.ok" if doc["gpu_use"]["state"] == "observed" else "engines.selftest.gn.ok_gpu_unverified"
        doc["sentence"] = cat.text(key, s=f"{docking_seconds:.1f}")
        return doc
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


def _supports_cubin(capability: str, arches: List[str]) -> bool:
    """A standard CUDA cubin runs on later minor revisions of the same major.
    Architecture-specific targets (e.g. sm_90a) have different guarantees.
    See https://docs.nvidia.com/cuda/ada-compatibility-guide/index.html#application-compatibility-on-the-nvidia-ada-gpu-architecture
    """
    match = re.fullmatch(r"([0-9]+)\.([0-9])", capability)
    if not match:
        return False
    major, minor = match.groups()
    return any(f"sm_{major}{n}" in arches for n in range(int(minor) + 1))


def _torch_kernels(engine: Engine, prefix: Path, doc: Dict[str, Any], timeout: float) -> Dict[str, Any]:
    """Does the engine's PyTorch carry kernels for this GPU? (`torch.cuda.get_arch_list()` against the cudart probe)."""
    cat = load()
    python = prefix / "envs" / _TORCH_ENV[engine.id] / "bin" / "python"
    if not python.is_file():
        return _fail(doc, "E_SELFTEST_UNAVAILABLE", engine=engine.name, component=engine.component,
                     reason=cat.text("engines.selftest.no_env", env=_TORCH_ENV[engine.id]))
    code = ("import json, torch; print(json.dumps({'version': torch.__version__, 'cuda': torch.version.cuda, "
            "'arch_list': torch.cuda.get_arch_list()}))")
    try:
        proc = _run([python, "-c", code], prefix, {}, timeout)
        info = json.loads(proc.stdout.strip().splitlines()[-1])
    except (OSError, subprocess.SubprocessError, ValueError, IndexError) as exc:
        return _fail(doc, "E_SELFTEST_FAILED", raw=str(exc), engine=engine.name, step="importing PyTorch")
    probe = cudart_probe(prefix)
    ccs = [d.get("compute_cap") for d in probe.devices if d.get("compute_cap")]
    doc["torch"] = {"version": info.get("version"), "cuda": info.get("cuda"), "arch_list": info.get("arch_list", []),
                    "gpu_compute_capabilities": ccs}
    doc["scope"] = "kernels"
    doc["prediction"] = {"state": "not_run", "reason": cat.text("engines.selftest.prediction_not_run")}
    if not ccs:
        return _fail(doc, "E_SELFTEST_FAILED", raw=probe.error or None, engine=engine.name, step="finding a CUDA device")
    included = any(_supports_cubin(cc, info.get("arch_list", [])) for cc in ccs)
    doc["ok"] = included
    doc["sentence"] = cat.text("engines.selftest.torch.ok" if included else "engines.selftest.torch.missing", cc=", ".join(ccs))
    if not included:
        doc["error"] = notice("E_WRONG_ARCH", "failure", subject={"kind": "engine", "id": engine.id}, raw=json.dumps(info),
                              engine=engine.name, detail=cat.text("engines.selftest.torch.detail", cc=", ".join(ccs),
                                                                 arches=", ".join(info.get("arch_list", [])) or "none"))
    return doc


def run_selftest(engine_id: str, prefix: Path, probe_limits: bool = True, record: bool = True, timeout: float = 600.0,
                 log: Optional[Log] = None, data_dir: Optional[Path] = None, device: Optional[str] = None) -> Dict[str, Any]:
    """Run the engine's real self-test and record it. Never raises for an engine failure: the document says why.
    `device` is the interface's device id (`gpu-<index>`); it is converted to the engine's own index base."""
    engine = REGISTRY[engine_id]
    prefix, data_dir = Path(prefix), Path(data_dir or get_data())
    say = log or (lambda _: None)
    doc = _doc(engine)
    doc["requested_device"] = device
    chosen = device_params(engine, device)
    status = engine.detect(prefix)
    if not status.installed or status.executable is None:
        reason = status.message or load().text("engines.selftest.not_installed", engine=engine.name)
        return _finish(_fail(doc, "E_SELFTEST_UNAVAILABLE", engine=engine.name, reason=reason, component=engine.component),
                       record=False, data_dir=data_dir)
    health = diagnose(engine, prefix, status.executable, record=record, data_dir=data_dir)
    doc["health"] = health.to_dict()
    if not health.ok:
        doc["error"] = health.error or notice("E_SELFTEST_FAILED", "failure", subject={"kind": "engine", "id": engine.id},
                                              raw=health.message, engine=engine.name, step="starting the program")
        doc["sentence"] = doc["error"]["title"]
        return _finish(doc, record, data_dir)
    say(f"self-test: {engine.name}")
    if engine.id == "autodock-gpu":
        _autodock(engine, prefix, data_dir, status.executable, doc, probe_limits, timeout, say, chosen)
    elif engine.id == "gnina":
        _gnina(engine, prefix, data_dir, status.executable, doc, timeout, chosen)
    elif engine.id in _TORCH_ENV:
        _torch_kernels(engine, prefix, doc, timeout)
    else:
        _fail(doc, "E_SELFTEST_UNAVAILABLE", engine=engine.name, component=engine.component,
              reason=load().text("engines.selftest.none_yet", engine=engine.name))
        record = False                      # that no test exists is not a test that failed: the answer is given, never stored
    return _finish(doc, record, data_dir)


def verifier(engine_id: str) -> Callable[[Any, Any, Any], Dict[str, Any]]:
    """The installer's `Verifier` for an engine's manifest `selftest`: (component, prefix, system) -> result dict."""

    def run(component: Any, prefix: Any, system: Any) -> Dict[str, Any]:
        doc = run_selftest(engine_id, Path(getattr(prefix, "root", prefix)))
        out = {"ok": bool(doc["ok"]), "message": doc.get("sentence") or "", "seconds": doc.get("seconds"),
               "version": doc.get("engine_version"), "limits": doc.get("limits"), "record": doc}
        if doc.get("error"):
            out["code"], out["error"] = doc["error"]["code"], doc["error"]
        return out

    return run


def register_verifiers() -> None:
    """Make the manifest names (`autodock-gpu-dock`, `gnina-dock`) run these tests at install time (I-6)."""
    from ..installer import VERIFIERS

    for name, engine_id in VERIFIER_NAMES.items():
        VERIFIERS.setdefault(name, verifier(engine_id))
