// A drawing of the heavy-atom solvent-excluded surface. The grid belongs to the
// receptor frame. Neither changing the camera nor moving the ligand resamples it.
import { isHydrogen, vdwRadius } from './elements';

export interface ProbeInput {
  xyz: Float32Array;
  z: Uint8Array;
  /** Only the surface inside this ball, on as fine a grid as `REGION_GRID` points allow. */
  region?: Region;
}

export interface Region {
  center: [number, number, number];
  radius: number;
}

export interface ProbeMesh {
  /** Interleaved receptor-space position in angstroms and outward unit normal. */
  vertices: Float32Array;
  indices: Uint32Array;
  /** Index offsets and world bounds of contiguous rows, for pointer occlusion only. */
  rows: Float32Array;
  spacing: number;
  /** How far below the surface the points of the grid lie. */
  depth: DepthField;
  /** The ball this surface is good for, where it is not the whole one. */
  region?: Region;
}

/** `(value - DEPTH_ZERO) / DEPTH_STEPS` angstroms below the surface at each grid point, x first; negative outside. */
export interface DepthField {
  data: Uint8Array;
  size: [number, number, number];
  origin: [number, number, number];
}
export const DEPTH_ZERO = 50;
export const DEPTH_STEPS = 36;

export const PROBE_RADIUS = 1.4;
const MAX_GRID = 4_800_000;
const REGION_GRID = 2_600_000;
const MAX_VERTICES = 480_000;
const FINE_GRID_WORK = 256; // In atom equivalents at a 0.24 Å pitch.
const STEPS = [0.12, 0.16, 0.2, 0.24, 0.28, 0.32, 0.36, 0.4, 0.45, 0.5, 0.56, 0.64];

type Grid = { origin: number[]; spacing: number; nx: number; ny: number; nz: number };
type Progress = (fraction: number) => void;

function gridFor({ xyz, z, region }: ProbeInput): Grid | null {
  if (xyz.length !== 3 * z.length || z.length > 120_000) return null;
  if (region) {
    const spacing = STEPS.find((h) => (2 * region.radius / h + 7) ** 3 < REGION_GRID)!;
    const n = Math.ceil(2 * region.radius / spacing) + 6;
    return { origin: region.center.map((x) => x - (n - 1) * spacing / 2), spacing, nx: n, ny: n, nz: n };
  }
  let heavy = 0;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < z.length; ++i) {
    if (isHydrogen(z[i]!)) continue;
    ++heavy;
    const radius = vdwRadius(z[i]!) + PROBE_RADIUS;
    for (let j = 0; j < 3; ++j) {
      const x = xyz[i * 3 + j]!;
      if (!Number.isFinite(x) || Math.abs(x) > 100_000) return null;
      lo[j] = Math.min(lo[j]!, x - radius);
      hi[j] = Math.max(hi[j]!, x + radius);
    }
  }
  if (!Number.isFinite(lo[0])) return null;
  for (const spacing of STEPS) {
    // Small structures can resolve thin necks without adding work on large
    // receptors. Halving the pitch doubles the samples per rim and visits
    // eight times as many neighbours per sample. Bound this extra work.
    if (spacing < 0.24 && heavy > FINE_GRID_WORK * (spacing / 0.24) ** 4) continue;
    // Leave two cells beyond every expanded sphere, including room for gradients.
    const sizes = lo.map((x, j) => Math.ceil((hi[j]! - x) / spacing - 1e-9) + 5);
    const nx = sizes[0]!, ny = sizes[1]!, nz = sizes[2]!;
    if (nx * ny * nz > MAX_GRID) continue;
    const origin = lo.map((x, j) => (x + hi[j]! - (sizes[j]! - 1) * spacing) * 0.5);
    return { origin, spacing, nx, ny, nz };
  }
  return null;
}

