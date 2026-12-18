import uuid

from django.conf import settings
from django.db import models


class Screen(models.Model):
    class Status(models.TextChoices):
        AWAITING = "awaiting", "Aguardando aprovação"
        QUEUED = "queued", "Na fila"
        RUNNING = "running", "Em execução"
        DONE = "done", "Concluída"
        FAILED = "failed", "Falhou"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    submission = models.UUIDField(default=uuid.uuid4)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE)
    created = models.DateTimeField(auto_now_add=True, db_index=True)
    status = models.CharField(max_length=8, choices=Status, default=Status.QUEUED, db_index=True)
    molecules = models.JSONField()
    smiles = models.CharField(max_length=180, blank=True)
    seed = models.PositiveIntegerField()
    placement = models.CharField(max_length=48, blank=True)
    result = models.JSONField(default=dict)
    error = models.CharField(max_length=250, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["owner", "submission"], name="one_screen_per_submission"),
        ]


class Attempts(models.Model):
    key = models.CharField(max_length=64, primary_key=True)
    window = models.BigIntegerField(db_index=True)
    count = models.PositiveIntegerField(default=0)


class Submission(models.Model):
    """A job a tester asked for, held until the operator approves it (apps/pilot/pilot/approvals.py).

    It stores the request exactly as the tester's browser sent it (`method`, `path`, `body`) together with the estimate the account's own process
    made of it, so approving is replaying that request and the operator decided with the cost in front of them. A screen of the short example
    is held the same way: `reference` is its `Screen`, which the single GPU worker runs only once it is queued."""

    class State(models.TextChoices):
        PENDING = "pending", "Waiting for approval"
        APPROVED = "approved", "Approved"
        STARTING = "starting", "Starting"
        STARTED = "started", "Started"
        FINISHED = "finished", "Finished"
        REJECTED = "rejected", "Rejected"
        CANCELLED = "cancelled", "Cancelled"
        FAILED = "failed", "Failed to start"

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    owner = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="submissions")
    kind = models.CharField(max_length=24, db_index=True)
    title = models.CharField(max_length=200)
    summary = models.CharField(max_length=400, blank=True)
    state = models.CharField(max_length=12, choices=State, default=State.PENDING, db_index=True)
    created = models.DateTimeField(auto_now_add=True, db_index=True)
    decided = models.DateTimeField(null=True, blank=True)
    decided_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    note = models.TextField(blank=True)
    started = models.DateTimeField(null=True, blank=True)
    method = models.CharField(max_length=8, default="POST")
    path = models.CharField(max_length=200)
    content_type = models.CharField(max_length=120, default="application/json")
    body = models.TextField(blank=True)
    body_sha = models.CharField(max_length=64, db_index=True)
    estimate = models.JSONField(default=dict)
    result = models.JSONField(default=dict)
    error = models.JSONField(default=dict)
    limits = models.JSONField(default=dict)
    reference = models.UUIDField(null=True, blank=True)
    attempts = models.PositiveSmallIntegerField(default=0)
    stopped = models.BooleanField(default=False)
    placement = models.CharField(max_length=48, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["owner", "path", "body_sha"],
                                    condition=models.Q(state__in=["pending", "approved", "starting"]),
                                    name="one_open_submission_per_request"),
        ]
        indexes = [models.Index(fields=["state", "created"], name="submission_queue_order")]
