"""The operator approves what the testers ask the workstation to do (pilot.approvals), through the gateway as a browser reaches it."""

import tempfile
import uuid
from io import StringIO
from pathlib import Path
from contextlib import asynccontextmanager
from datetime import timedelta
from unittest.mock import patch

import httpx
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.management import call_command
from django.core.management.base import CommandError
from django.test import TransactionTestCase
from django.utils import timezone

from . import approvals
from .gateway import application
from .models import Screen, Submission

ORIGIN = "https://" + settings.BENCH_HOST
ESTIMATE = {"kind": "screen", "title": "Screen: caffeine", "summary": "1 molecule, AutoDock-GPU", "seconds": {"low": 20, "typical": 30, "high": 60},
            "evidence": "measured", "stages": [], "hardware": {"gpu": {"needed": True, "vram_mib": 512}}, "cost": {"gpu_hours": 0.008}}


class Client:
    """The owner's own process: answers the estimate, records what it is asked to start."""

    def __init__(self, estimate_status=200):
        self.estimate_status, self.calls = estimate_status, []

    async def post(self, path, content=b"", headers=None, **_):
        self.calls.append(("POST", path))
        if path.endswith("/estimate"):
            return httpx.Response(self.estimate_status, json=ESTIMATE if self.estimate_status == 200 else
                                  {"code": "PLAN_STALE", "title": "The plan changed.", "error": {"code": "PLAN_STALE", "title": "The plan changed."}})
        return httpx.Response(200, json={"ok": True})

    async def request(self, method, path, content=b"", headers=None, **_):
        self.calls.append((method, path))
        return httpx.Response(201, json={"id": "run123", "study_id": "study456"})


class Station:
    def __init__(self, estimate_status=200):
        self.client = Client(estimate_status)
        self.leases = 0
        self.uploads = 0
        self.home = Path(tempfile.mkdtemp(prefix="pilot-home-"))


def acquiring(station):
    @asynccontextmanager
    async def acquire(account):
        yield station
    return acquire


