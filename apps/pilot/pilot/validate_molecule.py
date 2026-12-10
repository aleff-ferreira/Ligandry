"""Validate a single pilot submission inside Ligandry's RDKit environment."""

import sys

from rdkit import Chem, RDLogger
from rdkit.Chem import Lipinski

RDLogger.DisableLog("rdApp.*")
params = Chem.SmilesParserParams()
params.allowCXSMILES = False
params.parseName = False
mol = Chem.MolFromSmiles(sys.stdin.read(181), params)
allowed = {1, 6, 7, 8, 9, 15, 16, 17, 35, 53}
valid = (
    mol is not None
    and 2 <= mol.GetNumHeavyAtoms() <= 50
    and len(Chem.GetMolFrags(mol)) == 1
    and all(a.GetAtomicNum() in allowed for a in mol.GetAtoms())
    and Lipinski.NumRotatableBonds(mol) <= 12
)
sys.exit(0 if valid else 1)
