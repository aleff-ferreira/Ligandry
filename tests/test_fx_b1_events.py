"""Cluster B1 regression tests for the persisted log and the event journal of a run (F012, F013)."""

from __future__ import annotations

import json
import sys
import threading

import pytest

from ligandry.api.events import EventBuffer, EventJournal, LogStore
from ligandry.api.runs import _Fanout


@pytest.fixture
def switchy():
    """Make the interpreter switch threads very often, so a race that needs two steps to interleave actually does."""
    old = sys.getswitchinterval()
    sys.setswitchinterval(1e-6)
    yield
    sys.setswitchinterval(old)


def _in_threads(n, work):
    threads = [threading.Thread(target=work, args=(i,)) for i in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    assert not any(t.is_alive() for t in threads)


# ---- F012: every line of the log has one offset, and it is its position in the file -----------------------------------------------
def test_concurrent_log_appends_get_distinct_offsets_that_are_their_line_numbers(tmp_path, switchy):
    log = LogStore(tmp_path / "log.jsonl")
    returned = []

    def work(i):
        mine = [log.append("eng", f"lig{i}", f"line {n}") for n in range(400)]
        returned.extend(mine)

    _in_threads(8, work)
    assert sorted(returned) == list(range(3200)) and len(log) == 3200
    records = [json.loads(line) for line in (tmp_path / "log.jsonl").read_text().splitlines()]
    assert [r["offset"] for r in records] == list(range(3200))                      # the stored offset is the file position


def test_log_batch_events_carry_the_offset_of_their_own_first_line(tmp_path):
    buffer = EventBuffer(epoch=1)
    fanout = _Fanout("0123456789ab", buffer, LogStore(tmp_path / "log.jsonl"))
    for ligand, text in (("a", "a0"), ("b", "b0"), ("a", "a1"), ("b", "b1")):
        fanout({"type": "log", "engine": "eng", "ligand": ligand, "line": text})
    fanout.flush()
    batches = {e["ligand"]: e for e in buffer.since(0)[0] if e["type"] == "log.batch"}
    assert (batches["a"]["offset"], batches["a"]["lines"]) == (0, ["a0", "a1"])
    assert (batches["b"]["offset"], batches["b"]["lines"]) == (1, ["b0", "b1"])      # not the first offset of the whole flush


# ---- F013: the journal is written in sequence order, and a journal that is not still reads in order ------------------------------
def test_concurrent_events_reach_the_journal_in_sequence_order(tmp_path, switchy):
    buffer, journal = EventBuffer(epoch=7), EventJournal(tmp_path / "events.jsonl")
    fanout = _Fanout("0123456789ab", buffer, LogStore(tmp_path / "log.jsonl"), journal)

    def work(i):
        for n in range(300):
            fanout({"type": "result", "engine": "eng", "ligand": f"l{i}-{n}"})

    _in_threads(6, work)
    seqs = [json.loads(line)["seq"] for line in (tmp_path / "events.jsonl").read_text().splitlines()]
    assert seqs == sorted(seqs) and len(seqs) == len(set(seqs)) == 1800            # file order is sequence order, nothing twice
    assert [e["seq"] for e in journal.read(epoch=7)] == seqs


def test_a_journal_written_out_of_order_by_an_older_version_is_read_in_order_without_repeats(tmp_path):
    path = tmp_path / "events.jsonl"
    events = [{"seq": s, "epoch": 3, "type": "result"} for s in (0, 2, 1, 3, 5, 4, 4)]       # out of order, and 4 twice
    events.append({"seq": 0, "epoch": 2, "type": "run.started"})                              # an earlier epoch is left alone
    path.write_text("".join(json.dumps(e) + "\n" for e in events))
    journal = EventJournal(path)
    assert [e["seq"] for e in journal.read()] == [0, 1, 2, 3, 4, 5]                        # the newest epoch, in order
    assert [e["seq"] for e in journal.read(after=2)] == [3, 4, 5]
    assert [e["seq"] for e in journal.read(epoch=2)] == [0]
    assert journal.last()["seq"] == 5
