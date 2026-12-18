"""The operator approves what the testers ask the workstation to do.

A tester's request to start a screen or a CABS-flex study is not sent to their process. The gateway asks that process what the job would take
(`POST /api/runs/estimate`, `POST /api/cabs/estimate`: the same checks as the start, so a plan that is stale or a field that is wrong is refused
at once), stores the request with that estimate as a `Submission`, and answers 202 `AWAITING_APPROVAL`. The operator (a staff account) sees the
queue with what each job would occupy and for how long, and approves or rejects it. Approving replays the stored request into the owner's
process exactly as it was sent; if the operator set a time limit, the gateway stops the job when it is reached. A staff account is never held.

This is the control that replaces the fixed limits on molecules, parameters and time: nothing runs that a person did not look at with its cost
beside it. `LIGANDRY_PILOT_APPROVAL=0` turns it off (every job then starts at once).
"""

import asyncio
import hashlib
import json
import os
import re
import shutil
import subprocess
from datetime import timedelta

import httpx
from asgiref.sync import sync_to_async
from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import close_old_connections
from django.db.models import Q
from django.utils import timezone
from starlette.responses import JSONResponse

from ligandry import estimate as costs

from . import workspaces
from .models import Screen, Submission

ENABLED = os.environ.get("LIGANDRY_PILOT_APPROVAL", "1") != "0"
GATES = (                                                    # (method, path, kind, the estimate route of the owner's own process)
    ("POST", re.compile(r"/api/runs"), "screen", "/api/runs/estimate"),
    ("POST", re.compile(r"/api/cabs/studies"), "cabs", "/api/cabs/estimate"),
)
OPEN = ("pending", "approved", "starting")
STATES = tuple(s.value for s in Submission.State)
MAX_ATTEMPTS = 120                                           # about ten minutes of waiting for a free process slot after an approval
BODY_LIMIT = 16 * 1024


def db(fn):
    """A function that uses the database, run off the event loop with the connection housekeeping the gateway does for a session."""
    def wrapped(*args, **kwargs):
        close_old_connections()
        try:
            return fn(*args, **kwargs)
        finally:
            close_old_connections()
    return sync_to_async(wrapped, thread_sensitive=False)


def iso(value):
    return timezone.localtime(value).isoformat(timespec="seconds") if value else None


def document(sub, queue=None, priced=False):
    """A submission as the API shows it. The operator's view prices the estimate at the rates in force now (`LIGANDRY_COST_*` of the gateway's
    environment); the owner sees hours and energy, not what the operator pays."""
    estimate = sub.estimate or None
    if estimate and priced:
        estimate = costs.priced(estimate)
    return {"id": str(sub.id), "kind": sub.kind, "title": sub.title, "summary": sub.summary, "state": sub.state, "created_at": iso(sub.created),
            "decided_at": iso(sub.decided), "decided_by": sub.decided_by.get_username() if sub.decided_by_id else None, "note": sub.note or None,
            "started_at": iso(sub.started), "owner": {"id": sub.owner_id, "username": sub.owner.get_username()}, "estimate": estimate,
            "result": sub.result or None, "error": sub.error or None, "limits": sub.limits or None, "stopped": bool(sub.stopped), "queue": queue}


def typical(sub):
    return float(((sub.estimate or {}).get("seconds") or {}).get("typical") or 0)


# ---- who is the operator ----------------------------------------------------------------------------------------------------------------
@db
def user_card(account):
    user = get_user_model().objects.filter(pk=account, is_active=True).first()
    return {"account": account, "username": user.get_username() if user else "", "operator": bool(user and user.is_staff)}


# ---- holding a request --------------------------------------------------------------------------------------------------------------------
@db
def store(owner, kind, title, summary, method, path, content_type, body, sha, estimate):
    existing = Submission.objects.filter(owner_id=owner, body_sha=sha, path=path, state__in=OPEN).select_related("owner", "decided_by").first()
    if existing:
        return existing
    made = Submission.objects.create(owner_id=owner, kind=kind, title=title[:200], summary=summary[:400], method=method, path=path, content_type=content_type,
                                     body=body, body_sha=sha, estimate=estimate)
    return Submission.objects.select_related("owner", "decided_by").get(pk=made.pk)          # with its owner loaded: the caller is not allowed to query


