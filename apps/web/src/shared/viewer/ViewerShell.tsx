// Shared 3D structure and search-box viewer (UX_SPEC 4.1, 4.2, 6.5; owner W5).
// Checks WebGL 2 honestly: when unavailable, prints the exact fallback message and keeps keyboard box nudging and numeric
// paths completely operable. Never uses engine accent colours for protein chains (neutral tints only, 4.1).
import { RotateCcw, Undo2, Redo2, ZoomIn, ZoomOut } from 'lucide-react';
import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type WheelEvent } from 'react';
import { announce, formatCount, formatDecimal } from '../lib';
import { copy } from '../messages';
import { Button, IconButton, SegmentedControl, cn } from '../ui';
import { parseStructureText, type Atom3D, type Bond3D } from './pdb';

export type BoxHandleId = 'centre' | 'px' | 'nx' | 'py' | 'ny' | 'pz' | 'nz';

export interface ViewerBox {
  center: [number, number, number];
  size: [number, number, number];
}

export interface ViewerPoseOverlay {
  id: string;
  label: string;
  structureText: string;
}

export interface ViewerShellProps {
  structureText?: string | null;
  loading?: boolean;
  box?: ViewerBox | null;
  cube?: boolean;
  spacing?: number;
  onBoxChange?: (next: ViewerBox) => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  viewOptions?: { value: string; label: string; disabledReason?: string }[];
  viewValue?: string;
  onViewChange?: (value: string) => void;
  poses?: ViewerPoseOverlay[];
  /** Override WebGL 2 detection in tests or gallery cells. */
  webgl2Available?: boolean;
  className?: string;
}

let cachedWebGL2: boolean | null = null;

export function detectWebGL2(): boolean {
  if (cachedWebGL2 !== null) return cachedWebGL2;
  if (typeof document === 'undefined' || typeof WebGL2RenderingContext === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('webgl2');
    cachedWebGL2 = Boolean(ctx);
    return cachedWebGL2;
  } catch {
    cachedWebGL2 = false;
    return false;
  }
}

const MIN_SPAN = 1;
const MIN_ZOOM = 0.4;
const MAX_ZOOM = 4.0;
const CHUNK_STRIDE = 8;

export function nudgeBox(
  box: ViewerBox,
  handle: BoxHandleId,
  axis: 0 | 1 | 2,
  delta: number,
  cube = false,
): ViewerBox {
  const center: [number, number, number] = [...box.center];
  const size: [number, number, number] = [...box.size];
  if (handle === 'centre') {
    center[axis] = Math.round((center[axis] + delta) * 100) / 100;
    return { center, size };
  }
  const faceAxis: Record<Exclude<BoxHandleId, 'centre'>, { idx: 0 | 1 | 2; sign: 1 | -1 }> = {
    px: { idx: 0, sign: 1 },
    nx: { idx: 0, sign: -1 },
    py: { idx: 1, sign: 1 },
    ny: { idx: 1, sign: -1 },
    pz: { idx: 2, sign: 1 },
    nz: { idx: 2, sign: -1 },
  };
  const { idx, sign } = faceAxis[handle];
  const grow = delta * sign;
  const nextSpan = Math.max(MIN_SPAN, Math.round((size[idx] + grow) * 100) / 100);
  const actualGrow = nextSpan - size[idx];
  center[idx] = Math.round((center[idx] + (actualGrow / 2) * sign) * 100) / 100;
  if (cube) {
    size[0] = nextSpan;
    size[1] = nextSpan;
    size[2] = nextSpan;
  } else {
    size[idx] = nextSpan;
  }
  return { center, size };
}

function projectPoint(
  pt: [number, number, number],
  origin: [number, number, number],
  yaw: number,
  pitch: number,
  scale: number,
  width: number,
  height: number,
): [number, number, number] {
  const dx = pt[0] - origin[0];
  const dy = pt[1] - origin[1];
  const dz = pt[2] - origin[2];
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const x1 = dx * cy + dz * sy;
  const z1 = -dx * sy + dz * cy;
  const y2 = dy * cp - z1 * sp;
  const z2 = dy * sp + z1 * cp;
  return [width / 2 + x1 * scale, height / 2 - y2 * scale, z2];
}

