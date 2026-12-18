import fcntl
import json
import logging
import os
import shutil
import signal
import tempfile
import time
from datetime import timedelta

from django.conf import settings
from django.contrib.sessions.models import Session
from django.core.management.base import BaseCommand, CommandError
from django.db import close_old_connections, connections, transaction
from django.utils import timezone

from pilot.docking import MoleculeError, run_screen, scene
from pilot.models import Attempts, Screen, Submission

log = logging.getLogger("pilot.worker")


def run_isolated(screen, work):
    """Stop only this example's process group, including local engine children.

    Closing a remote stream returns its lease. The parent owns all database
    writes and a concurrent Stop decision wins over the child's result.
    """
    connections.close_all()
    with tempfile.TemporaryFile(dir=work) as output:
        pid = os.fork()
        if pid == 0:
            try:
                os.setsid()
                try:
                    value = {"result": run_screen(screen)}
                except MoleculeError as exc:
                    value = {"error": str(exc)}
                output.write(json.dumps(value, allow_nan=False).encode())
                output.flush()
                os._exit(0)
            except BaseException:
                os._exit(1)
        try:
            while True:
                done, code = os.waitpid(pid, os.WNOHANG)
                if done:
                    pid = None
                    if code:
                        raise RuntimeError("The example could not be completed.")
                    break
                time.sleep(.4)
                if not Screen.objects.filter(pk=screen.pk, status=Screen.Status.RUNNING).exists():
                    return None
        finally:
            if pid is not None:
                try:
                    os.killpg(pid, signal.SIGKILL)
                except ProcessLookupError:
                    os.kill(pid, signal.SIGKILL)
                os.waitpid(pid, 0)
        output.seek(0)
        value = json.load(output)
        if "error" in value:
            raise MoleculeError(value["error"])
        return value["result"]


def recover_examples():
    # After a host restart the previous example may have reached its GPU.
    # Keep genuinely queued work, but never resubmit an interrupted dispatch.
    return Screen.objects.filter(status=Screen.Status.RUNNING).update(
        status=Screen.Status.FAILED,
        error="A execução foi interrompida. Nenhuma nova tentativa foi enviada.")


class Command(BaseCommand):
    help = "Process the registered-user teaching examples."

    def handle(self, **options):
        os.environ.pop("LIGANDRY_PILOT_KEY", None)
        scene()  # Fail startup if the prepared receptor is unavailable.
        with (settings.STATE / "worker.lock").open("a+") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                raise CommandError("A worker already holds the example queue")
            work = settings.STATE / "work"
            work.mkdir(exist_ok=True)
            for temp in work.glob("tmp*"):
                if temp.is_dir() and not temp.is_symlink():
                    shutil.rmtree(temp)
            recover_examples()
            maintenance = 0
            while True:
                close_old_connections()
                if time.monotonic() >= maintenance:
                    cutoff = timezone.now() - timedelta(days=30)
                    Screen.objects.filter(created__lt=cutoff, status__in=["done", "failed"]).delete()
                    Submission.objects.filter(created__lt=cutoff).exclude(state__in=["approved", "starting", "started"]).delete()
                    Screen.objects.filter(created__lt=cutoff, status=Screen.Status.AWAITING).delete()
                    Submission.objects.filter(created__lt=cutoff, stopped=True).delete()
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
                    screen.result = run_isolated(screen, work)
                    if screen.result is None:
                        continue
                    screen.status = Screen.Status.DONE
                except MoleculeError as exc:
                    screen.error = str(exc)
                    screen.status = Screen.Status.FAILED
                except Exception as exc:
                    # Error classes suffice for the operator log. Inputs and poses belong to the tester.
                    log.error("GPU screen %s failed (%s)", screen.pk, type(exc).__name__)
                    screen.error = "O motor não concluiu a triagem. Tente novamente."
                    screen.status = Screen.Status.FAILED
                Screen.objects.filter(pk=screen.pk, status=Screen.Status.RUNNING).update(
                    result=screen.result, error=screen.error, status=screen.status)
