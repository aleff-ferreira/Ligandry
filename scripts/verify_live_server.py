#!/usr/bin/env python3
"""Live-server E2E verification harness (Milestone M6 / F16).

Starts a real Uvicorn/FastAPI instance via ``ligandry.cli serve --launcher`` against an
isolated temporary ``LIGANDRY_HOME`` and ``LIGANDRY_DATA`` (symlinking installed tools
from ``~/.ligandry/{components,envs,bin}``), verifies ``/api/health`` reports
``web == "built"``, exercises real HTTP endpoints, seeds one completed multi-engine
SQLite screen with a real GNINA pose SDF.GZ, and runs Playwright's ``real-temp`` project
(``apps/web/e2e/specs/real/live-server.spec.ts``).

Always shuts down the server via ``DELETE /api/session`` and removes the temporary
directory in a ``finally`` block. Never touches user ``~/.ligandry`` state.
"""

from __future__ import annotations

import argparse
import hashlib
import http.cookiejar
import json
import os
import secrets
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional, Tuple


ROOT = Path(__file__).resolve().parent.parent


def _http_client() -> urllib.request.OpenerDirector:
    jar = http.cookiejar.CookieJar()
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))


def _request_json(
    opener: urllib.request.OpenerDirector,
    method: str,
    url: str,
    *,
    payload: Optional[Dict[str, Any]] = None,
    headers: Optional[Dict[str, str]] = None,
    timeout: float = 30.0,
) -> Tuple[int, Dict[str, str], Any]:
    req_headers = dict(headers or {})
    data: Optional[bytes] = None
    if payload is not None:
        data = json.dumps(payload).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with opener.open(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            hdrs = {k.lower(): v for k, v in resp.headers.items()}
            try:
                body = json.loads(raw)
            except json.JSONDecodeError:
                body = raw
            return resp.status, hdrs, body
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        hdrs = {k.lower(): v for k, v in exc.headers.items()}
        try:
            body = json.loads(raw)
        except json.JSONDecodeError:
            body = raw
        return exc.code, hdrs, body


def _upload_multipart(
    opener: urllib.request.OpenerDirector,
    url: str,
    field: str,
    filename: str,
    content: bytes,
    content_type: str = "chemical/x-pdb",
    extra_headers: Optional[Dict[str, str]] = None,
) -> Tuple[int, Any]:
    boundary = f"----LigandryBoundary{secrets.token_hex(8)}"
    body = (
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="{field}"; filename="{filename}"\r\n'
        f"Content-Type: {content_type}\r\n\r\n"
    ).encode("utf-8") + content + f"\r\n--{boundary}--\r\n".encode("utf-8")
    headers = {
        "Content-Type": f"multipart/form-data; boundary={boundary}",
        **(extra_headers or {}),
    }
    req = urllib.request.Request(url, data=body, headers=headers, method="POST")
    try:
        with opener.open(req, timeout=30.0) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            return exc.code, json.loads(raw)
        except json.JSONDecodeError:
            return exc.code, raw


def _wait_health(opener: urllib.request.OpenerDirector, origin: str, timeout: float = 30.0) -> Dict[str, Any]:
    deadline = time.monotonic() + timeout
    last_err: Optional[Exception] = None
    while time.monotonic() < deadline:
        try:
            status, _, doc = _request_json(opener, "GET", f"{origin}/api/health", timeout=2.0)
            if status == 200 and isinstance(doc, dict) and doc.get("status") == "ok":
                return doc
        except Exception as exc:  # noqa: BLE001
            last_err = exc
        time.sleep(0.25)
    raise RuntimeError(f"Live server at {origin} failed to pass /api/health within {timeout}s (last={last_err})")


def _seed_completed_run(
    *,
    data_dir: Path,
    receptor_id: str,
    receptor_pdb: Path,
    library_id: str,
    library_sha256: str,
    pose_src: Path,
) -> str:
    """Seed one realistic completed multi-engine SQLite screen with a real GNINA pose."""
    os.environ["LIGANDRY_DATA"] = str(data_dir)
    sys.path.insert(0, str(ROOT))
    from ligandry import record as record_mod
    from ligandry.engines import Result
    from ligandry.runstore import RunStore

    st = RunStore(data_dir / "ligandry.db")
    quercetin_ligands = [
        {
            "name": "quercetin_neutral",
            "smiles": "O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12",
            "role": "candidate",
            "heavy_atoms": 22,
            "mw": 302.24,
            "logp": 1.99,
            "formal_charge": 0,
            "protonation": {
                "parent": "quercetin",
                "label": "neutral (pH 7.4)",
                "probability": 0.68,
                "ph": 7.4,
            },
        },
        {
            "name": "quercetin_4primeO",
            "smiles": "O=c1c(O)c(-c2ccc([O-])c(O)c2)oc2cc(O)cc(O)c12",
            "role": "candidate",
            "heavy_atoms": 22,
            "mw": 301.23,
            "logp": 1.99,
            "formal_charge": -1,
            "protonation": {
                "parent": "quercetin",
                "label": "4'-phenolate (-1)",
                "probability": 0.32,
                "ph": 7.4,
            },
        },
        {
            "name": "benznidazole",
            "smiles": "Cc1ncc([N+](=O)[O-])n1CC(=O)NCc1ccccc1",
            "role": "candidate",
            "heavy_atoms": 18,
            "mw": 260.25,
            "logp": 1.24,
            "formal_charge": 0,
        },
        {
            "name": "ctrl_pos",
            "smiles": "CCO",
            "role": "control_binder",
            "heavy_atoms": 3,
            "mw": 46.07,
            "logp": -0.03,
            "formal_charge": 0,
        },
        {
            "name": "ctrl_neg",
            "smiles": "CCN",
            "role": "control_nonbinder",
            "heavy_atoms": 3,
            "mw": 45.08,
            "logp": -0.13,
            "formal_charge": 0,
        },
    ]

    cfg = {
        "receptor_id": receptor_id,
        "receptor": str(receptor_pdb),
        "library_id": library_id,
        "ligands": quercetin_ligands,
        "controls": ["ctrl_pos", "ctrl_neg"],
        "control_roles": {"ctrl_pos": "control_binder", "ctrl_neg": "control_nonbinder"},
        "engines": [
            {"engine_id": "autodock-gpu", "params": {"effort": "standard", "nrun": 20}},
            {"engine_id": "gnina", "params": {"exhaustiveness": 8}},
            {"engine_id": "dynamicbind", "params": {}},
        ],
    }
    meta = {
        "versions": {
            "autodock-gpu": "1.6.0",
            "gnina": "v1.3.3",
            "dynamicbind": "1.0.0",
            "tools": {"meeko": "0.8.0", "rdkit": "2024.03.5"},
        },
        "engines": {
            "autodock-gpu": {
                "receptor_mode": "holo",
                "cofactors_excluded": False,
                "excluded_cofactors": [],
                "waters_excluded": False,
            },
            "gnina": {
                "receptor_mode": "holo",
                "cofactors_excluded": False,
                "excluded_cofactors": [],
                "waters_excluded": False,
            },
            "dynamicbind": {
                "receptor_mode": "protein_only",
                "cofactors_excluded": True,
                "excluded_cofactors": ["ZN"],
                "waters_excluded": True,
            },
        },
        "seeds": {
            "autodock-gpu": {"value": 42, "source": "run_config", "planned": [42]},
            "gnina": {"value": 42, "source": "run_config", "planned": [42]},
            "dynamicbind": {"value": 42, "source": "run_config", "planned": [42]},
        },
        "banner": {
            "protein": "Protein held rigid",
            "seed": "Seed 42",
            "stamp": "2026-11-26T21:00:00Z",
        },
        "funnel": {
            "input": 5,
            "prepared": 5,
            "prep_failed": 0,
            "docked": 5,
            "failed": 0,
            "skipped": 0,
            "not_attempted": 0,
        },
        "summary": "Finished: 5 of 5 molecules docked.",
    }
    run_id = st.create_run("Live E2E MMP1 Verification Screen", cfg, meta=meta)
    run_folder = data_dir / "runs" / run_id
    pose_dir = run_folder / "poses" / "gnina"
    pose_dir.mkdir(parents=True, exist_ok=True)
    benz_pose = pose_dir / "benznidazole.sdf.gz"
    shutil.copy2(pose_src, benz_pose)

    st.save_result(run_id, Result("ctrl_pos", "autodock-gpu", score=-4.0), flex={"valid": True})
    st.save_result(run_id, Result("ctrl_pos", "gnina", score=-4.1, extras={"cnn_score": 0.31}), flex={"valid": True})
    st.save_result(run_id, Result("ctrl_pos", "dynamicbind", score=3.1, score_direction="higher_better"), flex={"valid": True})
    st.save_result(run_id, Result("ctrl_neg", "autodock-gpu", score=-9.0), flex={"valid": True})
    st.save_result(run_id, Result("ctrl_neg", "gnina", score=-8.9, extras={"cnn_score": 0.72}), flex={"valid": True})
    st.save_result(run_id, Result("ctrl_neg", "dynamicbind", score=7.8, score_direction="higher_better"), flex={"valid": True})
    st.save_result(run_id, Result("quercetin_neutral", "autodock-gpu", score=-8.4), flex={"valid": True})
    st.save_result(
        run_id,
        Result(
            "quercetin_neutral",
            "gnina",
            score=-8.2,
            extras={"cnn_score": 0.79, "cnn_affinity": 6.05},
        ),
        flex={"valid": True},
    )
    st.save_result(run_id, Result("quercetin_neutral", "dynamicbind", score=6.9, score_direction="higher_better"), flex={"valid": True})
    st.save_result(run_id, Result("quercetin_4primeO", "autodock-gpu", score=-9.1), flex={"valid": True})
    st.save_result(
        run_id,
        Result(
            "quercetin_4primeO",
            "gnina",
            score=-8.7,
            extras={"cnn_score": 0.84, "cnn_affinity": 6.45},
        ),
        flex={"valid": True},
    )
    st.save_result(run_id, Result("quercetin_4primeO", "dynamicbind", score=7.2, score_direction="higher_better"), flex={"valid": True})
    st.save_result(run_id, Result("benznidazole", "autodock-gpu", score=-7.1), flex={"valid": True})
    st.save_result(run_id, Result("benznidazole", "dynamicbind", score=6.1, score_direction="higher_better"), flex={"valid": True})
    st.save_result(
        run_id,
        Result(
            "benznidazole",
            "gnina",
            score=-7.9,
            extras={
                "cnn_score": 0.81,
                "cnn_affinity": 6.21,
                "n_poses": 1,
                "_details": {"stop": {"reason": "evaluation_cap", "text": "Stopped at evaluation cap"}},
            },
            pose_path=benz_pose,
        ),
        flex={"valid": True},
    )
    st.set_stage(run_id, "finished")
    st.set_status(run_id, "done")
    plan_doc = {
        "engines": [
            {"id": "autodock-gpu"},
            {"id": "gnina", "version": "v1.3.3"},
            {"id": "dynamicbind"},
        ],
        "inputs": {
            "receptor": {"id": receptor_id, "name": "cofactor_fixture.pdb"},
            "molecules": {"id": library_id, "name": "live_set.smi", "sha256": library_sha256},
        },
        "molecules": {"total": 5, "selected": 5},
        "seeds": {"autodock-gpu": [42], "gnina": [42], "dynamicbind": [42]},
        "reproducibility": {"versions": {"engine:gnina": "v1.3.3", "meeko": "0.8.0", "rdkit": "2024.03.5"}},
        "methods": "Molecules were docked into cofactor_fixture.pdb using AutoDock-GPU, GNINA, and DynamicBind.",
    }
    sealed = record_mod.seal(plan_doc, run_id, cfg, run_folder=run_folder)
    st.set_record(run_id, sealed, plan_hash=sealed.get("plan_hash"))
    st.finalize_record(run_id, {"status": "done", "failures_total": 0, "versions": meta["versions"]}, status="done")
    return run_id


def _stop_active_runs(opener: urllib.request.OpenerDirector, origin: str) -> None:
    """Ask the live server to stop any active campaign/engine runs before shutting down."""
    try:
        st, _, doc = _request_json(opener, "GET", f"{origin}/api/runs", timeout=5.0)
    except Exception:  # noqa: BLE001
        return
    if st != 200:
        return
    rows = doc if isinstance(doc, list) else (doc.get("runs") if isinstance(doc, dict) else [])
    if not isinstance(rows, list):
        return
    active_ids = [
        r["id"]
        for r in rows
        if isinstance(r, dict)
        and isinstance(r.get("id"), str)
        and r.get("status") not in ("done", "failed", "stopped", "interrupted")
    ]
    for rid in active_ids:
        try:
            _request_json(
                opener,
                "POST",
                f"{origin}/api/runs/{rid}/stop",
                payload={"keep_partial": False},
                headers={"Origin": origin},
                timeout=5.0,
            )
        except Exception:  # noqa: BLE001
            pass


def _reap_tmp_root_processes(tmp_root: Path) -> None:
    """Terminate/kill any detached-session engine subprocesses still referencing tmp_root."""
    proc_fs = Path("/proc")
    if not proc_fs.is_dir():
        return
    marker = str(tmp_root).encode("utf-8")
    my_uid = os.getuid() if hasattr(os, "getuid") else None

    def _find_pids() -> list[int]:
        pids: list[int] = []
        for entry in proc_fs.iterdir():
            if not entry.name.isdigit():
                continue
            pid = int(entry.name)
            if pid == os.getpid():
                continue
            try:
                if my_uid is not None and entry.stat().st_uid != my_uid:
                    continue
                cmdline = (entry / "cmdline").read_bytes()
                if marker in cmdline:
                    pids.append(pid)
                    continue
                environ = (entry / "environ").read_bytes()
                if marker in environ:
                    pids.append(pid)
            except OSError:
                continue
        return pids

    pids = _find_pids()
    if not pids:
        return
    for pid in pids:
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass
    deadline = time.monotonic() + 3.0
    while time.monotonic() < deadline:
        if not _find_pids():
            return
        time.sleep(0.1)
    for pid in _find_pids():
        try:
            os.kill(pid, signal.SIGKILL)
        except OSError:
            pass
    kill_deadline = time.monotonic() + 3.0
    while time.monotonic() < kill_deadline:
        if not _find_pids():
            return
        time.sleep(0.05)


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify built SPA + live FastAPI server E2E.")
    parser.add_argument("--port", type=int, default=18000, help="Loopback port for the live server (default: 18000)")
    parser.add_argument("--skip-playwright", action="store_true", help="Run HTTP/API verification only without Playwright")
    args = parser.parse_args()

    built_index = ROOT / "ligandry" / "web" / "index.html"
    if not built_index.is_file():
        print(f"ERROR: Missing {built_index}. Run `npm run build` in apps/web first.", file=sys.stderr)
        return 2
    if 'name="ligandry-placeholder"' in built_index.read_text(encoding="utf-8"):
        print(
            "ERROR: ligandry/web/index.html is the CI placeholder, not the built bundle. "
            "Run `npm run build` in apps/web before verify_live_server.py.",
            file=sys.stderr,
        )
        return 2

    tmp_root = Path(tempfile.mkdtemp(prefix="ligandry_live_e2e_"))
    tmp_home = tmp_root / "prefix"
    tmp_data = tmp_root / "data"
    tmp_home.mkdir(parents=True, exist_ok=True)
    tmp_data.mkdir(parents=True, exist_ok=True)

    user_ligandry = Path.home() / ".ligandry"
    for sub in ("components", "envs", "bin"):
        src = user_ligandry / sub
        if src.exists():
            os.symlink(src, tmp_home / sub)

    token = secrets.token_hex(16)
    control = secrets.token_hex(16)
    origin = f"http://127.0.0.1:{args.port}"

    env = os.environ.copy()
    env["LIGANDRY_HOME"] = str(tmp_home)
    env["LIGANDRY_DATA"] = str(tmp_data)
    node_bin = Path("/home/aleff/.nvm/versions/node/v22.23.2/bin")
    if node_bin.is_dir():
        env["PATH"] = f"{node_bin}{os.pathsep}{env.get('PATH', '')}"

    proc = subprocess.Popen(
        [sys.executable, "-m", "ligandry.cli", "serve", "--host", "127.0.0.1", "--port", str(args.port), "--launcher"],
        cwd=str(ROOT),
        env=env,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        start_new_session=True,
    )
    opener = _http_client()
    try:
        assert proc.stdin is not None
        proc.stdin.write(json.dumps({"token": token, "control": control}) + "\n")
        proc.stdin.flush()
        proc.stdin.close()

        health = _wait_health(opener, origin, timeout=30.0)
        print(f"[live-server] /api/health -> {json.dumps(health)}")
        if health.get("web") != "built":
            raise RuntimeError(f"Expected health.web == 'built', got {health.get('web')!r}")

        status, _, _ = _request_json(
            opener,
            "POST",
            f"{origin}/api/session",
            payload={"token": token},
            headers={"Origin": origin},
        )
        if status != 201:
            raise RuntimeError(f"POST /api/session expected 201, got {status}")

        status, root_hdrs, root_html = _request_json(opener, "GET", f"{origin}/")
        if status != 200 or 'name="ligandry-placeholder"' in str(root_html):
            raise RuntimeError(f"GET / failed or served placeholder (status={status})")
        cache_ctl = root_hdrs.get("cache-control", "")
        if "no-cache" not in cache_ctl and "no-store" not in cache_ctl:
            raise RuntimeError(f"GET / expected Cache-Control no-cache/no-store, got {cache_ctl!r}")
        print(f"[live-server] GET / -> 200 (Cache-Control: {cache_ctl})")

        # Upload cofactor fixture receptor (has ZN on Chain A + HOH waters)
        cof_bytes = (ROOT / "ligandry" / "samples" / "cofactor_fixture.pdb").read_bytes()
        st_rec, rec_doc = _upload_multipart(
            opener,
            f"{origin}/api/receptors",
            "file",
            "cofactor_fixture.pdb",
            cof_bytes,
            extra_headers={"Origin": origin, "X-Ligandry-Upload": "1"},
        )
        if st_rec not in (200, 201):
            raise RuntimeError(f"Upload cofactor_fixture.pdb failed: {st_rec} {rec_doc}")
        rec_id = rec_doc["id"]
        print(f"[live-server] Uploaded cofactor_fixture.pdb -> {rec_id} (chains={rec_doc.get('chains')})")

        # Also check receptor_fragment.pdb upload & prepare if rdkit-meeko/openbabel exist
        frag_bytes = (ROOT / "tests" / "data" / "receptor_fragment.pdb").read_bytes()
        st_frag, frag_doc = _upload_multipart(
            opener,
            f"{origin}/api/receptors",
            "file",
            "receptor_fragment.pdb",
            frag_bytes,
            extra_headers={"Origin": origin, "X-Ligandry-Upload": "1"},
        )
        if st_frag not in (200, 201):
            raise RuntimeError(f"Upload receptor_fragment.pdb failed: {st_frag} {frag_doc}")

        # Upload library for campaign & seeded run
        smi_bytes = (
            b"O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12 quercetin_neutral\n"
            b"O=c1c(O)c(-c2ccc([O-])c(O)c2)oc2cc(O)cc(O)c12 quercetin_4primeO\n"
            b"Cc1ncc([N+](=O)[O-])n1CC(=O)NCc1ccccc1 benznidazole\n"
            b"CCO ctrl_pos\n"
            b"CCN ctrl_neg\n"
        )
        st_lib, lib_doc = _upload_multipart(
            opener,
            f"{origin}/api/libraries",
            "files",
            "live_set.smi",
            smi_bytes,
            content_type="text/plain",
            extra_headers={"Origin": origin, "X-Ligandry-Upload": "1"},
        )
        if st_lib not in (200, 201):
            raise RuntimeError(f"Upload live_set.smi failed: {st_lib} {lib_doc}")
        lib_id = lib_doc["id"]

        for cname, crole in (("ctrl_pos", "control_binder"), ("ctrl_neg", "control_nonbinder")):
            st_p, _, p_doc = _request_json(
                opener,
                "PATCH",
                f"{origin}/api/libraries/{lib_id}/ligands/{cname}",
                payload={"role": crole},
                headers={"Origin": origin},
            )
            if st_p != 200:
                raise RuntimeError(f"PATCH control role {cname} failed: {st_p} {p_doc}")

        # Materialize cleaned receptor PDB path via target waters/keep + hetero ZN/keep PATCH
        st_patch, _, rec_patched = _request_json(
            opener,
            "PATCH",
            f"{origin}/api/receptors/{rec_id}",
            payload={"waters": "keep", "hetero": {"ZN": "keep"}},
            headers={"Origin": origin},
        )
        if st_patch != 200:
            raise RuntimeError(f"PATCH receptor {rec_id} failed: {st_patch} {rec_patched}")

        cof_pdb_path = tmp_data / "targets" / rec_id / "cleaned.pdb"
        if not cof_pdb_path.is_file():
            cof_pdb_path = tmp_data / "targets" / rec_id / "original.pdb"

        # Run real AutoDock-GPU self-test so EngineCard marks it Ready and surfaces Custom effort controls
        st_self, _, self_job = _request_json(
            opener,
            "POST",
            f"{origin}/api/engines/autodock-gpu/selftest",
            payload={"probe_limits": False},
            headers={"Origin": origin},
        )
        if st_self in (200, 202):
            deadline = time.monotonic() + 30.0
            while time.monotonic() < deadline:
                st_eng, _, eng_doc = _request_json(opener, "GET", f"{origin}/api/engines/autodock-gpu")
                smoke = (eng_doc or {}).get("selftest") or {}
                if st_eng == 200 and smoke.get("status") in ("ok", "failed"):
                    print(f"[live-server] AutoDock-GPU selftest -> {smoke.get('status')} ({smoke.get('seconds')}s)")
                    break
                time.sleep(0.5)

        run_id = _seed_completed_run(
            data_dir=tmp_data,
            receptor_id=rec_id,
            receptor_pdb=cof_pdb_path,
            library_id=lib_id,
            library_sha256=hashlib.sha256(smi_bytes).hexdigest(),
            pose_src=ROOT / "tests" / "data" / "gnina_benznidazole_out.sdf.gz",
        )
        print(f"[live-server] Seeded completed SQLite run -> {run_id}")

        # Verify HTTP exports + report + record before browser pass
        st_rec_get, _, rec_get_doc = _request_json(opener, "GET", f"{origin}/api/runs/{run_id}/record")
        if st_rec_get != 200:
            raise RuntimeError(f"GET /api/runs/{run_id}/record failed: {st_rec_get} {rec_get_doc}")
        with opener.open(f"{origin}/api/runs/{run_id}/results.xlsx", timeout=30.0) as rx:
            xlsx_bytes = rx.read()
            if not xlsx_bytes.startswith(b"PK"):
                raise RuntimeError("GET results.xlsx did not return a valid ZIP/XLSX payload")
        with opener.open(f"{origin}/api/runs/{run_id}/results.csv?bom=1", timeout=30.0) as rc:
            csv_bytes = rc.read()
            if not csv_bytes.startswith(b"\xef\xbb\xbf"):
                raise RuntimeError("GET results.csv?bom=1 missing UTF-8 BOM")
        with opener.open(f"{origin}/api/runs/{run_id}/report", timeout=30.0) as rr:
            rep_html = rr.read().decode("utf-8", errors="replace")
            if 'data-hit-gated="true"' not in rep_html or "Hit calls withheld" not in rep_html:
                raise RuntimeError("GET /report missing hit-gated honesty banner")
        print("[live-server] HTTP checks passed (XLSX, BOM-CSV, /report honesty)")

        if not args.skip_playwright:
            pw_env = env.copy()
            pw_env["LIGANDRY_NO_WEBSERVER"] = "1"
            pw_env["LIGANDRY_REAL_ORIGIN"] = origin
            pw_env["LIGANDRY_REAL_CONTROL"] = control
            pw_env["LIGANDRY_REAL_RUN_ID"] = run_id
            pw_env["LIGANDRY_REAL_TARGET_ID"] = rec_id
            pw_env["LIGANDRY_REAL_FRAG_ID"] = frag_doc["id"]
            pw_env["LIGANDRY_REAL_LIB_ID"] = lib_id
            pw_res = subprocess.run(
                ["npx", "playwright", "test", "--project=real-temp", "e2e/specs/real/live-server.spec.ts"],
                cwd=str(ROOT / "apps" / "web"),
                env=pw_env,
            )
            if pw_res.returncode != 0:
                raise RuntimeError(f"Playwright real-temp spec failed with exit code {pw_res.returncode}")

        # Stop any background campaign runs (e.g. boltz2 launched by /campaigns/new) before session shutdown
        _stop_active_runs(opener, origin)

        # Clean shutdown via DELETE /api/session
        st_del, _, del_doc = _request_json(
            opener,
            "DELETE",
            f"{origin}/api/session",
            headers={"Origin": origin},
        )
        print(f"[live-server] DELETE /api/session -> {st_del} {del_doc}")
        proc.wait(timeout=15.0)
        return 0
    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5.0)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5.0)
        if hasattr(os, "killpg"):
            try:
                os.killpg(proc.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            else:
                deadline = time.monotonic() + 5.0
                while time.monotonic() < deadline:
                    try:
                        os.killpg(proc.pid, 0)
                    except ProcessLookupError:
                        break
                    time.sleep(0.1)
                else:
                    try:
                        os.killpg(proc.pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                    kill_deadline = time.monotonic() + 2.0
                    while time.monotonic() < kill_deadline:
                        try:
                            os.killpg(proc.pid, 0)
                        except ProcessLookupError:
                            break
                        time.sleep(0.05)
        _reap_tmp_root_processes(tmp_root)
        if proc.stdout is not None:
            out = proc.stdout.read()
            if out and ("Traceback" in out):
                print("[live-server] Server stderr/stdout excerpt:\n" + out[-2000:], file=sys.stderr)
        shutil.rmtree(tmp_root)


if __name__ == "__main__":
    raise SystemExit(main())
