"""Standalone bash and SLURM scripts that reproduce a screening without Ligandry (the plan's "SLURM or bash export").

Two standalone pipeline flavours:

  "ligandry"  receptor -> ligands (RDKit + Meeko) -> for every engine the screen used: AutoGrid4 maps + AutoDock-GPU in batch
              mode (results.csv) and/or GNINA. The Meeko ligand worker and the DLG parser are embedded in the script, so the
              cluster only needs the tools themselves (RDKit/Meeko, AutoGrid4, AutoDock-GPU, GNINA, PDB2PQR for receptors
              without hydrogens). An engine with no stage here is named in the script's header with its parameters.
  "thesis"    the seven-stage peptide pipeline of the thesis (seqkit, S4PRED, MODPEP, Open Babel GAFF, MGLTools,
              AutoGrid4, AutoDock-GPU), for sites that have those tools. A receptor that is already a PDBQT (the prepared one the
              zip of a Ligandry screen carries) is used as it is; a PDB is prepared with MGLTools.

Every value is validated or shell-quoted; tool locations default to names on PATH and can be overridden from the
environment (`AUTODOCK_GPU=/opt/ad/autodock_gpu ./pipeline_run.sh`) instead of being baked in.

The command lines of the engines are built by the adapters that run them in Ligandry (`AutoDockGPU.build_batch_command`,
`Gnina.build_command`), so a script passes the flags the screen passed. Only the file names and, for AutoDock-GPU, the three
values a person edits (`$NRUN`, `$DEVICE`, `$SEED`) are the script's own. The molecules are prepared with `$CONFORMER_SEED`, the seed the
screen prepared them with (the plan's conformer seed, `plan.planner.conformer_seed_of`), which is not any engine's seed.

File names that are not absolute (`inputs/library.smi`) are read from the folder that holds the script, or for SLURM (which
runs a copy of the script from its spool folder) the folder `sbatch` was run from; the script resolves them before it
changes into its work folder, so it runs from any directory.
"""

from __future__ import annotations

import json
import re
import shlex
from pathlib import Path, PurePosixPath
from typing import Any, Dict, List, Optional, Tuple

FLAVORS = ("ligandry", "thesis")
_HERE = Path(__file__).parent


def _sh(value: Any) -> str:
    """One shell word: single-lined and quoted."""
    return shlex.quote(str(value).replace("\r", " ").replace("\n", " ").strip())


STAGE_LINE = re.compile(r"(?=.*\S)[A-Za-z0-9 _./:=,+@%-]{1,200}")    # one plain command: no quote, `$`, backtick, `;`, `&`, `|`, `<`, `>`, `(`, `)`, `\`, `#`, glob or new line
MAX_STAGES = 20


def _stage_lines(value: Any) -> List[str]:
    """`extra_stages` of a configuration a caller gave (the config door of `POST /api/export/script`): a list of at most 20 lines, each one plain
    command of at most 200 letters, digits, spaces and `. _ / : = , + @ % -`, added to the script as they are. Anything else is refused, and the
    reason does not repeat it: a line that can chain, redirect, expand or end would make the script run what nobody wrote. The code Ligandry writes for a
    screen (GNINA's stage) is not given this way."""
    if value is None or value == [] or value == "":
        return []
    if not isinstance(value, list):
        raise ValueError("extra_stages must be a list of command lines")
    if len(value) > MAX_STAGES:
        raise ValueError(f"extra_stages holds at most {MAX_STAGES} lines")
    for line in value:
        if not isinstance(line, str) or not STAGE_LINE.fullmatch(line):
            raise ValueError("every line of extra_stages must be one plain command of at most 200 letters, digits, spaces and . _ / : = , + @ % -")
    return list(value)


def _triple(value: Any, name: str) -> Tuple[float, float, float]:
    if value is None:
        raise ValueError(f"{name} is required")
    parts = [float(x) for x in (value.replace(",", " ").split() if isinstance(value, str) else value)]
    if len(parts) != 3:
        raise ValueError(f"{name} needs three numbers")
    return parts[0], parts[1], parts[2]


def _fill(template: str, values: Dict[str, str]) -> str:
    for key, val in values.items():
        template = template.replace(f"@@{key}@@", val)
    left = re.findall(r"@@[A-Z_]+@@", template)
    if left:
        raise ValueError(f"unfilled template fields: {left}")
    return template


def _embed(path: Path, delimiter: str) -> str:
    text = path.read_text()
    if delimiter in text:
        raise ValueError(f"{path.name} contains the heredoc delimiter {delimiter}")
    return text.rstrip("\n")


def _here(slurm: bool) -> str:
    """The shell word for the folder that relative file names are read from: the folder that holds the script. SLURM runs a copy of the
    script from its spool folder, so a batch script reads from the folder `sbatch` was run from (`SLURM_SUBMIT_DIR`), and from its own
    folder when bash runs the file outside SLURM."""
    own = '$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)'
    return f'"${{SLURM_SUBMIT_DIR:-{own}}}"' if slurm else f'"{own}"'


def _grid_npts(config: Dict[str, Any], spacing: float, default: Optional[Tuple[int, int, int]] = None) -> Tuple[int, int, int]:
    """AutoGrid's interval counts: `grid_npts` as given, else the box in angstrom (`grid_size`, like the API's `box.size`) sized
    the way the runner sizes its own maps (`GridSpec.from_box`)."""
    if "grid_npts" in config:
        return tuple(int(round(v)) for v in _triple(config["grid_npts"], "grid_npts"))             # type: ignore[return-value]
    size = config.get("grid_size", config.get("size"))
    if size is None and default is not None:
        return default
    from .engines.base import Box
    from .prep.grid import GridSpec
    return GridSpec.from_box(Box((0.0, 0.0, 0.0), _triple(size, "grid_size")), spacing).npts


