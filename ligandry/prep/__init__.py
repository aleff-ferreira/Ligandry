"""Input preparation: receptors, grid maps and ligand libraries for the engines.

Each preparation tool lives in the isolated env of its installer component (RDKit/Meeko/PDB2PQR in
`rdkit-meeko`, AutoGrid4 in `autogrid4`, Open Babel in `openbabel`) and is run as a subprocess, so none of
them has to be importable from the API's own environment.
"""

from .tools import PrepError, find_tool

__all__ = ["PrepError", "find_tool"]
