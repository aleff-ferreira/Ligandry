"""The unit of Boltz-2's affinity size limit (cluster B5: F082).

The installed Boltz removes the hydrogens before it counts (boltz/data/parse/schema.py: `mol_no_h = RemoveHs(mol)`, then more
than 128 atoms refuses and more than 56 warns "heavy-atoms"). Whatever feeds the rule must pass heavy atoms, and every sentence
about the limit must say so.
"""

from ligandry.engines import REGISTRY, rules
from ligandry.messages import load


def test_boltzs_size_limit_is_counted_in_heavy_atoms_everywhere_it_is_worded():
    cat = load()
    title, cause = cat.get("engines.B2-LIG-SIZE.title"), cat.get("engines.B2-LIG-SIZE.cause")
    assert "heavy atoms" in title
    assert set(cause) == {"one", "other"} and all("heavy atoms" in form for form in cause.values())      # the cause is a plural entry: both forms say so
    blocked = rules.b2_lig_size(rules.Context(ligand_atoms=[129], params={"predict_affinity": True}))
    assert blocked["severity"] == "blocker" and "128 heavy atoms" in blocked["title"]
    heads_up = rules.b2_lig_size(rules.Context(ligand_atoms=[60, 50], params={"predict_affinity": True}))
    assert heads_up["severity"] == "heads_up" and "56 heavy atoms" in heads_up["cause"]
    constraint = next(c for c in REGISTRY["boltz2"].constraints() if c["id"] == "affinity_ligand_atoms")
    assert constraint["unit"] == "heavy atoms" and "heavy atoms" in constraint["basis"]
    assert rules.b2_lig_size(rules.Context(ligand_atoms=[128, 56], params={"predict_affinity": True}))["severity"] == "heads_up"
    assert rules.b2_lig_size(rules.Context(ligand_atoms=[56], params={"predict_affinity": True})) is None
    assert rules.b2_lig_size(rules.Context(ligand_atoms=[129], params={"predict_affinity": False})) is None
