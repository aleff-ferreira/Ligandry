// A dot surface: points on the van der Waals sphere of each atom that a solvent probe could still touch. It is the
// contact surface of the receptor drawn as dots, a drawing aid for "where is the protein" and never a reported area.
// It is computed in slices (`step`), so a large protein never blocks a frame: the dots appear as they are found.
import { vdwRadius } from './elements';

export interface SurfaceInput {
  xyz: Float32Array;
  /** Atomic number per atom. */
  z: Uint8Array;
  /** Atoms to draw dots for (the others still hide dots behind them). */
  emit: ArrayLike<number>;
  probe?: number;
  /** Dots per square angstrom of an atom's sphere. */
  density?: number;
}

export interface SurfaceSlice {
  /** x, y, z and outward normal nx, ny, nz per dot. */
  points: Float32Array;
  done: boolean;
  fraction: number;
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const unitCache = new Map<number, Float32Array>();

/** `count` nearly even points on the unit sphere (a Fibonacci lattice). */
export function fibonacciSphere(count: number): Float32Array {
  const cached = unitCache.get(count);
  if (cached) return cached;
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    const y = 1 - (2 * (i + 0.5)) / count;
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = GOLDEN * i;
    out[3 * i] = Math.cos(theta) * r;
    out[3 * i + 1] = y;
    out[3 * i + 2] = Math.sin(theta) * r;
  }
  unitCache.set(count, out);
  return out;
}

const OFFSET = 2048;
const SPAN = 4096;

export function createDotSurface(input: SurfaceInput) {
  const probe = input.probe ?? 1.4;
  const density = input.density ?? 1.0;
  const n = input.z.length;
  const radius = new Float32Array(n);
  let maxRadius = 0;
  for (let i = 0; i < n; i += 1) {
    radius[i] = vdwRadius(input.z[i]!);
    if (radius[i]! > maxRadius) maxRadius = radius[i]!;
  }
  const cell = 2 * (maxRadius + probe);
  const cellOf = (v: number) => Math.floor(v / cell) + OFFSET;
  const keyOf = (cx: number, cy: number, cz: number) => (cx * SPAN + cy) * SPAN + cz;
  const grid = new Map<number, number[]>();
  for (let i = 0; i < n; i += 1) {
    const key = keyOf(cellOf(input.xyz[3 * i]!), cellOf(input.xyz[3 * i + 1]!), cellOf(input.xyz[3 * i + 2]!));
    const bucket = grid.get(key);
    if (bucket) bucket.push(i);
    else grid.set(key, [i]);
  }

  let next = 0;
  const total = input.emit.length;

  const neighboursOf = (i: number): number[] => {
    const x = input.xyz[3 * i]!;
    const y = input.xyz[3 * i + 1]!;
    const zc = input.xyz[3 * i + 2]!;
    const out: number[] = [];
    const cx = cellOf(x);
    const cy = cellOf(y);
    const cz = cellOf(zc);
    for (let dx = -1; dx <= 1; dx += 1) {
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dz = -1; dz <= 1; dz += 1) {
          const bucket = grid.get(keyOf(cx + dx, cy + dy, cz + dz));
          if (!bucket) continue;
          for (const j of bucket) {
            if (j === i) continue;
            const reach = radius[i]! + radius[j]! + 2 * probe;
            const ex = input.xyz[3 * j]! - x;
            const ey = input.xyz[3 * j + 1]! - y;
            const ez = input.xyz[3 * j + 2]! - zc;
            if (ex * ex + ey * ey + ez * ez < reach * reach) out.push(j);
          }
        }
      }
    }
    return out;
  };

  return {
    total,
    /** Processes up to `atoms` more atoms and returns the dots found in them. */
    step(atoms: number): SurfaceSlice {
      const found: number[] = [];
      const stop = Math.min(total, next + atoms);
      for (; next < stop; next += 1) {
        const i = input.emit[next]!;
        const x = input.xyz[3 * i]!;
        const y = input.xyz[3 * i + 1]!;
        const zc = input.xyz[3 * i + 2]!;
        const r = radius[i]!;
        const neighbours = neighboursOf(i);
        const unit = fibonacciSphere(Math.max(12, Math.round(density * 4 * Math.PI * r * r)));
        const reachI = r + probe;
        for (let p = 0; p < unit.length; p += 3) {
          const ux = unit[p]!;
          const uy = unit[p + 1]!;
          const uz = unit[p + 2]!;
          const qx = x + reachI * ux;
          const qy = y + reachI * uy;
          const qz = zc + reachI * uz;
          let buried = false;
          for (let m = 0; m < neighbours.length; m += 1) {
            const j = neighbours[m]!;
            const reachJ = radius[j]! + probe;
            const ex = qx - input.xyz[3 * j]!;
            const ey = qy - input.xyz[3 * j + 1]!;
            const ez = qz - input.xyz[3 * j + 2]!;
            if (ex * ex + ey * ey + ez * ez < reachJ * reachJ - 1e-4) {
              buried = true;
              break;
            }
          }
          if (!buried) found.push(x + r * ux, y + r * uy, zc + r * uz, ux, uy, uz);
        }
      }
      return { points: Float32Array.from(found), done: next >= total, fraction: total === 0 ? 1 : next / total };
    },
  };
}