// In grid coordinates, valid probe centres on each expanded sphere are what is
// left after cutting away the spherical caps inside other expanded atoms. The
// closest valid centre is either the radial projection or belongs to a cap rim.
type Ball = { x: number; y: number; z: number; r: number; i: number };
type Cap = { x: number; y: number; z: number; h: number; i: number };
const TAU = Math.PI * 2;

function ballsFor({ xyz, z }: ProbeInput, { origin, spacing }: Grid) {
  const balls: Ball[] = [];
  for (let i = 0; i < z.length; ++i) {
    if (isHydrogen(z[i]!)) continue;
    balls.push({
      x: (xyz[3 * i]! - origin[0]!) / spacing,
      y: (xyz[3 * i + 1]! - origin[1]!) / spacing,
      z: (xyz[3 * i + 2]! - origin[2]!) / spacing,
      r: (vdwRadius(z[i]!) + PROBE_RADIUS) / spacing, i,
    });
  }
  return balls;
}

// Each interval of a pair circle is clipped by the other cap planes. The
// surviving endpoints include the possible three-atom contacts. Sample the
// intervening arcs at most 0.4 grid units apart, always including both ends.
function roll(a: Ball, rim: Cap, caps: Cap[], sample: (x: number, y: number, z: number) => void) {
  const { x, y, z, h } = rim;
  const r = Math.sqrt(Math.max(0, a.r * a.r - h * h));
  const u = Math.hypot(x, y);
  const vx = u ? -y / u : 1, vy = u ? x / u : 0;
  const wx = -z * vy, wy = z * vx, wz = x * vy - y * vx;
  let arcs = [0, TAU];
  for (const cap of caps) {
    if (cap === rim) continue;
    const c = cap.h - h * (x * cap.x + y * cap.y + z * cap.z);
    const s = r * (cap.x * vx + cap.y * vy);
    const t = r * (cap.x * wx + cap.y * wy + cap.z * wz);
    // The rim is outside this neighbour where s cos(theta) + t sin(theta) <= c.
    const length2 = s * s + t * t;
    if (c * c >= length2) {
      if (c < 0) return;
      continue;
    }
    const start = Math.atan2(t, s) + Math.acos(c / Math.sqrt(length2));
    const from = start < 0 ? start + TAU : start;
    const to = from + 2 * Math.acos(-c / Math.sqrt(length2));
    const next: number[] = [];
    for (let j = 0; j < arcs.length; j += 2) {
      const lo = arcs[j]!, hi = arcs[j + 1]!;
      if (to - TAU > lo) next.push(lo, Math.min(hi, to - TAU));
      if (from < hi && to > lo) next.push(Math.max(lo, from), Math.min(hi, to));
    }
    if (!next.length) return;
    arcs = next;
  }
  for (let j = 0; j < arcs.length; j += 2) {
    const lo = arcs[j]!, span = arcs[j + 1]! - lo;
    const steps = Math.max(1, Math.ceil(r * span / 0.4));
    for (let k = 0; k <= steps; ++k) {
      const angle = lo + span * k / steps;
      const s = r * Math.cos(angle), t = r * Math.sin(angle);
      sample(a.x + h * x + s * vx + t * wx, a.y + h * y + s * vy + t * wy, a.z + h * z + t * wz);
    }
  }
}

function contacts(a: Ball, caps: Cap[], grid: Grid, inside: Uint8Array, dist: Float32Array) {
  const { nx, ny, nz } = grid;
  const r2 = a.r * a.r;
  for (let k = Math.max(0, Math.ceil(a.z - a.r)); k <= Math.min(nz - 1, a.z + a.r); ++k) {
    const z = k - a.z;
    for (let j = Math.max(0, Math.ceil(a.y - a.r)); j <= Math.min(ny - 1, a.y + a.r); ++j) {
      const y = j - a.y, row = z * z + y * y;
      if (row >= r2) continue;
      const dx = Math.sqrt(r2 - row), offset = (k * ny + j) * nx;
      radial: for (let i = Math.max(0, Math.ceil(a.x - dx)); i <= Math.min(nx - 1, a.x + dx); ++i) {
        const q = offset + i;
        inside[q] = 1;
        const x = i - a.x;
        const d = Math.sqrt(row + x * x);
        // At the centre of an isolated ball every projection is equally near.
        if (!d && caps.length) continue;
        const limit = d / a.r;
        for (const cap of caps) if (cap.x * x + cap.y * y + cap.z * z > cap.h * limit) continue radial;
        const d2 = (a.r - d) ** 2;
        if (d2 < dist[q]!) dist[q] = d2;
      }
    }
  }
}

