"""Regenerates `apps/web/fake-api/data/bond-roles.json`: the answers the real server's code gives for `bond_roles` of a pose
(placed on the repository's GNINA benznidazole pose, and the three ways it is unavailable). The fake API serves them as they are
and `tests/test_poses.py::test_the_fake_apis_bond_roles_fixture_is_what_the_server_answers` fails when they drift.

    .venv/bin/python tests/data/atom_map/make_fake_fixture.py
"""
import gzip
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))

from ligandry import atom_map                                   # noqa: E402
from ligandry.poses import bond_roles, sdf_records              # noqa: E402

REAL = json.loads(gzip.open(ROOT / "tests" / "data" / "atom_map" / "real_molecules.json.gz", "rt").read())["molecules"]
drawing = REAL["benznidazole_other_order"]["drawing"]
first = sdf_records(gzip.open(ROOT / "tests" / "data" / "gnina_benznidazole_out.sdf.gz", "rt").read())[0][0]
fixture = {
    "placed": {**atom_map.match_roles(drawing, first), "measured": False, "basis": "audit", "code": None, "reason": None},
    "NO_AUDIT": bond_roles({"engine": "autodock-gpu"}, 1, None, None),
    "ENGINE_CHOSE": bond_roles({"engine": "gnina"}, 1, None, {"drawing": drawing}),
    "ENGINE_DECIDES": bond_roles({"engine": "boltz2"}, 1, None, None),
}
(ROOT / "apps" / "web" / "fake-api" / "data" / "bond-roles.json").write_text(json.dumps(fixture, indent=1) + "\n")
print({k: v["code"] for k, v in fixture.items()})
