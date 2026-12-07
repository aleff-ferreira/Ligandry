"""B2 regression tests: what an upload may be (F037, F271, F272, F273) and what a fetch by id may do (F269)."""

from __future__ import annotations

import gzip
import io
import random
import urllib.error
import zlib
from pathlib import Path

import pytest
from starlette.datastructures import UploadFile

from fx_b2_data import FRAGMENT, client, home, pdb_atom, real_worker_python, upload_text  # noqa: F401  (client and home are fixtures)
from ligandry import targets
from ligandry.api import receptors as receptors_api
from ligandry.prep import receptor_analysis as ra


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


# ---- F273: a gzipped structure with a name that says nothing about its format -----------------------------------------
def _big_pdb(n_residues: int = 600) -> str:
    rng = random.Random(5)
    lines = []
    for i in range(n_residues):
        for j, (name, el) in enumerate((("N", "N"), ("CA", "C"), ("C", "C"), ("O", "O"), ("CB", "C"))):
            lines.append(pdb_atom(len(lines) + 1, name, "ALA", "A", i + 1, rng.uniform(0, 60), rng.uniform(0, 60), rng.uniform(0, 60), el))
    return "\n".join(lines + ["END"]) + "\n"


@pytest.mark.parametrize("name", ["model.gz", "download.gz", "structure", "pdb.dat.gz"])
def test_a_gzipped_structure_is_read_whatever_its_name(client, name):
    data = gzip.compress(_big_pdb().encode())
    assert len(data) > 5120                                                      # past the bytes the sniff used to take for a whole stream
    r = client.post("/api/receptors", files={"file": (name, data)})
    assert r.status_code == 201, r.text
    assert r.json()["format"] == "pdb" and r.json()["gzipped"] is True and r.json()["atoms"] == 3000


