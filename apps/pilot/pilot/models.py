import uuid

from django.conf import settings
from django.db import models


class Screen(models.Model):
    class Status(models.TextChoices):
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
    result = models.JSONField(default=dict)
    error = models.CharField(max_length=250, blank=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=["owner", "submission"], name="one_screen_per_submission"),
            models.UniqueConstraint(
                fields=["owner"],
                condition=models.Q(status__in=["queued", "running"]),
                name="one_active_screen_per_tester",
            ),
        ]


class Attempts(models.Model):
    key = models.CharField(max_length=64, primary_key=True)
    window = models.BigIntegerField(db_index=True)
    count = models.PositiveIntegerField(default=0)
