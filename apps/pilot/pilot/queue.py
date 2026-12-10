import fcntl

from django.conf import settings

DAILY_LIMIT = 12
QUEUE_LIMIT = 20


def worker_online():
    if not (settings.STATE / "example" / "scene.json").is_file():
        return False
    try:
        with (settings.STATE / "worker.lock").open("rb") as lock:
            fcntl.flock(lock, fcntl.LOCK_SH | fcntl.LOCK_NB)
    except BlockingIOError:
        return True
    except FileNotFoundError:
        pass
    return False
