// The backbone as one seamless ribbon. A spline runs through every C-alpha exactly, so the ribbon never leaves the
// coordinates of the file; its section is round on a coil and opens into a slender band on a helix and a strand. The
// renderers sweep that section along pairs of frames. A frame carries the slopes of the band as well as its size, so the
// normals are those of the smooth surface and not of the facets it is drawn with.
import { clamp, vadd, vcross, vdot, vlength, vnormalize, vscale, vsub } from './math';
import { COIL, HELIX, STRAND } from './secondary';
import type { Vec3 } from './types';

/** Two frames: centre and half width; the direction of the width and half thickness; tangent and slot; two slopes, twist, layer. */
export const RIBBON_FLOATS = 32;

/** Two C-alphas nearer than this are one residue written twice, in angstroms. */
const COINCIDENT = 0.05;
const TUBE = 0.23;
const WIDE = 1.02;
const THICK = 0.2;
const ARROW = 1.62;
/** The length of the barbs of an arrowhead, as a part of an interval between two residues. */
const FLARE = 0.1;
/** The cosine of the angle (26 degrees) within which the width of the band may come to the direction of the chain. */
const TURNED = 0.9;
/** The most a band may turn about the chain, in radians per angstrom, times how far its edge is from its middle in angstroms. */
const SPUN = 0.6;

type Halves = [number, number];

interface Path {
  points: Vec3[];
  /** The derivative at each point, per interval. */
  slopes: Vec3[];
  /** The axis a residue of a helix turns about. */
  axes: (Vec3 | null)[];
}

/**
 * A curve through every point. On a coil and a strand its slope is that of Catmull and Rom: half the chord between the two
 * neighbours. A helix turns by about a hundred degrees at each residue, too far for a chord to stand for a slope, and the
 * curve would be a polygon with soft corners. There, the part of the chord that goes round the axis is lengthened to that
 * of an arc, and the part along the axis is kept: the curve is then round to within half a hundredth of its radius.
 */
function pathOf(points: Vec3[], classes: ArrayLike<number> | null): Path {
  const last = points.length - 1;
  const axes: (Vec3 | null)[] = [];
  const bend = (i: number): Vec3 | null => {
    // A turn is part of the helix only where the residue before it and the one after it are too: at the end of a helix the third
    // point is on the chain that leaves it, and the turn it makes with the other two says nothing about the axis.
    if (i < 1 || i >= last || classes?.[i - 1] !== HELIX || classes[i] !== HELIX || classes[i + 1] !== HELIX) return null;
    const v = vsub(vscale(points[i]!, 2), vadd(points[i - 1]!, points[i + 1]!));
    return vlength(v) > 1e-3 ? vnormalize(v) : null;
  };
  const slopes = points.map((p, i): Vec3 => {
    axes.push(null);
    const chord = vsub(points[Math.min(last, i + 1)]!, points[Math.max(0, i - 1)]!);
    if (i === 0 || i === last) return chord;
    const half = vscale(chord, 0.5);
    const here = bend(i);
    if (!here || !p) return half;
    let axis: Vec3 = [0, 0, 0];
    let turn = 0;
    let pairs = 0;
    for (const [a, b] of [[bend(i - 1), here], [here, bend(i + 1)]]) {
      if (!a || !b) continue;
      const angle = Math.acos(clamp(vdot(a, b), -1, 1));
      if (angle < 1 || angle > 2.5) continue;
      axis = vadd(axis, vnormalize(vcross(a, b)));
      turn += angle;
      pairs += 1;
    }
    if (pairs === 0 || vlength(axis) < 0.5) return half;
    turn /= pairs;
    axis = vnormalize(axis);
    axes[i] = axis;
    const along = vscale(axis, vdot(chord, axis));
    return vadd(vscale(along, 0.5), vscale(vsub(chord, along), (2 * Math.tan(turn / 4)) / Math.sin(turn)));
  });
  // The first and the last residues of a helix have a neighbour outside it, and take the axis of the nearest one that has not.
  const found = [...axes];
  points.forEach((_, i) => {
    for (const k of [1, -1, 2, -2]) if (classes?.[i] === HELIX && classes[i + k] === HELIX) axes[i] ??= found[i + k] ?? null;
  });
  return { points, slopes, axes };
}

