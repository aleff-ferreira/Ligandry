"""`python -m ligandry.installer --job <file>`: the detached install job (see `ligandry.installer.cli`)."""

from .cli import main

if __name__ == "__main__":
    raise SystemExit(main())
