"""Helpers for tests that need a pose an engine could not have made."""

import math

from ligandry import atom_map


def rotate_side(sdf: str, bond, degrees: float) -> str:
    """The pose with every atom on b's side of the bond a-b turned about that bond: what an engine that ignored a freeze would do."""
    _, pairs = atom_map.sdf_molecule(sdf)
    xyz = [list(p) for p in atom_map.sdf_coordinates(sdf)]
    a, b = bond
    side, queue = {b}, [b]
    while queue:
        here = queue.pop(0)
        for u, v in pairs:
            for x, y in ((u, v), (v, u)):
                if x == here and y != a and y not in side:
                    side.add(y)
                    queue.append(y)
    axis = [xyz[b][k] - xyz[a][k] for k in range(3)]
    norm = math.sqrt(sum(c * c for c in axis))
    k = [c / norm for c in axis]
    t = math.radians(degrees)
    for i in side:
        v = [xyz[i][c] - xyz[a][c] for c in range(3)]
        dot = sum(v[c] * k[c] for c in range(3))
        cross = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]]
        xyz[i] = [xyz[a][c] + v[c] * math.cos(t) + cross[c] * math.sin(t) + k[c] * dot * (1 - math.cos(t)) for c in range(3)]
    lines = sdf.splitlines()
    first = next(i for i, line in enumerate(lines) if line.rstrip().endswith("V2000")) + 1
    for i, (x, y, z) in enumerate(xyz):
        lines[first + i] = f"{x:10.4f}{y:10.4f}{z:10.4f}" + lines[first + i][30:]
    return "\n".join(lines) + "\n"
