// Shared 3D structure and search-box viewer (UX_SPEC 4.1, 4.2, 6.5; owner W5).
// Checks WebGL 2 honestly: when unavailable, prints the exact fallback message and keeps keyboard box nudging and numeric
// paths completely operable. Never uses engine accent colours for protein chains (neutral tints only, 4.1).
import { RotateCcw, Undo2, Redo2 } from 'lucide-react';
import { useCallback, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { announce, formatCount, formatDecimal } from '../lib';
import { copy } from '../messages';
import { Button, SegmentedControl, cn } from '../ui';
import { parseStructureText } from './pdb';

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

const MIN_EDGE = 1;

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
  const nextEdge = Math.max(MIN_EDGE, Math.round((size[idx] + grow) * 100) / 100);
  const actualGrow = nextEdge - size[idx];
  center[idx] = Math.round((center[idx] + (actualGrow / 2) * sign) * 100) / 100;
  if (cube) {
    size[0] = nextEdge;
    size[1] = nextEdge;
    size[2] = nextEdge;
  } else {
    size[idx] = nextEdge;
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

const BOX_EDGES: [number, number][] = [
  [0, 1], [1, 3], [3, 2], [2, 0],
  [4, 5], [5, 7], [7, 6], [6, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

const HANDLES: { id: BoxHandleId; label: () => string }[] = [
  { id: 'centre', label: () => copy('ui.viewer.handle_centre') },
  { id: 'px', label: () => copy('ui.viewer.handle_px') },
  { id: 'nx', label: () => copy('ui.viewer.handle_nx') },
  { id: 'py', label: () => copy('ui.viewer.handle_py') },
  { id: 'ny', label: () => copy('ui.viewer.handle_ny') },
  { id: 'pz', label: () => copy('ui.viewer.handle_pz') },
  { id: 'nz', label: () => copy('ui.viewer.handle_nz') },
];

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
  const [activeHandle, setActiveHandle] = useState<BoxHandleId>('centre');
  const dragRef = useRef<{ x: number; y: number; yaw: number; pitch: number } | null>(null);

  const resetCamera = useCallback(() => {
    setYaw(0.52);
    setPitch(0.32);
    setZoom(1);
  }, []);

  const announceBox = useCallback(
    (next: ViewerBox) => {
      const x = formatDecimal(next.size[0], 1);
      const y = formatDecimal(next.size[1], 1);
      const z = formatDecimal(next.size[2], 1);
      if (spacing && spacing > 0) {
        const longEdge = Math.max(next.size[0], next.size[1], next.size[2]);
        const points = formatCount(Math.round(longEdge / spacing) + 1);
        announce(copy('ui.viewer.box_announced', { x, y, z, points }));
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

  const width = 560;
  const height = 300;
  const origin: [number, number, number] = parsed.bounds?.center ?? box?.center ?? [0, 0, 0];
  const baseRadius = Math.max(
    parsed.bounds?.radius ?? 18,
    box ? Math.hypot(box.size[0], box.size[1], box.size[2]) / 2 : 18,
  );
  const scale = ((Math.min(width, height) * 0.38) / Math.max(8, baseRadius)) * zoom;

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

  return (
    <section aria-label={copy('ui.viewer.label')} className={cn('space-y-3 rounded-3 border border-line-2 bg-surface-1 p-4', className)} data-viewer="">
      {webgl2 ? (
        <div className="relative overflow-hidden rounded-2 border border-line bg-inset">
          {loading ? (
            <div className="flex h-64 items-center justify-center p-4 text-sm text-ink-2">{copy('ui.viewer.loading')}</div>
          ) : parsed.atomCount === 0 && !box && parsedPoses.length === 0 ? (
            <div className="flex h-52 items-center justify-center p-4 text-sm text-ink-3">{copy('ui.viewer.empty')}</div>
          ) : (
            <svg
              viewBox={`0 0 ${width} ${height}`}
              className="block h-64 w-full touch-none select-none"
              role="img"
              aria-label={copy('ui.viewer.label')}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
            >
              {[...parsed.backbone.entries()].map(([chainId, trace], idx) => {
                if (!trace[1]) return null;
                const d = trace
                  .map((a, i) => {
                    const [px, py] = projectPoint([a.x, a.y, a.z], origin, yaw, pitch, scale, width, height);
                    return `${i === 0 ? 'M' : 'L'}${formatDecimal(px, 1)},${formatDecimal(py, 1)}`;
                  })
                  .join(' ');
                return (
                  <path
                    key={chainId}
                    d={d}
                    fill="none"
                    className={idx % 2 === 0 ? 'stroke-ink-2' : 'stroke-ink-3'}
                    strokeWidth={viewValue === 'surface' ? 5 : 1.75}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={viewValue === 'surface' ? 0.35 : 0.85}
                  />
                );
              })}
              {parsed.hetero.map((a, i) => {
                const [px, py] = projectPoint([a.x, a.y, a.z], origin, yaw, pitch, scale, width, height);
                return <circle key={`het-${i}`} cx={px} cy={py} r={2.4} className="fill-ink opacity-85" />;
              })}
              {parsed.ligandAtoms.map((a, i) => {
                const [px, py] = projectPoint([a.x, a.y, a.z], origin, yaw, pitch, scale, width, height);
                return <circle key={`lig-${i}`} cx={px} cy={py} r={3} className="fill-ink" />;
              })}
              {parsedPoses.map((pose) =>
                pose.parsed.ligandAtoms.concat(pose.parsed.hetero).map((a, i) => {
                  const [px, py] = projectPoint([a.x, a.y, a.z], origin, yaw, pitch, scale, width, height);
                  return <circle key={`${pose.id}-${i}`} cx={px} cy={py} r={3.2} className="fill-ink stroke-surface-1" strokeWidth={1} />;
                }),
              )}
              {boxGeometry ? (
                <g data-viewer-box="">
                  {BOX_EDGES.map(([a, b], i) => {
                    const p1 = boxGeometry.corners2D[a]!;
                    const p2 = boxGeometry.corners2D[b]!;
                    return (
                      <line
                        key={i}
                        x1={p1[0]}
                        y1={p1[1]}
                        x2={p2[0]}
                        y2={p2[1]}
                        className="stroke-ink"
                        strokeWidth={1.5}
                        strokeDasharray="4 3"
                      />
                    );
                  })}
                  {HANDLES.map((h) => {
                    const pt = boxGeometry.handles2D[h.id];
                    const selected = activeHandle === h.id;
                    return (
                      <circle
                        key={h.id}
                        cx={pt[0]}
                        cy={pt[1]}
                        r={selected ? 5.5 : 4}
                        className={selected ? 'fill-ink stroke-canvas' : 'fill-surface-2 stroke-ink'}
                        strokeWidth={1.5}
                      />
                    );
                  })}
                </g>
              ) : null}
            </svg>
          )}
          {parsed.atomCount > 0 ? (
            <p className="border-t border-line px-3 py-1.5 text-xs text-ink-3">
              {copy('ui.viewer.chains_summary', { chains: formatCount(parsed.chainCount), atoms: formatCount(parsed.atomCount) })}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="rounded-2 border border-dashed border-line-2 bg-inset p-4 text-sm text-ink-2" data-viewer-fallback="">
          {copy('ui.viewer.no_webgl2')}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {webgl2 ? (
            <Button size="sm" icon={<RotateCcw size={14} />} onClick={resetCamera}>
              {copy('ui.viewer.reset')}
            </Button>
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
        {viewOptions && viewValue !== undefined && onViewChange ? (
          <SegmentedControl label={copy('ui.viewer.view_label')} size="sm" value={viewValue} onChange={onViewChange} options={viewOptions} />
        ) : null}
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
