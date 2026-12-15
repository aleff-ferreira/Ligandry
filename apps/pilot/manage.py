#!/usr/bin/env python3
import os
import sys
from pathlib import Path

from django.core.management import execute_from_command_line

# Use this release for checks and management commands even if the shared
# environment still contains the wheel used by an older release.
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
os.environ.setdefault("DJANGO_SETTINGS_MODULE", "pilot.settings")
execute_from_command_line(sys.argv)