// The probe radius minus distance inside the union of the expanded balls
// to its complement. Enclosed voids large enough to contain a probe count as
// possible centres too. The band leaves space for central differences.
function probeField(input: ProbeInput, grid: Grid, progress: Progress) {
  const { nx, ny, nz, spacing } = grid;
  const plane = nx * ny, radius = PROBE_RADIUS / spacing, band = radius + 2;
  const dist = new Float32Array(plane * nz).fill(band * band);
  const inside = new Uint8Array(dist.length);
  function sample(x: number, y: number, z: number) {
    const k1 = Math.min(nz - 1, Math.floor(z + band));
    for (let k = Math.max(0, Math.ceil(z - band)); k <= k1; ++k) {
      const dz = k - z, d2 = dz * dz;
      const dyMax = Math.sqrt(Math.max(0, band * band - d2));
      const j1 = Math.min(ny - 1, Math.floor(y + dyMax));
      for (let j = Math.max(0, Math.ceil(y - dyMax)); j <= j1; ++j) {
        const dy = j - y, base = d2 + dy * dy;
        const dxMax = Math.sqrt(Math.max(0, band * band - base));
        const i1 = Math.min(nx - 1, Math.floor(x + dxMax));
        const offset = k * plane + j * nx;
        for (let i = Math.max(0, Math.ceil(x - dxMax)); i <= i1; ++i) {
          const dx = i - x;
          const v = base + dx * dx;
          if (v < dist[offset + i]!) dist[offset + i] = v;
        }
      }
    }
  }
  const balls = ballsFor(input, grid);
  const size = 2 * balls.reduce((r, a) => Math.max(r, a.r), 0);
  // The atoms around a region lie up to two bins outside its grid.
  const sx = Math.ceil(nx / size) + 6, sy = Math.ceil(ny / size) + 6;
  const cells = new Map<number, Ball[]>();
  function cell(a: Ball) {
    return ((Math.floor(a.z / size) + 3) * sy + Math.floor(a.y / size) + 3) * sx + Math.floor(a.x / size) + 3;
  }
  for (const a of balls) {
    const id = cell(a);
    const members = cells.get(id);
    if (members) members.push(a);
    else cells.set(id, [a]);
  }
  // Terminate pathological coincident or overcrowded input. A spatial bin is
  // at least a diameter wide, so the adjacent bins suffice for exact overlap.
  let tested = 0;
  atom: for (let index = 0; index < balls.length; ++index) {
    if (index % 128 === 0) progress(0.03 + 0.67 * index / balls.length);
    const a = balls[index]!, centre = cell(a);
    const caps: Cap[] = [];
    for (let k = -1; k <= 1; ++k) {
      for (let j = -1; j <= 1; ++j) {
        for (let i = -1; i <= 1; ++i) {
          const group = cells.get(centre + (k * sy + j) * sx + i);
          if (!group) continue;
          for (const b of group) {
            if (a === b) continue;
            if (++tested > 36_000_000) return null;
            const x = b.x - a.x, y = b.y - a.y, z = b.z - a.z;
            const d2 = x * x + y * y + z * z;
            if (d2 >= (a.r + b.r) ** 2) continue;
            const d = Math.sqrt(d2);
            if (d <= Math.abs(a.r - b.r)) {
              if (b.r > a.r || (b.r === a.r && b.i < a.i)) continue atom;
              continue;
            }
            if (caps.length >= 192) return null;
            caps.push({ x: x / d, y: y / d, z: z / d, h: (d2 + a.r * a.r - b.r * b.r) / (2 * d), i: b.i });
          }
        }
      }
    }
    // The closest cap planes tend to reject projections first.
    caps.sort((a, b) => a.h - b.h);
    contacts(a, caps, grid, inside, dist);
    for (const rim of caps) if (a.i < rim.i) roll(a, rim, caps, sample);
  }
  for (let i = 0; i < dist.length; ++i) dist[i] = inside[i] ? radius - Math.sqrt(dist[i]!) : radius;
  return dist;
}