# ---------------------------------------------------------------------------------------------------
LIGANDRY_HEAD = r"""#!/usr/bin/env bash
# =============================================================================================
# Ligandry pipeline export: @@FLOW@@
# Needs: python3 with rdkit + meeko, mk_prepare_receptor.py@@NEEDS@@ (and pdb2pqr when the receptor
# has no hydrogens). Override tool locations from the environment, e.g.  @@EXAMPLE@@
# File names below that are not absolute are read from the folder that holds this script (SLURM: the folder sbatch was run from).
# =============================================================================================
set -euo pipefail

HERE=@@HERE@@
WORKDIR=@@WORKDIR@@
RECEPTOR=@@RECEPTOR@@
LIBRARY=@@LIBRARY@@
"""

LIGANDRY_ADG_SETTINGS = r"""GRID_CENTER="@@CENTER@@"           # angstrom
GRID_NPTS="@@NPTS@@"               # AutoGrid intervals (even); the box is NPTS * SPACING angstrom
SPACING=@@SPACING@@
NRUN=@@NRUN@@
DEVICE=@@DEVICE@@                  # AutoDock-GPU --devnum: 1, 2, ... or all
SEED=@@SEED@@                      # AutoDock-GPU --seed
"""

LIGANDRY_SETTINGS = r"""CONFORMER_SEED=@@CONFORMER_SEED@@   # RDKit ETKDG seed of the 3D conformers (the seed the screen prepared its molecules with)
PH=@@PH@@

PYTHON="${PYTHON:-python3}"
MK_PREPARE_RECEPTOR="${MK_PREPARE_RECEPTOR:-mk_prepare_receptor.py}"
PDB2PQR="${PDB2PQR:-pdb2pqr}"
"""

LIGANDRY_ADG_TOOLS = r"""AUTOGRID4="${AUTOGRID4:-autogrid4}"
AUTODOCK_GPU="${AUTODOCK_GPU:-autodock_gpu}"
"""

LIGANDRY_PREPARE = r"""
# Resolve the names above now: the script changes into the work folder next, and a relative name would then mean another file.
case "$WORKDIR" in /*) ;; *) WORKDIR="$HERE/${WORKDIR#./}" ;; esac
case "$RECEPTOR" in /*) ;; *) RECEPTOR="$HERE/${RECEPTOR#./}" ;; esac
case "$LIBRARY" in /*) ;; *) LIBRARY="$HERE/${LIBRARY#./}" ;; esac
[ -f "$RECEPTOR" ] || { echo "receptor file not found: $RECEPTOR (a relative name is read from $HERE)" >&2; exit 1; }
[ -f "$LIBRARY" ] || { echo "molecule file not found: $LIBRARY (a relative name is read from $HERE)" >&2; exit 1; }

mkdir -p @@DIRS@@
cd "$WORKDIR"
echo "Ligandry pipeline export: started $(date)" | tee summary.txt

# ---- 1. receptor ------------------------------------------------------------------------------------------
echo "[1/5] Receptor" | tee -a summary.txt
case "$RECEPTOR" in
  *.pdbqt) cp "$RECEPTOR" receptor/receptor.pdbqt ;;
  *)
    HAS_H=$("$PYTHON" - "$RECEPTOR" <<'PY'
import sys
atoms = hydrogens = 0
for line in open(sys.argv[1], errors="ignore"):
    if line.startswith("ATOM"):
        atoms += 1
        element = line[76:78].strip() or line[12:16].strip()[:1]
        hydrogens += element == "H"
print(int(atoms > 0 and hydrogens / atoms >= 0.2))
PY
)
    if [ "$HAS_H" = "1" ]; then
      RECEPTOR_PDB="$RECEPTOR"
    else
      echo "  no hydrogens in $RECEPTOR: protonating at pH $PH" | tee -a summary.txt
      "$PDB2PQR" --ff AMBER --ffout AMBER --with-ph "$PH" --titration-state-method propka --keep-chain --drop-water \
        --pdb-output receptor/receptor_h.pdb "$RECEPTOR" receptor/receptor_h.pqr
      RECEPTOR_PDB=receptor/receptor_h.pdb
    fi
    "$MK_PREPARE_RECEPTOR" --read_pdb "$RECEPTOR_PDB" -o receptor/receptor -p
    ;;
esac

# ---- 2. ligands (RDKit ETKDG 3D + Meeko torsion trees) ----------------------------------------------------
echo "[2/5] Ligands" | tee -a summary.txt
cat > prep/meeko_worker.py <<'LIGANDRY_MEEKO_WORKER'
@@WORKER@@
LIGANDRY_MEEKO_WORKER
"$PYTHON" - "$LIBRARY" "$WORKDIR/ligands" "$CONFORMER_SEED" > prep/job.json <<'PY'
import json, re, sys
from pathlib import Path
library, outdir, seed = Path(sys.argv[1]), sys.argv[2], int(sys.argv[3])
safe = lambda s: re.sub(r"[^A-Za-z0-9_.-]", "_", s.strip().split(";")[0]).strip("._") or "ligand"
items, used = [], {}
def unique(name):
    used[name] = used.get(name, 0) + 1
    return name if used[name] == 1 else f"{name}__{used[name]}"
suffix = library.suffix.lower()
if suffix in (".smi", ".smiles", ".txt"):
    for i, line in enumerate(library.read_text().splitlines(), 1):
        parts = line.split(None, 1)
        if parts and not line.lstrip().startswith("#") and parts[0].lower() != "smiles":
            items.append({"name": unique(safe(parts[1].split()[0] if len(parts) > 1 else f"compound_{i}")), "smiles": parts[0]})
elif suffix in (".fasta", ".fa", ".pep"):
    name, seq = None, []
    for line in library.read_text().splitlines() + [">"]:
        if line.startswith(">"):
            if name is not None and seq:
                items.append({"name": unique(safe(name.split()[0] if name.split() else "peptide")), "sequence": "".join(seq).upper()})
            name, seq = line[1:], []
        else:
            seq.append(re.sub(r"[^A-Za-z]", "", line))
elif suffix in (".sdf", ".sd"):
    staging = Path("prep/structures"); staging.mkdir(parents=True, exist_ok=True)
    for i, rec in enumerate(re.split(r"^\$\$\$\$.*\n?", library.read_text(), flags=re.M), 1):
        if rec.strip():
            name = unique(safe(rec.splitlines()[0] if rec.splitlines()[0].strip() else f"compound_{i}"))
            (staging / f"{name}.sdf").write_text(rec.rstrip("\n") + "\n$$$$\n")
            items.append({"name": name, "path": str(staging / f"{name}.sdf")})
else:
    sys.exit(f"unsupported library format: {library.name} (use .smi, .sdf or .fasta)")
flexibility = json.loads(@@FLEX_JSON@@)      # the screen's flexibility options, passed to the same Meeko worker Ligandry uses
print(json.dumps({"outdir": outdir, "seed": seed, "optimize": True, "formats": @@FORMATS@@, "items": items, "flexibility": flexibility}))
PY
"$PYTHON" prep/meeko_worker.py prep/job.json > prep/ligand_results.jsonl
PREPARED=$(grep -c '"ok": true' prep/ligand_results.jsonl || true)
FAILED=$(grep -c '"ok": false' prep/ligand_results.jsonl || true)
echo "  prepared $PREPARED ligand(s), $FAILED failed (see prep/ligand_results.jsonl)" | tee -a summary.txt
[ "$PREPARED" -gt 0 ] || { echo "no ligand could be prepared" >&2; exit 1; }
"""

