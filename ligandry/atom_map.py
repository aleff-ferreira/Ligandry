"""Which bond of a docked pose is which bond of the molecule's audit (UX_SPEC 5.10; API_CONTRACT 9.2 `bond_roles`).

The audit numbers its atoms by the prepared molecule (RDKit's order after Meeko). A pose SDF is built from the template SMILES
of the PDBQT (AutoDock-GPU, Vina-GPU) or follows the PDBQT's own order (GNINA). No file carries the map between those orders, so
no index of one is ever read as an index of the other. The two molecular graphs (element and connection, nothing else; the heavy
atoms and the polar hydrogens, which both files carry, or the heavy atoms alone when the hydrogens differ) are matched
structurally instead, and a pose bond is given a role only when **every** way of matching them agrees about it:

* the graphs are refined to a fixed point (Morgan-style colours, named the same way in both graphs) and one explicit
  isomorphism is searched for, so "these are the same molecule" is certified and not assumed;
* a bond whose colour class holds bonds with different roles (two identical arms of which only one was frozen) cannot be told
  from its twin on the pose: it is left unmarked and counted in `ambiguous`;
* no match at all (a different protonation, a lost atom, a glue atom) is an answer: `available: False` and the code that says why.

No coordinate is read and no angle is measured: the roles are the audit's plan for the molecule, drawn on the pose, not a
measurement of the pose (the measured check is I11, unbuilt). The module needs no chemistry toolkit, so it runs in the server.
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass
from typing import Any, Dict, Iterator, List, Mapping, Optional, Sequence, Tuple

# Upper bound on candidate placements tried while looking for the isomorphism. A drug-like molecule needs a few hundred; the
# bound exists so that a pathologically symmetric graph answers `TOO_SYMMETRIC` instead of holding a request open.
STEP_LIMIT = 200_000

# Frozen bonds that no setting can release and no engine would turn: double, triple and aromatic bonds, bonds inside small rings,
# bonds beside a triple bond, bonds with one atom hanging off. They are not "bonds that could twist and were held", so they are
# not marked on the pose (the ledger lists them all).
CHEMISTRY = frozenset({"order", "ring", "linear", "terminal"})

HYDROGEN = frozenset({"H", "D", "T"})


@dataclass(frozen=True)
class Graph:
    """A heavy-atom graph: one element per vertex, bonds as vertex pairs, and the caller's own index of each vertex."""

    elements: Tuple[str, ...]
    edges: Tuple[Tuple[int, int], ...]
    ids: Tuple[int, ...]

    def adjacency(self) -> List[List[int]]:
        adj: List[List[int]] = [[] for _ in self.elements]
        for a, b in self.edges:
            adj[a].append(b)
            adj[b].append(a)
        return adj


def _element(symbol: str) -> str:
    return symbol.strip().capitalize()


def _subgraph(elements: Sequence[str], pairs: Sequence[Tuple[int, int]], ids: Sequence[int], polar: bool) -> Graph:
    """The heavy atoms and, with `polar`, the hydrogens that sit on an atom other than carbon (the hydrogens a docking engine
    keeps), vertices renumbered 0.. in the order of `ids`, each remembering its id. `pairs` hold ids."""
    element = {ident: _element(elements[i]) for i, ident in enumerate(ids)}
    keep = {ident for ident in ids if element[ident] not in HYDROGEN}
    if polar:
        for a, b in pairs:
            for h, x in ((a, b), (b, a)):
                if element.get(h) in HYDROGEN and x in keep and element[x] != "C":
                    keep.add(h)
    order = [ident for ident in ids if ident in keep]
    vertex = {ident: v for v, ident in enumerate(order)}
    edges = {(min(vertex[a], vertex[b]), max(vertex[a], vertex[b])) for a, b in pairs if a in vertex and b in vertex and a != b}
    return Graph(tuple(element[ident] for ident in order), tuple(sorted(edges)), tuple(order))


