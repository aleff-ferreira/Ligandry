"""Helpers of the cluster B3 tests: the real `rdkit-meeko` environment of ~/.ligandry used read-only through a linked prefix
(tests skip without it, and unless `LIGANDRY_TEST_REAL=1`, tests/real_env.py), a salt structure file made by RDKit, and a stand-in
chemistry worker with the real worker's answers."""

import subprocess
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional

import pytest

import real_env
from ligandry.prep.tools import PrepError, find_tool

REAL = Path.home() / ".ligandry"


def real_python() -> Path:
    real_env.require()
    try:
        return find_tool(REAL, "meeko-python")
    except PrepError as exc:
        pytest.skip(str(exc))


def linked_prefix(tmp_path: Path) -> Path:
    """A prefix whose `envs` are the owner's (read-only use): the API finds the RDKit worker there."""
    real_python()
    prefix = tmp_path / "home"
    prefix.mkdir(exist_ok=True)
    for name in ("components", "envs", "bin"):
        if (REAL / name).exists() and not (prefix / name).exists():
            (prefix / name).symlink_to(REAL / name)
    return prefix


def run_rdkit(code: str, *args: str) -> str:
    """Run a few lines in the RDKit environment and return what they print."""
    done = subprocess.run([str(real_python()), "-c", code, *args], capture_output=True, text=True, timeout=120)
    assert done.returncode == 0, done.stderr
    return done.stdout


SALT_SDF = """
import sys
from rdkit import Chem
from rdkit.Chem import AllChem
mol = Chem.AddHs(Chem.MolFromSmiles(sys.argv[1]))
AllChem.EmbedMolecule(mol, randomSeed=7)
mol.SetProp("_Name", sys.argv[2])
sys.stdout.write(Chem.MolToMolBlock(mol) + "$$$$\\n")
"""


def salt_sdf(smiles: str = "CC(=O)Nc1ccc(O)cc1.[Na+].[Cl-]", name: str = "salty") -> bytes:
    """A 3D SDF record (hydrogens included) of a salt, embedded with a fixed seed."""
    return run_rdkit(SALT_SDF, smiles, name).encode()


class FakeWorker:
    """What `depict.get_worker` returns in the tests that must not need RDKit: every SMILES is valid and gets plain descriptors.
    `gate` (a threading.Event) makes each batch wait until it is set, so a test can act while a validation job is mid-way."""

    def __init__(self, gate: Optional[threading.Event] = None, reached: Optional[threading.Event] = None, fail_after: Optional[int] = None,
                 invalid: Optional[set] = None):
        self.gate, self.reached, self.fail_after = gate, reached, fail_after
        self.invalid = set(invalid or ())                          # SMILES RDKit would refuse
        self.batches = 0
        self.calls: List[str] = []

    def call(self, op: str, items=None):
        self.calls.append(op)
        if op == "ping":
            return {"rdkit": "fake", "python": "3.12"}
        self.batches += 1
        if self.fail_after is not None and self.batches > self.fail_after:
            from ligandry.prep import depict
            raise depict.WorkerError("the fake worker stopped answering")
        if self.reached is not None:
            self.reached.set()
        if self.gate is not None:
            self.gate.wait(30)
        return [self._one(op, item) if item.get("smiles") not in self.invalid else
                {"key": item["key"], "ok": False, "reason": "an atom has more bonds than it can carry (valence)", "raw": "Explicit valence"}
                for item in items or []]

    @staticmethod
    def _one(op: str, item: Dict[str, Any]) -> Dict[str, Any]:
        smiles = item.get("smiles") or "C"
        parts = smiles.split(".")                                   # a dot makes a salt: the longest piece is the largest
        return {"key": item["key"], "ok": True, "canonical": smiles, "fragments": len(parts),
                "largest": max(parts, key=len) if len(parts) > 1 else None, "mw": 100.0, "heavy_atoms": 7,
                "atoms_with_h": 14, "rotatable_bonds": 1, "hbd": 1, "hba": 2, "logp": 1.0, "charge": 0, "elements": ["C", "O"],
                "flags": ["SALT"] if len(parts) > 1 else [], "formula": "C7H14O"}