const BOX_SEGMENTS: [number, number][] = [
  [0, 1], [1, 3], [3, 2], [2, 0],
  [4, 5], [5, 7], [7, 6], [6, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

const BOX_FACES: Record<Exclude<BoxHandleId, 'centre'>, [number, number, number, number]> = {
  nx: [0, 2, 6, 4],
  px: [1, 3, 7, 5],
  ny: [0, 1, 5, 4],
  py: [2, 3, 7, 6],
  nz: [0, 1, 3, 2],
  pz: [4, 5, 7, 6],
};

const HANDLES: { id: BoxHandleId; label: () => string }[] = [
  { id: 'centre', label: () => copy('ui.viewer.handle_centre') },
  { id: 'px', label: () => copy('ui.viewer.handle_px') },
  { id: 'nx', label: () => copy('ui.viewer.handle_nx') },
  { id: 'py', label: () => copy('ui.viewer.handle_py') },
  { id: 'ny', label: () => copy('ui.viewer.handle_ny') },
  { id: 'pz', label: () => copy('ui.viewer.handle_pz') },
  { id: 'nz', label: () => copy('ui.viewer.handle_nz') },
];

function elementColorVar(el: string, secondaryPose: boolean): string {
  if (el === 'N') return 'var(--div-neg)';
  if (el === 'O') return 'var(--crit-text)';
  if (el === 'S' || el === 'P' || el === 'CL' || el === 'BR' || el === 'F') return 'var(--warn)';
  return secondaryPose ? 'var(--seq-2)' : 'var(--ok-text)';
}

function renderMoleculeSticks(
  keyPrefix: string,
  nodeList: Atom3D[],
  links: Bond3D[],
  origin: [number, number, number],
  yaw: number,
  pitch: number,
  scale: number,
  width: number,
  height: number,
  secondaryPose: boolean,
  onHover?: (info: string | null) => void,
) {
  const projected = nodeList.map((a) => ({
    atom: a,
    el: a.element,
    pt: projectPoint([a.x, a.y, a.z], origin, yaw, pitch, scale, width, height),
  }));
  const stickColor = secondaryPose ? 'var(--seq-2)' : 'var(--ok-text)';
  const stickWidth = secondaryPose ? 2.4 : 3.2;
  return (
    <g key={keyPrefix} opacity={secondaryPose ? 0.85 : 1}>
      {links.map((b, idx) => {
        const p1 = projected[b.a];
        const p2 = projected[b.b];
        if (!p1 || !p2 || p1.el === 'H' || p2.el === 'H') return null;
        return (
          <g key={`${keyPrefix}-b-${idx}`}>
            <line
              x1={p1.pt[0]}
              y1={p1.pt[1]}
              x2={p2.pt[0]}
              y2={p2.pt[1]}
              stroke="var(--bg-inset)"
              strokeWidth={stickWidth + 2.2}
              strokeLinecap="round"
            />
            <line
              x1={p1.pt[0]}
              y1={p1.pt[1]}
              x2={p2.pt[0]}
              y2={p2.pt[1]}
              stroke={stickColor}
              strokeWidth={stickWidth}
              strokeLinecap="round"
            />
          </g>
        );
      })}
      {projected.map((item, idx) => {
        if (item.el === 'H') return null;
        const fillVar = elementColorVar(item.el, secondaryPose);
        const radius = item.el === 'C' ? (secondaryPose ? 2.6 : 3.1) : secondaryPose ? 3.2 : 3.9;
        return (
          <circle
            key={`${keyPrefix}-a-${idx}`}
            cx={item.pt[0]}
            cy={item.pt[1]}
            r={radius}
            fill={fillVar}
            stroke="var(--bg-inset)"
            strokeWidth={1.2}
            onPointerEnter={
              onHover
                ? () =>
                    onHover(
                      `${item.el} (${formatDecimal(item.atom.x, 1)}, ${formatDecimal(item.atom.y, 1)}, ${formatDecimal(item.atom.z, 1)}) Å`,
                    )
                : undefined
            }
            onPointerLeave={onHover ? () => onHover(null) : undefined}
          />
        );
      })}
    </g>
  );
}

export function ViewerShell({
  structureText,
  loading = false,
  box,
  cube = false,
  spacing,
  onBoxChange,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  viewOptions,
  viewValue,
  onViewChange,
  poses = [],
  webgl2Available,
  className,
}: ViewerShellProps) {
  const webgl2 = webgl2Available ?? detectWebGL2();
  const parsed = useMemo(() => parseStructureText(structureText), [structureText]);
  const parsedPoses = useMemo(
    () => poses.map((p) => ({ id: p.id, label: p.label, parsed: parseStructureText(p.structureText) })),
    [poses],
  );

  const [yaw, setYaw] = useState(0.52);
  const [pitch, setPitch] = useState(0.32);
  const [zoom, setZoom] = useState(1);
  const [focusOverride, setFocusOverride] = useState<'pocket' | 'protein' | null>(null);
  const [activeHandle, setActiveHandle] = useState<BoxHandleId>('centre');
  const [hoveredHud, setHoveredHud] = useState<string | null>(null);
  const dragRef = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);

  const hasProtein = parsed.backbone.size > 0;
  const pocketTarget = useMemo((): { center: [number, number, number]; radius: number } | null => {
    const firstPoseBounds = parsedPoses[0]?.parsed.bounds;
    if (firstPoseBounds) {
      return {
        center: firstPoseBounds.center,
        radius: Math.max(12, firstPoseBounds.radius * 1.9),
      };
    }
    if (box) {
      return {
        center: box.center,
        radius: Math.max(12, (Math.hypot(box.size[0], box.size[1], box.size[2]) / 2) * 1.15),
      };
    }
    return null;
  }, [box, parsedPoses]);

  const effectiveFocus: 'pocket' | 'protein' =
    focusOverride ?? (parsedPoses.length > 0 && pocketTarget ? 'pocket' : 'protein');

  const resetCamera = useCallback(() => {
    setYaw(0.52);
    setPitch(0.32);
    setZoom(1);
  }, []);

  const stepZoom = useCallback((factor: number) => {
    setZoom((z) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * factor * 100) / 100)));
  }, []);

  const announceBox = useCallback(
    (next: ViewerBox) => {
      const x = formatDecimal(next.size[0], 1);
      const y = formatDecimal(next.size[1], 1);
      const z = formatDecimal(next.size[2], 1);
      if (spacing && spacing > 0) {
        const longSpan = Math.max(next.size[0], next.size[1], next.size[2]);
        const gridCount = formatCount(Math.round(longSpan / spacing) + 1);
        announce(copy('ui.viewer.box_announced', { x, y, z, points: gridCount }));
      } else {
        announce(copy('ui.viewer.box_announced_plain', { x, y, z }));
      }
    },
    [spacing],
  );

  const onHandleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      if (!box || !onBoxChange) return;
      const step = event.shiftKey ? 0.1 : event.altKey ? 2.0 : 0.5;
      let axis: 0 | 1 | 2 | null = null;
      let sign: 1 | -1 = 1;
      if (event.key === 'ArrowRight') {
        axis = 0;
        sign = 1;
      } else if (event.key === 'ArrowLeft') {
        axis = 0;
        sign = -1;
      } else if (event.key === 'ArrowUp') {
        axis = 1;
        sign = 1;
      } else if (event.key === 'ArrowDown') {
        axis = 1;
        sign = -1;
      } else if (event.key === 'PageUp') {
        axis = 2;
        sign = 1;
      } else if (event.key === 'PageDown') {
        axis = 2;
        sign = -1;
      }
      if (axis === null) return;
      event.preventDefault();
      const next = nudgeBox(box, activeHandle, axis, step * sign, cube);
      onBoxChange(next);
      announceBox(next);
    },
    [activeHandle, announceBox, box, cube, onBoxChange],
  );

  const width = 640;
  const height = 340;
  const focusedOnPocket = effectiveFocus === 'pocket' && pocketTarget !== null;
  const origin: [number, number, number] = focusedOnPocket
    ? pocketTarget.center
    : (parsed.bounds?.center ?? pocketTarget?.center ?? [0, 0, 0]);
  const baseRadius = focusedOnPocket
    ? pocketTarget.radius
    : Math.max(
        parsed.bounds?.radius ?? 18,
        box ? Math.hypot(box.size[0], box.size[1], box.size[2]) / 2 : 18,
      );
  const fillFactor = focusedOnPocket ? 0.48 : 0.62;
  const scale = ((Math.min(width, height) * fillFactor) / Math.max(8, baseRadius)) * zoom;

  const ribbonChunks = useMemo(() => {
    const chunks: { key: string; d: string; avgZ: number; chainIdx: number; induced?: boolean }[] = [];
    let chainIdx = 0;
    const appendTrace = (prefix: string, trace: Atom3D[], cIdx: number, induced: boolean) => {
      if (trace.length > 1) {
        const pts = trace.map((a) => projectPoint([a.x, a.y, a.z], origin, yaw, pitch, scale, width, height));
        for (let start = 0; start < pts.length - 1; start += CHUNK_STRIDE) {
          const slice = pts.slice(start, Math.min(pts.length, start + CHUNK_STRIDE + 1));
          if (slice.length < 2) continue;
          let zSum = 0;
          const parts: string[] = [];
          for (let k = 0; k < slice.length; k += 1) {
            const p = slice[k]!;
            zSum += p[2];
            parts.push(`${k === 0 ? 'M' : 'L'}${formatDecimal(p[0], 1)},${formatDecimal(p[1], 1)}`);
          }
          chunks.push({
            key: `${prefix}-${start}`,
            d: parts.join(' '),
            avgZ: zSum / slice.length,
            chainIdx: cIdx,
            induced,
          });
        }
      }
    };
    for (const [chainId, trace] of parsed.backbone.entries()) {
      appendTrace(chainId, trace, chainIdx, false);
      chainIdx += 1;
    }
    for (const pose of parsedPoses) {
      for (const [chainId, trace] of pose.parsed.backbone.entries()) {
        appendTrace(`pose-${pose.id}-${chainId}`, trace, chainIdx, true);
        chainIdx += 1;
      }
    }
    chunks.sort((a, b) => a.avgZ - b.avgZ);
    return chunks;
  }, [origin, parsed.backbone, parsedPoses, pitch, scale, yaw]);

  const boxGeometry = useMemo(() => {
    if (!box) return null;
    const [cx, cy, cz] = box.center;
    const [hx, hy, hz] = [box.size[0] / 2, box.size[1] / 2, box.size[2] / 2];
    const corners3D: [number, number, number][] = [
      [cx - hx, cy - hy, cz - hz],
      [cx + hx, cy - hy, cz - hz],
      [cx - hx, cy + hy, cz - hz],
      [cx + hx, cy + hy, cz - hz],
      [cx - hx, cy - hy, cz + hz],
      [cx + hx, cy - hy, cz + hz],
      [cx - hx, cy + hy, cz + hz],
      [cx + hx, cy + hy, cz + hz],
    ];
    const corners2D = corners3D.map((c) => projectPoint(c, origin, yaw, pitch, scale, width, height));
    const handles3D: Record<BoxHandleId, [number, number, number]> = {
      centre: [cx, cy, cz],
      px: [cx + hx, cy, cz],
      nx: [cx - hx, cy, cz],
      py: [cx, cy + hy, cz],
      ny: [cx, cy - hy, cz],
      pz: [cx, cy, cz + hz],
      nz: [cx, cy, cz - hz],
    };
    const handles2D = Object.fromEntries(
      (Object.entries(handles3D) as [BoxHandleId, [number, number, number]][]).map(([k, pt]) => [
        k,
        projectPoint(pt, origin, yaw, pitch, scale, width, height),
      ]),
    ) as Record<BoxHandleId, [number, number, number]>;
    return { corners2D, handles2D };
  }, [box, origin, pitch, scale, yaw]);

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    dragRef.current = { x: e.clientX, y: e.clientY, yaw, pitch };
  };
  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    if (!dragRef.current || (e.buttons & 1) === 0) return;
    const dx = e.clientX - dragRef.current.x;
    const dy = e.clientY - dragRef.current.y;
    setYaw(dragRef.current.yaw + dx * 0.01);
    setPitch(Math.max(-1.4, Math.min(1.4, dragRef.current.pitch + dy * 0.01)));
  };
  const onPointerUp = () => {
    dragRef.current = null;
  };
  const onWheel = (e: WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    stepZoom(e.deltaY < 0 ? 1.12 : 0.89);
  };

  const contactPairs = useMemo(() => {
    const primaryPose = parsedPoses[0]?.parsed;
    const ligAtoms = primaryPose
      ? primaryPose.ligandAtoms.length > 0
        ? primaryPose.ligandAtoms
        : primaryPose.hetero
      : parsed.ligandAtoms;
    if (ligAtoms.length === 0) return [];
    const targetAtoms: Atom3D[] = [...parsed.hetero];
    for (const trace of parsed.backbone.values()) {
      for (const a of trace) targetAtoms.push(a);
    }
    if (targetAtoms.length === 0) return [];
    const found: { a: [number, number, number]; b: [number, number, number]; d2: number }[] = [];
    const maxD2 = 4.8 * 4.8;
    for (const la of ligAtoms) {
      if (la.element === 'H') continue;
      for (const ta of targetAtoms) {
        if (ta.element === 'H') continue;
        const dx = la.x - ta.x;
        const dy = la.y - ta.y;
        const dz = la.z - ta.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > 0.25 && d2 <= maxD2) {
          found.push({ a: [la.x, la.y, la.z], b: [ta.x, ta.y, ta.z], d2 });
        }
      }
    }
    found.sort((x, y) => x.d2 - y.d2);
    return found.slice(0, 8);
  }, [parsed.backbone, parsed.hetero, parsed.ligandAtoms, parsedPoses]);

  const hasLigand = parsed.ligandAtoms.length > 0 || parsedPoses.some((p) => p.parsed.ligandAtoms.length > 0 || p.parsed.hetero.length > 0);
  const hasCofactor = parsed.hetero.length > 0;
  const minZ = ribbonChunks[0]?.avgZ ?? -20;
  const maxZ = ribbonChunks[ribbonChunks.length - 1]?.avgZ ?? 20;
  const zRange = Math.max(1, maxZ - minZ);

  return (
    <section aria-label={copy('ui.viewer.label')} className={cn('space-y-3 rounded-3 border border-line-2 bg-surface-1 p-4', className)} data-viewer="">
      {webgl2 ? (
        <div className="relative overflow-hidden rounded-2 border border-line bg-inset">
          {loading ? (
            <div className="flex h-72 items-center justify-center p-4 text-sm text-ink-2">{copy('ui.viewer.loading')}</div>
          ) : parsed.atomCount === 0 && !box && parsedPoses.length === 0 ? (
            <div className="flex h-52 items-center justify-center p-4 text-sm text-ink-3">{copy('ui.viewer.empty')}</div>
          ) : (
            <div className="relative">
              <svg
                viewBox={`0 0 ${width} ${height}`}
                className="block h-80 w-full cursor-grab touch-none select-none active:cursor-grabbing"
                role="img"
                aria-label={copy('ui.viewer.label')}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onWheel={onWheel}
              >
                {ribbonChunks.map((chunk) => {
                  const depthFrac = (chunk.avgZ - minZ) / zRange;
                  const strokeOpacity = viewValue === 'surface' ? 0.22 + depthFrac * 0.25 : 0.26 + depthFrac * 0.66;
                  const strokeW = viewValue === 'surface' ? 5.5 : 1.3 + depthFrac * 1.15;
                  return (
                    <path
                      key={chunk.key}
                      d={chunk.d}
                      fill="none"
                      className={chunk.induced ? 'stroke-ink-3' : chunk.chainIdx % 2 === 0 ? 'stroke-ink-2' : 'stroke-ink-3'}
                      strokeWidth={strokeW}
                      strokeDasharray={chunk.induced ? '3.5 2.5' : undefined}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      opacity={strokeOpacity}
                      data-induced-backbone={chunk.induced ? '' : undefined}
                    />
                  );
                })}
                {parsed.heteroBonds.map((b, idx) => {
                  const a1 = parsed.hetero[b.a];
                  const a2 = parsed.hetero[b.b];
                  if (!a1 || !a2) return null;
                  const [x1, y1] = projectPoint([a1.x, a1.y, a1.z], origin, yaw, pitch, scale, width, height);
                  const [x2, y2] = projectPoint([a2.x, a2.y, a2.z], origin, yaw, pitch, scale, width, height);
                  return (
                    <line
                      key={`het-b-${idx}`}
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke="var(--warn)"
                      strokeWidth={2}
                      strokeLinecap="round"
                      opacity={0.85}
                    />
                  );
                })}
                {parsed.hetero.map((a, i) => {
                  if (a.element === 'H') return null;
                  const [px, py] = projectPoint([a.x, a.y, a.z], origin, yaw, pitch, scale, width, height);
                  return <circle key={`het-${i}`} cx={px} cy={py} r={2.6} fill="var(--warn)" opacity={0.9} />;
                })}
                {boxGeometry ? (
                  <g data-viewer-box="">
                    {onBoxChange && activeHandle !== 'centre' ? (
                      <polygon
                        points={BOX_FACES[activeHandle]
                          .map((idx) => {
                            const pt = boxGeometry.corners2D[idx]!;
                            return `${formatDecimal(pt[0], 1)},${formatDecimal(pt[1], 1)}`;
                          })
                          .join(' ')}
                        fill="var(--div-neg)"
                        fillOpacity={0.14}
                      />
                    ) : null}
                    {BOX_SEGMENTS.map(([a, b], i) => {
                      const p1 = boxGeometry.corners2D[a]!;
                      const p2 = boxGeometry.corners2D[b]!;
                      const front = (p1[2] + p2[2]) / 2 >= boxGeometry.handles2D.centre[2];
                      return (
                        <line
                          key={i}
                          x1={p1[0]}
                          y1={p1[1]}
                          x2={p2[0]}
                          y2={p2[1]}
                          stroke="var(--div-neg)"
                          strokeWidth={front ? 1.85 : 1.15}
                          strokeDasharray={front ? undefined : '4 3'}
                          opacity={front ? 0.92 : 0.45}
                        />
                      );
                    })}
                    <g opacity={0.8}>
                      <line
                        x1={boxGeometry.handles2D.centre[0] - 5}
                        y1={boxGeometry.handles2D.centre[1]}
                        x2={boxGeometry.handles2D.centre[0] + 5}
                        y2={boxGeometry.handles2D.centre[1]}
                        stroke="var(--div-neg)"
                        strokeWidth={1.4}
                      />
                      <line
                        x1={boxGeometry.handles2D.centre[0]}
                        y1={boxGeometry.handles2D.centre[1] - 5}
                        x2={boxGeometry.handles2D.centre[0]}
                        y2={boxGeometry.handles2D.centre[1] + 5}
                        stroke="var(--div-neg)"
                        strokeWidth={1.4}
                      />
                    </g>
                    {onBoxChange
                      ? HANDLES.map((h) => {
                          const pt = boxGeometry.handles2D[h.id];
                          const selected = activeHandle === h.id;
                          return (
                            <circle
                              key={h.id}
                              cx={pt[0]}
                              cy={pt[1]}
                              r={selected ? 5.5 : 4}
                              className={cn('cursor-pointer', selected ? 'fill-ink stroke-canvas' : 'fill-surface-2 stroke-ink')}
                              strokeWidth={1.5}
                              onClick={(e) => {
                                e.stopPropagation();
                                setActiveHandle(h.id);
                              }}
                            />
                          );
                        })
                      : null}
                  </g>
                ) : null}
                {contactPairs.map((pair, idx) => {
                  const [x1, y1] = projectPoint(pair.a, origin, yaw, pitch, scale, width, height);
                  const [x2, y2] = projectPoint(pair.b, origin, yaw, pitch, scale, width, height);
                  return (
                    <line
                      key={`contact-${idx}`}
                      x1={x1}
                      y1={y1}
                      x2={x2}
                      y2={y2}
                      stroke="var(--warn)"
                      strokeWidth={1.25}
                      strokeDasharray="2.5 2.5"
                      opacity={0.72}
                      onPointerEnter={() => setHoveredHud(`${formatDecimal(Math.sqrt(pair.d2), 2)} Å`)}
                      onPointerLeave={() => setHoveredHud(null)}
                    />
                  );
                })}
                {parsed.ligandAtoms.length > 0
                  ? renderMoleculeSticks(
                      'inline-lig',
                      parsed.ligandAtoms,
                      parsed.ligandBonds,
                      origin,
                      yaw,
                      pitch,
                      scale,
                      width,
                      height,
                      false,
                      setHoveredHud,
                    )
                  : null}
                {parsedPoses.map((pose, idx) => {
                  const poseNodes = pose.parsed.ligandAtoms.length > 0 ? pose.parsed.ligandAtoms : pose.parsed.hetero;
                  const poseLinks = pose.parsed.ligandAtoms.length > 0 ? pose.parsed.ligandBonds : pose.parsed.heteroBonds;
                  return renderMoleculeSticks(
                    pose.id,
                    poseNodes,
                    poseLinks,
                    origin,
                    yaw,
                    pitch,
                    scale,
                    width,
                    height,
                    idx > 0,
                    setHoveredHud,
                  );
                })}
              </svg>
              {box ? (
                <div className="num pointer-events-none absolute left-2.5 top-2.5 rounded-1 border border-line bg-surface-1 px-2 py-0.5 text-xs text-ink-2 opacity-90">
                  {formatDecimal(box.size[0], 1)} × {formatDecimal(box.size[1], 1)} × {formatDecimal(box.size[2], 1)} Å
                </div>
              ) : null}
              {hoveredHud ? (
                <div className="num pointer-events-none absolute bottom-2.5 left-2.5 rounded-1 border border-line-2 bg-surface-1 px-2 py-0.5 text-xs text-ink opacity-95">
                  {hoveredHud}
                </div>
              ) : null}
              {parsedPoses.length > 0 ? (
                <div className="pointer-events-none absolute right-2.5 top-2.5 flex flex-wrap gap-1.5">
                  {parsedPoses.map((p, idx) => (
                    <span
                      key={p.id}
                      className="inline-flex items-center gap-1.5 rounded-1 border border-line bg-surface-1 px-2 py-0.5 text-xs text-ink-2 opacity-90"
                    >
                      <span
                        className={cn('inline-block h-2 w-2 rounded-pill', idx === 0 ? 'bg-ok' : 'bg-[var(--seq-2)]')}
                        aria-hidden="true"
                      />
                      {p.label}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          )}
          {parsed.atomCount > 0 || box || hasLigand ? (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-line bg-surface-1 px-3 py-1.5 text-xs text-ink-3">
              <div className="flex flex-wrap items-center gap-3">
                {hasProtein ? (
                  <span className="inline-flex items-center gap-1.5 text-ink-2">
                    <span className="inline-block h-0.5 w-3.5 rounded-pill bg-ink-2" aria-hidden="true" />
                    {copy('ui.viewer.legend_protein')}
                  </span>
                ) : null}
                {hasCofactor ? (
                  <span className="inline-flex items-center gap-1.5 text-ink-2">
                    <span className="inline-block h-2 w-2 rounded-pill bg-warn" aria-hidden="true" />
                    {copy('ui.viewer.legend_cofactor')}
                  </span>
                ) : null}
                {box ? (
                  <span className="inline-flex items-center gap-1.5 text-ink-2">
                    <span className="inline-block h-2.5 w-2.5 rounded-1 border border-[var(--div-neg)]" aria-hidden="true" />
                    {copy('ui.viewer.legend_box')}
                  </span>
                ) : null}
                {hasLigand ? (
                  <span className="inline-flex items-center gap-1.5 text-ink-2">
                    <span className="inline-block h-2 w-2 rounded-pill bg-ok" aria-hidden="true" />
                    {copy('ui.viewer.legend_pose')}
                  </span>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span>{copy('ui.viewer.hint')}</span>
                {parsed.atomCount > 0 ? (
                  <span className="num">
                    {copy('ui.viewer.chains_summary', { chains: formatCount(parsed.chainCount), atoms: formatCount(parsed.atomCount) })}
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="rounded-2 border border-dashed border-line-2 bg-inset p-4 text-sm text-ink-2" data-viewer-fallback="">
          {copy('ui.viewer.no_webgl2')}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {webgl2 ? (
            <>
              <Button size="sm" icon={<RotateCcw size={14} />} onClick={resetCamera}>
                {copy('ui.viewer.reset')}
              </Button>
              <IconButton size="sm" label={copy('ui.viewer.zoom_out')} onClick={() => stepZoom(0.8)}>
                <ZoomOut size={15} />
              </IconButton>
              <IconButton size="sm" label={copy('ui.viewer.zoom_in')} onClick={() => stepZoom(1.25)}>
                <ZoomIn size={15} />
              </IconButton>
            </>
          ) : null}
          {onUndo ? (
            <Button size="sm" icon={<Undo2 size={14} />} onClick={onUndo} disabledReason={canUndo ? undefined : copy('ui.viewer.nothing_to_undo')}>
              {copy('ui.viewer.undo')}
            </Button>
          ) : null}
          {onRedo ? (
            <Button size="sm" icon={<Redo2 size={14} />} onClick={onRedo} disabledReason={canRedo ? undefined : copy('ui.viewer.nothing_to_redo')}>
              {copy('ui.viewer.redo')}
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {webgl2 && hasProtein && pocketTarget ? (
            <SegmentedControl
              label={copy('ui.viewer.focus_label')}
              size="sm"
              value={effectiveFocus}
              onChange={(v) => {
                setFocusOverride(v as 'pocket' | 'protein');
                setZoom(1);
              }}
              options={[
                { value: 'pocket', label: copy('ui.viewer.focus_pocket') },
                { value: 'protein', label: copy('ui.viewer.focus_protein') },
              ]}
            />
          ) : null}
          {viewOptions && viewValue !== undefined && onViewChange ? (
            <SegmentedControl label={copy('ui.viewer.view_label')} size="sm" value={viewValue} onChange={onViewChange} options={viewOptions} />
          ) : null}
        </div>
      </div>

      {box && onBoxChange ? (
        <div className="space-y-2 border-t border-line pt-3" data-box-nudge="">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-[500] text-ink-2">{copy('ui.viewer.handle_label')}</span>
            <span className="text-xs text-ink-3">{copy('ui.viewer.nudge_help')}</span>
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={copy('ui.viewer.handle_label')}>
            {HANDLES.map((h) => (
              <Button
                key={h.id}
                size="sm"
                variant={activeHandle === h.id ? 'primary' : 'secondary'}
                pressed={activeHandle === h.id}
                onClick={() => setActiveHandle(h.id)}
                onKeyDown={onHandleKeyDown}
                data-box-handle={h.id}
              >
                {h.label()}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