def _molfile(record: str) -> Optional[Tuple[List[str], int, int, int]]:
    """(lines, first atom line, atoms, bonds) of the first record of an SDF (V2000), or None when it is not one this reader understands.

    The counts line is the fourth line, but the title may be empty and a reader upstream may have lost it: the line that says
    which molfile version this is (one of the first six) is looked for instead of a position being trusted."""
    lines = record.splitlines()
    counts = next((i for i in range(min(len(lines), 6)) if re.search(r"V[23]000\s*$", lines[i])), None)
    if counts is None or "V3000" in lines[counts]:
        return None
    try:
        n_atoms, n_bonds = int(lines[counts][0:3]), int(lines[counts][3:6])
    except ValueError:
        return None
    first = counts + 1
    if len(lines) < first + n_atoms + n_bonds:
        return None
    return lines, first, n_atoms, n_bonds


def sdf_molecule(record: str) -> Optional[Tuple[List[str], List[Tuple[int, int]]]]:
    """The atoms (element symbols, in file order) and bonds (0-based atom pairs) of the first record of an SDF (V2000), or None
    when the record is not one this reader understands."""
    molfile = _molfile(record)
    if molfile is None:
        return None
    lines, first, n_atoms, n_bonds = molfile
    elements = [line[31:34].strip() for line in lines[first:first + n_atoms]]
    if not all(elements):
        return None
    pairs = []
    for line in lines[first + n_atoms:first + n_atoms + n_bonds]:
        try:
            pairs.append((int(line[0:3]) - 1, int(line[3:6]) - 1))
        except ValueError:
            return None
    if any(not (0 <= a < n_atoms and 0 <= b < n_atoms) for a, b in pairs):
        return None
    return elements, pairs


def sdf_coordinates(record: str) -> Optional[List[Tuple[float, float, float]]]:
    """The x, y, z of every atom of the first record of an SDF (V2000), in file order, or None when it cannot be read."""
    molfile = _molfile(record)
    if molfile is None:
        return None
    lines, first, n_atoms, _ = molfile
    try:
        return [(float(line[0:10]), float(line[10:20]), float(line[20:30])) for line in lines[first:first + n_atoms]]
    except ValueError:
        return None


def sdf_graph(record: str, polar: bool = False) -> Optional[Tuple[Graph, int]]:
    """The graph of the first record of an SDF and its number of atoms (hydrogens included); vertex ids are the atoms'
    0-based positions in the file. None when the record cannot be read."""
    molecule = sdf_molecule(record)
    if molecule is None:
        return None
    elements, pairs = molecule
    return _subgraph(elements, pairs, list(range(len(elements))), polar), len(elements)


def drawing_graph(drawing: Mapping[str, Any], polar: bool = False) -> Graph:
    """The graph of an audit's `Drawing` (API_CONTRACT 2.7), whose atoms are the heavy atoms and the polar hydrogens. Vertex ids
    are the audit's atom numbers (`atoms[].i`)."""
    atoms = drawing.get("atoms") or []
    ids = [int(a["i"]) for a in atoms]
    pairs = [(int(b["a"]), int(b["b"])) for b in drawing.get("bonds") or []]
    return _subgraph([a["el"] for a in atoms], pairs, ids, polar)


# ---- structure ---------------------------------------------------------------------------------------------------
def refine(graphs: Sequence[Graph]) -> List[List[int]]:
    """Colour refinement of every graph with one shared palette, so a colour means the same thing in each graph: two vertices
    that an isomorphism could map onto each other always carry the same colour. Run to a fixed point."""
    palette: Dict[Any, int] = {}

    def name(signature: Any) -> int:
        return palette.setdefault(signature, len(palette))

    adjacency = [g.adjacency() for g in graphs]
    colours = [[name(("element", e)) for e in g.elements] for g in graphs]
    sizes = tuple(len(set(c)) for c in colours)
    for _ in range(max((len(g.elements) for g in graphs), default=0) + 1):
        colours = [[name((col[v], tuple(sorted(col[u] for u in adj[v])))) for v in range(len(col))]
                   for adj, col in zip(adjacency, colours)]
        now = tuple(len(set(c)) for c in colours)
        if now == sizes:
            break
        sizes = now
    return colours


def _search_order(adjacency: Sequence[Sequence[int]], colours: Sequence[int]) -> List[int]:
    """Vertices in breadth-first order, each component starting from a vertex of the rarest colour, so that almost every
    vertex is placed next to one already placed and the candidates are few."""
    size = Counter(colours)
    seen = [False] * len(colours)
    order: List[int] = []
    for root in sorted(range(len(colours)), key=lambda v: (size[colours[v]], v)):
        if seen[root]:
            continue
        seen[root] = True
        queue = [root]
        for v in queue:
            order.append(v)
            for u in sorted(adjacency[v], key=lambda w: (size[colours[w]], w)):
                if not seen[u]:
                    seen[u] = True
                    queue.append(u)
    return order