@db
def reload(sub_id):
    return Submission.objects.select_related("owner", "decided_by").get(pk=sub_id)


async def hold(station, account, operator, method, path, content_type, body, private):
    """None when the request is not held (not a job, a staff account, or approval is off); otherwise the 202 that says it waits, or the refusal the
    owner's own process gave to the estimate (the person fixes it as they would have fixed a refused start)."""
    if not ENABLED or operator:
        return None
    gate = next((g for g in GATES if g[0] == method and g[1].fullmatch(path)), None)
    if gate is None:
        return None
    try:
        payload = json.loads(body or b"{}")
    except (ValueError, RecursionError):
        return None                                           # the owner's process refuses a body that is not JSON, in its own words
    answer = await station.client.post(gate[3], content=body, headers={"content-type": "application/json", "accept": "application/json"})
    if answer.status_code >= 300:
        try:
            return JSONResponse(answer.json(), status_code=answer.status_code, headers=private)
        except ValueError:
            return JSONResponse({"code": "STATION_502", "title": "The workstation could not estimate this job.", "severity": "failure", "fixes": []},
                                status_code=502, headers=private)
    estimate = answer.json()
    kind = gate[2] if gate[2] != "cabs" else f"cabs.{payload.get('kind', 'flex')}"
    title = str(payload.get("name") or estimate.get("title") or kind)
    sha = hashlib.sha256(path.encode() + b"\0" + body).hexdigest()
    sub = await store(account, kind, title, estimate.get("summary") or "", method, path, content_type or "application/json", body.decode("utf-8", "replace"), sha, estimate)
    queue = await queue_of(sub)
    return JSONResponse({"code": "AWAITING_APPROVAL", "submission": document(sub, queue)}, status_code=202, headers=private)


# ---- the queue ----------------------------------------------------------------------------------------------------------------------------
@db
def queue_of(sub):
    """Where a waiting submission stands: how many are before it, and how long what is before it should take."""
    if sub.state != "pending":
        return None
    ahead = Submission.objects.filter(state__in=OPEN).filter(Q(created__lt=sub.created) | Q(state__in=("approved", "starting"))).exclude(pk=sub.pk)
    items = list(ahead)
    return {"position": len(items) + 1, "ahead_seconds": round(sum(typical(s) for s in items), 1)}


@db
def listing(owner=None, state=None, limit=100, priced=False):
    rows = Submission.objects.select_related("owner", "decided_by")
    if owner is not None:
        rows = rows.filter(owner_id=owner)
    counts = {s: 0 for s in STATES}
    for row in rows.values("state").order_by():
        counts[row["state"]] += 1
    if state == "open":
        rows = rows.filter(state__in=OPEN)
    elif state in STATES:
        rows = rows.filter(state=state)
    rows = list(rows.order_by("-created")[:limit])
    waiting = sorted((s for s in Submission.objects.filter(state__in=OPEN)), key=lambda s: s.created)
    cumulative, ahead = 0.0, {}
    for item in waiting:
        ahead[item.pk] = (len([w for w in waiting if w.created < item.created]) + 1, round(cumulative, 1))
        cumulative += typical(item)
    return [document(r, {"position": ahead[r.pk][0], "ahead_seconds": ahead[r.pk][1]} if r.state == "pending" and r.pk in ahead else None, priced) for r in rows], counts