LIGANDRY_ADG_STAGES = r"""
# ---- 3. grid maps -----------------------------------------------------------------------------------------
echo "[3/5] AutoGrid4 maps" | tee -a summary.txt
cp receptor/receptor.pdbqt grid/receptor.pdbqt
"$PYTHON" - "$GRID_CENTER" "$GRID_NPTS" "$SPACING" > grid/receptor.gpf <<'PY'
import glob, re, sys
center, npts, spacing = sys.argv[1], sys.argv[2], sys.argv[3]
glue = re.compile(r"^(CG|G)\d+$")
types = lambda paths: sorted({t for p in paths for l in open(p) if l.startswith(("ATOM", "HETATM")) and len(l) > 77 for t in [l[77:].strip()] if t and not glue.match(t)})
receptor_types = types(["grid/receptor.pdbqt"])
ligand_types = sorted(set(types(glob.glob("ligands/*.pdbqt"))) | {"A", "C", "HD", "N", "NA", "OA", "SA", "S"})
if {"B", "Si"} & set(ligand_types):
    open("grid/boron-silicon-atom_par.dat", "w").write(
        "atom_par Si     4.10  0.200  35.8235  -0.00143  0.0  0.0  0  -1  -1  6\n"
        "atom_par B      3.84  0.155  29.6478  -0.00152  0.0  0.0  0  -1  -1  0\n")
    print("parameter_file boron-silicon-atom_par.dat")
print(f"npts {npts}\ngridfld receptor.maps.fld\nspacing {spacing}")
print("receptor_types", *receptor_types)
print("ligand_types", *ligand_types)
print(f"receptor receptor.pdbqt\ngridcenter {center}\nsmooth 0.5")
for t in ligand_types:
    print(f"map receptor.{t}.map")
print("elecmap receptor.e.map\ndsolvmap receptor.d.map\ndielectric -0.1465")
PY
(cd grid && "$AUTOGRID4" -p receptor.gpf -l receptor.glg)
grep -q "Successful Completion" grid/receptor.glg || { echo "AutoGrid4 did not complete cleanly (see grid/receptor.glg)" >&2; exit 1; }

# ---- 4. AutoDock-GPU in batch mode (the maps are loaded once; one DLG per ligand) -------------------------
echo "[4/5] AutoDock-GPU" | tee -a summary.txt
{
  echo "../grid/receptor.maps.fld"
  for f in "$WORKDIR"/ligands/*.pdbqt; do
    name=$(basename "$f" .pdbqt)
    echo "../ligands/$name.pdbqt"
    echo "$name"
  done
} > docking/filelist.txt
# The flags are the ones Ligandry's AutoDock-GPU adapter passed for this screen; NRUN, DEVICE and SEED are the values above.
(cd docking && "$AUTODOCK_GPU" @@AD_FLAGS@@)

# ---- 5. results ---------------------------------------------------------------------------------------------
echo "[5/5] Results" | tee -a summary.txt
cat > prep/dlg.py <<'LIGANDRY_DLG_PARSER'
@@DLG@@
LIGANDRY_DLG_PARSER
cat > prep/csvtext.py <<'LIGANDRY_CSV_TEXT'
@@CSV_TEXT@@
LIGANDRY_CSV_TEXT
"$PYTHON" - <<'PY' | tee -a summary.txt
import csv, sys
from pathlib import Path
sys.path.insert(0, "prep")
from csvtext import csv_text_cell
from dlg import format_ki, parse_dlg
rows = []
for path in sorted(Path("docking").glob("*.dlg")):
    r = parse_dlg(path)
    if r:
        rows.append([r.name, r.best_energy, format_ki(r.ki_molar), r.ligand_torsions, r.top_cluster_size, r.n_runs])
rows.sort(key=lambda row: row[1])
with open("results.csv", "w", newline="") as fh:
    w = csv.writer(fh)
    w.writerow(["ligand", "best_energy_kcal_mol", "estimated_ki", "rotatable_bonds", "top_cluster_size", "runs"])
    w.writerows([[csv_text_cell(row[0]), *row[1:]] for row in rows])      # a molecule name that starts like a formula is not run by a spreadsheet
print(f"{len(rows)} docked ligand(s); best first:")
for row in rows[:10]:
    print(f"  {row[0]:<24} {row[1]:>8.2f} kcal/mol   Ki {row[2]}")
PY
"""

LIGANDRY_DONE = r"""
echo "Done $(date). @@RESULTS@@" | tee -a summary.txt
"""

_ADG_VARIABLES = {"--nrun": '"$NRUN"', "--devnum": '"$DEVICE"', "--seed": '"$SEED"'}
_INT_FLAGS = ("heurmax", "nev", "ngen", "asfreq", "psize", "lsit")
_FLOAT_FLAGS = ("stopstd", "rmstol")
_BOOL_FLAGS = ("heuristics", "autostop", "gbest", "xmloutput")
_ADG_KEYS = ("lsmet",) + _BOOL_FLAGS + _INT_FLAGS + _FLOAT_FLAGS


