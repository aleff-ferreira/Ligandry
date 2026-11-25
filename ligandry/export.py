"""Standalone bash and SLURM scripts that reproduce a screening without Ligandry (the plan's "SLURM or bash export").

Two standalone pipeline flavours:

  "ligandry"  receptor -> AutoGrid4 maps -> ligands (RDKit + Meeko) -> AutoDock-GPU in batch mode -> results.csv.
              The Meeko ligand worker and the DLG parser are embedded in the script, so the cluster only needs the
              tools themselves (RDKit/Meeko, AutoGrid4, AutoDock-GPU, PDB2PQR for receptors without hydrogens).
  "thesis"    the seven-stage peptide pipeline of the thesis (seqkit, S4PRED, MODPEP, Open Babel GAFF, MGLTools,
              AutoGrid4, AutoDock-GPU), for sites that have those tools.

Every value is validated or shell-quoted; tool locations default to names on PATH and can be overridden from the
environment (`AUTODOCK_GPU=/opt/ad/autodock_gpu ./pipeline_run.sh`) instead of being baked in.
"""

from __future__ import annotations

import json
import math
import re
import shlex
from pathlib import Path
from typing import Any, Dict, List, Tuple

FLAVORS = ("ligandry", "thesis")
_HERE = Path(__file__).parent


def _sh(value: Any) -> str:
    """One shell word: single-lined and quoted."""
    return shlex.quote(str(value).replace("\r", " ").replace("\n", " ").strip())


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


# ---------------------------------------------------------------------------------------------------
LIGANDRY = r"""#!/usr/bin/env bash
# =============================================================================================
# Ligandry pipeline export: receptor -> AutoGrid4 maps -> ligands (RDKit + Meeko) -> AutoDock-GPU (batch mode)
# Needs: python3 with rdkit + meeko, mk_prepare_receptor.py, autogrid4, autodock_gpu (and pdb2pqr when the receptor
# has no hydrogens). Override tool locations from the environment, e.g.  AUTODOCK_GPU=/opt/ad/autodock_gpu ./run.sh
# =============================================================================================
set -euo pipefail

WORKDIR=@@WORKDIR@@
RECEPTOR=@@RECEPTOR@@
LIBRARY=@@LIBRARY@@
GRID_CENTER="@@CENTER@@"           # angstrom
GRID_NPTS="@@NPTS@@"               # AutoGrid intervals (even); the box is NPTS * SPACING angstrom
SPACING=@@SPACING@@
NRUN=@@NRUN@@
DEVICE=@@DEVICE@@                  # AutoDock-GPU --devnum: 1, 2, ... or all
SEED=@@SEED@@
PH=@@PH@@

PYTHON="${PYTHON:-python3}"
MK_PREPARE_RECEPTOR="${MK_PREPARE_RECEPTOR:-mk_prepare_receptor.py}"
PDB2PQR="${PDB2PQR:-pdb2pqr}"
AUTOGRID4="${AUTOGRID4:-autogrid4}"
AUTODOCK_GPU="${AUTODOCK_GPU:-autodock_gpu}"

mkdir -p "$WORKDIR"/receptor "$WORKDIR"/prep "$WORKDIR"/ligands "$WORKDIR"/grid "$WORKDIR"/docking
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
"$PYTHON" - "$LIBRARY" "$WORKDIR/ligands" "$SEED" > prep/job.json <<'PY'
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
(cd docking && "$AUTODOCK_GPU" --filelist filelist.txt --nrun "$NRUN" --devnum "$DEVICE" --seed "$SEED" --gbest 1 --xmloutput 0 @@AD_EXTRA@@)

# ---- 5. results ---------------------------------------------------------------------------------------------
echo "[5/5] Results" | tee -a summary.txt
cat > prep/dlg.py <<'LIGANDRY_DLG_PARSER'
@@DLG@@
LIGANDRY_DLG_PARSER
"$PYTHON" - <<'PY' | tee -a summary.txt
import csv, sys
from pathlib import Path
sys.path.insert(0, "prep")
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
    w.writerows(rows)
print(f"{len(rows)} docked ligand(s); best first:")
for row in rows[:10]:
    print(f"  {row[0]:<24} {row[1]:>8.2f} kcal/mol   Ki {row[2]}")
PY
echo "Done $(date). Results: $WORKDIR/results.csv" | tee -a summary.txt
@@EXTRA_STAGES@@"""


