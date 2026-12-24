// The contour lines of the Home hero: an invented "energy landscape" (a few Gaussian wells and one ridge) drawn as
// iso-lines by marching squares. Pure and seeded, so the same seed always gives the same picture; decoration only,
// never data (the hero says so by being aria-hidden). Segments are joined into polylines to keep the path short.

export interface ContourOptions {
  width: number;
  height: number;
  seed?: number;
  /** Number of iso-levels. */
  levels?: number;
  /** Grid cell size in the same units as width and height. */
  cell?: number;
}

export interface ContourLevel {
  /** 0 is the shallowest line, `levels - 1` the deepest. */
  index: number;
  d: string;
}

/** A small, fast, seedable generator (mulberry32). */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Well {
  x: number;
  y: number;
  sx: number;
  sy: number;
  depth: number;
}

function makeField(width: number, height: number, seed: number): (x: number, y: number) => number {
  const rand = prng(seed);
  const wells: Well[] = [];
  const count = 5;
  for (let i = 0; i < count; i++) {
    wells.push({
      x: width * (0.45 + rand() * 0.5),
      y: height * (0.1 + rand() * 0.8),
      sx: width * (0.07 + rand() * 0.1),
      sy: height * (0.12 + rand() * 0.18),
      depth: 0.45 + rand() * 0.55,
    });
  }
  const phase = rand() * Math.PI * 2;
  return (x, y) => {
    let v = 0;
    for (const w of wells) {
      const dx = (x - w.x) / w.sx;
      const dy = (y - w.y) / w.sy;
      v += w.depth * Math.exp(-(dx * dx + dy * dy) / 2);
    }
    // A gentle ripple so the outer lines are not perfect ovals.
    v += 0.06 * Math.sin(x / (width * 0.09) + phase) * Math.cos(y / (height * 0.2) - phase);
    return v;
  };
}

type Point = [number, number];

/** Iso-lines of `field` at `level` by marching squares, joined into polylines. */
export function isoLines(field: (x: number, y: number) => number, width: number, height: number, cell: number, level: number): Point[][] {
  const cols = Math.ceil(width / cell);
  const rows = Math.ceil(height / cell);
  const grid: number[][] = [];
  for (let j = 0; j <= rows; j++) {
    const row: number[] = [];
    for (let i = 0; i <= cols; i++) row.push(field(i * cell, j * cell));
    grid.push(row);
  }
  const at = (i: number, j: number): number => grid[j]?.[i] ?? 0;
  const lerp = (a: number, b: number): number => (a === b ? 0.5 : (level - a) / (b - a));
  // An edge id is shared by the two cells that touch it, so segments join by id.
  const pointOf = new Map<string, Point>();
  const edgeId = (kind: 'h' | 'v', i: number, j: number): string => `${kind}${i},${j}`;
  const horizontal = (i: number, j: number): string => {
    const id = edgeId('h', i, j);
    if (!pointOf.has(id)) pointOf.set(id, [(i + lerp(at(i, j), at(i + 1, j))) * cell, j * cell]);
    return id;
  };
  const vertical = (i: number, j: number): string => {
    const id = edgeId('v', i, j);
    if (!pointOf.has(id)) pointOf.set(id, [i * cell, (j + lerp(at(i, j), at(i, j + 1))) * cell]);
    return id;
  };
  const segments: [string, string][] = [];
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const tl = at(i, j) >= level ? 1 : 0;
      const tr = at(i + 1, j) >= level ? 1 : 0;
      const br = at(i + 1, j + 1) >= level ? 1 : 0;
      const bl = at(i, j + 1) >= level ? 1 : 0;
      const code = (tl << 3) | (tr << 2) | (br << 1) | bl;
      if (code === 0 || code === 15) continue;
      const top = () => horizontal(i, j);
      const bottom = () => horizontal(i, j + 1);
      const left = () => vertical(i, j);
      const right = () => vertical(i + 1, j);
      switch (code) {
        case 1: case 14: segments.push([left(), bottom()]); break;
        case 2: case 13: segments.push([bottom(), right()]); break;
        case 3: case 12: segments.push([left(), right()]); break;
        case 4: case 11: segments.push([top(), right()]); break;
        case 6: case 9: segments.push([top(), bottom()]); break;
        case 7: case 8: segments.push([left(), top()]); break;
        case 5: segments.push([left(), top()], [bottom(), right()]); break;
        case 10: segments.push([top(), right()], [left(), bottom()]); break;
        default: break;
      }
    }
  }
  // Join segments that share an endpoint into polylines.
  const adjacency = new Map<string, string[]>();
  for (const [a, b] of segments) {
    (adjacency.get(a) ?? adjacency.set(a, []).get(a)!).push(b);
    (adjacency.get(b) ?? adjacency.set(b, []).get(b)!).push(a);
  }
  const used = new Set<string>();
  const key = (a: string, b: string): string => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const lines: Point[][] = [];
  const walk = (start: string, firstNext: string): string[] => {
    const ids = [start];
    let prev = start;
    let cur = firstNext;
    used.add(key(prev, cur));
    ids.push(cur);
    for (;;) {
      const next = (adjacency.get(cur) ?? []).find((n) => !used.has(key(cur, n)));
      if (next === undefined) break;
      used.add(key(cur, next));
      ids.push(next);
      prev = cur;
      cur = next;
      if (cur === start) break;
    }
    return ids;
  };
  // Open lines first (they start at a node of degree one), then the closed loops.
  const starts = [...adjacency.entries()].sort((x, y) => x[1].length - y[1].length);
  for (const [id, neighbours] of starts) {
    for (const n of neighbours) {
      if (used.has(key(id, n))) continue;
      const ids = walk(id, n);
      lines.push(ids.map((p) => pointOf.get(p)!).filter(Boolean));
    }
  }
  return lines;
}