// Contour each shared grid face exactly once per cell, in outward order. A
// crossing owns a single interpolated vertex across all its incident cells.
// Keeping distinct loops separate prevents welding two close sheets together.
const EDGE_START = [0, 2, 4, 6, 0, 1, 4, 5, 0, 1, 2, 3];
const FACES = [
  // Four corner IDs then four edge IDs, counterclockwise from outside.
  [0, 2, 3, 1, 4, 1, 5, 0], [4, 5, 7, 6, 2, 7, 3, 6],
  [0, 4, 6, 2, 8, 6, 10, 4], [1, 3, 7, 5, 5, 11, 7, 9],
  [0, 1, 5, 4, 0, 9, 2, 8], [2, 6, 7, 3, 10, 3, 11, 1],
];

function linkFace(face: number[], values: Float32Array, next: Int8Array) {
  let from = -1, to = -1, crossings = 0;
  for (let i = 0; i < 4; ++i) {
    const inside = values[face[i]!]! < 0;
    if (inside === (values[face[(i + 1) % 4]!]! < 0)) continue;
    if (inside) to = face[i + 4]!;
    else from = face[i + 4]!;
    ++crossings;
  }
  if (crossings === 2) next[from] = to;
  if (crossings !== 4) return;
  // Asymptotic decider for a bilinear face. The saddle sign depends only
  // on these four samples, so the neighbouring cell takes the same cut.
  const a = values[face[0]!]!, b = values[face[1]!]!;
  const c = values[face[2]!]!, d = values[face[3]!]!;
  const det = a * c - b * d;
  const start = det > 0 || (det === 0 && a < 0) ? 0 : 1;
  for (let i = start; i < 4; i += 2) {
    const u = face[i + 4]!, v = face[(i + 1) % 4 + 4]!;
    if (values[face[i]!]! < 0) next[v] = u;
    else next[u] = v;
  }
}

// The central difference at a cusp can point through an incident triangle.
// Project those exceptional directions towards the face hemisphere, in one bounded pass.
// Only the lighting normals change. Positions and connectivity stay put.
function orientNormals(v: Float32Array, indices: Uint32Array, used: number) {
  function limit(i: number, nx: number, ny: number, nz: number, length2: number) {
    const x = v[i + 3]!, y = v[i + 4]!, z = v[i + 5]!;
    const d = x * nx + y * ny + z * nz;
    if (d >= 0 || !length2) return;
    const shift = (0.04 * Math.sqrt(length2) - d) / length2;
    const a = x + nx * shift, b = y + ny * shift, c = z + nz * shift;
    const s = 1 / Math.hypot(a, b, c);
    v[i + 3] = a * s;
    v[i + 4] = b * s;
    v[i + 5] = c * s;
  }
  for (let i = 0; i < used; i += 3) {
    const a = 6 * indices[i]!, b = 6 * indices[i + 1]!, c = 6 * indices[i + 2]!;
    const x = v[b]! - v[a]!, y = v[b + 1]! - v[a + 1]!, z = v[b + 2]! - v[a + 2]!;
    const u = v[c]! - v[a]!, w = v[c + 1]! - v[a + 1]!, t = v[c + 2]! - v[a + 2]!;
    const nx = y * t - z * w, ny = z * u - x * t, nz = x * w - y * u;
    const length2 = nx * nx + ny * ny + nz * nz;
    limit(a, nx, ny, nz, length2);
    limit(b, nx, ny, nz, length2);
    limit(c, nx, ny, nz, length2);
  }
}