def _number(value: Any, kind: type) -> Any:
    """`value` checked to be a number of this kind (a numeric string is read), keeping a number as the plan stored it so the
    word on the command line is the one the runner printed."""
    try:
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            kind(value)
            return value if kind is float or float(value) == int(value) else int(value)
        return kind(value)
    except OverflowError:
        raise ValueError(f"{value!r} is not a usable number") from None


def _adg_params(config: Dict[str, Any]) -> Dict[str, Any]:
    """AutoDock-GPU's parameters as the runner holds them (`engines[].params`): validated, and nothing added that the screen did not
    have, so the adapter's own defaults decide what is left out."""
    params: Dict[str, Any] = {"nrun": int(config.get("nrun", 20)), "seed": int(config.get("seed", 42))}
    device = str(config.get("device", "all"))
    if device == "all":
        params["all_devices"] = True
    else:
        params["device"] = int(device)
    if config.get("lsmet"):
        if config["lsmet"] not in ("ad", "sw", "sd", "fire"):
            raise ValueError("lsmet must be ad, sw, sd or fire")
        params["lsmet"] = config["lsmet"]
    for flag in _BOOL_FLAGS:
        if config.get(flag) is not None:
            params[flag] = bool(config[flag])
    for flag in _INT_FLAGS:
        if config.get(flag) is not None:
            params[flag] = _number(config[flag], int)
    for flag in _FLOAT_FLAGS:
        if config.get(flag) is not None:
            params[flag] = _number(config[flag], float)
    return params


def _adg_flags(config: Dict[str, Any]) -> str:
    """The flags after `autodock_gpu`, from the adapter that builds them for a run; the three values a person edits are variables."""
    from .engines.autodock_gpu import AutoDockGPU
    from .engines.base import BatchSpec
    argv = AutoDockGPU().build_batch_command(BatchSpec(Path("receptor.pdbqt"), [], Path("docking"), None, _adg_params(config)),
                                             Path("autodock_gpu"))[1:]
    words: List[str] = []
    expression: Optional[str] = None
    for token in argv:
        if expression is not None:
            words.append(expression)
            expression = None
            continue
        words.append(shlex.quote(token))
        expression = _ADG_VARIABLES.get(token)
    return " ".join(words)


def _ligandry_script(config: Dict[str, Any], slurm: bool = False, stage_code: str = "") -> str:
    adg, gnina = bool(config.get("autodock_gpu", True)), bool(config.get("gnina"))
    lines = _stage_lines(config.get("extra_stages"))
    flex = config.get("flexibility")
    if flex is not None and not isinstance(flex, dict):
        raise ValueError("flexibility must be an object")
    formats = ["pdbqt"] + (["sdf"] if config.get("want_sdf") else [])
    values: Dict[str, str] = {
        "HERE": _here(slurm), "WORKDIR": _sh(config["workdir"]), "RECEPTOR": _sh(config["receptor"]), "LIBRARY": _sh(config["library"]),
        "SEED": str(int(config.get("seed", 42))), "CONFORMER_SEED": str(int(config.get("conformer_seed", config.get("seed", 42)))),
        "PH": f"{float(config.get('ph', 7.4)):g}",
        "FLEX_JSON": repr(json.dumps(flex, sort_keys=True)), "FORMATS": json.dumps(formats),
        "WORKER": _embed(_HERE / "prep" / "meeko_worker.py", "LIGANDRY_MEEKO_WORKER"),
        "EXTRA_STAGES": stage_code + ("\n# ---- extra stages of the configuration ----\n" + "\n".join(lines) + "\n" if lines else "")}
    flow = ["receptor"] + (["AutoGrid4 maps"] if adg else []) + ["ligands (RDKit + Meeko)"] + (["AutoDock-GPU (batch mode)"] if adg else []) \
        + (["GNINA"] if gnina else [])
    values["FLOW"] = " -> ".join(flow)
    values["NEEDS"] = (", autogrid4, autodock_gpu" if adg else "") + (", gnina" if gnina else "")
    values["EXAMPLE"] = ("AUTODOCK_GPU=/opt/ad/autodock_gpu" if adg else "GNINA=/opt/gnina/gnina" if gnina else "PYTHON=/opt/py/bin/python") + " ./run.sh"
    parts = [LIGANDRY_HEAD]
    if adg:
        center = _triple(config.get("grid_center", config.get("center")), "grid_center")
        spacing = float(config.get("grid_spacing", 0.375))
        device = str(config.get("device", "all"))
        if device != "all":
            device = str(int(device))
        values.update({"CENTER": "%g %g %g" % center, "NPTS": "%d %d %d" % _grid_npts(config, spacing), "SPACING": f"{spacing:g}",
                       "NRUN": str(int(config.get("nrun", 20))), "DEVICE": _sh(device), "AD_FLAGS": _adg_flags(config),
                       "DLG": _embed(_HERE / "dlg.py", "LIGANDRY_DLG_PARSER"), "CSV_TEXT": _embed(_HERE / "csvtext.py", "LIGANDRY_CSV_TEXT")})
        parts.append(LIGANDRY_ADG_SETTINGS)
    parts.append(LIGANDRY_SETTINGS)
    parts.append(LIGANDRY_ADG_TOOLS if adg else "")
    values["DIRS"] = '"$WORKDIR"/receptor "$WORKDIR"/prep "$WORKDIR"/ligands' + (' "$WORKDIR"/grid "$WORKDIR"/docking' if adg else "")
    parts.append(LIGANDRY_PREPARE)
    if adg:
        parts.append(LIGANDRY_ADG_STAGES)
    parts.append("@@EXTRA_STAGES@@")
    parts.append(LIGANDRY_DONE)
    outputs = (["results: $WORKDIR/results.csv"] if adg else []) + (["GNINA poses: $WORKDIR/docking/gnina"] if gnina else [])
    values["RESULTS"] = "; ".join(outputs) or "the receptor and the ligands are prepared under $WORKDIR"
    return _fill("".join(parts), values)


