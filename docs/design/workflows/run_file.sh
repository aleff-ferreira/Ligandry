#!/bin/sh
# usage: run_file.sh tests/test_x.py  -> writes <name>.txt with the summary and failing ids
f="$1"; n=$(basename "$f" .py)
out=/tmp/claude-1000/-home-aleff-vs/c2d1587f-a3e1-4196-be25-81935aedc67c/scratchpad/base/$n.txt
cd /home/aleff/vs/Ligandry
timeout 420 .venv/bin/python -m pytest -q -p no:cacheprovider "$f" > "$out.raw" 2>&1
rc=$?
{ echo "RC=$rc"; grep -E '^(FAILED|ERROR) ' "$out.raw" | cut -c1-230; tail -1 "$out.raw"; } > "$out"
