`gnina_from_pdbqt_out.sdf.gz`: the real output of GNINA 1.3.3 on this machine for the prepared PDBQT `benznidazole_prepared.pdbqt`
(the file Ligandry hands GNINA when the flexibility settings differ from the defaults), against `receptor_fragment.pdb`, box centre
67.36 82.44 109.1, size 22.5, `--cnn_scoring rescore --exhaustiveness 8 --num_modes 9 --seed 1`. Nine poses, written by OpenBabel with an
**empty title line** (which `sdf_records` used to strip, moving the counts line up by one) and in the PDBQT's own atom order with its polar
hydrogen: the free bonds placed on any pose equal the BRANCH bonds of the PDBQT bond for bond. `gnina_benznidazole_out.sdf.gz`, by contrast,
came from an SDF input and has another atom order.