def test_a_damaged_gzip_is_unreadable_not_an_internal_error(client):
    good = gzip.compress(_big_pdb().encode())
    for name, data in (("damaged.gz", good[:2] + bytes(reversed(good[2:300])) + good[300:]), ("truncated.gz", good[: len(good) // 2]),
                       ("junk.gz", b"\x1f\x8b" + b"not a gzip stream at all" * 40)):
        r = client.post("/api/receptors", files={"file": (name, data)})
        assert r.status_code == 415 and r.json()["code"] == "T-UNREADABLE", (name, r.status_code, r.text)
    assert client.get("/api/receptors").json()["total"] == 0


# ---- F271: a gzip that unpacks to more than any structure -----------------------------------------------------------
def test_gunzip_is_bounded_and_says_what_is_wrong():
    assert ra.gunzip(gzip.compress(b"abc" * 1000)) == b"abc" * 1000
    assert ra.gunzip(gzip.compress(b"one\n") + gzip.compress(b"two\n")) == b"one\ntwo\n"                  # concatenated members, as gzip.decompress reads them
    with pytest.raises(ra.TooBig) as big:
        ra.gunzip(gzip.compress(b"\n" * (50 << 20), 9), limit=1 << 20)                                    # 50 MiB of newlines in 50 KB (zlib.compress takes wbits from 3.11)
    assert big.value.code == "T-TOO-BIG" and "uncompressed" in big.value.reason
    noisy = gzip.compress(random.Random(1).randbytes(5000))                                                  # does not shrink: a cut really cuts
    for broken in (noisy[:60], noisy[:-8], b"\x1f\x8b" + b"junk" * 20):
        with pytest.raises(ra.Unreadable):
            ra.gunzip(broken)


def test_a_gzip_bomb_is_refused_before_it_is_unpacked(client, monkeypatch):
    monkeypatch.setattr(ra, "MAX_UNCOMPRESSED_BYTES", 1 << 20)
    unpacked = []
    real = zlib.decompressobj

    class Watching:
        def __init__(self, wbits):
            self.inner = real(wbits)

        def __getattr__(self, name):
            return getattr(self.inner, name)

        def decompress(self, data, max_length=0):
            out = self.inner.decompress(data, max_length)
            unpacked.append(len(out))
            return out

    monkeypatch.setattr(ra.zlib, "decompressobj", Watching)
    bomb = gzip.compress(b"ATOM      1  N   ALA A   1       0.000   0.000   0.000  1.00  0.00           N\n" + b"\n" * (40 << 20), 9)
    assert len(bomb) < 100_000
    r = client.post("/api/receptors", files={"file": ("bomb.pdb.gz", bomb)})
    assert r.status_code == 413 and r.json()["code"] == "T-TOO-BIG", r.text
    assert sum(unpacked) <= (1 << 20) + (4 << 20)                                      # it stopped near the limit, not at 40 MiB
    assert client.get("/api/receptors").json()["total"] == 0


# ---- F272: the size is checked before the file is read --------------------------------------------------------------
def test_a_body_larger_than_the_limit_is_refused_by_its_length_before_it_is_parsed(client, monkeypatch):
    from starlette.requests import Request

    tid = upload_text(client, FRAGMENT.read_text(), "frag.pdb").json()["id"]

    async def boom(self, *args, **kwargs):
        raise AssertionError("the form of an oversized body was read")

    monkeypatch.setattr(Request, "form", boom)
    r = client.post("/api/receptors", content=b"x" * (targets.MAX_UPLOAD_BYTES + (2 << 20)),
                    headers={"Content-Type": "multipart/form-data; boundary=zz"})
    assert r.status_code == 413 and r.json()["code"] == "T-TOO-BIG", r.text
    r = client.post(f"/api/receptors/{tid}/reference", content=b"x" * (20 << 20), headers={"Content-Type": "multipart/form-data; boundary=zz"})
    assert r.status_code == 413 and r.json()["code"] == "E_TOO_LARGE", r.text


def test_an_upload_over_the_limit_is_refused_without_reading_it_into_memory(client, monkeypatch):
    reads = []
    real = UploadFile.read

    async def watching(self, size=-1):
        reads.append(size)
        return await real(self, size)

    monkeypatch.setattr(UploadFile, "read", watching)
    r = client.post("/api/receptors", files={"file": ("big.pdb", b"A" * (targets.MAX_UPLOAD_BYTES + 1))})
    assert r.status_code == 413 and r.json()["code"] == "T-TOO-BIG"
    assert reads == [] or all(0 < n <= targets.MAX_UPLOAD_BYTES + 1 for n in reads)     # never an unbounded read of what was sent


def test_a_reference_over_16_mb_is_refused_without_reading_it_whole(client, monkeypatch):
    tid = upload_text(client, FRAGMENT.read_text(), "frag.pdb").json()["id"]
    reads = []
    real = UploadFile.read

    async def watching(self, size=-1):
        reads.append(size)
        return await real(self, size)

    monkeypatch.setattr(UploadFile, "read", watching)
    r = client.post(f"/api/receptors/{tid}/reference", files={"file": ("ref.sdf", b"A" * ((16 << 20) + 1))})
    assert r.status_code == 413 and r.json()["code"] == "E_TOO_LARGE"
    assert all(0 < n <= (16 << 20) + 1 for n in reads)


def test_a_molecule_set_upload_that_does_not_declare_its_length_is_still_held_to_the_limit(client, monkeypatch):
    """The set upload checked only Content-Length; a chunked body has none. The size the parser counted is checked before the files are
    copied into the data folder (the limit is made small here; the real one is 2 GB)."""
    from ligandry.api import libraries
    monkeypatch.setattr(libraries, "MAX_UPLOAD_BYTES", 1 << 20)
    boundary = "xBOUNDARYx"
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"big.smi\"\r\nContent-Type: text/plain\r\n\r\n").encode() \
        + b"CCO ethanol\n" * (200_000) + f"\r\n--{boundary}--\r\n".encode()

    def chunks():
        for start in range(0, len(body), 65536):
            yield body[start:start + 65536]

    r = client.post("/api/libraries", content=chunks(), headers={"Content-Type": f"multipart/form-data; boundary={boundary}"})
    assert "content-length" not in r.request.headers                                  # the premise: no declared length
    assert r.status_code == 413 and r.json()["code"] == "E_UPLOAD_TOO_LARGE", r.text
    assert client.get("/api/libraries").json() == []                                  # no set was made


# ---- F269: the privacy and network settings are the server's rule, not only the page's ---------------------------------
class _Answer(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        return False


@pytest.fixture
def rcsb(monkeypatch):
    calls = []

    def fake_open(url, timeout=0):
        calls.append(url)
        return _Answer(FRAGMENT.read_bytes())

    monkeypatch.setattr("ligandry.api.receptors.urllib.request.urlopen", fake_open)
    return calls


def test_fetching_by_id_obeys_the_pdb_fetch_privacy_switch(client, rcsb):
    assert client.put("/api/settings", json={"privacy": {"pdb_fetch": False}}).status_code == 200
    r = client.post("/api/receptors", json={"pdb_id": "1abc"})
    assert r.status_code == 409 and r.json()["code"] == "E_OFFLINE", r.text
    assert [f["label"] for f in r.json()["fixes"]] == ["Upload the file instead"] and "PDB fetch" in (r.json()["cause"] or "")
    assert rcsb == []                                                                  # nothing was sent: not the id, not anything
    af = client.post("/api/receptors", json={"pdb_id": "P28593"})
    assert af.status_code == 409 and af.json()["code"] == "E_OFFLINE" and rcsb == []   # the AlphaFold download is a fetch by id too
    assert client.put("/api/settings", json={"privacy": {"pdb_fetch": True}}).status_code == 200
    assert client.post("/api/receptors", json={"pdb_id": "1abc"}).status_code == 201 and rcsb == ["https://files.rcsb.org/download/1abc.pdb"]


def test_fetching_by_id_obeys_work_offline(client, rcsb):
    assert client.put("/api/settings", json={"network": {"work_offline": True}}).status_code == 200
    r = client.post("/api/receptors", json={"pdb_id": "1abc"})
    assert r.status_code == 409 and r.json()["code"] == "E_OFFLINE" and "offline" in r.json()["cause"].lower()
    assert rcsb == []
    assert upload_text(client, FRAGMENT.read_text(), "frag.pdb").status_code == 201    # an upload needs no network


def test_a_fetch_goes_through_the_proxy_and_the_certificate_of_the_settings(client, monkeypatch):
    seen = {}

    class Opener:
        def open(self, url, timeout=0):
            seen["url"] = url
            return _Answer(FRAGMENT.read_bytes())

    def build(*handlers):
        seen["handlers"] = handlers
        return Opener()

    monkeypatch.setattr("ligandry.api.receptors.urllib.request.build_opener", build)

    def no_direct(url, timeout=0):
        raise AssertionError("a fetch bypassed the proxy of the settings")

    monkeypatch.setattr("ligandry.api.receptors.urllib.request.urlopen", no_direct)
    assert client.put("/api/settings", json={"network": {"proxy_url": "http://proxy.example:3128"}}).status_code == 200
    r = client.post("/api/receptors", json={"pdb_id": "1abc"})
    assert r.status_code == 201, r.text
    assert seen["url"] == "https://files.rcsb.org/download/1abc.pdb"
    proxies = [h.proxies for h in seen["handlers"] if hasattr(h, "proxies")]
    assert proxies == [{"http": "http://proxy.example:3128", "https": "http://proxy.example:3128"}]


def test_a_refused_fetch_still_says_offline_or_not_found_as_before(client, monkeypatch):
    def offline(url, timeout=0):
        raise urllib.error.URLError("no network")

    monkeypatch.setattr("ligandry.api.receptors.urllib.request.urlopen", offline)
    r = client.post("/api/receptors", json={"pdb_id": "1abc"})
    assert r.status_code == 409 and r.json()["code"] == "E_OFFLINE" and r.json()["title"] == "Needs the internet. The PDB could not be reached."