# ---- decisions ----------------------------------------------------------------------------------------------------------------------------
@db
def decide(sub_id, operator_id, approve, note, deadline):
    """pending -> approved or rejected, once. None when it is no longer pending."""
    changed = Submission.objects.filter(pk=sub_id, state="pending").update(
        state="approved" if approve else "rejected", decided=timezone.now(), decided_by_id=operator_id, note=(note or "")[:1000],
        limits={"deadline_seconds": int(deadline)} if approve and deadline else {})
    if not changed:
        return None
    sub = Submission.objects.select_related("owner", "decided_by").get(pk=sub_id)
    if sub.kind == "example" and sub.reference:                       # the short example is run by the single GPU worker once its screen is queued
        if approve:
            Screen.objects.filter(pk=sub.reference, status=Screen.Status.AWAITING).update(status=Screen.Status.QUEUED)
            Submission.objects.filter(pk=sub_id).update(state="started", started=timezone.now(), result={"screen_id": str(sub.reference)})
        else:
            Screen.objects.filter(pk=sub.reference, status=Screen.Status.AWAITING).update(
                status=Screen.Status.FAILED, error="Rejected by the operator." + (f" {note}" if note else ""))
        sub = Submission.objects.select_related("owner", "decided_by").get(pk=sub_id)
    return sub


@db
def cancel(sub_id, owner):
    changed = Submission.objects.filter(pk=sub_id, owner_id=owner, state="pending").update(state="cancelled", decided=timezone.now(), note="Cancelled by the owner.")
    if not changed:
        return None
    sub = Submission.objects.select_related("owner", "decided_by").get(pk=sub_id)
    if sub.kind == "example" and sub.reference:
        Screen.objects.filter(pk=sub.reference, status=Screen.Status.AWAITING).delete()
    return sub


@db
def claim(sub_id):
    return Submission.objects.filter(pk=sub_id, state="approved").update(state="starting") == 1


@db
def finish(sub_id, **fields):
    Submission.objects.filter(pk=sub_id).update(**fields)


@db
def due():
    approved = [s.pk for s in Submission.objects.filter(state="approved").order_by("decided")]
    now = timezone.now()
    overdue = [s for s in Submission.objects.filter(state="started", stopped=False).select_related("owner")
               if (s.limits or {}).get("deadline_seconds") and s.started and now - s.started > timedelta(seconds=int(s.limits["deadline_seconds"]))]
    return approved, overdue


# ---- running an approved job -------------------------------------------------------------------------------------------------------------
def failure(response):
    try:
        body = response.json()
        error = body.get("error") or body
        return {"code": error.get("code") or f"HTTP_{response.status_code}", "title": error.get("title") or error.get("detail") or "The job could not start.",
                "cause": error.get("cause")}
    except ValueError:
        return {"code": f"HTTP_{response.status_code}", "title": "The job could not start.", "cause": None}


async def execute(sub_id):
    """Replay an approved request into its owner's process. A busy pool or a process that is not up yet leaves it approved to be tried again."""
    if not await claim(sub_id):
        return
    sub = await reload(sub_id)
    try:
        async with workspaces.acquire(sub.owner_id) as station:
            response = await station.client.request(sub.method, sub.path, content=sub.body.encode(),
                                                    headers={"content-type": sub.content_type, "accept": "application/json"})
    except (workspaces.Unavailable, httpx.HTTPError, TimeoutError, OSError):
        if sub.attempts + 1 >= MAX_ATTEMPTS:
            await finish(sub_id, state="failed", error={"code": "STATION_503", "title": "The workstation had no room to start this job.", "cause": "It was approved but could not be started."})
        else:
            await finish(sub_id, state="approved", attempts=sub.attempts + 1)
        return
    if 200 <= response.status_code < 300:
        try:
            body = response.json()
        except ValueError:
            body = {}
        result = {"study_id": body.get("study_id")} if sub.kind.startswith("cabs") else {"run_id": body.get("id")}
        await finish(sub_id, state="started", started=timezone.now(), result={k: v for k, v in result.items() if v})
    else:
        await finish(sub_id, state="failed", error=failure(response))


_running = set()                                             # a task nobody refers to can be collected before it finishes


