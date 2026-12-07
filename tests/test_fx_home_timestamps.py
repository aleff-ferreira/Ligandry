"""F255: a timestamp on the wire is ISO-8601, UTC, millisecond precision, a trailing Z (API_CONTRACT 0.3).

`GET /api/home` sent `recent[].finished_at` as `2026-12-05T12:00:00`: no zone, so a browser reads it as its own local
time and the finish time of a screen was shifted by the person's UTC offset. `ligandry.timestamps.iso_z` is the one
writer; it also normalises the forms earlier versions stored (`+00:00` without milliseconds, `+0000`, `-0300`, a value
without a zone) so a document that carries a stored time is correct where it is sent.
"""

import re
import time
from datetime import datetime, timedelta, timezone

import pytest

from ligandry import timestamps
from ligandry.api import runstate
from ligandry.api.app import app
from ligandry.api.session import make_client
from ligandry.plan.store import DraftStore

WIRE = re.compile(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")


def test_iso_z_writes_the_contract_form_for_every_input_kind():
    instant = datetime(2026, 12, 5, 12, 0, 0, 250_000, tzinfo=timezone.utc)
    assert timestamps.iso_z(instant.timestamp()) == "2026-12-05T12:00:00.250Z"
    assert timestamps.iso_z(instant) == "2026-12-05T12:00:00.250Z"
    assert timestamps.iso_z(datetime(2026, 12, 5, 12, 0, 0)) == "2026-12-05T12:00:00.000Z"             # naive: UTC, as this server writes it
    assert timestamps.iso_z(datetime(2026, 12, 5, 9, 0, 0, tzinfo=timezone(timedelta(hours=-3)))) == "2026-12-05T12:00:00.000Z"
    assert WIRE.match(timestamps.iso_z())
    assert timestamps.now_z().endswith("Z")


@pytest.mark.parametrize("stored, expected", [
    ("2026-12-05T12:00:00+00:00", "2026-12-05T12:00:00.000Z"),                  # drafts, libraries, sessions, engine records
    ("2026-12-05T12:00:00+0000", "2026-12-05T12:00:00.000Z"),                   # targets, receptors, samples (strftime %z)
    ("2026-12-05T09:00:00-0300", "2026-12-05T12:00:00.000Z"),                   # the same instant, written in local time
    ("2026-12-05T09:00:00-03:00", "2026-12-05T12:00:00.000Z"),
    ("2026-12-05T12:00:00", "2026-12-05T12:00:00.000Z"),                        # what Home sent: no zone, and it was UTC
    ("2026-12-05T12:00:00Z", "2026-12-05T12:00:00.000Z"),
    ("2026-12-05T12:00:00.5Z", "2026-12-05T12:00:00.500Z"),
    ("2026-12-05T12:00:00.123456+00:00", "2026-12-05T12:00:00.123Z"),
    ("2026-12-05T12:00:00.123Z", "2026-12-05T12:00:00.123Z"),                   # already the contract form: unchanged
])
def test_iso_z_normalises_every_form_an_earlier_version_stored(stored, expected):
    assert timestamps.iso_z(stored) == expected


def test_a_missing_or_unreadable_time_stays_missing_never_a_guess():
    assert timestamps.iso_z(None) is None
    assert timestamps.iso_z("") is None
    assert timestamps.iso_z("yesterday") is None
    assert timestamps.iso_z(True) is None
    assert timestamps.parse_iso("not a time") is None
    assert timestamps.parse_iso(None) is None


def test_parse_iso_gives_an_aware_utc_time_for_the_same_forms():
    expected = datetime(2026, 12, 5, 12, 0, 0, tzinfo=timezone.utc)
    for text in ("2026-12-05T12:00:00Z", "2026-12-05T12:00:00+00:00", "2026-12-05T12:00:00+0000", "2026-12-05T09:00:00-0300", "2026-12-05T12:00:00"):
        parsed = timestamps.parse_iso(text)
        assert parsed == expected and parsed.utcoffset() == timedelta(0), text
    assert timestamps.parse_iso(expected.timestamp()) == expected


# ---- the Home document: the finish time and the draft time are the instants they stand for ------------------------------------------
@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv("LIGANDRY_HOME", str(tmp_path / "prefix"))
    monkeypatch.setenv("LIGANDRY_DATA", str(tmp_path / "data"))
    return make_client(app)


def test_home_sends_recent_and_draft_times_in_the_contract_form_for_the_instant_they_stand_for(client, tmp_path):
    finished_at = time.time() - 3600
    db = runstate.store()
    run = db.create_run("finished screen", {})
    db.set_status(run, "done", when=finished_at)
    stored = DraftStore(tmp_path / "data")
    doc, _ = stored.create({"name": "older draft", "status": "draft"})
    body = client.get("/api/home").json()
    row = next(r for r in body["recent"] if r["id"] == run)
    assert WIRE.match(row["finished_at"]), row["finished_at"]
    assert abs(datetime.fromisoformat(row["finished_at"].replace("Z", "+00:00")).timestamp() - finished_at) < 0.001
    draft = next(d for d in body["drafts"] if d["id"] == doc["id"])
    assert WIRE.match(draft["updated_at"]), draft["updated_at"]
    assert abs(datetime.fromisoformat(draft["updated_at"].replace("Z", "+00:00")).timestamp() - time.time()) < 60