// Where two hollows meet in a sharp edge, or a film between them ends, no point of the grid lies on the edge and the contour
// has teeth. The vertices of such an edge, told by the faces around them, move towards the middle of their neighbours, by a cell
// at most, and take the normal of their faces. Every other vertex stays where the field has it.
function smoothEdges(v: Float32Array, indices: Uint32Array, used: number, count: number) {
  const sharp = new Int32Array(count).fill(-1);
  const edge: number[] = [], faces: number[] = [];
  const normal = [0, 0, 0];
  function face(i: number) {
    const a = 6 * indices[i]!, b = 6 * indices[i + 1]!, c = 6 * indices[i + 2]!;
    const x = v[b]! - v[a]!, y = v[b + 1]! - v[a + 1]!, z = v[b + 2]! - v[a + 2]!;
    const u = v[c]! - v[a]!, w = v[c + 1]! - v[a + 1]!, t = v[c + 2]! - v[a + 2]!;
    normal[0] = y * t - z * w;
    normal[1] = z * u - x * t;
    normal[2] = x * w - y * u;
    return Math.hypot(normal[0]!, normal[1]!, normal[2]!);
  }
  for (let i = 0; i < used; i += 3) {
    const least = 0.8 * face(i);
    for (let c = 0; c < 3; ++c) {
      const id = indices[i + c]!, at = 6 * id + 3;
      if (sharp[id]! < 0 && v[at]! * normal[0]! + v[at + 1]! * normal[1]! + v[at + 2]! * normal[2]! < least) {
        sharp[id] = edge.length;
        edge.push(id);
      }
    }
  }
  for (let i = 0; i < used; i += 3) if (sharp[indices[i]!]! >= 0 || sharp[indices[i + 1]!]! >= 0 || sharp[indices[i + 2]!]! >= 0) faces.push(i);
  const from = Float32Array.from(edge.flatMap((id) => [v[6 * id]!, v[6 * id + 1]!, v[6 * id + 2]!]));
  for (let pass = 0; pass <= 6; ++pass) {
    const sum = new Float32Array(edge.length * 4);
    for (const i of faces) {
      if (pass === 6) face(i);
      for (let c = 0; c < 3; ++c) {
        const at = 4 * sharp[indices[i + c]!]!;
        if (at < 0) continue;
        const b = 6 * indices[i + (c + 1) % 3]!, d = 6 * indices[i + (c + 2) % 3]!;
        for (let j = 0; j < 3; ++j) sum[at + j] = sum[at + j]! + (pass === 6 ? normal[j]! : v[b + j]! + v[d + j]!);
        sum[at + 3] = sum[at + 3]! + 2;
      }
    }
    edge.forEach((id, e) => {
      const to = [0, 1, 2].map((j) => pass === 6 ? sum[4 * e + j]! : (v[6 * id + j]! + sum[4 * e + j]! / sum[4 * e + 3]!) / 2 - from[3 * e + j]!);
      const length = Math.hypot(to[0]!, to[1]!, to[2]!);
      for (let j = 0; j < 3; ++j) {
        if (pass < 6) v[6 * id + j] = from[3 * e + j]! + to[j]! / Math.max(1, length);
        else if (length) v[6 * id + 3 + j] = to[j]! / length;
      }
    });
  }
}

