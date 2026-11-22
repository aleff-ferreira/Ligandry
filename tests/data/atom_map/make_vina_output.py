"""Regenerates the real AutoDock Vina (CPU) outputs the tests use: `tests/data/vina_benznidazole_out.pdbqt.gz` (the prepared PDBQT of benznidazole, nine poses)
and `tests/data/atom_map/vina_more_out.json.gz` (a steroid, a macrocycle with a cut bond and glue atoms, and a 9-mer peptide of 39 free bonds, five poses
each; they come from `real_molecules.json.gz`, the real Meeko preparations). The peptide takes a few minutes.

Needs the real Vina Python bindings, which are not a dependency of Ligandry (the product's Vina engine is the OpenCL port, Vina-GPU, which
needs a GPU runtime this machine does not have). The wheel the fixture was made with is `vina-1.2.7-cp312-cp312-manylinux_2_17_x86_64.
manylinux2014_x86_64.whl` from PyPI (published by the AutoDock Vina authors at the Scripps Research Institute), sha256
`a6e46560e50e693fb29883b82be8d9a4d74207b4464cfedf2bd5235192f4eb3d`. Download it into a folder of its own, check that checksum, unpack it
with `pip install --no-deps --target <vina-site> <wheel>`, and run, with a Python 3.12 that has numpy (`<numpy-site>` holds one):

    python3.12 -I tests/data/atom_map/make_vina_output.py <vina-site> <numpy-site>

(`-I` keeps the interpreter from picking up anything from the current folder; the two folders are put on the path by the script.)
The box, the seed and the number of poses are the ones of the GNINA and AutoDock-GPU fixtures, so the three engines' poses are of the
same problem. Run again on the machine that made them (seed 1, the same wheel; about five minutes, almost all of it the peptide) all four
outputs came out byte for byte the same as the committed files. Vina's threads make no promise across machines, so the files are kept as
fixtures because they are real output, not because they can be reproduced anywhere.
"""
import gzip
import io
import json
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
DATA = ROOT / "tests" / "data"
CENTER, SIZE, SEED, EXHAUSTIVENESS, POSES = [67.36, 82.44, 109.1], [22.5, 22.5, 22.5], 1, 8, 9
MORE = ("estradiol", "muscone", "pep9_KLVFFAEDV")
MORE_POSES = 5


def gz(data: bytes) -> bytes:
    buffer = io.BytesIO()
    with gzip.GzipFile(fileobj=buffer, mode="wb", compresslevel=9, mtime=0) as handle:      # mtime 0: the same bytes every time
        handle.write(data)
    return buffer.getvalue()


def dock(Vina, ligand: str, poses: int) -> str:
    """The PDBQT text Vina writes for `poses` poses of the ligand file `ligand` in the fixtures' receptor and box."""
    v = Vina(sf_name="vina", seed=SEED, verbosity=1)
    v.set_receptor(str(DATA / "receptor_fragment.pdbqt"))
    v.set_ligand_from_file(ligand)
    v.compute_vina_maps(center=CENTER, box_size=SIZE)
    v.dock(exhaustiveness=EXHAUSTIVENESS, n_poses=poses)
    with tempfile.TemporaryDirectory() as folder:
        written = Path(folder) / "out.pdbqt"
        v.write_poses(str(written), n_poses=poses, overwrite=True)
        return written.read_text()


def main(vina_site: str, numpy_site: str) -> None:
    sys.path[:0] = [numpy_site, vina_site]
    from vina import Vina

    out = DATA / "vina_benznidazole_out.pdbqt.gz"
    out.write_bytes(gz(dock(Vina, str(DATA / "benznidazole_prepared.pdbqt"), POSES).encode()))
    print(out, "written;", POSES, "poses")
    real = json.loads(gzip.open(DATA / "atom_map" / "real_molecules.json.gz", "rt").read())["molecules"]
    outputs = {}
    with tempfile.TemporaryDirectory() as folder:
        for name in MORE:
            ligand = Path(folder) / f"{name}.pdbqt"
            ligand.write_text(real[name]["pdbqt"])
            outputs[name] = dock(Vina, str(ligand), MORE_POSES)
            print(name, "docked")
    about = ("Real AutoDock Vina 1.2.7 (CPU) output, five poses each, for three more of the real Meeko-prepared molecules of real_molecules.json.gz "
             "(a steroid, a macrocycle with a cut bond and glue atoms, a 9-mer peptide with 39 free bonds), docked into the box of the benznidazole "
             "fixture (see ../vina_benznidazole_out.README.md).")
    (DATA / "atom_map" / "vina_more_out.json.gz").write_bytes(gz(json.dumps({"_about": about, "outputs": outputs}, separators=(",", ":")).encode()))


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit(__doc__)
    main(*sys.argv[1:])
