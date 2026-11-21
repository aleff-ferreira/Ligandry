// The physical-validity report of poses (contract 9.6): one passing pose, one pose that fails a check, an engine that is not applicable,
// and the published reference numbers read from the repository's own generated file, so the fake API can never quote a number the data do not give.
import { readFileSync } from 'node:fs';

const ORDER = [
  ['loaded', 'chemistry'], ['sanitization', 'chemistry'], ['molecular_formula', 'chemistry'], ['molecular_bonds', 'chemistry'],
  ['tetrahedral_chirality', 'chemistry'], ['double_bond_stereochemistry', 'chemistry'],
  ['bond_lengths', 'intramolecular'], ['bond_angles', 'intramolecular'], ['aromatic_ring_flatness', 'intramolecular'],
  ['double_bond_flatness', 'intramolecular'], ['internal_steric_clash', 'intramolecular'], ['internal_energy', 'intramolecular'],
  ['minimum_distance_to_protein', 'intermolecular'], ['minimum_distance_to_organic_cofactors', 'intermolecular'],
  ['minimum_distance_to_inorganic_cofactors', 'intermolecular'], ['volume_overlap_with_protein', 'intermolecular'],
  ['volume_overlap_with_organic_cofactors', 'intermolecular'], ['volume_overlap_with_inorganic_cofactors', 'intermolecular'],
];
const THRESHOLDS = {
  bond_lengths: { lower_factor: 0.75, upper_factor: 1.25 }, bond_angles: { lower_factor: 0.75, upper_factor: 1.25 },
  internal_steric_clash: { min_relative_distance: 0.7 }, aromatic_ring_flatness: { max_deviation_A: 0.25 },
  double_bond_flatness: { max_deviation_A: 0.25 }, internal_energy: { max_ratio: 100, conformers: 50 },
  minimum_distance_to_protein: { min_relative_distance: 0.75, radii: 'van der Waals' },
  minimum_distance_to_organic_cofactors: { min_relative_distance: 0.75, radii: 'van der Waals' },
  minimum_distance_to_inorganic_cofactors: { min_relative_distance: 0.75, radii: 'covalent' },
  volume_overlap_with_protein: { max_overlap_percent: 7.5, vdw_scale: 0.8 },
  volume_overlap_with_organic_cofactors: { max_overlap_percent: 7.5, vdw_scale: 0.8 },
  volume_overlap_with_inorganic_cofactors: { max_overlap_percent: 7.5, vdw_scale: 0.5 },
};
const NO_COFACTOR = 'no such atoms in the receptor the engines read';
const DETAIL = {
  bond_lengths: { outliers: 0, of: 26, shortest_relative: 0.944, longest_relative: 1.041 },
  aromatic_ring_flatness: { rings: 1, max_deviation_A: 0.005 },
  internal_steric_clash: { clashes: 0, of: 237, shortest_relative: 0.978 },
  internal_energy: { ratio: 1.632, pose_energy: 100.13, reference_energy: 61.35 },
  minimum_distance_to_protein: { closest_A: 2.527, relative: 0.802, pairs_in_clash: 0, ligand_atom: 8, protein_atom: 309, ligand_element: 'O', protein_element: 'N' },
  volume_overlap_with_protein: { overlap_percent: 1.975 },
};

function checks(overrides = {}) {
  return ORDER.map(([id, group]) => {
    const base = { id, group, state: 'pass' };
    if (DETAIL[id]) base.detail = DETAIL[id];
    if (THRESHOLDS[id]) base.threshold = THRESHOLDS[id];
    if (id === 'bond_angles') base.detail = { outliers: 0, of: 37, most_extreme_relative: 1.053 };
    if (id === 'double_bond_flatness') Object.assign(base, { state: 'not_applicable', reason: 'no C=C double bond to check', detail: undefined });
    if (id.endsWith('organic_cofactors') || id.endsWith('inorganic_cofactors')) Object.assign(base, { state: 'not_applicable', reason: NO_COFACTOR, detail: undefined });
    return { ...base, ...(overrides[id] ?? {}) };
  });
}