def isomorphism(g: Graph, h: Graph, cg: Sequence[int], ch: Sequence[int], limit: int = STEP_LIMIT) -> Tuple[Optional[List[int]], bool]:
    """(mapping, exhausted): an edge-preserving bijection from g's vertices to h's that keeps every colour, or None. `exhausted`
    is True when the search stopped at the step limit and so proves nothing. g and h must have the same numbers of vertices and
    edges (the caller checks), which makes every edge-preserving bijection an isomorphism."""
    n = len(cg)
    if n == 0:
        return [], False
    adj_g, adj_h = g.adjacency(), h.adjacency()
    neighbours = [set(a) for a in adj_h]
    by_colour: Dict[int, List[int]] = {}
    for w in range(n):
        by_colour.setdefault(ch[w], []).append(w)
    order = _search_order(adj_g, cg)
    position = {v: i for i, v in enumerate(order)}
    earlier = [[u for u in adj_g[v] if position[u] < position[v]] for v in order]
    mapping = [-1] * n
    used = [False] * n

    def candidates(k: int) -> Iterator[int]:
        prior = earlier[k]
        return iter(adj_h[mapping[prior[0]]] if prior else by_colour.get(cg[order[k]], []))

    iterators: List[Iterator[int]] = [candidates(0)]
    steps, k = 0, 0
    while True:
        v = order[k]
        placed = False
        for c in iterators[k]:
            steps += 1
            if steps > limit:
                return None, True
            if used[c] or ch[c] != cg[v] or any(mapping[u] not in neighbours[c] for u in earlier[k]):
                continue
            mapping[v], used[c] = c, True
            if k + 1 == n:
                return mapping, False
            k += 1
            iterators.append(candidates(k))
            placed = True
            break
        if placed:
            continue
        iterators.pop()
        k -= 1
        if k < 0:
            return None, False
        used[mapping[order[k]]] = False
        mapping[order[k]] = -1


# ---- roles -------------------------------------------------------------------------------------------------------
def _role(row: Mapping[str, Any]) -> Optional[Tuple[str, bool]]:
    """(state, frozen by the user) of a drawing bond that is worth marking on a pose, or None for a bond that cannot twist."""
    state, reason = row.get("state"), row.get("reason")
    if state in ("free", "cut"):
        return state, False
    if state == "frozen" and reason not in CHEMISTRY:
        return "frozen", reason == "user"
    return None


def unavailable(code: str, **facts: Any) -> Dict[str, Any]:
    """The answer when no bond can be placed honestly: a code (the catalogue holds its words) and the facts the words use."""
    return {"available": False, "code": code, **facts}


def _place(drawing: Mapping[str, Any], molecule: Tuple[List[str], List[Tuple[int, int]]], polar: bool, limit: int):
    """One attempt at matching the audit's graph to the pose's: (audit graph, pose graph, colours, colours, mapping, facts) or
    (None, ..., code, facts) when this attempt places nothing."""
    elements, pairs = molecule
    pose = _subgraph(elements, pairs, list(range(len(elements))), polar)
    audit = drawing_graph(drawing, polar)
    facts = {"pose_atoms": len(pose.elements), "pose_bonds": len(pose.edges), "audit_atoms": len(audit.elements), "audit_bonds": len(audit.edges)}
    if (len(pose.elements), len(pose.edges)) != (len(audit.elements), len(audit.edges)) or sorted(pose.elements) != sorted(audit.elements):
        return None, None, None, None, None, "NO_MATCH", facts
    c_audit, c_pose = refine([audit, pose])
    if Counter(c_audit) != Counter(c_pose):
        return None, None, None, None, None, "NO_MATCH", facts
    mapping, exhausted = isomorphism(audit, pose, c_audit, c_pose, limit)
    if mapping is None:
        return None, None, None, None, None, "TOO_SYMMETRIC" if exhausted else "NO_MATCH", facts
    return audit, pose, c_audit, c_pose, mapping, None, facts