def schedule(sub_id):
    """Start an approved job without making the operator's click wait for it. (The worker below also picks up anything left approved.)"""
    task = asyncio.create_task(execute(sub_id))
    _running.add(task)
    task.add_done_callback(_running.discard)
    return task


async def stop(sub):
    """Stop a started job through its owner's process, whatever it is doing."""
    result = sub.result or {}
    if result.get("run_id"):
        path = f"/api/runs/{result['run_id']}/stop"
    elif result.get("study_id"):
        path = f"/api/cabs/studies/{result['study_id']}/cancel"
    else:
        return False
    try:
        async with workspaces.acquire(sub.owner_id) as station:
            await station.client.post(path, content=b"{}", headers={"content-type": "application/json"})
    except (workspaces.Unavailable, httpx.HTTPError, TimeoutError, OSError):
        return False
    await finish(sub.pk, stopped=True)
    return True


async def worker():
    """In the gateway for as long as it runs: start what was approved, and stop what has run past the limit its approver set."""
    while True:
        try:
            approved, overdue = await due()
            for sub_id in approved:
                await execute(sub_id)
            for sub in overdue:
                await stop(sub)
        except Exception:                                    # noqa: BLE001  one bad row must not end the loop that serves every account
            pass
        await asyncio.sleep(3)