# ---------------------------------------------------------------------------------------------------
THESIS = r"""#!/usr/bin/env bash
# =============================================================================================
# PEPTIDE VIRTUAL SCREENING PIPELINE (thesis methodology), exported by Ligandry
# Seven stages: seqkit -> S4PRED -> MODPEP -> Open Babel (GAFF) -> MGLTools ligand PDBQT -> receptor + AutoGrid4
# -> AutoDock-GPU. Tool locations come from the environment, e.g.  MGLDIR=/opt/mgltools ./pipeline_run.sh
# File names below that are not absolute are read from the folder that holds this script (SLURM: the folder sbatch was run from).
# =============================================================================================
set -euo pipefail

HERE=@@HERE@@
WORKING=@@WORKDIR@@
FASTA_PEPTIDES=@@LIBRARY@@
RECEPTOR=@@RECEPTOR@@
CONTROL=@@CONTROL@@

# Resolve the names above now: the script changes into the work folder next, and a relative name would then mean another file.
case "$WORKING" in /*) ;; *) WORKING="$HERE/${WORKING#./}" ;; esac
case "$FASTA_PEPTIDES" in /*) ;; *) FASTA_PEPTIDES="$HERE/${FASTA_PEPTIDES#./}" ;; esac
case "$RECEPTOR" in /*) ;; *) RECEPTOR="$HERE/${RECEPTOR#./}" ;; esac
case "$CONTROL" in ""|/*) ;; *) CONTROL="$HERE/${CONTROL#./}" ;; esac
[ -f "$RECEPTOR" ] || { echo "receptor file not found: $RECEPTOR (a relative name is read from $HERE)" >&2; exit 1; }
[ -f "$FASTA_PEPTIDES" ] || { echo "peptide file not found: $FASTA_PEPTIDES (a relative name is read from $HERE)" >&2; exit 1; }

JOBS=@@JOBS@@
NUMMOD=@@NUMMOD@@
NRUN=@@NRUN@@
NEV=@@NEV@@
NGEN=@@NGEN@@

GRID_CENTER=@@CENTER@@
GRID_NPTS=@@NPTS@@
GRID_SPACING=@@SPACING@@
LIGAND_TYPES=@@LIGAND_TYPES@@

OPENBABEL="${OPENBABEL:-obabel}"
SEQKIT="${SEQKIT:-seqkit}"
AUTODOCK_GPU="${AUTODOCK_GPU:-autodock_gpu}"
AUTOGRID4="${AUTOGRID4:-autogrid4}"
MGLDIR="${MGLDIR:?set MGLDIR to the MGLTools installation}"
PYSH="$MGLDIR/bin/pythonsh"
PLIG="$MGLDIR/MGLToolsPckgs/AutoDockTools/Utilities24/prepare_ligand4.py"
PREC="$MGLDIR/MGLToolsPckgs/AutoDockTools/Utilities24/prepare_receptor4.py"
PGPF="$MGLDIR/MGLToolsPckgs/AutoDockTools/Utilities24/prepare_gpf4.py"
S4PRED_PYTHON="${S4PRED_PYTHON:-python3}"
S4PRED_SCRIPT="${S4PRED_SCRIPT:?set S4PRED_SCRIPT to s4pred/run_model.py}"
MODPEP="${MODPEP:?set MODPEP to the modpep executable}"
MODPEP_FILES="${MODPEP_FILES:?set MODPEP_FILES to the MODPEP template directory}"
S4PRED="$S4PRED_PYTHON $S4PRED_SCRIPT"

PEPTIDES_FASTAS="$WORKING/peptides_fastas"
LIGANDS="$WORKING/ligands"
RECEPTOR_DIR="$WORKING/receptor"
mkdir -p "$WORKING" "$PEPTIDES_FASTAS" "$LIGANDS" "$RECEPTOR_DIR"
SUMMARY="$WORKING/summary.txt"

echo "=============================================================================" | tee "$SUMMARY"
echo "                    PEPTIDE VIRTUAL SCREENING PIPELINE                       " | tee -a "$SUMMARY"
echo "=============================================================================" | tee -a "$SUMMARY"
echo "Start: $(date) | Working directory: $WORKING | Receptor: $RECEPTOR" | tee -a "$SUMMARY"
echo "Grid center: $GRID_CENTER | NPTS: $GRID_NPTS | AutoDock runs: $NRUN" | tee -a "$SUMMARY"

echo -e "\n[Stage 1/7] Removing duplicates and splitting peptides..." | tee -a "$SUMMARY"
cd "$WORKING"; mkdir -p pep_prep; cd pep_prep
cp "$FASTA_PEPTIDES" input.fasta
"$SEQKIT" rmdup -s -P input.fasta -o uniques.fasta -D duplicates.txt
"$SEQKIT" split -i uniques.fasta -O "$PEPTIDES_FASTAS"
cd "$WORKING" && rm -rf pep_prep
echo "Generated $(find "$PEPTIDES_FASTAS" -name '*.fasta' | wc -l) unique peptide FASTA files." | tee -a "$SUMMARY"

echo -e "\n[Stage 2/7] S4PRED secondary structure prediction..." | tee -a "$SUMMARY"
mkdir -p "$WORKING/s4pred"; cd "$WORKING/s4pred"
find "$PEPTIDES_FASTAS" -name '*.fasta' | parallel -j "$JOBS" --eta --max-args 1 "$S4PRED" {}

echo -e "\n[Stage 3/7] MODPEP 3D conformation modeling..." | tee -a "$SUMMARY"
mkdir -p "$WORKING/modpep"; cd "$WORKING/modpep"
cp "$MODPEP_FILES"/*.pdb . 2>/dev/null || true
rm -f 1kv6_C.pdb
find "$PEPTIDES_FASTAS" -name '*.fasta' | parallel -j "$JOBS" --eta --max-args 1 \
    "$MODPEP" {} {/.}.pdb -n "$NUMMOD" -L ./ -h "$WORKING/s4pred/{/.}.ss2"
rm -f helix.pdb rotamer.pdb torsionC.pdb torsionN.pdb

echo -e "\n[Stage 4/7] Open Babel energy minimization (GAFF force field)..." | tee -a "$SUMMARY"
mkdir -p "$WORKING/mol2" "$WORKING/mol2_M" "$WORKING/mol2_H"
cd "$WORKING/mol2"
find "$WORKING/modpep" -name '*.pdb' | parallel -j "$JOBS" --max-args 1 "$OPENBABEL" {} -O {/.}.mol2
cd "$WORKING/mol2_M"
find "$WORKING/mol2" -name '*.mol2' | parallel -j "$JOBS" --max-args 1 \
    "$OPENBABEL" {} -O {/.}.mol2 --minimize --ff GAFF --steps 3500
cd "$WORKING/mol2_H"
find "$WORKING/mol2_M" -name '*.mol2' | parallel -j "$JOBS" --max-args 1 "$OPENBABEL" {} -O {/.}.mol2 -d

echo -e "\n[Stage 5/7] Preparing ligand PDBQT files with MGLTools..." | tee -a "$SUMMARY"
cd "$LIGANDS"
find "$WORKING/mol2_H" -name '*.mol2' | parallel -j "$JOBS" --max-args 1 \
    "$PYSH" "$PLIG" -l {} -A bonds_hydrogens -U nphs_lps
if [ -n "$CONTROL" ] && [ -f "$CONTROL" ]; then cp "$CONTROL" "$LIGANDS/"; fi

echo -e "\n[Stage 6/7] Preparing receptor and affinity grid maps..." | tee -a "$SUMMARY"
cd "$RECEPTOR_DIR"
cp "$RECEPTOR" .
case "$RECEPTOR" in
  *.pdbqt)       # a receptor that is already a PDBQT (the prepared one an export of a Ligandry screen carries) is used as it is
    RECEPTOR_NAME=$(basename "$RECEPTOR" .pdbqt)
    ;;
  *)             # a PDB is prepared with MGLTools, as in the thesis
    RECEPTOR_NAME=$(basename "$RECEPTOR" .pdb)
    "$PYSH" "$PREC" -r "$RECEPTOR" -A bonds_hydrogens -U nphs_lps
    ;;
esac
GPF_LIGAND="${CONTROL:-$(find "$LIGANDS" -name '*.pdbqt' | head -n 1)}"
"$PYSH" "$PGPF" -l "$GPF_LIGAND" -r "$RECEPTOR_NAME.pdbqt" \
    -p ligand_types="$LIGAND_TYPES" -p npts="$GRID_NPTS" -p gridcenter="$GRID_CENTER" -p spacing="$GRID_SPACING" \
    -o "$RECEPTOR_NAME.gpf"
"$AUTOGRID4" -p "$RECEPTOR_NAME.gpf" -l "$RECEPTOR_NAME.glg"

echo -e "\n[Stage 7/7] Executing AutoDock-GPU virtual screening..." | tee -a "$SUMMARY"
cd "$LIGANDS"
cp "$RECEPTOR_DIR/$RECEPTOR_NAME".* . 2>/dev/null || true
echo "$RECEPTOR_NAME.maps.fld" > vslist.txt
find . -maxdepth 1 -name '*.pdbqt' ! -name "$RECEPTOR_NAME.pdbqt" -printf '%f\n' >> vslist.txt
"$AUTODOCK_GPU" -D all -B vslist.txt --nrun "$NRUN" --nev "$NEV" --ngen "$NGEN" --gbest --clustering

echo -e "\n=============================================================================" | tee -a "$SUMMARY"
echo "Virtual screening completed at $(date). Results: $LIGANDS" | tee -a "$SUMMARY"
"""


