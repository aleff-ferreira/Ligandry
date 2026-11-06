"""JournalTail follows a journal that another process is appending to (UX_SPEC I-5): every event is delivered once."""

import json
import threading

from ligandry.installer.jobs import JournalTail


def line(seq, epoch=1, **extra):
    return json.dumps({"seq": seq, "epoch": epoch, "type": "install.progress", **extra}, ensure_ascii=False) + "\n"


def test_events_appended_between_reads_are_taken_once(tmp_path):
    path = tmp_path / "j.jsonl"
    path.write_text("".join(line(i) for i in range(3)))
    tail = JournalTail(path)
    assert [e["seq"] for e in tail.refresh()] == [0, 1, 2]
    with open(path, "a") as fh:
        fh.write("".join(line(i) for i in range(3, 6)))
    assert [e["seq"] for e in tail.refresh()] == [0, 1, 2, 3, 4, 5]
    assert [e["seq"] for e in tail.refresh()] == [0, 1, 2, 3, 4, 5]          # nothing new: nothing repeated


def test_a_torn_last_line_is_neither_lost_nor_doubled(tmp_path):
    path = tmp_path / "j.jsonl"
    whole = line(1, note="x" * 40)
    cut = len(whole) // 2
    path.write_text(line(0) + whole[:cut])
    tail = JournalTail(path)
    assert [e["seq"] for e in tail.refresh()] == [0]                          # the half line waits
    with open(path, "a") as fh:
        fh.write(whole[cut:] + line(2))
    assert [e["seq"] for e in tail.refresh()] == [0, 1, 2]                    # completed once, in order


def test_a_multibyte_character_split_across_reads_survives(tmp_path):
    path = tmp_path / "j.jsonl"
    raw = line(0, note="Å × 2").encode("utf-8")
    cut = raw.index("Å".encode("utf-8")) + 1                                  # inside the two bytes of the angstrom sign
    path.write_bytes(raw[:cut])
    tail = JournalTail(path)
    assert tail.refresh() == []
    with open(path, "ab") as fh:
        fh.write(raw[cut:])
    (event,) = tail.refresh()
    assert event["note"] == "Å × 2"


def test_a_writer_racing_the_reader_never_causes_a_repeat(tmp_path):
    path = tmp_path / "j.jsonl"
    path.write_text("")
    tail = JournalTail(path)
    total = 400
    done = threading.Event()

    def write():
        with open(path, "a") as fh:
            for i in range(total):
                fh.write(line(i))
                fh.flush()
        done.set()

    writer = threading.Thread(target=write)
    writer.start()
    while not done.is_set():
        tail.refresh()
    writer.join()
    seqs = [e["seq"] for e in tail.refresh()]
    assert seqs == list(range(total))


def test_a_new_epoch_replaces_the_old_events_and_a_truncated_file_starts_again(tmp_path):
    path = tmp_path / "j.jsonl"
    path.write_text(line(0) + line(1) + line(0, epoch=2))
    tail = JournalTail(path)
    assert [(e["epoch"], e["seq"]) for e in tail.refresh()] == [(2, 0)] and tail.epoch == 2
    path.write_text(line(0, epoch=1))
    assert [(e["epoch"], e["seq"]) for e in tail.refresh()] == [(1, 0)]


class StalePath:
    """A path whose first stat() reports an older, smaller size: the job appended after the stat and before the read."""

    def __init__(self, path, stale_size):
        self._path, self._stale, self._used = path, stale_size, False

    def stat(self):
        real = self._path.stat()
        if self._used:
            return real
        self._used = True
        return type("St", (), {"st_size": self._stale})()

    def __getattr__(self, name):
        return getattr(self._path, name)

    def __fspath__(self):
        return str(self._path)


def test_a_size_taken_before_the_read_never_makes_a_line_repeat(tmp_path):
    path = tmp_path / "j.jsonl"
    first = "".join(line(i) for i in range(3))
    path.write_text(first)
    tail = JournalTail(path)
    tail.refresh()
    with open(path, "a") as fh:
        fh.write("".join(line(i) for i in range(3, 8)))
    tail.path = StalePath(path, len(first) + len(line(3)) + 5)                # the stat saw only part of what the read will see
    tail.refresh()
    tail.path = path
    assert [e["seq"] for e in tail.refresh()] == list(range(8))                # once each, in order