class ApprovalTests(TransactionTestCase):
    def setUp(self):
        User = get_user_model()
        self.tester = User.objects.create_user("tester")
        self.other = User.objects.create_user("other")
        self.operator = User.objects.create_user("operator", is_staff=True)
        self.station = Station()
        self.addCleanup(lambda: __import__("shutil").rmtree(self.station.home, ignore_errors=True))
        # Gateway and approvals import the same module. Patch the shared
        # attribute once so a nested patch cannot outlive its test.
        self.enterContext(patch("pilot.workspaces.acquire", acquiring(self.station)))

    def as_user(self, user):
        return patch("pilot.gateway.identity", return_value=user.pk)

    async def call(self, user, method, path, **kwargs):
        headers = {"origin": ORIGIN, **kwargs.pop("headers", {})}
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=application), base_url=ORIGIN) as client:
            with self.as_user(user):
                return await client.request(method, path, headers=headers, **kwargs)

    async def submit(self, user=None, body=None, path="/api/runs"):
        return await self.call(user or self.tester, "POST", path, json=body or {"plan_id": "p1", "name": "caffeine"})

    async def test_a_tester_job_is_held_with_its_estimate_and_never_reaches_the_process(self):
        answer = await self.submit()
        self.assertEqual(answer.status_code, 202)
        body = answer.json()
        self.assertEqual(body["code"], "AWAITING_APPROVAL")
        held = body["submission"]
        self.assertEqual((held["state"], held["kind"], held["title"]), ("pending", "screen", "caffeine"))
        self.assertEqual(held["estimate"]["seconds"]["typical"], 30)
        self.assertEqual(held["queue"]["position"], 1)
        self.assertEqual(self.station.client.calls, [("POST", "/api/runs/estimate")])          # asked what it would take; nothing was started

    async def test_a_refusal_of_the_estimate_reaches_the_tester_and_nothing_is_stored(self):
        self.station.client.estimate_status = 409
        answer = await self.submit()
        self.assertEqual((answer.status_code, answer.json()["code"]), (409, "PLAN_STALE"))
        self.assertFalse(await Submission.objects.aexists())

    async def test_the_same_request_twice_is_one_submission(self):
        first, second = (await self.submit()).json(), (await self.submit()).json()
        self.assertEqual(first["submission"]["id"], second["submission"]["id"])
        self.assertEqual(await Submission.objects.acount(), 1)

    async def test_a_cabs_study_is_held_the_same_way(self):
        answer = await self.submit(body={"kind": "flex", "target_id": "t1", "name": "Ubiquitin motion"}, path="/api/cabs/studies")
        self.assertEqual((answer.status_code, answer.json()["submission"]["kind"]), (202, "cabs.flex"))
        self.assertEqual(self.station.client.calls, [("POST", "/api/cabs/estimate")])

    async def test_the_operators_own_job_is_not_held(self):
        self.assertIsNone(await approvals.hold(self.station, self.operator.pk, True, "POST", "/api/runs", "application/json", b'{"plan_id": "p1"}', {}))
        self.assertFalse(await Submission.objects.aexists())

    async def test_only_the_owner_sees_and_cancels_a_submission_and_only_the_operator_decides(self):
        sub_id = (await self.submit()).json()["submission"]["id"]
        listing = (await self.call(self.tester, "GET", "/api/submissions")).json()
        self.assertEqual([s["id"] for s in listing["submissions"]], [sub_id])
        self.assertEqual(listing["counts"]["pending"], 1)
        self.assertEqual((await self.call(self.other, "GET", "/api/submissions")).json()["submissions"], [])
        self.assertEqual((await self.call(self.other, "GET", f"/api/submissions/{sub_id}")).status_code, 404)
        self.assertEqual((await self.call(self.other, "POST", f"/api/submissions/{sub_id}/cancel")).status_code, 404)       # another account's job does not exist for it
        for path in ("/api/operator/overview", "/api/operator/submissions", f"/api/operator/submissions/{sub_id}/approve"):
            answer = await self.call(self.tester, "POST" if path.endswith("approve") else "GET", path, json={} if path.endswith("approve") else None)
            self.assertEqual(answer.status_code, 403, path)
        cancelled = await self.call(self.tester, "POST", f"/api/submissions/{sub_id}/cancel")
        self.assertEqual(cancelled.json()["state"], "cancelled")

    async def test_approving_replays_the_stored_request_into_the_owners_process(self):
        sub_id = (await self.submit()).json()["submission"]["id"]
        self.station.client.calls.clear()
        with patch.object(approvals, "schedule") as scheduled:                                  # the gateway starts the replay as a task; here it is run by hand
            answer = await self.call(self.operator, "POST", f"/api/operator/submissions/{sub_id}/approve", json={"note": "go ahead", "deadline_seconds": 3600})
        self.assertEqual(answer.status_code, 200)
        self.assertEqual((answer.json()["state"], answer.json()["decided_by"]), ("approved", "operator"))
        scheduled.assert_called_once()
        self.assertEqual(self.station.client.calls, [])                                         # approving alone starts nothing in the process
        await approvals.execute(uuid.UUID(sub_id))
        sub = await Submission.objects.aget(pk=sub_id)
        self.assertEqual((sub.state, sub.result, sub.limits, sub.note), ("started", {"run_id": "run123"}, {"deadline_seconds": 3600}, "go ahead"))
        self.assertEqual(self.station.client.calls, [("POST", "/api/runs")])
        again = await self.call(self.operator, "POST", f"/api/operator/submissions/{sub_id}/approve", json={})
        self.assertEqual(again.status_code, 409)                                                # a decision is made once

    async def test_the_operator_sees_what_the_job_would_cost_at_todays_prices_and_the_tester_does_not(self):
        sub_id = (await self.submit()).json()["submission"]["id"]
        self.station.client.calls.clear()
        with patch.dict("os.environ", {"LIGANDRY_COST_GPU_HOUR": "2.00", "LIGANDRY_COST_KWH": "0.25", "LIGANDRY_COST_CURRENCY": "EUR"}):
            listing = (await self.call(self.operator, "GET", "/api/operator/submissions")).json()["submissions"]
            one = (await self.call(self.operator, "GET", f"/api/submissions/{sub_id}")).json()
            theirs = (await self.call(self.tester, "GET", f"/api/submissions/{sub_id}")).json()
        money = listing[0]["estimate"]["cost"]["money"]
        self.assertEqual((money["currency"], money["basis"]), ("EUR", "0.25 per kWh + 2 per GPU hour"))
        self.assertIsNone(ESTIMATE["cost"].get("money"))                                          # the stored estimate is the process's, unpriced
        self.assertEqual(one["estimate"]["cost"], listing[0]["estimate"]["cost"])
        self.assertIsNone(theirs["estimate"]["cost"].get("money"))                                  # the owner sees the hours, not the operator's prices
        self.assertEqual(theirs["estimate"]["seconds"]["typical"], 30)
        stored = await Submission.objects.aget(pk=sub_id)
        self.assertNotIn("money", stored.estimate["cost"])

    async def test_a_rejection_keeps_the_reason_and_starts_nothing(self):
        sub_id = (await self.submit()).json()["submission"]["id"]
        self.station.client.calls.clear()
        answer = await self.call(self.operator, "POST", f"/api/operator/submissions/{sub_id}/reject", json={"note": "too long for tonight"})
        self.assertEqual((answer.json()["state"], answer.json()["note"]), ("rejected", "too long for tonight"))
        self.assertEqual(self.station.client.calls, [])

    async def test_the_queue_says_what_is_ahead(self):
        await self.submit(body={"plan_id": "p1", "name": "first"})
        second = (await self.submit(body={"plan_id": "p2", "name": "second"})).json()["submission"]
        self.assertEqual(second["queue"], {"position": 2, "ahead_seconds": 30.0})

    async def test_a_job_that_runs_past_the_operators_limit_is_stopped(self):
        sub = await Submission.objects.acreate(owner=self.tester, kind="screen", title="t", path="/api/runs", body_sha="x" * 64, state="started",
                                               result={"run_id": "run123"}, limits={"deadline_seconds": 60}, started=timezone.now() - timedelta(minutes=5))
        approved, overdue = await approvals.due()
        self.assertEqual([s.pk for s in overdue], [sub.pk])
        self.station.client.calls.clear()
        self.assertTrue(await approvals.stop(sub))
        self.assertEqual(self.station.client.calls, [("POST", "/api/runs/run123/stop")])
        self.assertTrue((await Submission.objects.aget(pk=sub.pk)).stopped)
        shown = (await self.call(self.operator, "GET", f"/api/submissions/{sub.pk}")).json()
        self.assertEqual((shown["state"], shown["stopped"], shown["limits"]), ("started", True, {"deadline_seconds": 60}))          # the operator can tell it was stopped
        waiting = (await self.call(self.tester, "GET", "/api/submissions")).json()["submissions"]
        self.assertTrue(all(row["stopped"] is False for row in waiting if row["id"] != str(sub.pk)))

    async def test_an_example_job_is_released_by_approval_and_ended_by_rejection(self):
        for approve, status in ((True, "queued"), (False, "failed")):
            screen = await Screen.objects.acreate(owner=self.tester, seed=1, molecules=["biotin"], status="awaiting", submission=uuid.uuid4())
            sub = await Submission.objects.acreate(owner=self.tester, kind="example", title="x", path="/ligandry/", body_sha=uuid.uuid4().hex * 2, reference=screen.pk)
            await self.call(self.operator, "POST", f"/api/operator/submissions/{sub.pk}/{'approve' if approve else 'reject'}", json={})
            self.assertEqual((await Screen.objects.aget(pk=screen.pk)).status, status)

    async def test_the_session_card_says_who_is_the_operator(self):
        self.assertEqual((await self.call(self.operator, "GET", "/api/hosted/session")).json(), {"account": self.operator.pk, "username": "operator", "operator": True, "approval": True})
        self.assertFalse((await self.call(self.tester, "GET", "/api/hosted/session")).json()["operator"])