def _thesis_script(config: Dict[str, Any], slurm: bool = False) -> str:
    center = _triple(config.get("grid_center", "58.99,58.47,49.19"), "grid_center")
    spacing = float(config.get("grid_spacing", 0.375))
    npts = _grid_npts(config, spacing, default=(80, 70, 70))              # the stored box when there is one, else the thesis box
    return _fill(THESIS, {
        "HERE": _here(slurm), "WORKDIR": _sh(config["workdir"]), "LIBRARY": _sh(config["library"]), "RECEPTOR": _sh(config["receptor"]),
        "CONTROL": _sh(config.get("control", "")),
        "JOBS": str(int(config.get("cpu_threads", 64))), "NUMMOD": str(int(config.get("nummod", 1))),
        "NRUN": str(int(config.get("nrun", 20))), "NEV": str(int(config.get("nev", 2500000))),
        "NGEN": str(int(config.get("ngen", 42000))),
        "CENTER": _sh("%g,%g,%g" % center), "NPTS": _sh("%d,%d,%d" % npts),
        "SPACING": f"{spacing:g}",
        "LIGAND_TYPES": _sh(config.get("ligand_types", "A,C,HD,N,NA,OA,SA,S"))})


# ---------------------------------------------------------------------------------------------------
def generate_bash_script(config: Dict[str, Any], flavor: str = "ligandry", slurm: bool = False, *, stage_code: str = "") -> str:
    """A standalone bash pipeline for `config` (workdir, receptor, library, grid_center, grid_size or grid_npts, ...).
    `slurm` reads relative file names from the folder `sbatch` was run from (see the module's note) and is set by `generate_slurm_script`.
    `stage_code` is script the server wrote for a screen (`generate_run_script`); it is an argument and never a key of `config`, which is the
    caller's, and whose `extra_stages` is checked (`_stage_lines`)."""
    if flavor not in FLAVORS:
        raise ValueError(f"flavor must be one of {FLAVORS}")
    _stage_lines(config.get("extra_stages"))                         # a bad value is refused for either flavour
    return _ligandry_script(config, slurm, stage_code) if flavor == "ligandry" else _thesis_script(config, slurm)