function contour(field: Float32Array, grid: Grid, progress: Progress): ProbeMesh | null {
  const { nx, ny, nz, spacing, origin } = grid;
  const plane = nx * ny;
  // Recycle the two adjacent layers of x, y and z edges in scan order.
  const ids = new Int32Array(plane * 6);
  const limit = Math.min(field.length * 2, MAX_VERTICES);
  const points = new Float32Array(limit * 6);
  const indices = new Uint32Array(limit * 7);
  let count = 0, used = 0;
  const corners = [0, 1, nx, nx + 1, plane, plane + 1, plane + nx, plane + nx + 1];
  const strides = [1, nx, plane];
  const values = new Float32Array(8);
  const next = new Int8Array(12);
  const loop = new Int32Array(12);
  const rows: number[] = [];

  function gradient(q: number, step: number, axis: number, t: number) {
    return (1 - t) * (field[q + axis]! - field[q - axis]!) + t * (field[q + step + axis]! - field[q + step - axis]!);
  }
  // Root of a monotone cubic Hermite segment across a sign-changing
  // edge. Limit the two slopes so no extra crossing can appear. This is
  // especially visible on a smooth convex patch at pocket magnification.
  function root(l: number, step: number, a: number, b: number) {
    const d = b - a;
    const left = Math.max(0, Math.min(2, (b - field[l - step]!) / (2 * d)));
    const right = Math.max(0, Math.min(2, (field[l + 2 * step]! - a) / (2 * d)));
    const cubic = left + right - 2, square = 3 - 2 * left - right;
    const target = -a / d;
    let t = target;
    for (let i = 0; i < 3; ++i) {
      const value = t * (left + t * (square + t * cubic));
      const slope = left + t * (2 * square + 3 * t * cubic);
      t = Math.min(1, Math.max(0, t - (value - target) / Math.max(0.12, slope)));
    }
    return Math.min(0.998, Math.max(0.002, t));
  }
  function vertex(q: number, e: number, i: number, j: number, k: number) {
    const corner = EDGE_START[e]!, axis = e >> 2;
    const l = q + corners[corner]!;
    const id = (l % (plane * 2)) * 3 + axis;
    if (ids[id]) return ids[id]! - 1;
    const step = strides[axis]!;
    const a = field[l]!, b = field[l + step]!;
    // Keep nearly coincident crossings distinct at single-precision vertices.
    const t = root(l, step, a, b);
    const offset = count * 6;
    // Resolve diagonals in the local grid. Rounding in distant world
    // coordinates can otherwise flip a tie on a near-square face.
    points[offset] = i + (corner & 1) + (axis === 0 ? t : 0);
    points[offset + 1] = j + ((corner >> 1) & 1) + (axis === 1 ? t : 0);
    points[offset + 2] = k + (corner >> 2) + (axis === 2 ? t : 0);
    const gx = gradient(l, step, 1, t), gy = gradient(l, step, nx, t), gz = gradient(l, step, plane, t);
    const norm = Math.hypot(gx, gy, gz);
    if (norm) {
      points[offset + 3] = gx / norm;
      points[offset + 4] = gy / norm;
      points[offset + 5] = gz / norm;
    } else points[offset + 3 + axis] = Math.sign(b - a);
    ids[id] = count + 1;
    return count++;
  }
  function length2(a: number, b: number) {
    const x = points[a * 6]! - points[b * 6]!;
    const y = points[a * 6 + 1]! - points[b * 6 + 1]!;
    const z = points[a * 6 + 2]! - points[b * 6 + 2]!;
    return x * x + y * y + z * z;
  }
  function triangle(a: number, b: number, c: number) {
    indices[used++] = a;
    indices[used++] = b;
    indices[used++] = c;
  }
  function cap(n: number) {
    const a = loop[0]!, b = loop[1]!, c = loop[2]!, d = loop[3]!;
    if (n === 3) return triangle(a, b, c);
    if (n === 4) {
      if (length2(a, c) < length2(b, d)) {
        triangle(a, b, c);
        triangle(a, c, d);
      } else {
        triangle(a, b, d);
        triangle(b, c, d);
      }
      return;
    }
    // Keep internal diagonals off the shared faces of a nonplanar loop.
    const offset = count * 6;
    for (let j = 0; j < 6; ++j) {
      let sum = 0;
      for (let p = 0; p < n; ++p) sum += points[loop[p]! * 6 + j]!;
      points[offset + j] = sum / n;
    }
    const norm = Math.hypot(points[offset + 3]!, points[offset + 4]!, points[offset + 5]!);
    for (let j = 3; j < 6; ++j) points[offset + j] = norm ? points[offset + j]! / norm : points[a * 6 + j]!;
    // The arithmetic mean of a curved patch lies off its surface. Use
    // the mean tangent residual as a second-order correction for the fan.
    let sag = 0;
    for (let p = 0; p < n; ++p) {
      const at = loop[p]! * 6;
      for (let j = 0; j < 3; ++j) sag += (points[at + j]! - points[offset + j]!) * points[at + 3 + j]!;
    }
    const step = Math.min(0.16, Math.max(-0.16, sag / (2 * n)));
    for (let j = 0; j < 3; ++j) {
      const pos = points[offset + j]!;
      const clipped = Math.min(Math.ceil(pos), Math.max(Math.floor(pos), pos + step * points[offset + 3 + j]!));
      points[offset + j] = clipped;
    }
    for (let p = 0; p < n; ++p) triangle(count, loop[p]!, loop[(p + 1) % n]!);
    ++count;
  }
  for (let k = 1; k < nz - 2; ++k) {
    const start = ((k + 1) % 2) * plane * 3;
    ids.fill(0, start, start + plane * 3);
    for (let j = 1; j < ny - 2; ++j) {
      const before = used;
      let lo = nx, hi = 0;
      let q = k * plane + j * nx + 1;
      for (let i = 1; i < nx - 2; ++i, ++q) {
        const inside = field[q]! < 0;
        let first = 1;
        while (first < 8 && (field[q + corners[first]!]! < 0) === inside) ++first;
        if (first === 8) continue;
        lo = Math.min(lo, i);
        hi = i + 1;
        if (count + 16 > limit || used + 36 > indices.length) return null;
        for (let p = 0; p < 8; ++p) values[p] = field[q + corners[p]!]!;
        next.fill(-1);
        for (const face of FACES) linkFace(face, values, next);
        for (let begin = 0; begin < 12; ++begin) {
          if (next[begin] === -1) continue;
          let n = 0, e = begin;
          do {
            if (e < 0 || n === loop.length) return null;
            loop[n++] = vertex(q, e, i, j, k);
            const step = next[e]!;
            next[e] = -1;
            e = step;
          } while (e !== begin);
          cap(n);
        }
      }
      // A cell more on every side, for the vertices of an edge that move.
      if (used > before) rows.push(
        before,
        origin[0]! + (lo - 1) * spacing, origin[1]! + (j - 1) * spacing, origin[2]! + (k - 1) * spacing,
        origin[0]! + (hi + 1) * spacing, origin[1]! + (j + 2) * spacing, origin[2]! + (k + 2) * spacing,
      );
    }
    if (k % 8 === 0) progress(0.7 + 0.29 * k / nz);
  }
  if (!count || !used) return null;
  smoothEdges(points, indices, used, count);
  const depth = depths(field, grid, points, count);
  for (let i = 0; i < count * 6; i += 6) {
    for (let j = 0; j < 3; ++j) points[i + j] = origin[j]! + spacing * points[i + j]!;
  }
  orientNormals(points, indices, used);
  return { vertices: points.slice(0, count * 6), indices: indices.slice(0, used), rows: Float32Array.from(rows), spacing, depth };
}