def _ligandry_script(config: Dict[str, Any]) -> str:
    center = _triple(config.get("grid_center", config.get("center")), "grid_center")
    spacing = float(config.get("grid_spacing", 0.375))
    if "grid_npts" in config:
        npts = tuple(int(round(v)) for v in _triple(config["grid_npts"], "grid_npts"))
    else:                                                          # a box in angstrom, like the API's `box.size`
        size = _triple(config.get("grid_size", config.get("size")), "grid_size")
        npts = tuple(max(2, 2 * math.ceil(s / spacing / 2)) for s in size)
    extra: List[str] = []
    if not config.get("heuristics", True):
        extra += ["--heuristics", "0", "--nev", str(int(config.get("nev", 2500000))), "--ngen", str(int(config.get("ngen", 42000)))]
    if config.get("lsmet"):
        if config["lsmet"] not in ("ad", "sw", "sd", "fire"):
            raise ValueError("lsmet must be ad, sw, sd or fire")
        extra += ["--lsmet", config["lsmet"]]
    device = str(config.get("device", "all"))
    if device != "all":
        device = str(int(device))
    for flag in ("heurmax", "asfreq", "stopstd", "psize", "lsit", "rmstol"):
        if config.get(flag) is not None:
            extra += [f"--{flag}", str(float(config[flag]) if flag in ("stopstd", "rmstol") else int(config[flag]))]
    if config.get("autostop") is False:
        extra += ["--autostop", "0"]
    flex = config.get("flexibility")
    if flex is not None and not isinstance(flex, dict):
        raise ValueError("flexibility must be an object")
    formats = ["pdbqt"] + (["sdf"] if config.get("want_sdf") else [])
    return _fill(LIGANDRY, {
        "WORKDIR": _sh(config["workdir"]), "RECEPTOR": _sh(config["receptor"]), "LIBRARY": _sh(config["library"]),
        "CENTER": "%g %g %g" % center, "NPTS": "%d %d %d" % npts, "SPACING": f"{spacing:g}",
        "NRUN": str(int(config.get("nrun", 20))), "DEVICE": _sh(device), "SEED": str(int(config.get("seed", 42))),
        "PH": f"{float(config.get('ph', 7.4)):g}", "AD_EXTRA": " ".join(shlex.quote(e) for e in extra),
        "FLEX_JSON": repr(json.dumps(flex, sort_keys=True)), "FORMATS": json.dumps(formats),
        "EXTRA_STAGES": str(config.get("extra_stages") or ""),
        "WORKER": _embed(_HERE / "prep" / "meeko_worker.py", "LIGANDRY_MEEKO_WORKER"),
        "DLG": _embed(_HERE / "dlg.py", "LIGANDRY_DLG_PARSER")})