def generate_slurm_script(config: Dict[str, Any], flavor: str = "ligandry", *, stage_code: str = "") -> str:
    """The bash pipeline behind a SLURM header (partition, GPUs, CPUs, memory, time limit)."""
    def word(key: str, default: str) -> str:
        value = str(config.get(key, default))
        if not value.replace(":", "").replace("-", "").replace("_", "").replace(".", "").replace("/", "").isalnum():
            raise ValueError(f"unsafe value for {key}: {value!r}")
        return value

    header = (f"#!/bin/bash\n#SBATCH --job-name={word('job_name', 'ligandry_screen')}\n"
              f"#SBATCH --partition={word('partition', 'gpu')}\n#SBATCH --gres={word('gres', 'gpu:1')}\n"
              f"#SBATCH --cpus-per-task={int(config.get('cpu_threads', 32))}\n#SBATCH --mem={word('memory', '64G')}\n"
              f"#SBATCH --time={word('time_limit', '24:00:00')}\n#SBATCH --output=%x_%j.log\n#SBATCH --error=%x_%j.err\n\n"
              'echo "SLURM job $SLURM_JOB_ID on $(hostname) at $(date); CUDA devices: ${CUDA_VISIBLE_DEVICES:-unset}"\n'
              "# Load site modules here, e.g.:  module load cuda  (and the tools your cluster provides)\n\n")
    body = generate_bash_script(config, flavor, slurm=True, stage_code=stage_code)
    return header + body.split("\n", 1)[1]


# ---------------------------------------------------------------------------------------------------
GNINA_STAGE = r"""
# ---- 6. GNINA (every effective parameter of the screen; the CNN re-scores the Vina poses) -------------------
GNINA="${GNINA:-gnina}"
echo "[6] GNINA" | tee -a summary.txt
mkdir -p docking/gnina
for f in "$WORKDIR"/ligands/*.@@GNINA_INPUT@@; do
  name=$(basename "$f" .@@GNINA_INPUT@@)
  "$GNINA" @@GNINA_ARGS@@ \
      > "docking/gnina/$name.log" 2>&1 || echo "  gnina failed for $name (see docking/gnina/$name.log)" | tee -a summary.txt
done
"""

# Stand-ins for the three files of a GNINA command line that differ between a run folder and a script; they are never printed.
_RECEPTOR_MARK, _LIGAND_MARK, _NAME_MARK = "LIGANDRY-RECEPTOR-FILE", "LIGANDRY-LIGAND-FILE", "LIGANDRY-MOLECULE-NAME"


def _first(*values: Any) -> Any:
    """The first value that is not None: a seed of 0 is a seed."""
    return next((v for v in values if v is not None), None)


def _gnina_stage(engine: Dict[str, Any], box: Dict[str, Any], seeds: Dict[str, Any], reads_pdbqt: bool) -> str:
    """The GNINA stage: one `gnina` call per molecule with the command line Ligandry's adapter builds, the box and every parameter
    the screen recorded; the receptor, the molecule file and the output name are the script's own."""
    from .engines.base import Box, JobSpec, Ligand
    from .engines.gnina import Gnina
    params = dict(engine.get("params") or {})
    seed = _first(params.get("seed"), (seeds.get("gnina") or {}).get("value"), (engine.get("seeds") or [None])[0])
    if seed is not None:
        params["seed"] = int(seed)
    job = JobSpec(Path(_RECEPTOR_MARK), Ligand(_NAME_MARK, path=Path(_LIGAND_MARK)), PurePosixPath("docking/gnina"),            # type: ignore[arg-type]
                  Box(tuple(box["center"]), tuple(box["size"])), params)
    words = []
    for token in Gnina().build_command(job, Path("gnina"))[1:]:
        if token == _RECEPTOR_MARK:
            words.append('"${RECEPTOR_PDB:-$RECEPTOR}"')              # the protonated PDB when the script made one, else the receptor as given
        elif token == _LIGAND_MARK:
            words.append('"$f"')
        elif _NAME_MARK in token:
            words.append('"' + token.replace(_NAME_MARK, "${name}") + '"')
        else:
            words.append(shlex.quote(token))
    return GNINA_STAGE.replace("@@GNINA_INPUT@@", "pdbqt" if reads_pdbqt else "sdf").replace("@@GNINA_ARGS@@", " ".join(words))


def _engine_param_lines(engine_id: str, params: Dict[str, Any], command: Optional[List[str]], seeds: Any) -> str:
    lines = [f"# engine {engine_id}: every effective parameter of the screen (I15, HT12)"]
    for key in sorted(params):
        lines.append(f"#   {key} = {params[key]!r}")
    if seeds:
        lines.append(f"#   planned seeds: {seeds}")
    if command:
        lines.append("#   recorded command line: " + " ".join(shlex.quote(str(c)) for c in command))
    return "\n".join(lines) + "\n"


def _band_lines(engine_id: str, engine: Dict[str, Any]) -> str:
    """What the screen ran in each band of free bonds when the Plan had different values per band (`engines[].bucket_params`): the lines that say it, and
    that the stage below runs one set of values for every molecule, which is not the screen's own."""
    bounds = [int(b) for b in engine.get("bucket_bounds") or []]
    lines = [f"#   {engine_id} ran different values for each band of free bonds; the stage below runs the values listed above for every molecule,",
             "#   so it does not reproduce those bands (run the molecules of each band with its own values to do so):"]
    for key, values in sorted((engine.get("bucket_params") or {}).items(), key=lambda item: int(item[0])):
        i = int(key)
        band = f"up to {bounds[0]} free bonds" if i == 0 and bounds else (f"{bounds[i - 1] + 1} to {bounds[i]}" if 0 < i < len(bounds)
                                                                           else f"{bounds[-1] + 1} or more" if bounds else f"band {i}")
        lines.append(f"#     {band}: " + ", ".join(f"{k} = {values[k]!r}" for k in sorted(values)))
    return "\n".join(lines) + "\n"


# Parameters that name a file on the server: a script cannot carry it, so it would run another screen than the one it claims to reproduce.
_NOT_CARRIED = (
    ("maps_fld", None, "This screen used supplied AutoGrid maps. Export the grid maps and raw engine outputs for its audit."),
    ("flexres", "autodock-gpu", "This screen used flexible receptor residues from a file, which the script cannot carry. "
                                "Export the grid maps and raw engine outputs for its audit."),
    ("autobox_ligand", "gnina", "This screen placed GNINA's box with a reference ligand file, which the script cannot carry. "
                                "Export the raw engine outputs for its audit."),
    ("flexdist_ligand", "gnina", "This screen chose GNINA's flexible receptor residues with a reference ligand file, which the script "
                                 "cannot carry. Export the raw engine outputs for its audit."),
)