const fmt = (n: number): string => String(Math.round(n * 10) / 10);

/**
 * The iso-lines of the landscape as one SVG path per level, each closed round the ground at or above it, so that a level can
 * be filled as well as drawn. Along a contour the exact direction is known (it runs square to the slope), so the curves
 * between the points carry it and nothing shows of the grid.
 */
export function contourPaths({ width, height, seed = 7, levels = 9, cell = 8 }: ContourOptions): ContourLevel[] {
  const field = makeField(width, height, seed);
  // The ground falls away outside the picture, where the open lines meet.
  const margin = 5 * cell;
  const inside = (x: number, y: number) => Math.min(x, y, width + 2 * margin - x, height + 2 * margin - y) >= cell;
  const wide = (x: number, y: number) => (inside(x, y) ? field(x - margin, y - margin) : -1);
  const along = ([x, y]: Point, dx: number, dy: number): Point => {
    const tx = field(x, y - 1) - field(x, y + 1), ty = field(x + 1, y) - field(x - 1, y);
    const scale = Math.hypot(dx, dy) / 3 / (Math.hypot(tx, ty) || 1) * (tx * dx + ty * dy < 0 ? -1 : 1);
    return [tx * scale, ty * scale];
  };
  const out: ContourLevel[] = [];
  for (let k = 0; k < levels; k++) {
    const level = 0.1 + (k / Math.max(1, levels - 1)) * 0.95;
    const d = isoLines(wide, width + 2 * margin, height + 2 * margin, cell, level)
      .filter((line) => line.length > 2)
      .map((line) => {
        const points = line.map(([x, y]): Point => [x - margin, y - margin]);
        return points.map((p, i) => {
          if (i === 0) return `M${fmt(p[0])} ${fmt(p[1])}`;
          const from = points[i - 1]!;
          const dx = p[0] - from[0], dy = p[1] - from[1];
          if ([from, p].some(([x, y]) => Math.min(x, y, width - x, height - y) < -margin + 2 * cell)) return `L${fmt(p[0])} ${fmt(p[1])}`;
          const a = along(from, dx, dy), b = along(p, dx, dy);
          return `C${fmt(from[0] + a[0])} ${fmt(from[1] + a[1])} ${fmt(p[0] - b[0])} ${fmt(p[1] - b[1])} ${fmt(p[0])} ${fmt(p[1])}`;
        }).join('') + 'Z';
      })
      .join('');
    if (d) out.push({ index: k, d });
  }
  return out;
}
