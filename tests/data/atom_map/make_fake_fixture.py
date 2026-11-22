"""Regenerates `apps/web/fake-api/data/bond-roles.json`: the answers the real server's code gives for `bond_roles` and `frozen_check`
of a pose. `placed` and the three ways roles are unavailable are on the repository's GNINA benznidazole pose; the measured check is on
the repository's real AutoDock-GPU run (`ad_poses.json.gz`), once as the engine made it (`verified`), once with its amide bond turned
by hand the way an engine that ignored a freeze would (`violated`), and without the prepared file (`NO_PREPARED`). The fake API serves
them as they are and `tests/test_poses.py::test_the_fake_apis_bond_roles_fixture_is_what_the_server_answers` fails when they drift.

    .venv/bin/python tests/data/atom_map/make_fake_fixture.py
"""
import gzip
import hashlib
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests"))

from ligandry import atom_map                                   # noqa: E402
from ligandry.poses import bond_roles, frozen_check, sdf_records  # noqa: E402
from pose_tools import rotate_side                              # noqa: E402

DEGREES = 38.0                                                  # how far the amide is turned in the `violated` case


def build() -> dict:
    real = json.loads(gzip.open(ROOT / "tests" / "data" / "atom_map" / "real_molecules.json.gz", "rt").read())["molecules"]
    drawing = real["benznidazole_other_order"]["drawing"]
    first = sdf_records(gzip.open(ROOT / "tests" / "data" / "gnina_benznidazole_out.sdf.gz", "rt").read())[0][0]
    placed = {k: v for k, v in atom_map.match_roles(drawing, first).items() if k != "every"}
    roles = {
        "placed": {**placed, "measured": False, "basis": "audit", "code": None, "reason": None},
        "NO_AUDIT": bond_roles({"engine": "autodock-gpu"}, 1, None, None),
        "ENGINE_CHOSE": bond_roles({"engine": "gnina"}, 1, None, {"drawing": drawing}),
        "ENGINE_DECIDES": bond_roles({"engine": "boltz2"}, 1, None, None),
    }
    ad = json.loads(gzip.open(ROOT / "tests" / "data" / "atom_map" / "ad_poses.json.gz", "rt").read())
    prepared, audit = ad["input_pdbqt"], {"drawing": drawing, "file": {"sha256": hashlib.sha256(ad["input_pdbqt"].encode()).hexdigest()}}
    sdf = ad["poses"][0]["sdf"]
    found = atom_map.match_roles(drawing, sdf)
    amide = next(b for b in found["every"] if b["state"] == "frozen" and b["reason"] == "amide")
    turned = rotate_side(sdf, (amide["a"], amide["b"]), DEGREES)

    def measured(text, kept=prepared):
        check, moved = frozen_check(atom_map.match_roles(drawing, text), text, kept, audit, "autodock-gpu")
        return {"check": check, "moved": moved}

    frozen = {
        "verified": measured(sdf),
        "violated": measured(turned),
        "NO_PREPARED": measured(sdf, None),
        "NO_AUDIT": {"check": frozen_check(roles["NO_AUDIT"], None, None, None, "autodock-gpu")[0], "moved": None},
        "ENGINE_CHOSE": {"check": frozen_check(roles["ENGINE_CHOSE"], None, None, audit, "gnina")[0], "moved": None},
    }
    return {**roles, "frozen": frozen}


if __name__ == "__main__":
    fixture = build()
    (ROOT / "apps" / "web" / "fake-api" / "data" / "bond-roles.json").write_text(json.dumps(fixture, indent=1) + "\n")
    print({k: v["code"] for k, v in fixture.items() if k != "frozen"}, {k: v["check"]["state"] for k, v in fixture["frozen"].items()})