class OperatorCommandTests(TransactionTestCase):
    """`manage.py submissions`: the decisions of the operator's page, from a shell."""

    def setUp(self):
        User = get_user_model()
        self.tester = User.objects.create_user("tester")
        self.operator = User.objects.create_user("operator", is_staff=True)
        self.sub = Submission.objects.create(owner=self.tester, kind="screen", title="caffeine", summary="1 molecule", method="POST", path="/api/runs", content_type="application/json",
                                             body="{}", body_sha="0" * 64, estimate=ESTIMATE)

    def run_command(self, *args):
        out = StringIO()
        call_command("submissions", *args, stdout=out)
        return out.getvalue()

    def test_it_lists_what_waits_with_what_each_would_take(self):
        text = self.run_command("list")
        self.assertIn(str(self.sub.id), text)
        self.assertIn("pending", text)
        self.assertIn("tester", text)
        self.assertIn("30 s (20 s to 60 s, measured)", text)
        self.assertIn("GPU 512 MiB for 0 s", text)
        self.assertIn("not priced", text)
        with patch.dict("os.environ", {"LIGANDRY_COST_GPU_HOUR": "3", "LIGANDRY_COST_CURRENCY": "EUR"}):
            self.assertIn("EUR (", self.run_command("show", str(self.sub.id)))

    def test_approving_records_the_decision_and_the_time_limit_and_starts_nothing_itself(self):
        text = self.run_command("approve", str(self.sub.id), "--by", "operator", "--limit-minutes", "90", "--note", "ok")
        self.assertIn("Approved caffeine from tester.", text)
        self.sub.refresh_from_db()
        self.assertEqual((self.sub.state, self.sub.limits, self.sub.note, self.sub.decided_by_id), ("approved", {"deadline_seconds": 5400}, "ok", self.operator.pk))
        self.assertIn(str(self.sub.id), self.run_command("list"))                                                      # still open until the gateway starts it
        with self.assertRaises(CommandError):
            self.run_command("approve", str(self.sub.id), "--by", "operator")                                          # decided once

    def test_rejecting_keeps_the_reason(self):
        self.run_command("reject", str(self.sub.id), "--by", "operator", "--note", "too long for today")
        self.sub.refresh_from_db()
        self.assertEqual((self.sub.state, self.sub.note), ("rejected", "too long for today"))
        self.assertEqual(self.run_command("list").strip(), "Nothing waits.")
        self.assertIn(str(self.sub.id), self.run_command("list", "--state", "rejected"))

    def test_only_an_operator_may_decide_and_an_unknown_submission_is_named(self):
        with self.assertRaisesMessage(CommandError, "tester is not an operator"):
            self.run_command("approve", str(self.sub.id), "--by", "tester")
        with self.assertRaisesMessage(CommandError, "There is no submission"):
            self.run_command("show", str(uuid.uuid4()))
        with self.assertRaisesMessage(CommandError, "There is no submission"):
            self.run_command("show", "not-an-id")
        with self.assertRaises(CommandError):
            self.run_command("approve", str(self.sub.id), "--by", "operator", "--limit-minutes", "0")
        self.sub.refresh_from_db()
        self.assertEqual(self.sub.state, "pending")

    def test_only_a_superuser_may_pin_from_the_command_line(self):
        with self.assertRaisesMessage(CommandError, "superuser"):
            self.run_command("approve", str(self.sub.pk), "--by", "operator", "--target", "test:0")
        get_user_model().objects.create_user("root", is_staff=True, is_superuser=True)
        with self.assertRaises(CommandError):
            self.run_command("approve", str(self.sub.pk), "--by", "root", "--limit-minutes", "525601")
        with patch("pilot.capacity.resolve", return_value="test:0." + "a" * 16) as choose:
            self.run_command("approve", str(self.sub.pk), "--by", "root", "--target", "test:0")
        choose.assert_called_once()
        shown = self.run_command("show", str(self.sub.pk))
        self.assertIn("target: test:0", shown)
        self.assertNotIn("a" * 16, shown)
