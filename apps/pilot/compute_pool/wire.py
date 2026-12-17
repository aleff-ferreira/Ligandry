"""Framed, bounded transfers between two already authenticated endpoints.

No archives, links, serialized Python objects, shell commands or client-provided
environment variables pass over this channel. A file is accepted only after
its entire body and hash arrive. The receiver supplies the path policy.
"""
import hashlib
import json
import os
import re
import stat
import struct
from pathlib import Path

VERSION = 1
MAX_FRAME = 128 * 1024
MAX_FILE = 512 << 20
MAX_TRANSFER = 640 << 20
MAX_FILES = 1024
BLOCK = 128 * 1024
PART = re.compile(r"[A-Za-z0-9_+-][A-Za-z0-9_+=.,@()-]{0,239}", re.ASCII)


class ProtocolError(ValueError):
    pass


def require(ok, message="Invalid worker message"):
    if not ok:
        raise ProtocolError(message)


def name_parts(name):
    require(isinstance(name, str) and len(name) <= 768)
    parts = name.split("/")
    require(len(parts) <= 8 and all(PART.fullmatch(p) for p in parts), "Invalid file name")
    return parts


def write_all(fd, data):
    pending = memoryview(data)
    while pending:
        n = os.write(fd, pending)
        if not n:
            raise EOFError
        pending = pending[n:]


def read_exact(fd, n):
    data = bytearray()
    while len(data) < n:
        piece = os.read(fd, n - len(data))
        if not piece:
            raise EOFError
        data.extend(piece)
    return bytes(data)


def put(fd, obj):
    text = json.dumps(obj, separators=(",", ":"), allow_nan=False).encode()
    require(len(text) <= MAX_FRAME)
    write_all(fd, struct.pack("!I", len(text)) + text)


def get(fd):
    size, = struct.unpack("!I", read_exact(fd, 4))
    require(2 <= size <= MAX_FRAME)
    obj = json.loads(read_exact(fd, size))
    require(isinstance(obj, dict))
    return obj


def send_files(fd, files):
    """Send only the explicit mapping of wire names to regular files."""
    require(0 < len(files) <= MAX_FILES)
    total = 0
    for name, source in sorted(files.items()):
        name_parts(name)
        raw = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
        with os.fdopen(raw, "rb") as f:
            info = os.fstat(raw)
            size = info.st_size
            total += size
            require(stat.S_ISREG(info.st_mode) and size <= MAX_FILE and total <= MAX_TRANSFER)
            put(fd, {"path": name, "size": size})
            checksum = hashlib.sha256()
            left = size
            while left:
                buf = f.read(min(BLOCK, left))
                require(buf, "File changed during transfer")
                checksum.update(buf)
                write_all(fd, buf)
                left -= len(buf)
            require(not f.read(1), "File changed during transfer")
            write_all(fd, checksum.digest())
    put(fd, {"end": True})


def destination(root, name):
    """Root is private. Each newly created parent must remain a directory."""
    *parents, filename = name_parts(name)
    for part in parents:
        root = root / part
        root.mkdir(mode=0o700, exist_ok=True)
        require(root.is_dir() and not root.is_symlink())
    return root / filename


def receive_files(fd, root: Path, allowed):
    """Use a fresh private directory so an interrupted transfer stays invisible."""
    files = {}
    total = 0
    while True:
        entry = get(fd)
        if entry == {"end": True}:
            require(files, "Worker returned no files")
            return files
        name, size = entry.get("path"), entry.get("size")
        name_parts(name)
        require(name not in files and len(files) < MAX_FILES and allowed(name), "Unexpected file")
        require(type(size) is int and 0 <= size <= MAX_FILE)
        total += size
        require(total <= MAX_TRANSFER)
        files[name] = target = destination(root, name)
        checksum = hashlib.sha256()
        with target.open("xb") as f:
            while size:
                buf = read_exact(fd, min(BLOCK, size))
                checksum.update(buf)
                f.write(buf)
                size -= len(buf)
        require(read_exact(fd, 32) == checksum.digest(), "File checksum mismatch")