// The depth of every point of the solid below the surface. Each grid point learns the vertex nearest to it from its
// neighbours, in two sweeps there and back, and measures its distance to the surface through that vertex.
function depths(field: Float32Array, grid: Grid, points: Float32Array, count: number): DepthField {
  const { nx, ny, nz, spacing } = grid;
  const plane = nx * ny;
  const nearest = new Int32Array(field.length).fill(-1);
  const best = new Float32Array(field.length).fill(Infinity);
  const offer = (q: number, i: number, j: number, k: number, id: number) => {
    const x = points[id]! - i, y = points[id + 1]! - j, z = points[id + 2]! - k;
    const d2 = x * x + y * y + z * z;
    if (d2 < best[q]!) {
      best[q] = d2;
      nearest[q] = id;
    }
  };
  for (let id = 0; id < count * 6; id += 6) {
    const i = Math.floor(points[id]!), j = Math.floor(points[id + 1]!), k = Math.floor(points[id + 2]!);
    for (let c = 0; c < 8; ++c) {
      const a = i + (c & 1), b = j + ((c >> 1) & 1), d = k + (c >> 2);
      if (a < nx && b < ny && d < nz) offer(d * plane + b * nx + a, a, b, d, id);
    }
  }
  const before: number[] = [];
  for (let k = -1; k <= 0; ++k) for (let j = -1; j <= 1; ++j) for (let i = -1; i <= 1; ++i) {
    const step = k * plane + j * nx + i;
    if (step < 0) before.push(step);
  }
  for (let sweep = 0; sweep < 4; ++sweep) {
    const back = sweep % 2;
    for (let c = 1; c < nz - 1; ++c) {
      const k = back ? nz - 1 - c : c;
      for (let b = 1; b < ny - 1; ++b) {
        const j = back ? ny - 1 - b : b;
        let q = k * plane + j * nx + (back ? nx - 2 : 1);
        for (let a = 1; a < nx - 1; ++a, q += back ? -1 : 1) {
          if (field[q]! >= 0) continue;
          const i = back ? nx - 1 - a : a;
          for (let n = 0; n < before.length; ++n) {
            const id = nearest[back ? q - before[n]! : q + before[n]!]!;
            if (id >= 0 && id !== nearest[q]) offer(q, i, j, k, id);
          }
        }
      }
    }
  }
  const data = new Uint8Array(field.length);
  for (let k = 0, q = 0; k < nz; ++k) for (let j = 0; j < ny; ++j) for (let i = 0; i < nx; ++i, ++q) {
    let depth = -field[q]!;
    const id = nearest[q]!;
    if (depth > 0 && id >= 0) {
      // The surface between vertices is taken as the plane through the nearest one, for as far as half a cell to its side.
      const d = Math.sqrt(best[q]!);
      const along = (points[id]! - i) * points[id + 3]! + (points[id + 1]! - j) * points[id + 4]! + (points[id + 2]! - k) * points[id + 5]!;
      depth = d - Math.min(0.4, Math.max(0, best[q]! - along * along)) / (2 * Math.max(d, 0.5));
    }
    data[q] = Math.max(0, Math.min(255, Math.round(DEPTH_ZERO + DEPTH_STEPS * spacing * depth)));
  }
  return { data, size: [nx, ny, nz], origin: grid.origin as [number, number, number] };
}

// What can touch the surface inside a region: a probe there reaches 1.4 Å to its centre, and an atom that keeps the centre
// away lies up to a radius and another 1.4 Å farther.
function around({ xyz, z, region }: ProbeInput): ProbeInput {
  if (!region) return { xyz, z };
  const { center: [x, y, w], radius } = region;
  const reach = radius + 2 * PROBE_RADIUS + 2.6;
  const near = Array.from(z.keys()).filter((i) => Math.hypot(xyz[3 * i]! - x, xyz[3 * i + 1]! - y, xyz[3 * i + 2]! - w) < reach);
  return { xyz: Float32Array.from(near.flatMap((i) => [xyz[3 * i]!, xyz[3 * i + 1]!, xyz[3 * i + 2]!])), z: Uint8Array.from(near, (i) => z[i]!), region };
}

export function probeSurface(input: ProbeInput, progress: Progress = () => {}): ProbeMesh | null {
  const grid = gridFor(input);
  if (!grid) return null;
  const field = probeField(around(input), grid, progress);
  if (!field) return null;
  const mesh = contour(field, grid, progress);
  if (mesh) progress(1);
  return mesh && { ...mesh, ...(input.region && { region: input.region }) };
}