const mixed = (terms: [number, Vec3][]): Vec3 => {
  const v: Vec3 = [0, 0, 0];
  for (const [w, p] of terms) for (let axis = 0; axis < 3; axis += 1) v[axis]! += w * p[axis]!;
  return v;
};
/** The point of the path at `t` between residue `i` and the next one, and its derivative there. */
const pointAt = ({ points, slopes }: Path, i: number, t: number): Vec3 => {
  const s = t * t * (3 - 2 * t);
  return mixed([[1 - s, points[i]!], [s, points[i + 1]!], [t * (1 - t) ** 2, slopes[i]!], [t * t * (t - 1), slopes[i + 1]!]]);
};
const slopeAt = ({ points, slopes }: Path, i: number, t: number): Vec3 =>
  mixed([[6 * t * (t - 1), points[i]!], [6 * t * (1 - t), points[i + 1]!], [(1 - t) * (1 - 3 * t), slopes[i]!], [t * (3 * t - 2), slopes[i + 1]!]]);

/**
 * Appends the ribbon of one unbroken stretch of C-alphas to `out`. `slotOf` names the colour of a residue; `sub` is the
 * number of steps between two residues.
 */
export function sweepRibbon(out: number[], given: Vec3[], givenClasses: ArrayLike<number>, givenSlot: (i: number) => number, sub: number, layer: number): void {
  // A C-alpha written twice (an alternate location kept as a second record) leaves a stretch with no direction, and a class nobody
  // gave is a coil: neither may reach the frames.
  const kept: number[] = [];
  given.forEach((p, i) => {
    const before = given[kept[kept.length - 1]!];
    if (!before || vlength(vsub(p, before)) > COINCIDENT) kept.push(i);
  });
  const trace = kept.map((i) => given[i]!);
  const classes = kept.map((i) => givenClasses[i] ?? COIL);
  const slotOf = (i: number): number => givenSlot(kept[i]!);
  const n = trace.length;
  if (n < 2) return;
  const last = n - 1;
  const path = pathOf(trace, classes);

  // The width of the band lies along the axis of a helix, and in a sheet along the binormal of the trace, whose sign
  // alternates with the pleats. A coil is round and shows no direction: it carries that of the band before it over to that
  // of the band after it, so that a band does not twist while it narrows. It is carried as the chain turns, and not about the
  // chain: a direction that has to follow a turn of ninety degrees is turned by it and nothing more.
  const along = path.slopes.map((slope) => vnormalize(slope));
  /** `dir` turned about the axis `k` by the angle whose cosine and sine are given (Rodrigues). */
  const rotated = (dir: Vec3, k: Vec3, cos: number, sin: number): Vec3 =>
    vnormalize(vadd(vadd(vscale(dir, cos), vscale(vcross(k, dir), sin)), vscale(k, vdot(k, dir) * (1 - cos))));
  /** `dir` as the chain turns from the direction `a` to the direction `c`, by that turn alone. */
  const turned = (dir: Vec3, a: Vec3, c: Vec3): Vec3 => {
    const axis = vcross(a, c);
    const sin = vlength(axis);
    return sin < 1e-6 ? dir : rotated(dir, vscale(axis, 1 / sin), vdot(a, c), sin);
  };
  const follow = (dir: Vec3, from: number, to: number): Vec3 => turned(dir, along[from]!, along[to]!);
  /** The direction of the width at every residue, and the smooth curve of those directions that the band follows. `carried` are residues that leave theirs to their neighbours. */
  const plan = (carried: ReadonlySet<number>): { across: Vec3[]; guide: Path } => {
    const across: Vec3[] = [];
    let kept: Vec3 = Math.abs(along[0]![1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    kept = vnormalize(vsub(kept, vscale(along[0]!, vdot(kept, along[0]!))));
    let coil = 0;
    for (let i = 0; i < n; i += 1) {
      const mid = Math.min(Math.max(i, 1), Math.max(1, last - 1));
      const b = path.axes[i] ?? (mid < last ? vcross(vsub(trace[mid]!, trace[mid - 1]!), vsub(trace[mid + 1]!, trace[mid]!)) : kept);
      if (classes[i] === COIL || vlength(b) <= 1e-3 || carried.has(i)) {
        if (i > 0) kept = follow(kept, i - 1, i);
        coil += 1;
      } else {
        const u = vnormalize(b);
        kept = vdot(u, kept) < 0 ? vscale(u, -1) : u;
        let back = kept;
        for (let k = 1; k <= coil; k += 1) {
          back = follow(back, i - k + 1, i - k);
          const t = coil === i ? 1 : 1 - k / (coil + 1);
          const w = t * t * (3 - 2 * t);
          across[i - k] = vnormalize(vadd(vscale(across[i - k]!, 1 - w), vscale(back, w)));
        }
        coil = 0;
      }
      across.push(kept);
    }
    const calm = across.map((b, i) => vnormalize(mixed([[1, across[Math.max(0, i - 1)]!], [2, b], [1, across[Math.min(last, i + 1)]!]])));
    return { across, guide: { points: calm, slopes: calm.map((_, i) => vscale(vsub(calm[Math.min(last, i + 1)]!, calm[Math.max(0, i - 1)]!), 0.5)), axes: [] } };
  };
  const wide = (i: number): number => (classes[i] === COIL || (classes[i] === STRAND && (i === last || classes[i + 1] !== STRAND)) ? TUBE : WIDE);
  const thick = (i: number): number => (classes[i] === COIL ? TUBE : THICK);
  // The band lies in the plane across the chain, so its width must neither come near the chain's own direction nor turn about
  // it faster than a band can be drawn. Where the chain leaves a helix along its axis, or bends sharply as it leaves, one or
  // the other happens between two residues whatever the direction is at either of them: the width spins in a few tenths of
  // an angstrom. The residues at the ends of such an interval give up their direction and take that of their neighbours,
  // turned as the chain turns.
  const carried = new Set<number>();
  let { guide } = plan(carried);
  const strained = (i: number): boolean => {
    const look = (t: number): { tangent: Vec3; side: Vec3; speed: number } => {
      const along = slopeAt(path, i, t);
      const speed = Math.max(1e-6, vlength(along));
      const tangent = vscale(along, 1 / speed);
      const g = pointAt(guide, i, t);
      return { tangent, side: vnormalize(vsub(g, vscale(tangent, vdot(g, tangent)))), speed };
    };
    const room = Math.max(wide(i), wide(i + 1)) - Math.min(thick(i), thick(i + 1));
    for (let k = 1; k < 8; k += 1) {
      const t = k / 8;
      const { tangent, side, speed } = look(t);
      if (Math.abs(vdot(vnormalize(pointAt(guide, i, t)), tangent)) > TURNED) return true;
      const [ahead, behind] = [look(t + 0.01).side, look(t - 0.01).side];
      if (room * Math.abs(vdot(vsub(ahead, behind), vcross(tangent, side))) / (0.02 * speed) > SPUN) return true;
    }
    return false;
  };
  for (let pass = 0; pass < 4; pass += 1) {
    const grown = carried.size;
    for (let i = 0; i < last; i += 1) if (strained(i)) for (const r of [i, i + 1]) if (classes[r] !== COIL) carried.add(r);
    if (carried.size === grown) break;
    guide = plan(carried).guide;
  }

  // An arrowhead takes the last two intervals of a strand, or the last one of a short strand.
  const head = (i: number): { at: number; of: number } | null => {
    if (classes[i] !== STRAND) return null;
    let start = i;
    let end = i;
    while (start > 0 && classes[start - 1] === STRAND) start -= 1;
    while (end < last && classes[end + 1] === STRAND) end += 1;
    const of = end - start >= 3 ? 2 : 1;
    return i < end && i >= end - of ? { at: i - (end - of), of } : null;
  };

  // One smooth piece of the interval after residue `i`, over the values of `steps`. Pieces meet in a crease, or in nothing to see.
  const piece = (i: number, steps: number[], halves: (t: number) => Halves) => {
    const t0 = steps[0]!;
    const t1 = steps[steps.length - 1]!;
    // Between two residues that leave their direction to their neighbours nothing holds the band: it follows the chain, turned
    // by its turns and by nothing else, and takes up in the course of the interval what little twist is left to meet the next.
    const loose = (classes[i] === COIL || carried.has(i)) && (classes[i + 1] === COIL || carried.has(i + 1));
    const face = (point: Vec3, tangent: Vec3): Vec3 => vnormalize(vsub(point, vscale(tangent, vdot(point, tangent))));
    const first = vnormalize(slopeAt(path, i, 0));
    const last = vnormalize(slopeAt(path, i, 1));
    const from = face(guide.points[i]!, first);
    const to = face(guide.points[i + 1]!, last);
    const arrived = turned(from, first, last);
    let gap = Math.atan2(vdot(vcross(arrived, to), last), vdot(arrived, to));
    if (gap > Math.PI / 2) gap -= Math.PI;
    else if (gap < -Math.PI / 2) gap += Math.PI;
    const place = (t: number) => {
      const along = slopeAt(path, i, t);
      const speed = Math.max(1e-6, vlength(along));
      const tangent = vscale(along, 1 / speed);
      if (loose) {
        const k = t * t * (3 - 2 * t) * gap;
        return { speed, tangent, side: rotated(turned(from, first, tangent), tangent, Math.cos(k), Math.sin(k)) };
      }
      return { speed, tangent, side: face(pointAt(guide, i, t), tangent) };
    };
    const frames = steps.map((t) => {
      const { speed, tangent, side } = place(t);
      const lo = Math.max(t0, t - 0.002);
      const hi = Math.min(t1, t + 0.002);
      const [a, b] = halves(t);
      const [a0, b0] = halves(lo);
      const [a1, b1] = halves(hi);
      const ds = (hi - lo) * speed;
      const twist = vdot(vsub(place(hi).side, place(lo).side), vcross(tangent, side)) / ds;
      const steep = (d: number) => clamp(d / ds, -30, 30);
      return [...pointAt(path, i, t), a, ...side, b, ...tangent, slotOf(t < 0.5 ? i : i + 1), steep(a1 - a0), steep(b1 - b0), twist, layer];
    });
    for (let k = 1; k < frames.length; k += 1) out.push(...frames[k - 1]!, ...frames[k]!);
  };
  const even = (from: number, to: number): number[] => {
    const steps = Math.max(1, Math.round(sub * (to - from)));
    return Array.from({ length: steps + 1 }, (_, k) => from + ((to - from) * k) / steps);
  };

  for (let i = 0; i < last; i += 1) {
    const tip = Math.min(0.2, TUBE / Math.max(vlength(slopeAt(path, i, i === 0 ? 0 : 1)), 1e-6));
    const from = i === 0 ? tip : 0;
    const to = i === last - 1 ? 1 - tip : 1;
    const arrow = head(i);
    const flares = arrow?.at === 0;
    const base = from + FLARE;
    const halves = (t: number): Halves => {
      const s = t * t * (3 - 2 * t);
      const b = thick(i) + (thick(i + 1) - thick(i)) * s;
      if (!arrow) return [wide(i) + (wide(i + 1) - wide(i)) * s, b];
      // It flares at once, in one round sweep, and closes on the C-alpha it points at.
      const f = (t - from) / FLARE;
      if (flares && t <= base) return [WIDE + (ARROW - WIDE) * f * f * (3 - 2 * f), b];
      return [ARROW + (TUBE - ARROW) * ((arrow.at + t - base) / (arrow.of - base)), b];
    };
    // The ends of a stretch are closed by the band itself, rounded over the last quarter of an angstrom.
    const round = (steps: number[], x: (t: number) => number) =>
      piece(i, steps, (t) => {
        const [a, b] = halves(t);
        const k = Math.sqrt(Math.max(0.0004, 1 - x(t) ** 2));
        return [a * k, b * k];
      });
    const arc = [0, 0.02, 0.07, 0.16, 0.29, 0.45, 0.63, 0.81, 1];
    if (i === 0) round(arc.map((k) => k * tip), (t) => 1 - t / tip);
    if (flares) piece(i, [0, 0.17, 0.34, 0.5, 0.66, 0.83, 1].map((k) => from + k * FLARE), halves);
    piece(i, even(flares ? base : from, to), halves);
    if (i === last - 1) round(arc.map((k) => 1 - k * tip).reverse(), (t) => 1 - (1 - t) / tip);
  }
}

/** Points along the same curve, `sub` to an interval, for a line that is drawn without a band. */
export function traceline(trace: Vec3[], sub: number, classes: ArrayLike<number> | null = null): Vec3[] {
  const last = trace.length - 1;
  if (last < 1) return [...trace];
  const path = pathOf(trace, classes);
  const out: Vec3[] = [];
  for (let i = 0; i < last; i += 1) for (let k = 0; k < sub; k += 1) out.push(pointAt(path, i, k / sub));
  out.push(trace[last]!);
  return out;
}
