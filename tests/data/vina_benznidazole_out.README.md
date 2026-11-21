`vina_benznidazole_out.pdbqt.gz`: the real output of **AutoDock Vina 1.2.7** (CPU, the Python bindings from PyPI: wheel
`vina-1.2.7-cp312-cp312-manylinux_2_17_x86_64.manylinux2014_x86_64.whl`, sha256 `a6e46560e50e693fb29883b82be8d9a4d74207b4464cfedf2bd5235192f4eb3d`,
checked against the checksum PyPI publishes) on this machine, for the prepared PDBQT `benznidazole_prepared.pdbqt` against
`receptor_fragment.pdbqt`, box centre 67.36 82.44 109.1, size 22.5, `sf_name='vina'`, seed 1, exhaustiveness 8, nine poses (best -5.136
kcal/mol). It is the first Vina output of any kind in the repository, and it settles two things the code had only assumed:

* **Vina keeps the Meeko `REMARK` lines.** Every `MODEL` carries `REMARK SMILES`, both `REMARK SMILES IDX` lines and `REMARK H PARENT`, after its own
  `REMARK VINA RESULT` / `INTER + INTRA` / `INTER` / `INTRA` / `UNBOUND` lines. That is what the pose worker needs to rebuild the molecule (bond
  orders, hydrogens) and what ties a pose's atoms to the prepared file.
* **Vina writes the atoms of the file it was given in its order** (serials 1 to 21, the same names, types and `ROOT` / `BRANCH` structure), so the
  prepared PDBQT and each pose are tied through `REMARK SMILES IDX`, exactly as for an AutoDock-GPU DLG.

Through the product's own code (`tests/test_frozen_check.py`, `tests/test_poses.py`): the real worker rebuilds all nine poses as SDF; the five free
bonds placed on each equal the BRANCH bonds of the model it came from, bond for bond; and the measured check holds the twelve frozen bonds of every
pose to 0.11 degrees or less while the free bonds turn, by up to 174 degrees. `vina_poses.json.gz` (in `atom_map/`) keeps the nine SDF poses so those
tests need no worker.

`atom_map/vina_more_out.json.gz` holds real Vina 1.2.7 output (five poses each, the same box and seed) for three more of the real Meeko preparations of
`atom_map/real_molecules.json.gz`, and `atom_map/vina_poses.json.gz` the poses as the worker rebuilds them (benznidazole's nine; two of each of these):

* **estradiol** (two free bonds, both to hydroxyl hydrogens): roles placed, free bonds equal the BRANCH bonds, twenty frozen bonds held to 0.09 degrees or less.
* **a 9-mer peptide** (91 atoms, 39 free bonds): the same, twenty frozen bonds held to 0.12 degrees or less, 33 or 34 of the 34 free bonds that can be read turned.
* **muscone**, a macrocycle (a ring opened at one bond, a `CG0` carbon and a `G0` glue pseudo-atom in the PDBQT): Vina 1.2.7 docks it and keeps the
  glue atoms; the 14 free bonds and the cut bond are placed, the free bonds equal the BRANCH bonds. It also **found a real defect**: the measured check
  read the PDBQT's type column two characters wide, so the `CG0` carbon became a "Cg" and the tie to the pose was refused. The column is read whole now
  (one shared AutoDock type table, `frozen_check.AD_ELEMENT`). Its two frozen bonds are terminal ones (a C=O and a methyl), so there is no angle to read
  and the check says `not measured` rather than `verified`: tied, and nothing to verify.

**What this is not:** AutoDock Vina-GPU 2.1, the engine Ligandry actually drives (`ligandry/engines/vina_gpu.py`), has never run on this
machine, which has no OpenCL runtime. It is a port of the same scoring function; whether its output file keeps the `REMARK` lines and the atom
order is *not* shown by this fixture. Regenerate the output with `atom_map/make_vina_output.py` (it needs the wheel above) and the poses with
`atom_map/make_vina_fixture.py`.
