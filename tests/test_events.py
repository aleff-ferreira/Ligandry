from ligandry.api.events import EventBuffer, LogStore


def test_sequence_numbers_envelope_and_resume():
    buf = EventBuffer(maxlen=100, epoch=7)
    for i in range(5):
        assert buf.append({"type": "x", "n": i}) == i
    items, nxt = buf.since(0)
    assert [(e["seq"], e["n"]) for e in items] == [(0, 0), (1, 1), (2, 2), (3, 3), (4, 4)] and nxt == 5 and len(buf) == 5
    assert all(e["epoch"] == 7 and e["scope"] == "run" and e["v"] == 1 and "ts" in e for e in items)
    items, nxt = buf.since(3)
    assert [e["seq"] for e in items] == [3, 4] and nxt == 5 and buf.last_seq == 4
    assert buf.since(5) == ([], 5) and buf.terminal_seq is None
    assert buf.append({"type": "run.finished"}) == 5 and buf.terminal_seq == 5


def test_old_events_are_dropped_but_numbering_continues():
    buf = EventBuffer(maxlen=3)
    for i in range(10):
        buf.append({"type": "x", "n": i})
    items, nxt = buf.since(0)
    assert [(e["seq"], e["n"]) for e in items] == [(7, 7), (8, 8), (9, 9)] and nxt == 10 and len(buf) == 10
    assert [e["seq"] for e in buf.since(9)[0]] == [9]                       # a client that is up to date loses nothing
    assert buf.evicted(2) and not buf.evicted(7) and buf.first_available == 7


def test_log_store_persists_lines_and_reads_ranges_with_filters(tmp_path):
    log = LogStore(tmp_path / "runs" / "r1" / "log.jsonl")
    assert len(log) == 0 and log.read() == ([], 0, 0)
    assert log.append("prep", None, "preparing 3 ligand(s)") == 0
    assert log.append("autodock-gpu", "batch_00000", "Running Job #1:") == 1
    assert log.append("autodock-gpu", "batch_00000", "Error: Ligand includes too many rotatable bonds (more than 57).") == 2
    assert log.append("gnina", "pep9", "Affinity: -5.1") == 3
    records, nxt, total = log.read(start=1, limit=10)
    assert [r["offset"] for r in records] == [1, 2, 3] and nxt == 4 and total == 4
    assert [r["line"] for r in log.read(engine="autodock-gpu")[0]] == ["Running Job #1:",
                                                                      "Error: Ligand includes too many rotatable bonds (more than 57)."]
    assert [r["offset"] for r in log.read(q="error")[0]] == [2]
    assert [r["offset"] for r in log.read(ligand="pep9")[0]] == [3]
    page, nxt, _ = log.read(start=0, limit=2)
    assert [r["offset"] for r in page] == [0, 1] and nxt == 2
    reopened = LogStore(tmp_path / "runs" / "r1" / "log.jsonl")              # survives a server restart
    assert len(reopened) == 4 and list(reopened.iter_lines(engine="gnina")) == ["Affinity: -5.1"]
