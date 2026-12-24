// Which residues the backbone is drawn as helix and as strand. Where the file has the backbone's N, C and O the classes come
// from its hydrogen bonds, by the electrostatic criterion of Kabsch and Sander (Biopolymers 22, 2577, 1983). A trace of
// C-alphas alone (a coarse-grained model) is read by its distances instead. Either way it is a drawing aid: it chooses the
// shape of a ribbon and is never reported as a finding.
import { vdistance, vnormalize, vsub } from './math';
import type { Vec3 } from './types';

export const COIL = 0;
export const HELIX = 1;
export const STRAND = 2;

/** One residue of a polymer chain: its C-alpha, and the other backbone atoms where the file has them. */
export interface Backbone {
  ca: Vec3;
  n: Vec3 | null;
  c: Vec3 | null;
  o: Vec3 | null;
  /** Bonded to the residue before it: the same chain, with no gap in the model. */
  joined: boolean;
}

// 332 x 0.42e x 0.20e, in kcal/mol times angstroms, and the energy below which a pair counts as bonded.
const COUPLING = 27.9;
const BONDED = -0.5;
/** No two residues whose C-alphas are further apart than this share a backbone hydrogen bond. */
const REACH = 9;

/** Every backbone hydrogen bond as `acceptor * n + donor` (C=O of the first residue to N-H of the second). */
function hydrogenBonds(chain: Backbone[]): Set<number> {
  const n = chain.length;
  const bonds = new Set<number>();
  // The amide hydrogen, one angstrom from N, opposite the carbonyl before it.
  const hydrogen = chain.map((r, i) => {
    const before = r.joined ? chain[i - 1] : undefined;
    if (!r.n || !before?.c || !before.o) return null;
    const u = vnormalize(vsub(before.c, before.o));
    return [r.n[0] + u[0], r.n[1] + u[1], r.n[2] + u[2]] as Vec3;
  });
  const test = (a: number, d: number) => {
    const { c, o } = chain[a]!;
    const donor = chain[d]!.n;
    const h = hydrogen[d];
    if (!c || !o || !donor || !h || d === a || d === a + 1) return;
    const energy = COUPLING * (1 / vdistance(o, donor) + 1 / vdistance(c, h) - 1 / vdistance(o, h) - 1 / vdistance(c, donor));
    if (energy < BONDED) bonds.add(a * n + d);
  };
  // Sorted along x, so a residue is compared only with those that can be near it.
  const order = chain.map((_, i) => i).sort((p, q) => chain[p]!.ca[0] - chain[q]!.ca[0]);
  for (let s = 0; s < n; s += 1) {
    const i = order[s]!;
    const p = chain[i]!.ca;
    for (let t = s + 1; t < n; t += 1) {
      const j = order[t]!;
      const q = chain[j]!.ca;
      if (q[0] - p[0] > REACH) break;
      if (Math.abs(q[1] - p[1]) > REACH || Math.abs(q[2] - p[2]) > REACH || vdistance(p, q) > REACH) continue;
      test(i, j);
      test(j, i);
    }
  }
  return bonds;
}

function fromBonds(chain: Backbone[]): Uint8Array {
  const n = chain.length;
  const bonds = hydrogenBonds(chain);
  const has = (acceptor: number, donor: number) => acceptor >= 0 && donor >= 0 && acceptor < n && donor < n && bonds.has(acceptor * n + donor);
  const out = new Uint8Array(n);

  // The model lists every chain after the one before it. Two residues that are near each other in the list are near in a chain
  // only if no gap lies between them: the last residue of one chain and the first of the next are not neighbours.
  const stretch = new Int32Array(n);
  for (let i = 1; i < n; i += 1) stretch[i] = stretch[i - 1]! + (chain[i]!.joined ? 0 : 1);
  const together = (i: number, j: number) => i >= 0 && j < n && stretch[i] === stretch[j];

  // A residue in a ladder: two bonds that join it to a partner of another strand, parallel or antiparallel.
  const bridged = new Uint8Array(n);
  const bridge = (i: number, j: number) => {
    if (stretch[i] !== stretch[j] || Math.abs(i - j) > 2) bridged[i] = bridged[j] = 1;
  };
  for (const key of bonds) {
    const a = Math.floor(key / n);
    const d = key % n;
    if (has(d, a)) bridge(a, d);
    if (together(d - 2, d) && together(a, a + 2) && has(d - 2, a + 2)) bridge(a + 1, d - 1);
    if (together(a, a + 2) && has(d, a + 2)) bridge(a + 1, d);
  }
  const partOfOne = (i: number, beside: number) => i >= 0 && i < n && stretch[i] === stretch[beside] && bridged[i] === 1;
  for (let i = 0; i < n; i += 1) {
    const near = (k: number) => partOfOne(i + k, i);
    if (partOfOne(i, i) ? near(-1) || near(1) || near(2) || near(-2) : near(-1) && near(1)) out[i] = STRAND;
  }

  // Two consecutive turns of the same kind begin a helix: four residues apart (alpha), then three (3-10) and five (pi).
  for (const turn of [4, 3, 5]) {
    for (let i = 1; i + turn < n; i += 1) {
      if (!has(i - 1, i - 1 + turn) || !has(i, i + turn)) continue;
      for (let k = i; k < i + turn; k += 1) if (turn === 4 || out[k] === COIL) out[k] = HELIX;
    }
  }
  return out;
}

/** The classes of an unbroken trace from its C-alpha distances alone. */
function fromDistances(chain: Backbone[]): Uint8Array {
  const n = chain.length;
  const out = new Uint8Array(n);
  const far = (i: number, j: number) => vdistance(chain[i]!.ca, chain[j]!.ca);
  for (let i = 0; i + 4 < n; i += 1) {
    const d3 = far(i, i + 3);
    const d4 = far(i, i + 4);
    if (d3 >= 4.6 && d3 <= 5.9 && d4 >= 5.6 && d4 <= 6.9) out.fill(HELIX, i, i + 4);
  }
  for (let i = 0; i + 2 < n; i += 1) {
    if (out[i] === HELIX || out[i + 1] === HELIX || out[i + 2] === HELIX) continue;
    const d2 = far(i, i + 2);
    if (d2 >= 6.1 && d2 <= 7.4) out.fill(STRAND, i, i + 3);
  }
  return out;
}

/** The class of every residue. A run of a class never crosses a gap, and one too short to read as a shape is drawn as coil. */
export function assignSecondary(chain: Backbone[]): Uint8Array {
  const n = chain.length;
  const full = chain.filter((r) => r.n && r.c && r.o).length >= 0.6 * n;
  const out = full ? fromBonds(chain) : new Uint8Array(n);
  for (let from = 0; from < n; ) {
    let to = from + 1;
    while (to < n && chain[to]!.joined) to += 1;
    if (!full) out.set(fromDistances(chain.slice(from, to)), from);
    for (let i = from; i < to; ) {
      const kind = out[i]!;
      let j = i;
      while (j < to && out[j] === kind) j += 1;
      if (j - i < (kind === HELIX ? 4 : 3)) out.fill(COIL, i, j);
      i = j;
    }
    from = to;
  }
  return out;
}