# ---- what the operator sees of the machine ----------------------------------------------------------------------------------------------
def hardware():
    gpu = None
    try:
        out = subprocess.run(["nvidia-smi", "-i", "0", "--query-gpu=name,memory.total,memory.used,utilization.gpu", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=4, stdin=subprocess.DEVNULL, env={"PATH": "/usr/bin:/bin", "LANG": "C"})
        if out.returncode == 0 and out.stdout.strip():
            name, total, used, util = [part.strip() for part in out.stdout.strip().splitlines()[0].split(",")]
            gpu = {"name": name, "memory_total_mib": int(total), "memory_used_mib": int(used), "utilization_percent": int(util)}
    except (OSError, subprocess.SubprocessError, ValueError):
        gpu = None
    threads = len(os.sched_getaffinity(0))
    load = os.getloadavg()[0]
    memory = {}
    try:
        for line in open("/proc/meminfo"):
            key, _, rest = line.partition(":")
            if key in ("MemTotal", "MemAvailable"):
                memory[key] = int(rest.split()[0]) // 1024
    except OSError:
        pass
    return {"gpu": gpu, "cpu": {"threads": threads, "load_1m": round(load, 2), "load_percent": round(100.0 * load / max(1, threads), 1)},
            "memory": {"total_mib": memory.get("MemTotal", 0), "available_mib": memory.get("MemAvailable", 0)},
            "disk": {"free_gib": round(shutil.disk_usage(settings.STATE).free / 2 ** 30, 1)}}


@db
def counts():
    rows = Submission.objects
    pending = list(rows.filter(state="pending"))
    return {"pending": len(pending), "approved": rows.filter(state__in=("approved", "starting")).count(), "started": rows.filter(state="started").count(),
            "pending_seconds": round(sum(typical(s) for s in pending), 1)}


# ---- the routes the gateway serves itself -----------------------------------------------------------------------------------------------
SESSION = re.compile(r"/api/hosted/session")
OWN_LIST = re.compile(r"/api/submissions")
OWN_ONE = re.compile(r"/api/submissions/([0-9a-f-]{36})(?:/(cancel))?")
OVERVIEW = re.compile(r"/api/operator/overview")
OPERATOR_LIST = re.compile(r"/api/operator/submissions")
OPERATOR_ONE = re.compile(r"/api/operator/submissions/([0-9a-f-]{36})/(approve|reject|stop)")


def served(path):
    return bool(SESSION.fullmatch(path) or OWN_LIST.fullmatch(path) or OWN_ONE.fullmatch(path) or OVERVIEW.fullmatch(path)
                or OPERATOR_LIST.fullmatch(path) or OPERATOR_ONE.fullmatch(path))


def refuse(status, title, private):
    return JSONResponse({"code": f"STATION_{status}", "title": title, "detail": title, "severity": "blocker", "fixes": []}, status_code=status, headers=private)


async def serve(request, path, account, private):
    """Answer a route of the approval system. The gateway has already checked the session and, for a write, the origin."""
    card = await user_card(account)
    method = request.method
    query = request.query_params
    if SESSION.fullmatch(path) and method in ("GET", "HEAD"):
        return JSONResponse({**card, "approval": ENABLED}, headers=private)
    if OWN_LIST.fullmatch(path) and method in ("GET", "HEAD"):
        rows, counts_ = await listing(owner=account, state=query.get("state"), limit=min(200, int(query.get("limit", 100) or 100)))
        return JSONResponse({"submissions": rows, "counts": counts_}, headers=private)
    found = OWN_ONE.fullmatch(path)
    if found:
        sub_id, action = found.groups()
        try:
            sub = await reload(sub_id)
        except Submission.DoesNotExist:
            return refuse(404, "There is no such submission.", private)
        if sub.owner_id != account and not card["operator"]:
            return refuse(404, "There is no such submission.", private)
        if action == "cancel" and method == "POST":
            cancelled = await cancel(sub_id, account)
            if cancelled is None:
                return refuse(409, "Only a submission that is still waiting can be cancelled.", private)
            return JSONResponse(document(cancelled, priced=card["operator"]), headers=private)
        if not action and method in ("GET", "HEAD"):
            return JSONResponse(document(sub, await queue_of(sub), priced=card["operator"]), headers=private)
        return refuse(405, "This operation is unavailable on the shared workstation.", private)
    if not (OVERVIEW.fullmatch(path) or OPERATOR_LIST.fullmatch(path) or OPERATOR_ONE.fullmatch(path)):
        return refuse(404, "There is no such page.", private)
    if not card["operator"]:
        return refuse(403, "Only the operator can do this.", private)
    if OVERVIEW.fullmatch(path) and method in ("GET", "HEAD"):
        return JSONResponse({"hardware": await asyncio.to_thread(hardware), "queue": await counts(),
                             "accounts": {"active": len(workspaces.pool), "limit": workspaces.MAX_STATIONS}}, headers=private)
    if OPERATOR_LIST.fullmatch(path) and method in ("GET", "HEAD"):
        rows, counts_ = await listing(owner=None, state=query.get("state"), limit=min(500, int(query.get("limit", 100) or 100)), priced=True)
        return JSONResponse({"submissions": rows, "counts": counts_}, headers=private)
    found = OPERATOR_ONE.fullmatch(path)
    if found and method == "POST":
        sub_id, action = found.groups()
        try:
            doc = json.loads((await request.body())[:BODY_LIMIT] or b"{}")
            if not isinstance(doc, dict):
                raise ValueError
        except (ValueError, RecursionError):
            return refuse(400, "Expected a JSON object.", private)
        if action == "stop":
            try:
                sub = await reload(sub_id)
            except Submission.DoesNotExist:
                return refuse(404, "There is no such submission.", private)
            if sub.state != "started" or not await stop(sub):
                return refuse(409, "Only a job that has started can be stopped.", private)
            return JSONResponse(document(await reload(sub_id), priced=True), headers=private)
        deadline = doc.get("deadline_seconds")
        if deadline is not None and (not isinstance(deadline, int) or isinstance(deadline, bool) or deadline < 60):
            return refuse(422, "A time limit is a whole number of seconds, at least 60.", private)
        sub = await decide(sub_id, account, action == "approve", str(doc.get("note") or ""), deadline)
        if sub is None:
            return refuse(409, "That submission is not waiting for a decision any more.", private)
        if action == "approve" and sub.kind != "example":
            schedule(sub.pk)
        return JSONResponse(document(await reload(sub_id), priced=True), headers=private)
    return refuse(405, "This operation is unavailable on the shared workstation.", private)