# ---------------------------------------------------------------------------------------------------
THESIS = r"""#!/usr/bin/env bash
# =============================================================================================
# PEPTIDE VIRTUAL SCREENING PIPELINE (thesis methodology), exported by Ligandry
# Seven stages: seqkit -> S4PRED -> MODPEP -> Open Babel (GAFF) -> MGLTools ligand PDBQT -> receptor + AutoGrid4
# -> AutoDock-GPU. Tool locations come from the environment, e.g.  MGLDIR=/opt/mgltools ./pipeline_run.sh
# =============================================================================================
set -euo pipefail

WORKING=@@WORKDIR@@
FASTA_PEPTIDES=@@LIBRARY@@
RECEPTOR=@@RECEPTOR@@
CONTROL=@@CONTROL@@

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
RECEPTOR_NAME=$(basename "$RECEPTOR" .pdb)
"$PYSH" "$PREC" -r "$RECEPTOR" -A bonds_hydrogens -U nphs_lps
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


def _thesis_script(config: Dict[str, Any]) -> str:
    center = _triple(config.get("grid_center", "58.99,58.47,49.19"), "grid_center")
    npts = tuple(int(round(v)) for v in _triple(config.get("grid_npts", "80,70,70"), "grid_npts"))
    return _fill(THESIS, {
        "WORKDIR": _sh(config["workdir"]), "LIBRARY": _sh(config["library"]), "RECEPTOR": _sh(config["receptor"]),
        "CONTROL": _sh(config.get("control", "")),
        "JOBS": str(int(config.get("cpu_threads", 64))), "NUMMOD": str(int(config.get("nummod", 1))),
        "NRUN": str(int(config.get("nrun", 20))), "NEV": str(int(config.get("nev", 2500000))),
        "NGEN": str(int(config.get("ngen", 42000))),
        "CENTER": _sh("%g,%g,%g" % center), "NPTS": _sh("%d,%d,%d" % npts),
        "SPACING": f"{float(config.get('grid_spacing', 0.375)):g}",
        "LIGAND_TYPES": _sh(config.get("ligand_types", "A,C,HD,N,NA,OA,SA,S"))})


# ---------------------------------------------------------------------------------------------------
def generate_bash_script(config: Dict[str, Any], flavor: str = "ligandry") -> str:
    """A standalone bash pipeline for `config` (workdir, receptor, library, grid_center, grid_size or grid_npts, ...)."""
    if flavor not in FLAVORS:
        raise ValueError(f"flavor must be one of {FLAVORS}")
    return _ligandry_script(config) if flavor == "ligandry" else _thesis_script(config)


def generate_slurm_script(config: Dict[str, Any], flavor: str = "ligandry") -> str:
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
    body = generate_bash_script(config, flavor)
    return header + body.split("\n", 1)[1]


# ---------------------------------------------------------------------------------------------------
GNINA_STAGE = r"""
# ---- 6. GNINA (every effective parameter of the screen; the CNN re-scores the Vina poses) -------------------
GNINA="${GNINA:-gnina}"
echo "[6] GNINA" | tee -a summary.txt
mkdir -p docking/gnina
for f in "$WORKDIR"/ligands/*.@@GNINA_INPUT@@; do
  name=$(basename "$f" .@@GNINA_INPUT@@)
  "$GNINA" -r "$RECEPTOR_PDB_FOR_GNINA" -l "$f" --center_x @@CX@@ --center_y @@CY@@ --center_z @@CZ@@ \
      --size_x @@SX@@ --size_y @@SY@@ --size_z @@SZ@@ @@GNINA_EXTRA@@ -o "docking/gnina/$name.sdf.gz" \
      > "docking/gnina/$name.log" 2>&1 || echo "  gnina failed for $name (see docking/gnina/$name.log)" | tee -a summary.txt
done
"""


def _engine_param_lines(engine_id: str, params: Dict[str, Any], command: Optional[List[str]], seeds: Any) -> str:
    lines = [f"# engine {engine_id}: every effective parameter of the screen (I15, HT12)"]
    for key in sorted(params):
        lines.append(f"#   {key} = {params[key]!r}")
    if seeds:
        lines.append(f"#   planned seeds: {seeds}")
    if command:
        lines.append("#   recorded command line: " + " ".join(shlex.quote(str(c)) for c in command))
    return "\n".join(lines) + "\n"


def script_unavailable_reason(run: Dict[str, Any]) -> Optional[str]:
    for engine in (run.get("config") or {}).get("engines", []):
        if (engine.get("params") or {}).get("maps_fld"):
            return "This screen used supplied AutoGrid maps. Export the grid maps and raw engine outputs for its audit."
    return None


def run_script_config(run: Dict[str, Any], library: str, workdir: str) -> Dict[str, Any]:
    """The script configuration behind a stored run: the box, the receptor, every AutoDock-GPU parameter, the planned
    seed, the flexibility options; other engines become stages or documented sections (API_CONTRACT 8.15)."""
    config = run.get("config") or {}
    meta = run.get("meta") or {}
    engines = {e["engine_id"]: e for e in config.get("engines", []) if isinstance(e, dict)}
    box = config.get("box") or {}
    if not box.get("center") or not box.get("size"):
        raise ValueError("this screen has no search box recorded: a blind screen cannot be exported as a script")
    adg = engines.get("autodock-gpu") or (next(iter(engines.values()), {}) if engines else {})
    params = dict(adg.get("params") or {})
    seeds = meta.get("seeds") or {}
    planned = [s for e in engines.values() for s in (e.get("seeds") or [])]
    recorded = [v.get("value") for v in seeds.values() if isinstance(v, dict) and v.get("value") is not None]
    seed = params.get("seed") or (seeds.get("autodock-gpu") or {}).get("value") or (adg.get("seeds") or [None])[0] or (planned + recorded + [42])[0]
    out: Dict[str, Any] = {"workdir": workdir, "receptor": config.get("receptor") or "receptor.pdb", "library": library,
                           "grid_center": list(box["center"]), "grid_size": list(box["size"]),
                           "grid_spacing": config.get("grid_spacing", 0.375), "ph": config.get("ph", 7.4), "seed": int(seed),
                           "nrun": params.get("nrun", 20), "device": params.get("device", "all") if not params.get("all_devices") else "all",
                           "flexibility": config.get("flexibility"), "want_sdf": "gnina" in engines}
    for key in ("lsmet", "heuristics", "nev", "ngen", "heurmax", "asfreq", "stopstd", "psize", "lsit", "rmstol", "autostop"):
        if params.get(key) is not None:
            out[key] = params[key]
    header = ["# Generated by Ligandry from the stored plan of screen %r (%s)" % (run.get("name"), run.get("id")),
              f"# plan_hash {run.get('plan_hash') or ((run.get('record') or {}).get('plan_hash') if isinstance(run.get('record'), dict) else '') or 'none'}",
              "# Needs the tools Ligandry installed (RDKit + Meeko, AutoGrid4, AutoDock-GPU, GNINA when used); the limits are re-checked here:",
              "#   AutoDock-GPU refuses a molecule over its own torsion or atom limit and says so in its output (kept per molecule)."]
    commands = meta.get("commands") or {}
    for eid, e in engines.items():
        header.append(_engine_param_lines(eid, e.get("params") or {}, commands.get(eid), e.get("seeds")).rstrip("\n"))
    extra_stages = ""
    if "gnina" in engines:
        gp = dict(engines["gnina"].get("params") or {})
        gseed = gp.get("seed") or (seeds.get("gnina") or {}).get("value")
        gextra = []
        for key in ("exhaustiveness", "num_modes", "cnn_scoring", "cnn", "cpu"):
            if gp.get(key) is not None:
                gextra += [f"--{key}", str(gp[key])]
        if gseed is not None:
            gextra += ["--seed", str(int(gseed))]
        cx, cy, cz = (float(v) for v in box["center"])
        sx, sy, sz = (float(v) for v in box["size"])
        reads_pdbqt = (config.get("reads_file") or {}).get("gnina") == "pdbqt"
        stage = GNINA_STAGE.replace("@@GNINA_INPUT@@", "pdbqt" if reads_pdbqt else "sdf")
        for key, value in (("@@CX@@", cx), ("@@CY@@", cy), ("@@CZ@@", cz), ("@@SX@@", sx), ("@@SY@@", sy), ("@@SZ@@", sz)):
            stage = stage.replace(key, f"{value:g}")
        stage = stage.replace("@@GNINA_EXTRA@@", " ".join(shlex.quote(x) for x in gextra))
        stage = stage.replace("$RECEPTOR_PDB_FOR_GNINA", '"${RECEPTOR_PDB:-$RECEPTOR}"')
        extra_stages += stage
    for eid in engines:
        if eid not in ("autodock-gpu", "gnina"):
            extra_stages += (f"\n# ---- {eid}: not exported as a stage in this version; its effective parameters are listed in the header "
                             f"and its recorded command line is above. ----\n")
    out["header"] = "\n".join(header) + "\n"
    out["extra_stages"] = extra_stages
    return out


def generate_run_script(run: Dict[str, Any], fmt: str = "bash", flavor: str = "ligandry", library: str = "library.smi",
                        workdir: str = "./ligandry_run") -> str:
    """A standalone script that reproduces a stored screen for every selected engine with every effective parameter."""
    if reason := script_unavailable_reason(run):
        raise ValueError(reason)
    config = run_script_config(run, library, workdir)
    make = generate_bash_script if fmt == "bash" else generate_slurm_script
    script = make(config, flavor)
    lines = script.split("\n")
    cut = 1
    while cut < len(lines) and lines[cut].startswith("#SBATCH"):      # SLURM reads its directives before any other line
        cut += 1
    return "\n".join(lines[:cut]) + "\n" + config["header"] + "\n".join(lines[cut:])
