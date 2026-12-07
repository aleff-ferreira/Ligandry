"""Real data of the NA-TZ tests: the SC-74020 hydroxamate control of the MMP-1 / MMP-2 study (tests/data/natz).

    sc74020_init.pdbqt                    the study's ligand (Meeko 0.8.0): sulfonamide N serial 25 and morpholine N serial 28 are typed NA
    1hov_m01_tz.gpf, 1hov_m01_tz.maps.fld the AutoDock4Zn grid of 1HOV model 1 (TZ among the receptor types, `nbp_r_eps 0.25 23.2135 12 6 NA TZ`)
    1hov_m01_tz_site.pdbqt                the real Zn and TZ records of its receptor and the protein atoms within 9 A of the catalytic zinc
    sc74020_1hov_m01_ref.pdb              the crystal pose of the ligand (residue I52 of 1HOV): two oxygens 2.1 A from the zinc
    sc74020_orig__s173.dlg.gz             AutoDock-GPU v1.6, 100 runs of the ligand as prepared, on that grid (seed 173)
    sc74020_morphN_as_N__s173.dlg.gz      the same with the morpholine N (serial 28) retyped from NA to N
    i52_orig.pdbqt                        the same compound as Ligandry's own preparation wrote it for the user's campaign (Data S10): sulfonamide N
                                          serial 25, morpholine N serial 38 (the atom numbers belong to the file, not to the compound)
    i52_m1_orig__s173.dlg.gz              AutoDock-GPU v1.6, 100 runs of that file on Ligandry's own 1HOV model 1 AD4Zn maps (Data S10, seed 173)
    i52_m1_both__s173.dlg.gz              the same with both nitrogens retyped from NA to N

The maps themselves are 3 MB each and are replaced by one-line files: only their names and the field's header are read.
"""

import gzip
import math
import re
import shutil
from pathlib import Path
from typing import Iterable, Optional

DATA = Path(__file__).parent / "data" / "natz"
STEM = "1hov_m01_tz"
LIGAND = DATA / "sc74020_init.pdbqt"
REFERENCE = DATA / "sc74020_1hov_m01_ref.pdb"
BOX = {"center": [5.367, 18.049, 21.566], "size": [27.0, 30.0, 29.25]}          # what the field's header says: 72 x 80 x 78 intervals at 0.375 A
TZ = (7.048, 22.621, 21.861)
ZINC = (5.247, 22.113, 21.156)                                                  # the catalytic zinc, 2.0 A from the TZ
SULFONAMIDE_N, MORPHOLINE_N = 25, 28
RETYPE_BOTH = [SULFONAMIDE_N, MORPHOLINE_N]
TYPES = ("A", "C", "HD", "N", "NA", "OA", "S", "SA")


def stage_maps(directory: Path, tz: bool = True, pair: bool = True, types: Optional[Iterable[str]] = None, parameter_file: bool = True,
               receptor: bool = True) -> Path:
    """The real field, parameter file and receptor excerpt in `directory`, with a one-line stand-in for every map the field names.

    `tz=False` takes the TZ atoms out of the parameter file's receptor types and out of the receptor, `pair=False` takes the NA-TZ line out of the
    parameter file, `types` keeps only those ligand types in the field, `parameter_file` and `receptor` leave those files out.
    """
    directory.mkdir(parents=True, exist_ok=True)
    fld = (DATA / f"{STEM}.maps.fld").read_text()
    if types is not None:
        keep = set(types)
        for t in set(TYPES) - keep:
            fld = re.sub(rf"(?m)^label={re.escape(t)}-affinity.*\n", "", fld)
            fld = re.sub(rf"(?m)^variable \d+ file={STEM}\.{re.escape(t)}\.map.*\n", "", fld)
    (directory / f"{STEM}.maps.fld").write_text(fld)
    for name in sorted(set(re.findall(r"\bfile=(\S+)", fld))):
        (directory / name).write_text("0\n")
    if parameter_file:
        gpf = (DATA / f"{STEM}.gpf").read_text()
        if not tz:
            gpf = gpf.replace(" TZ Zn", " Zn")
            gpf = "\n".join(l for l in gpf.splitlines() if not l.startswith("nbp_r_eps") or " TZ" not in l)
        if not pair:
            gpf = "\n".join(l for l in gpf.splitlines() if not (l.startswith("nbp_r_eps") and l.split()[-2:] == ["NA", "TZ"]))
        (directory / f"{STEM}.gpf").write_text(gpf + "\n")
    if receptor:
        text = (DATA / f"{STEM}_site.pdbqt").read_text()
        if not tz:
            text = "\n".join(l for l in text.splitlines() if l[77:].strip() != "TZ")
        (directory / f"{STEM}.pdbqt").write_text(text + "\n")
    return directory / f"{STEM}.maps.fld"


def stage_ligand(directory: Path, name: str = "sc74020_init", variant: Optional[str] = None) -> Path:
    """The real ligand file under `directory` (`variant="morphN"` retypes the morpholine N as the pilot did)."""
    directory.mkdir(parents=True, exist_ok=True)
    text = LIGAND.read_text()
    if variant == "morphN":
        lines = text.splitlines()
        lines = [l.rstrip()[:-2] + "N " if l.startswith("ATOM") and int(l[6:11]) == MORPHOLINE_N else l for l in lines]
        text = "\n".join(lines) + "\n"
    path = directory / f"{name}.pdbqt"
    path.write_text(text)
    return path


DLGS = {"orig": "sc74020_orig__s173.dlg.gz", "morphN": "sc74020_morphN_as_N__s173.dlg.gz",
        "i52_orig": "i52_m1_orig__s173.dlg.gz", "i52_both": "i52_m1_both__s173.dlg.gz"}


def unpack_dlg(name: str, directory: Path, as_name: Optional[str] = None) -> Path:
    """One of the real DLGs, unpacked: `orig` and `morphN` (the study's SC-74020 file, its morpholine N retyped) from the pilot on the other study's
    maps, `i52_orig` and `i52_both` (Ligandry's own I52 file as prepared, and with both nitrogens retyped) from Data S10 on Ligandry's 1HOV m1 maps."""
    source = DATA / DLGS[name]
    target = directory / (as_name or source.name[:-3])
    directory.mkdir(parents=True, exist_ok=True)
    with gzip.open(source, "rb") as handle, target.open("wb") as out:
        shutil.copyfileobj(handle, out)
    return target


def pdbqt_line(serial, name, x, y, z, kind, charge=0.0):
    return f"ATOM  {serial:5d} {name:>3}  UNL     1    {x:8.3f}{y:8.3f}{z:8.3f}  1.00  0.00    {charge:+6.3f} {kind:<2}"


def ring(kinds, hydrogens=()):
    """A flat six-membered ring (1.40 A bonds) with the given AutoDock types, ring atom i at angle 60 i degrees; `hydrogens` are ring positions
    that carry a polar hydrogen (HD)."""
    lines = []
    for i, kind in enumerate(kinds):
        a = math.radians(60 * i)
        lines.append(pdbqt_line(i + 1, kind[:1], 1.40 * math.cos(a), 1.40 * math.sin(a), 0.0, kind))
    for n, i in enumerate(hydrogens):
        a = math.radians(60 * i)
        lines.append(pdbqt_line(len(kinds) + 1 + n, "H", 2.41 * math.cos(a), 2.41 * math.sin(a), 0.0, "HD"))
    return "\n".join(lines) + "\n"
