"""B2 regression tests: what an upload may be (F037 and, as they are made, the other upload findings)."""

from __future__ import annotations

from fx_b2_data import FRAGMENT, client, home, real_worker_python, upload_text  # noqa: F401  (client and home are fixtures)
from ligandry import targets


# ---- F037: coordinates that are not numbers --------------------------------------------------------------------------
def _with_nan(text: str) -> str:
    lines = text.splitlines()
    lines[3] = lines[3][:30] + "     nan" + lines[3][38:]
    return "\n".join(lines) + "\n"


def test_a_structure_with_a_nan_coordinate_is_refused_at_upload(client):
    r = upload_text(client, _with_nan(FRAGMENT.read_text()), "nan.pdb")
    assert r.status_code == 415 and r.json()["code"] == "T-UNREADABLE", r.text
    assert "finite" in r.json()["title"] and r.json()["cause"].startswith("line 4:")
    assert client.get("/api/receptors").json()["total"] == 0                                    # and nothing was stored


def test_the_worker_reader_refuses_a_nan_coordinate_too(client, monkeypatch):
    python = real_worker_python()
    monkeypatch.setattr(targets, "_worker_python", lambda prefix: python)
    r = upload_text(client, _with_nan(FRAGMENT.read_text()), "nan.pdb")
    assert r.status_code == 415 and r.json()["code"] == "T-UNREADABLE", r.text
    assert "finite" in r.json()["title"]
