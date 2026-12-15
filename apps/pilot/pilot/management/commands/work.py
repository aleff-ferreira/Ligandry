import fcntl
import logging
import os
import shutil
import time
from datetime import timedelta

from django.conf import settings
from django.contrib.sessions.models import Session
from django.core.management.base import BaseCommand, CommandError
from django.db import close_old_connections, transaction
from django.utils import timezone

from pilot.docking import MoleculeError, run_screen, scene
from pilot.models import Attempts, Screen

log = logging.getLogger("pilot.worker")


class Command(BaseCommand):
    help = "Run the single GPU consumer for the registered-user pilot."

    def handle(self, **options):
        os.environ.pop("LIGANDRY_PILOT_KEY", None)
        scene()  # Fail startup if the prepared receptor is unavailable.
        with (settings.STATE / "worker.lock").open("a+") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise CommandError("A worker already holds the GPU queue")
            work = settings.STATE / "work"
            work.mkdir(exist_ok=True)
            for temp in work.glob("tmp*"):
                if temp.is_dir() and not temp.is_symlink():
                    shutil.rmtree(temp)
            Screen.objects.filter(status=Screen.Status.RUNNING).update(status=Screen.Status.QUEUED)
            maintenance = 0
            while True:
                close_old_connections()
                if time.monotonic() >= maintenance:
                    cutoff = timezone.now() - timedelta(days=30)
                    Screen.objects.filter(created__lt=cutoff, status__in=["done", "failed"]).delete()
                    Session.objects.filter(expire_date__lt=timezone.now()).delete()
                    Attempts.objects.filter(window__lt=int(time.time()) - 86400).delete()
                    maintenance = time.monotonic() + 3600
                with transaction.atomic():
                    screen = Screen.objects.filter(status=Screen.Status.QUEUED).order_by("created").first()
                    if screen:
                        screen.status = Screen.Status.RUNNING
                        screen.save(update_fields=["status"])
                if not screen:
                    time.sleep(1)
                    continue
                try:
                    with (settings.STATE / "gpu.lock").open("a") as gpu:
                        fcntl.flock(gpu, fcntl.LOCK_EX)
                        screen.result = run_screen(screen)
                    screen.status = Screen.Status.DONE
                except MoleculeError as exc:
                    screen.error = str(exc)
                    screen.status = Screen.Status.FAILED
                except Exception as exc:
                    # Error classes suffice for the operator log. Inputs and poses belong to the tester.
                    log.error("GPU screen %s failed (%s)", screen.pk, type(exc).__name__)
                    screen.error = "O motor não concluiu a triagem. Tente novamente."
                    screen.status = Screen.Status.FAILED
                screen.save(update_fields=["result", "error", "status"])