def match_roles(drawing: Optional[Mapping[str, Any]], record: str, limit: int = STEP_LIMIT) -> Dict[str, Any]:
    """The audit's bond roles placed on the pose in `record` (an SDF), as pairs of the pose's own atom positions.

    The heavy atoms and the polar hydrogens are matched first (a carboxylic acid's two oxygens differ only by the hydrogen);
    when the hydrogens of the two files differ, the heavy atoms alone are matched, and the bonds that then cannot be told from an
    identical one are left out. Available: `{"available": True, "atoms": <atoms in the SDF, hydrogens included>, "bonds":
    [{"a", "b", "state", "reason"}], "ambiguous": <heavy bonds left out because an identical bond carries another role>,
    "unmarked": <heavy bonds that cannot twist>, "hydrogens": <whether the polar hydrogens took part>}`. A bond is `{a, b}` with `a < b`
    counting the SDF's atoms from 0, `state` one of free, frozen, cut, and `reason` the audit's reason code (None when identical
    bonds disagree about it). Otherwise `unavailable(code, ...)`."""
    if not drawing or not drawing.get("atoms"):
        return unavailable("NO_DRAWING")
    try:                                                              # an audit file is data on disk: a shape it should not have is "no drawing"
        drawing_graph(drawing)
        for row in drawing.get("bonds") or []:
            int(row["a"]), int(row["b"]), row.get("state")
    except (KeyError, TypeError, ValueError, AttributeError):
        return unavailable("NO_DRAWING")
    molecule = sdf_molecule(record)
    if molecule is None:
        return unavailable("NO_POSE_GRAPH")
    placed, failures = None, []
    for polar in (True, False):
        attempt = _place(drawing, molecule, polar, limit)
        if attempt[0] is not None:
            placed = (polar, *attempt[:5])
            break
        failures.append((attempt[5], attempt[6]))
    if placed is None:
        # A search that gave up proves nothing, so it is what is reported if either attempt gave up; otherwise the report is about the
        # heavy atoms alone, the plainest comparison (the last attempt).
        code, facts = next((f for f in failures if f[0] == "TOO_SYMMETRIC"), failures[-1])
        return unavailable(code, **facts)
    polar, audit, pose, c_audit, _, mapping = placed

    vertex = {ident: v for v, ident in enumerate(audit.ids)}
    heavy = {ident for ident, element in zip(audit.ids, audit.elements) if element not in HYDROGEN}
    classes: Dict[Tuple[int, int], List[Tuple[Tuple[int, int], Mapping[str, Any]]]] = {}
    for row in drawing.get("bonds") or []:
        if int(row["a"]) not in heavy or int(row["b"]) not in heavy:
            continue                                                 # a bond to a hydrogen is never a turning bond
        a, b = vertex[int(row["a"])], vertex[int(row["b"])]
        key = (min(c_audit[a], c_audit[b]), max(c_audit[a], c_audit[b]))
        classes.setdefault(key, []).append(((a, b), row))

    bonds: List[Dict[str, Any]] = []
    every: List[Dict[str, Any]] = []
    ambiguous = unmarked = 0
    for members in classes.values():
        roles = {_role(row) for _, row in members}
        if len(roles) > 1:
            ambiguous += len(members)                                # twins with different roles: which is which is unknowable here
            continue
        role = next(iter(roles))
        reasons = {row.get("reason") for _, row in members}
        reason = next(iter(reasons)) if len(reasons) == 1 else None
        if role is None:
            unmarked += len(members)
        for (a, b), row in members:
            i, j = sorted((pose.ids[mapping[a]], pose.ids[mapping[b]]))
            # `every` has all the bonds whose role is determinate (a bond that cannot twist is frozen there, with its reason):
            # what the measured check holds the pose to. `bonds` has the ones worth drawing.
            every.append({"a": i, "b": j, "state": row.get("state") or "plain", "reason": reason})
            if role is not None:
                bonds.append({"a": i, "b": j, "state": role[0], "reason": reason})
    bonds.sort(key=lambda x: (x["a"], x["b"]))
    every.sort(key=lambda x: (x["a"], x["b"]))
    return {"available": True, "atoms": len(molecule[0]), "bonds": bonds, "ambiguous": ambiguous, "unmarked": unmarked, "hydrogens": polar,
            "every": every}
