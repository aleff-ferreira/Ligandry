// The backbone as a thin tube ("cartoon-lite"): the C-alpha trace smoothed by a Catmull-Rom spline, thicker where the
// geometry says helix or strand. Secondary structure is read from C-alpha distances (no DSSP, no hydrogen bonds), which
// is a drawing aid and is never reported as a finding. The tube is returned as samples; the scene draws them as capsules.
import { vdistance } from './math';
import type { Vec3 } from './types';

export const COIL = 0;
export const HELIX = 1;
export const STRAND = 2;

const RADIUS = { [COIL]: 0.2, [HELIX]: 0.4, [STRAND]: 0.3 } as const;

const at = (p: Float32Array, i: number): Vec3 => [p[3 * i]!, p[3 * i + 1]!, p[3 * i + 2]!];

/**
 * Per-residue class from the trace alone. Helix: the i to i+3 distance sits near 5.0 and i to i+4 near 6.2 angstroms.
 * Strand: i to i+2 is near 6.5 (an extended chain), and not inside a helix. Short runs are dropped.
 */
export function classifySecondary(ca: Float32Array, n: number): Uint8Array {
  const out = new Uint8Array(n);
  for (let i = 0; i + 4 < n; i += 1) {
    const d3 = vdistance(at(ca, i), at(ca, i + 3));
    const d4 = vdistance(at(ca, i), at(ca, i + 4));
    if (d3 >= 4.6 && d3 <= 5.9 && d4 >= 5.6 && d4 <= 6.9) for (let k = 0; k < 4; k += 1) out[i + k] = HELIX;
  }
  for (let i = 0; i + 2 < n; i += 1) {
    if (out[i] === HELIX || out[i + 1] === HELIX || out[i + 2] === HELIX) continue;
    const d2 = vdistance(at(ca, i), at(ca, i + 2));
    if (d2 >= 6.1 && d2 <= 7.4) for (let k = 0; k < 3; k += 1) out[i + k] = STRAND;
  }
  dropShortRuns(out, HELIX, 4);
  dropShortRuns(out, STRAND, 3);
  return out;
}

function dropShortRuns(classes: Uint8Array, kind: number, shortest: number): void {
  let i = 0;
  while (i < classes.length) {
    if (classes[i] !== kind) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < classes.length && classes[j] === kind) j += 1;
    if (j - i < shortest) classes.fill(COIL, i, j);
    i = j;
  }
}

export interface TubeSamples {
  /** x, y, z, radius per sample. */
  data: Float32Array;
  count: number;
  /** For each sample, the nearest C-alpha as an index within this stretch (add the stretch's `first` for the trace index). */
  nearest: Int32Array;
  /** Per input C-alpha, its class. */
  classes: Uint8Array;
}

/** A uniform Catmull-Rom spline through the points, `sub` samples per interval, with a radius per control point. */
function spline(points: Float32Array, radii: number[], n: number, sub: number): { data: Float32Array; nearest: number[] } {
  const total = (n - 1) * sub + 1;
  const data = new Float32Array(total * 4);
  const nearest: number[] = [];
  const get = (i: number): Vec3 => {
    if (i < 0) {
      const a = at(points, 0);
      const b = at(points, 1);
      return [2 * a[0] - b[0], 2 * a[1] - b[1], 2 * a[2] - b[2]];
    }
    if (i >= n) {
      const a = at(points, n - 1);
      const b = at(points, n - 2);
      return [2 * a[0] - b[0], 2 * a[1] - b[1], 2 * a[2] - b[2]];
    }
    return at(points, i);
  };
  let w = 0;
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = get(i - 1);
    const p1 = get(i);
    const p2 = get(i + 1);
    const p3 = get(i + 2);
    for (let s = 0; s < sub; s += 1) {
      const t = s / sub;
      const t2 = t * t;
      const t3 = t2 * t;
      for (let k = 0; k < 3; k += 1) {
        data[4 * w + k] = 0.5 * (2 * p1[k]! + (-p0[k]! + p2[k]!) * t + (2 * p0[k]! - 5 * p1[k]! + 4 * p2[k]! - p3[k]!) * t2 + (-p0[k]! + 3 * p1[k]! - 3 * p2[k]! + p3[k]!) * t3);
      }
      data[4 * w + 3] = radii[i]! + (radii[i + 1]! - radii[i]!) * t;
      nearest.push(t < 0.5 ? i : i + 1);
      w += 1;
    }
  }
  const last = at(points, n - 1);
  data[4 * w] = last[0];
  data[4 * w + 1] = last[1];
  data[4 * w + 2] = last[2];
  data[4 * w + 3] = radii[n - 1]!;
  nearest.push(n - 1);
  return { data, nearest };
}

/**
 * Samples the tubes of one chain's trace. The trace is cut wherever two consecutive points are further apart than
 * `breakDistance` (a gap in the model), so a missing loop is not bridged by a line the structure does not have.
 * Returns one list of samples per unbroken stretch of at least two points.
 */
export function sampleTubes(trace: Float32Array, n: number, breakDistance: number, sub: number): { samples: TubeSamples; first: number }[] {
  const stretches: [number, number][] = [];
  let start = 0;
  for (let i = 1; i <= n; i += 1) {
    if (i === n || vdistance(at(trace, i - 1), at(trace, i)) > breakDistance) {
      if (i - start >= 2) stretches.push([start, i]);
      start = i;
    }
  }
  return stretches.map(([from, to]) => {
    const count = to - from;
    const slice = trace.subarray(3 * from, 3 * to);
    const classes = classifySecondary(slice, count);
    const raw = Array.from(classes, (c) => RADIUS[c as 0 | 1 | 2]);
    const radii = raw.map((r, i) => 0.25 * (raw[Math.max(0, i - 1)] ?? r) + 0.5 * r + 0.25 * (raw[Math.min(count - 1, i + 1)] ?? r));
    const { data, nearest } = spline(slice, radii, count, sub);
    return { first: from, samples: { data, count: data.length / 4, nearest: Int32Array.from(nearest), classes } };
  });
}
