"""One data folder (API_CONTRACT 1.9, UX_SPEC 3.14, owner decision OD6): what the user makes lands in the data folder, nothing of
it in the install prefix, and the data folder never moves while the user works.

Found by the PROVE run on the real engines: the screens, their database, the molecule sets, the drafts, the plans and the
policies were written into the install prefix whatever `LIGANDRY_DATA` said, while targets, settings, sessions and the
sample's own drafts and plans went to `get_data()`. With `LIGANDRY_DATA` set, `POST /api/samples/{id}/open` handed out a
`draft_url` and a `plan_url` that answered 404. With it unset, a fresh install wrote its first molecule set into the prefix
and `get_data()` (which answers "the prefix, when it holds libraries/, runs/ or ligandry.db") then flipped from
`~/.local/share/ligandry` to the prefix: every target, setting and engine record made before that moment was orphaned.
"""

import os
import sys
import time
from pathlib import Path

import pytest

from ligandry.api.app import app
from ligandry.api.runstate import data_dir, prefix_dir, redact
from ligandry.api.session import make_client
from ligandry.engines import REGISTRY, Engine, EngineStatus, Result, register
from ligandry.paths import get_data, get_home

USER_MADE = ("libraries", "runs", "drafts", "plans", "ligandry.db", "policies.json", "settings.json", "targets", "exports")


class Stand(Engine):
    id, name, component, capabilities = "datafake", "F", "f", frozenset()

    def detect(self, prefix):
        return EngineStatus(True, executable=Path(sys.executable))

    def schema(self):
        return {}

    def build_command(self, job, executable):
        return [str(executable), "-c", "print('SCORE -%d')" % len(job.ligand.name)]

    def parse(self, job, stdout):
        return Result(job.ligand.name, self.id, score=float(stdout.split("SCORE")[1].split()[0]))


@pytest.fixture
def engine():
    register(Stand())
    yield
    REGISTRY.pop("datafake", None)


def make_things(c, tmp_path):
    """A molecule set, a draft, a policy, a settings change and a screen: the things a user makes in the first hour."""
    lib = c.post("/api/libraries", files={"files": ("a.smi", b"CCO ethanol\nCCN ethylamine\n")})
    assert lib.status_code == 201, lib.text
    draft = c.post("/api/drafts", json={"name": "first"})
    assert draft.status_code == 201, draft.text
    policy = c.post("/api/settings/policies", json={"name": "skip them", "class": "over_limit", "answer": "skip_and_list"})
    assert policy.status_code == 201, policy.text
    assert c.put("/api/settings", json={"appearance": {"theme": "dark"}}).status_code == 200
    (tmp_path / "rec.pdb").write_text("")
    run = c.post("/api/runs", json={"name": "t", "receptor": str(tmp_path / "rec.pdb"), "ligands": [{"name": "aa"}, {"name": "bbbb"}],
                                    "engines": [{"engine_id": "datafake"}]})
    assert run.status_code == 201, run.text
    rid = run.json()["id"]
    for _ in range(200):
        if c.get(f"/api/runs/{rid}").json()["status"] in ("done", "failed", "stopped"):
            break
        time.sleep(0.05)
    assert c.get(f"/api/runs/{rid}").json()["status"] == "done"
    return {"library": lib.json()["id"], "draft": draft.json()["id"], "run": rid}


def test_with_a_data_folder_set_nothing_the_user_makes_lands_in_the_prefix(tmp_path, monkeypatch, engine):
    prefix, data = tmp_path / "prefix", tmp_path / "data"
    prefix.mkdir()
    monkeypatch.setenv("LIGANDRY_HOME", str(prefix))
    monkeypatch.setenv("LIGANDRY_DATA", str(data))
    c = make_client(app)
    made = make_things(c, tmp_path)
    assert data_dir() == data and prefix_dir() == prefix and get_data() == data
    assert sorted(p.name for p in prefix.iterdir() if p.name in USER_MADE) == [], "user data in the install prefix"
    for name in ("libraries", "drafts", "ligandry.db", "policies.json", "settings.json", "runs"):
        assert (data / name).exists(), f"{name} is not in the data folder"
    assert (data / "runs" / made["run"]).is_dir() and (data / "libraries" / made["library"] / "library.json").is_file()
    # and every one of them answers through the API
    assert c.get(f"/api/drafts/{made['draft']}").status_code == 200
    assert c.get(f"/api/libraries/{made['library']}").status_code == 200
    assert c.get(f"/api/runs/{made['run']}/record").status_code == 200
    assert c.get("/api/settings/policies").json()["policies"][0]["name"] == "skip them"


def test_a_fresh_install_keeps_its_data_folder_while_the_first_things_are_made(tmp_path, monkeypatch, engine):
    """No LIGANDRY_DATA: the data folder is `$XDG_DATA_HOME/ligandry` before and after the first molecule set and screen."""
    prefix = tmp_path / "prefix"
    prefix.mkdir()
    monkeypatch.setenv("LIGANDRY_HOME", str(prefix))
    monkeypatch.delenv("LIGANDRY_DATA", raising=False)
    before = get_data()
    assert before == Path(os.environ["XDG_DATA_HOME"]) / "ligandry" and before != get_home()
    c = make_client(app)
    made = make_things(c, tmp_path)
    assert get_data() == before, "the data folder moved after the first screen was made"
    assert sorted(p.name for p in prefix.iterdir() if p.name in USER_MADE) == []
    assert (before / "ligandry.db").is_file() and (before / "runs" / made["run"]).is_dir()
    assert c.get("/api/settings").json()["appearance"]["theme"] == "dark"                 # the setting made before the first screen is still read


def test_an_install_that_kept_its_data_in_the_prefix_keeps_working(tmp_path, monkeypatch, engine):
    """S39: a prefix that already holds ligandry.db, libraries/ or runs/ is the data folder, as before the two were separated."""
    prefix = tmp_path / "prefix"
    (prefix / "runs").mkdir(parents=True)
    monkeypatch.setenv("LIGANDRY_HOME", str(prefix))
    monkeypatch.delenv("LIGANDRY_DATA", raising=False)
    assert get_data() == prefix
    c = make_client(app)
    made = make_things(c, tmp_path)
    assert get_data() == prefix and (prefix / "runs" / made["run"]).is_dir() and (prefix / "libraries" / made["library"]).is_dir()


def test_public_text_never_names_either_folder(tmp_path, monkeypatch):
    prefix, data = tmp_path / "prefix", tmp_path / "data"
    monkeypatch.setenv("LIGANDRY_HOME", str(prefix))
    monkeypatch.setenv("LIGANDRY_DATA", str(data))
    text = f"{prefix}/components/gnina/gnina wrote {data}/runs/abc/log.jsonl"
    assert redact(text) == "<ligandry>/components/gnina/gnina wrote <ligandry>/runs/abc/log.jsonl"
    # a data folder inside the prefix reads whole, not as a prefix with a leftover
    monkeypatch.setenv("LIGANDRY_DATA", str(prefix / "data"))
    assert redact(f"{prefix}/data/runs/abc") == "<ligandry>/runs/abc"
