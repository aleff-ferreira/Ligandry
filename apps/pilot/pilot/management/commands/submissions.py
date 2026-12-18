"""The operator's command line for what the testers asked the workstation to do.

    manage.py submissions list [--state open|pending|approved|starting|started|finished|rejected|cancelled|failed|all]
    manage.py submissions show <id>
    manage.py submissions approve <id> --by <operator> [--limit-minutes N] [--target auto|station|station:index] [--note TEXT]
    manage.py submissions reject <id> --by <operator> [--note TEXT]

The same decisions as the operator's page, for a shell on the workstation. Approving here records the decision; the gateway starts the job within a few
seconds (it is the process that holds the connection to the tester's own program). Time, hardware and, when the owner priced them, money come from the
estimate the tester's own process made when the job was submitted.
"""

from asgiref.sync import async_to_sync
from django.contrib.auth import get_user_model
from django.core.exceptions import ValidationError
from django.core.management.base import BaseCommand, CommandError

from ligandry import estimate as costs
from compute_pool import placement
from pilot import approvals, capacity
from pilot.models import Submission


def words(seconds):
    seconds = int(round(float(seconds or 0)))
    if seconds < 90:
        return f"{seconds} s"
    if seconds < 5400:
        return f"{seconds // 60} min"
    return f"{seconds // 3600} h {seconds % 3600 // 60:02d} min"


def cost_line(estimate):
    """One line with what the job would occupy: time as a range and how sure that is, the card, the cores, memory, disk, energy and money."""
    estimate = costs.priced(estimate or {})
    seconds, hardware, cost = estimate.get("seconds") or {}, estimate.get("hardware") or {}, estimate.get("cost") or {}
    gpu, cpu = hardware.get("gpu") or {}, hardware.get("cpu") or {}
    parts = [f"{words(seconds.get('typical'))} ({words(seconds.get('low'))} to {words(seconds.get('high'))}, {estimate.get('evidence', 'no evidence')})"]
    if gpu.get("needed"):
        parts.append(" ".join(str(x) for x in ("GPU", gpu.get("device"), f"{gpu['vram_mib']} MiB" if gpu.get("vram_mib") else None, f"for {words(gpu.get('gpu_seconds'))}") if x))
    else:
        parts.append("no GPU")
    if cpu.get("threads"):
        parts.append(f"{cpu['threads']} threads, {cost.get('cpu_core_hours', 0)} core-hours")
    for label, key in (("memory", "memory_mib"), ("disk", "disk_mib")):
        if hardware.get(key):
            parts.append(f"{label} {hardware[key]} MiB")
    parts.append(f"{cost.get('energy_kwh', 0)} kWh")
    money = cost.get("money")
    parts.append(f"{money['amount']} {money['currency']} ({money['basis']})".replace("  ", " ") if money else "not priced")
    return "; ".join(parts)


class Command(BaseCommand):
    help = "List, approve or reject the jobs the testers submitted, with what each would take."

    def add_arguments(self, parser):
        actions = parser.add_subparsers(dest="action", required=True)
        listing = actions.add_parser("list")
        listing.add_argument("--state", default="open")
        show = actions.add_parser("show")
        show.add_argument("id")
        for name in ("approve", "reject"):
            decision = actions.add_parser(name)
            decision.add_argument("id")
            decision.add_argument("--by", required=True, help="the username of the operator who decides")
            decision.add_argument("--note", default="")
            if name == "approve":
                decision.add_argument("--target", default="auto", help="auto, a workstation or a workstation:GPU index (superusers)")
                decision.add_argument("--limit-minutes", type=int, default=None, help="stop the job when it has run this long")

    def handle(self, action, **options):
        getattr(self, action)(**options)

    def find(self, sub_id):
        try:
            return Submission.objects.select_related("owner", "decided_by").get(pk=sub_id)
        except (Submission.DoesNotExist, ValueError, ValidationError) as exc:                  # a malformed id is a ValidationError
            raise CommandError(f"There is no submission {sub_id}.") from exc

    def list(self, state="open", **_):
        rows = Submission.objects.select_related("owner").order_by("created")
        if state == "open":
            rows = rows.filter(state__in=approvals.OPEN)
        elif state != "all":
            rows = rows.filter(state=state)
        for sub in rows[:200]:
            self.stdout.write(f"{sub.id}  {sub.state:9}  {sub.kind:12}  {sub.owner.get_username():16}  {sub.title}\n    {cost_line(sub.estimate)}")
        if not rows:
            self.stdout.write("Nothing waits." if state == "open" else "Nothing matches.")

    def show(self, id, **_):
        sub = self.find(id)
        self.stdout.write(f"{sub.id}\n  {sub.title} ({sub.kind}) from {sub.owner.get_username()}, {sub.state}\n  {sub.summary}\n  {cost_line(sub.estimate)}")
        for note in (sub.estimate or {}).get("warnings") or []:
            self.stdout.write(f"  warning: {note}")
        if sub.placement:
            self.stdout.write(f"  target: {placement.parse(sub.placement).label}")
        if sub.note:
            self.stdout.write(f"  note: {sub.note}")
        if sub.error:
            self.stdout.write(f"  error: {sub.error.get('title')} ({sub.error.get('code')})")

    def decide(self, sub_id, by, approve, note, limit_minutes=None, target="auto"):
        operator = get_user_model().objects.filter(username=by, is_staff=True, is_active=True).first()
        if operator is None:
            raise CommandError(f"{by} is not an operator (an active staff account).")
        if limit_minutes is not None and not 1 <= limit_minutes <= 525600:
            raise CommandError("Choose a time limit between 1 and 525600 minutes.")
        pending = self.find(sub_id)
        token = ""
        if target != "auto":
            if not approve or not operator.is_superuser:
                raise CommandError("Only an active superuser may select a workstation.")
            try:
                token = capacity.for_submission(target, pending)
            except capacity.PlacementError as exc:
                raise CommandError(str(exc)) from exc
        sub = async_to_sync(approvals.decide)(pending.pk, operator.pk, approve, note, limit_minutes * 60 if limit_minutes else None, token)
        if sub is None:
            raise CommandError("That submission is not waiting for a decision any more.")
        verb = "Approved" if approve else "Rejected"
        self.stdout.write(f"{verb} {sub.title} from {sub.owner.get_username()}." + (" The gateway starts it within a few seconds." if approve and sub.kind != "example" else ""))

    def approve(self, id, by, note="", limit_minutes=None, target="auto", **_):
        self.decide(id, by, True, note, limit_minutes, target)

    def reject(self, id, by, note="", **_):
        self.decide(id, by, False, note)
