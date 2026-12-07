// Tolerant readers and pure box helpers for NEW.POCKET (UX_SPEC 4.2, owner W5).
// Normalises both the full FastAPI ReceptorDoc and the simplified fake-api shapes, without inventing coordinates.
import type { BoxCheckDoc, BoxSource, ReceptorDoc } from '../../../shared/api';
import { gridIntervals } from '../../../shared/lib';
import type { ViewerBox } from '../../../shared/viewer';

export type PocketWay = 'ligand' | 'residues' | 'pocket' | 'reference_file' | 'coordinates' | 'blind';

export interface NormalizedHeteroOption {
  key: string;
  label: string;
  category?: string;
}

export interface NormalizedSavedPocket {
  id: string;
  name: string;
  center: [number, number, number];
  size: [number, number, number];
  spacing: number | null;
}

export interface GridReadout {
  /** The spacing the readout was made with: the server's box when it answered, else the draft's. */
  spacing: number;
  intervals: [number, number, number];
  gridPoints: [number, number, number];
  snappedSize: [number, number, number];
  volumeA3: number;
}

function asVec3(raw: unknown): [number, number, number] | null {
  if (!Array.isArray(raw) || raw.length < 3) return null;
  const a = Number(raw[0]);
  const b = Number(raw[1]);
  const c = Number(raw[2]);
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) return null;
  return [a, b, c];
}

export function isValidBox(center: [number | null, number | null, number | null], size: [number | null, number | null, number | null]): ViewerBox | null {
  const [cx, cy, cz] = center;
  const [sx, sy, sz] = size;
  if (cx === null || cy === null || cz === null || sx === null || sy === null || sz === null) return null;
  if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)) return null;
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz)) return null;
  if (sx <= 0 || sy <= 0 || sz <= 0) return null;
  return { center: [cx, cy, cz], size: [sx, sy, sz] };
}

export function readDraftBox(box: { center?: number[]; size?: number[] } | null | undefined): ViewerBox | null {
  if (!box) return null;
  const center = asVec3(box.center);
  const size = asVec3(box.size);
  if (!center || !size) return null;
  if (size[0] <= 0 || size[1] <= 0 || size[2] <= 0) return null;
  return { center, size };
}

/**
 * The groups a box can be fitted around, one option for each group in each chain. The receptor lists one entry per name and chain under the same `key`,
 * so a group found in two chains would give two options with one value, and the second could never be chosen; the value then names the chain too
 * (`ZN:B`, which the server reads as that group in chain B). A group found once keeps its plain `key`.
 */
export function extractHeteroOptions(doc: ReceptorDoc | null | undefined): NormalizedHeteroOption[] {
  if (!doc) return [];
  const rawList = Array.isArray((doc as Record<string, unknown>).hetero) ? ((doc as Record<string, unknown>).hetero as Record<string, unknown>[]) : [];
  const keyOf = (item: Record<string, unknown>) => String(item.key ?? item.resname ?? item.code ?? '').trim();
  const times = new Map<string, number>();
  for (const item of rawList) times.set(keyOf(item), (times.get(keyOf(item)) ?? 0) + 1);
  const out: NormalizedHeteroOption[] = [];
  for (const item of rawList) {
    const resname = String(item.resname ?? item.code ?? '').trim();
    if (!resname || resname === 'HOH' || resname === 'WAT') continue;
    const key = String(item.key ?? resname);
    const chainId = typeof item.chain === 'string' && item.chain ? item.chain : null;
    const chain = chainId ? ` (chain ${chainId})` : '';
    const role = typeof item.role_label === 'string' && item.role_label ? ` — ${item.role_label}` : '';
    const category = typeof item.category === 'string' ? item.category : undefined;
    out.push({ key: chainId && (times.get(keyOf(item)) ?? 0) > 1 ? `${key}:${chainId}` : key, label: `${resname}${chain}${role}`, category });
  }
  return out;
}

const NON_REDOCKABLE_CATEGORIES = new Set(['metal', 'ion', 'additive']);

export function extractRedockableHeteroOptions(doc: ReceptorDoc | null | undefined): NormalizedHeteroOption[] {
  return extractHeteroOptions(doc).filter((opt) => !opt.category || !NON_REDOCKABLE_CATEGORIES.has(opt.category.toLowerCase()));
}

export function extractSavedPockets(doc: ReceptorDoc | null | undefined): NormalizedSavedPocket[] {
  if (!doc) return [];
  const raw = doc as Record<string, unknown>;
  const list = Array.isArray(raw.pockets) ? (raw.pockets as Record<string, unknown>[]) : [];
  const out: NormalizedSavedPocket[] = [];
  for (const item of list) {
    const id = String(item.id ?? item.pocket_id ?? item.name ?? '');
    const name = String(item.name ?? id);
    const nestedBox = item.box && typeof item.box === 'object' ? (item.box as Record<string, unknown>) : null;
    const center = asVec3(item.center ?? nestedBox?.center);
    const size = asVec3(item.size ?? nestedBox?.size);
    const spacing = typeof item.spacing === 'number' ? item.spacing : typeof nestedBox?.spacing === 'number' ? nestedBox.spacing : null;
    if (id && center && size) {
      out.push({ id, name, center, size, spacing });
    }
  }
  return out;
}

/** Prefer the server's BoxCheckDoc grid readout; fall back to pure interval arithmetic while checking. */
export function computeGridReadout(box: ViewerBox, spacing: number | null, check: BoxCheckDoc | null | undefined): GridReadout | null {
  if (check?.box) {
    const iv = asVec3(check.box.intervals);
    const gp = asVec3(check.box.points);
    const sn = asVec3(check.box.size_snapped);
    if (iv && gp && sn) {
      return {
        spacing: check.box.spacing,
        intervals: [Math.round(iv[0]), Math.round(iv[1]), Math.round(iv[2])],
        gridPoints: [Math.round(gp[0]), Math.round(gp[1]), Math.round(gp[2])],
        snappedSize: sn,
        volumeA3: check.box.volume_A3,
      };
    }
  }
  // Without the server's own readout and without a spacing there is nothing honest to compute: no readout, not one made with a spacing of the page's own.
  if (spacing === null || !(spacing > 0)) return null;
  const safeStep = spacing;
  // The intervals the run will build for these edges (an even number, AutoGrid's rule), not the edges rounded to spacings.
  const ix = gridIntervals(box.size[0], safeStep);
  const iy = gridIntervals(box.size[1], safeStep);
  const iz = gridIntervals(box.size[2], safeStep);
  const sx = ix * safeStep;
  const sy = iy * safeStep;
  const sz = iz * safeStep;
  return {
    spacing: safeStep,
    intervals: [ix, iy, iz],
    gridPoints: [ix + 1, iy + 1, iz + 1],
    snappedSize: [sx, sy, sz],
    volumeA3: sx * sy * sz,
  };
}

export function initialWayFromSource(source: BoxSource | null | undefined): PocketWay | null {
  if (!source?.way) return null;
  if (source.way === 'edited' || source.way === 'sample') return 'coordinates';
  return source.way;
}
