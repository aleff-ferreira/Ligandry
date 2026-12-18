import fcntl
import hashlib
import json
import math
import os
import signal
import subprocess
import tempfile
import time
from functools import lru_cache
from pathlib import Path

from django.conf import settings
from ligandry import __version__
from ligandry.engines import REGISTRY, BatchSpec, Box, Ligand
from ligandry.engines import adg_log
from ligandry.engines.autodock_gpu import best_pose_pdbqt
from ligandry.prep.grid import GridSpec, ensure_grid
from ligandry.prep.ligands import prepare_ligands
from ligandry.prep.tools import find_tool

from .example import BOX_EDGE, EVALUATIONS, MAP_TYPES, MOLECULES, RUNS, SOURCE_SHA256, atom, structure


class MoleculeError(Exception):
    pass


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


@lru_cache(maxsize=1)
def scene():
    return json.loads((settings.STATE / "example" / "scene.json").read_text())


def _deadline(*_):
    raise TimeoutError("Example worker timeout")


def execute_example(engine, batch, exe, prefix, target=""):
    """Keep the example adapter and evaluation budget identical on all stations."""
    argv = engine.build_batch_command(batch, exe)
    from compute_pool import inventory, placement
    pin = placement.parse(target)
    pool = os.environ.get("LIGANDRY_POOL_SOCKET")
    if pool and pin.node != "coordinator":
        from compute_pool import client, contract

        args = argv[3:]
        inputs = contract.prepared_maps(batch.workdir)
        contract.invocation("autodock-gpu", inputs, args)
        remote = client.lease(pool, "autodock-gpu", pin.token)
        if remote:
            stream, info = remote
            with stream:
                # The example publishes a binary digest. Admit only the identical build.
                if info.get("executable_sha256") == digest(exe):
                    chunks = []
                    previous = signal.signal(signal.SIGALRM, _deadline)
                    try:
                        signal.alarm(180)
                        rc = client.exchange(stream, "autodock-gpu", batch.workdir, args, inputs, None, chunks.append)
                    finally:
                        signal.alarm(0)
                        signal.signal(signal.SIGALRM, previous)
                    if rc:
                        raise RuntimeError("Example worker failed")
                    device = {k: info["gpu"][k] for k in ("index", "name", "memory_mib", "driver", "capability")}
                    return "".join(chunks), {"requested": pin.label, "gpu": device, "node": info["node"],
                                             "runtime": info["runtime"], "verified_at": info["verified_at"]}
    if pin.node and pin.node != "coordinator":
        raise MoleculeError("The selected GPU is unavailable. No alternate GPU was used.")
    # No remote lease. Serialize local execution with the full workbench.
    with (settings.STATE / "gpu.lock").open("a") as gpu:
        fcntl.flock(gpu, fcntl.LOCK_EX)
        placement_info = {"node": "coordinator", "requested": pin.label}
        if pool or pin.node:
            card = inventory.coordinator_card()
            if not card or not inventory.eligible(card, "autodock-gpu") or not pin.accepts("coordinator", inventory.public_gpu(card)):
                raise MoleculeError("The local GPU is currently unavailable. Try again when it is free.")
            placement_info["gpu"] = {k: card[k] for k in ("index", "name", "memory_mib", "driver", "capability")}
        done = subprocess.run(
            argv, cwd=batch.workdir, stdin=subprocess.DEVNULL, env={**os.environ, **engine.environment(prefix)},
            capture_output=True, text=True, timeout=180, check=True,
        )
    return done.stdout, placement_info


def run_screen(screen):
    started = time.monotonic()
    example = settings.STATE / "example"
    receptor = example / "1stp.pdbqt"
    prefix = settings.PREFIX
    box = Box(tuple(scene()["center"]), (BOX_EDGE,) * 3)
    grid = GridSpec.from_box(box)
    maps = ensure_grid(
        receptor,
        grid,
        settings.STATE / "grids",
        find_tool(prefix, "autogrid4"),
        ligand_types=MAP_TYPES,
        timeout=180,
    )
    engine = REGISTRY["autodock-gpu"]
    exe = engine.detect(prefix).executable
    if exe is None:
        raise RuntimeError("AutoDock-GPU is unavailable")
    ligands = [Ligand(key, path=example / (key + ".pdbqt")) for key in screen.molecules]
    with tempfile.TemporaryDirectory(dir=settings.STATE / "work") as temp:
        wd = Path(temp)
        if screen.smiles:
            check = subprocess.run(
                [find_tool(prefix, "meeko-python"), Path(__file__).with_name("validate_molecule.py")],
                input=screen.smiles,
                text=True,
                capture_output=True,
                timeout=20,
            )
            if check.returncode:
                raise MoleculeError(
                    "Revise o SMILES. Use uma molécula orgânica com 2 a 50 átomos pesados e até 12 ligações rotacionáveis."
                )
            prep = prepare_ligands(
                [Ligand("custom", smiles=screen.smiles)],
                wd / "prep",
                prefix,
                workers=1,
                seed=screen.seed,
                timeout=90,
            )
            if prep.errors:
                raise MoleculeError("O Ligandry não conseguiu preparar a estrutura 3D desse SMILES.")
            ligands.append(Ligand("custom", path=prep.ligands[0].file_for(("pdbqt",))))
        params = {
            "maps_fld": str(maps.fld),
            "device": 1,
            "nrun": RUNS,
            "seed": screen.seed,
            "nev": EVALUATIONS,
            "heuristics": False,
            "autostop": False,
        }
        batch = BatchSpec(receptor, ligands, wd / "dock", box, params)
        engine.prepare_batch(batch)
        stdout, placement = execute_example(engine, batch, exe, prefix, screen.placement)
        rows = []
        for result in engine.parse_batch(batch, stdout):
            if (
                result.error
                or result.score is None
                or not math.isfinite(result.score)
                or result.extras.get("n_poses") != RUNS
            ):
                raise RuntimeError("The engine did not return a complete result")
            pose = best_pose_pdbqt(batch.workdir / (result.ligand + ".dlg"))
            if not pose:
                raise RuntimeError("The best pose is missing")
            model = structure(
                [
                    atom(line, pdbqt=True)
                    for line in pose.splitlines()
                    if line.startswith(("ATOM", "HETATM"))
                ]
            )
            if not model["atoms"]:
                raise RuntimeError("The best pose contains no displayable heavy atoms")
            rows.append(
                {
                    "id": result.ligand,
                    "label": MOLECULES.get(result.ligand, ("Molécula enviada",))[0],
                    "score": result.score,
                    "poses": int(result.extras["n_poses"]),
                    "model": model,
                    "pdbqt": pose,
                }
            )
        return {
            "target": "1STP",
            "assembly": 1,
            "source_sha256": SOURCE_SHA256,
            "receptor_sha256": digest(receptor),
            "ligands_sha256": {lig.name: digest(lig.path) for lig in ligands},
            "ligandry": __version__,
            "engine": "AutoDock-GPU",
            "version": adg_log.version(stdout),
            "executable_sha256": digest(exe),
            "device": adg_log.device(stdout),
            "execution": placement,
            "seed": screen.seed,
            "runs_per_molecule": RUNS,
            "evaluations_per_run": EVALUATIONS,
            "center_angstrom": box.center,
            "grid_spacing_angstrom": grid.spacing,
            "grid_intervals": grid.npts,
            "unit": "kcal/mol",
            "seconds": round(time.monotonic() - started, 2),
            "rows": sorted(rows, key=lambda row: row["score"]),
        }
