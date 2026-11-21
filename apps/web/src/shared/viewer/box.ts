// The search box: its corners, edges and handles, and the one function that edits it (the keyboard nudge and the 3D drag
// both go through `nudgeBox`, so a drag and a key press can never disagree about what a face handle does).
import type { BoxHandleId, Vec3, ViewerBox } from './types';

export const HANDLE_IDS: BoxHandleId[] = ['centre', 'px', 'nx', 'py', 'ny', 'pz', 'nz'];

/** The smallest edge a nudge may leave. The server's own range (8 to 120 Å, BOX-SIZE) refuses the rest. */
export const MIN_EDGE = 1;

const FACE: Record<Exclude<BoxHandleId, 'centre'>, { idx: 0 | 1 | 2; sign: 1 | -1 }> = {
  px: { idx: 0, sign: 1 },
  nx: { idx: 0, sign: -1 },
  py: { idx: 1, sign: 1 },
  ny: { idx: 1, sign: -1 },
  pz: { idx: 2, sign: 1 },
  nz: { idx: 2, sign: -1 },
};

export function faceOf(handle: BoxHandleId): { idx: 0 | 1 | 2; sign: 1 | -1 } | null {
  return handle === 'centre' ? null : FACE[handle];
}

const round2 = (v: number): number => Math.round(v * 100) / 100;

/**
 * Moves the centre along an axis, or grows (positive delta) or shrinks a face along its axis; the opposite face stays
 * where it is. With `cube`, a face changes all three edges together. Values are rounded to 0.01 Å.
 */
export function nudgeBox(box: ViewerBox, handle: BoxHandleId, axis: 0 | 1 | 2, delta: number, cube = false): ViewerBox {
  const center: [number, number, number] = [...box.center];
  const size: [number, number, number] = [...box.size];
  if (handle === 'centre') {
    center[axis] = round2(center[axis] + delta);
    return { center, size };
  }
  const { idx, sign } = FACE[handle];
  const grow = delta * sign;
  const nextEdge = Math.max(MIN_EDGE, round2(size[idx] + grow));
  const actualGrow = nextEdge - size[idx];
  center[idx] = round2(center[idx] + (actualGrow / 2) * sign);
  if (cube) {
    size[0] = nextEdge;
    size[1] = nextEdge;
    size[2] = nextEdge;
  } else {
    size[idx] = nextEdge;
  }
  return { center, size };
}

export function sameBox(a: ViewerBox | null, b: ViewerBox | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.center.every((v, i) => v === b.center[i]) && a.size.every((v, i) => v === b.size[i]);
}

/** Corner i has bit 0 = +x, bit 1 = +y, bit 2 = +z. */
export function boxCorners(box: ViewerBox): Vec3[] {
  const [cx, cy, cz] = box.center;
  const [hx, hy, hz] = [box.size[0] / 2, box.size[1] / 2, box.size[2] / 2];
  const out: Vec3[] = [];
  for (let i = 0; i < 8; i += 1) out.push([cx + (i & 1 ? hx : -hx), cy + (i & 2 ? hy : -hy), cz + (i & 4 ? hz : -hz)]);
  return out;
}

export const BOX_EDGES: [number, number][] = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

export function handlePosition(box: ViewerBox, handle: BoxHandleId): Vec3 {
  const [cx, cy, cz] = box.center;
  const [hx, hy, hz] = [box.size[0] / 2, box.size[1] / 2, box.size[2] / 2];
  switch (handle) {
    case 'centre':
      return [cx, cy, cz];
    case 'px':
      return [cx + hx, cy, cz];
    case 'nx':
      return [cx - hx, cy, cz];
    case 'py':
      return [cx, cy + hy, cz];
    case 'ny':
      return [cx, cy - hy, cz];
    case 'pz':
      return [cx, cy, cz + hz];
    case 'nz':
      return [cx, cy, cz - hz];
  }
}

/** The outward direction of a face handle as a unit world vector, or null for the centre. */
export function handleDirection(handle: BoxHandleId): Vec3 | null {
  const face = faceOf(handle);
  if (!face) return null;
  const out: Vec3 = [0, 0, 0];
  out[face.idx] = face.sign;
  return out;
}

export function insideBox(box: ViewerBox, x: number, y: number, z: number, margin = 0): boolean {
  return (
    Math.abs(x - box.center[0]) <= box.size[0] / 2 + margin &&
    Math.abs(y - box.center[1]) <= box.size[1] / 2 + margin &&
    Math.abs(z - box.center[2]) <= box.size[2] / 2 + margin
  );
}