function pose(id, n, outcome, list, extra = {}) {
  const failed = list.filter((c) => c.state === 'fail').map((c) => c.id);
  const count = (s) => list.filter((c) => c.state === s).length;
  return {
    state: 'value', pose_id: id, index: n, is_best: true, is_engine_top: true, url: `/api/runs/x/poses/${id}/validity`,
    outcome, in_contact: true, of: 18, passed: count('pass'), failed: failed.length, not_applicable: count('not_applicable'), not_evaluated: count('not_evaluated'),
    failed_checks: failed, failed_count: { state: failed.length ? 'value' : 'zero', ...(failed.length ? { value: failed.length } : { value: 0 }), unit: 'of 18 checks', direction: 'lower_better', basis: 'validity:posebusters-0.6.5' },
    checks: list, added_checks: [
      { id: 'inchi_convertible', group: 'chemistry', state: 'pass' }, { id: 'all_atoms_connected', group: 'chemistry', state: 'pass' },
      { id: 'no_radicals', group: 'chemistry', state: 'pass' }, { id: 'non_aromatic_ring_non_flatness', group: 'intramolecular', state: 'pass' },
      { id: 'protein_ligand_maximum_distance', group: 'intermolecular', state: 'pass' },
      { id: 'minimum_distance_to_waters', group: 'intermolecular', state: 'not_applicable', reason: NO_COFACTOR },
      { id: 'volume_overlap_with_waters', group: 'intermolecular', state: 'not_applicable', reason: NO_COFACTOR },
    ],
    computed_at: '2026-11-20T21:00:00Z', cached: false, tool: { name: 'PoseBusters', version: '0.6.5', rdkit: '2026.09.2', preset: 'redock without the RMSD module' },
    planned: { source: 'prepared_pdbqt_smiles', how: 'smiles' }, inputs: { receptor_sha256: 'ab'.repeat(32), pose_sha256: 'cd'.repeat(32), receptor: 'prepared PDBQT', cofactor_atoms: 0 }, ...extra,
  };
}

export function validityDoc(sc, id, ligand, scope = 'top') {
  const passing = pose(`${ligand}-1`, 1, 'passes', checks());
  const failing = pose(`${ligand}-2`, 1, 'fails', checks({ bond_angles: { state: 'fail', detail: { outliers: 1, of: 28, most_extreme_relative: 1.31 } } }));
  return {
    ligand, diagnostic: true,
    paper: { authors: 'Buttenschoen M, Morris GM, Deane CM', title: 'PoseBusters: AI-based docking methods fail to generate physically valid poses or generalise to novel sequences', journal: 'Chem Sci 2024;15(9):3130-3139', doi: '10.1039/d3sc04185a' },
    tool: passing.tool, thresholds: THRESHOLDS, planned: passing.planned,
    receptor: { source: 'prepared PDBQT', frame: 'docking', sha256: 'ab'.repeat(32), cofactor_atoms: 0 }, reference_url: '/api/validity/reference',
    engines: {
      'autodock-gpu': { state: 'value', frame: 'receptor', scope, poses: [passing], computed: 1, total_poses: 20, best_pose_id: passing.pose_id },
      gnina: { state: 'value', frame: 'receptor', scope, poses: [failing], computed: 1, total_poses: 9, best_pose_id: failing.pose_id },
      boltz2: { state: 'not_applicable', frame: 'prediction', code: 'VAL-BOLTZ2-FRAME', poses: [], reason: 'Boltz-2 predicts the protein and the molecule together in its own frame. The published checks were not validated for such structures, so none is reported.' },
    },
  };
}

export function validityReference() {
  try {
    return JSON.parse(readFileSync(new URL('../../../../ligandry/reference/posebusters_reference.json', import.meta.url), 'utf8'));
  } catch {
    return { available: false, reason: 'The reference numbers are not part of this install.' };
  }
}