def script_unavailable_reason(run: Dict[str, Any]) -> Optional[str]:
    for engine in (run.get("config") or {}).get("engines", []):
        params = engine.get("params") or {}
        for key, engine_id, reason in _NOT_CARRIED:
            if params.get(key) and engine_id in (None, engine.get("engine_id")):
                return reason
    return None


def _receptor_name(raw: Any) -> str:
    """The file name of a receptor path, whichever separators the server's system uses (never the folders above it)."""
    return re.split(r"[\\/]", str(raw or "").strip())[-1] or "receptor.pdb"


def run_script_config(run: Dict[str, Any], library: str, workdir: str, receptor: Optional[str] = None) -> Dict[str, Any]:
    """The script configuration behind a stored run: the box, the receptor, every AutoDock-GPU parameter, the planned
    seed, the flexibility options; other engines become stages or documented sections (API_CONTRACT 8.15).

    `receptor` is the name the script reads the receptor by (the export zip bundles the file as `inputs/<name>`); without it the
    file name of the screen's receptor is used, relative, so no folder of the server is written into the script."""
    from .record import redact
    config = run.get("config") or {}
    meta = run.get("meta") or {}
    engines = {e["engine_id"]: e for e in config.get("engines", []) if isinstance(e, dict)}
    if not engines:
        raise ValueError("this screen recorded no engine: there is nothing to reproduce")
    box = config.get("box") or {}
    if not box.get("center") or not box.get("size"):
        raise ValueError("this screen has no search box recorded: a blind screen cannot be exported as a script")
    adg = engines.get("autodock-gpu")
    params = dict((adg or {}).get("params") or {})
    seeds = meta.get("seeds") or {}
    planned = [s for e in engines.values() for s in (e.get("seeds") or [])]
    recorded = [v.get("value") for v in seeds.values() if isinstance(v, dict) and v.get("value") is not None]
    seed = _first(params.get("seed"), (seeds.get("autodock-gpu") or {}).get("value"), ((adg or {}).get("seeds") or [None])[0]) if adg else None
    if seed is None:
        seed = (planned + recorded + [42])[0]
    from .plan.planner import conformer_seed_of
    record = run.get("record") if isinstance(run.get("record"), dict) else {}
    shape_seed = ((record.get("plan") or {}).get("molecules") or {}).get("shape_seed")
    out: Dict[str, Any] = {"workdir": workdir, "receptor": receptor or _receptor_name(config.get("receptor")), "library": library,
                           "grid_center": list(box["center"]), "grid_size": list(box["size"]),
                           "grid_spacing": config.get("grid_spacing", 0.375), "ph": config.get("ph", 7.4), "seed": int(seed),
                           "conformer_seed": conformer_seed_of(config.get("conformer_seed"), shape_seed),              # as the runner starts a screen (api/runs.py)
                           "flexibility": config.get("flexibility"), "want_sdf": "gnina" in engines,
                           "autodock_gpu": adg is not None, "gnina": "gnina" in engines}
    if adg is not None:                                                  # only an AutoDock-GPU screen has its stages and its parameters
        out["nrun"] = params.get("nrun", 20)
        out["device"] = "all" if params.get("all_devices") else params.get("device", 1)
        for key in _ADG_KEYS:
            if params.get(key) is not None:
                out[key] = params[key]
    tools = ["RDKit + Meeko"] + (["AutoGrid4", "AutoDock-GPU"] if adg is not None else []) + (["GNINA"] if "gnina" in engines else [])
    header = ["# Generated by Ligandry from the stored plan of screen %r (%s)" % (run.get("name"), run.get("id")),
              f"# plan_hash {run.get('plan_hash') or ((run.get('record') or {}).get('plan_hash') if isinstance(run.get('record'), dict) else '') or 'none'}",
              f"# Needs the tools Ligandry installed ({', '.join(tools)})" + ("; the limits are re-checked here:" if adg is not None else ".")]
    if adg is not None:
        header.append("#   AutoDock-GPU refuses a molecule over its own torsion or atom limit and says so in its output (kept per molecule).")
    commands = meta.get("commands") or {}
    for eid, e in engines.items():
        header.append(_engine_param_lines(eid, e.get("params") or {}, commands.get(eid), e.get("seeds")).rstrip("\n"))
        if e.get("bucket_params"):
            header.append(_band_lines(eid, e).rstrip("\n"))
    extra_stages = ""
    if "gnina" in engines:
        extra_stages += _gnina_stage(engines["gnina"], box, seeds, (config.get("reads_file") or {}).get("gnina") == "pdbqt")
    for eid in engines:
        if eid not in ("autodock-gpu", "gnina"):
            extra_stages += (f"\n# ---- {eid}: not exported as a stage in this version; its effective parameters are listed in the header "
                             f"and its recorded command line is above. ----\n")
    out["header"] = redact("\n".join(header)) + "\n"                    # the recorded command lines name the server's folders
    out["stage_code"] = extra_stages                                     # the server's own script for the other engines: handed to the generator, not read from a config
    return out


def generate_run_script(run: Dict[str, Any], fmt: str = "bash", flavor: str = "ligandry", library: str = "library.smi",
                        workdir: str = "./ligandry_run", receptor: Optional[str] = None) -> str:
    """A standalone script that reproduces a stored screen for every selected engine with every effective parameter."""
    if reason := script_unavailable_reason(run):
        raise ValueError(reason)
    config = run_script_config(run, library, workdir, receptor)
    make = generate_bash_script if fmt == "bash" else generate_slurm_script
    script = make(config, flavor, stage_code=config.get("stage_code", ""))
    lines = script.split("\n")
    cut = 1
    while cut < len(lines) and lines[cut].startswith("#SBATCH"):      # SLURM reads its directives before any other line
        cut += 1
    return "\n".join(lines[:cut]) + "\n" + config["header"] + "\n".join(lines[cut:])
