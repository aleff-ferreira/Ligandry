// Engine marks for charts (UX_SPEC 8.3, 8.10): an engine is always its own colour AND its own marker shape, so a
// chart still reads in forced colours, in print and for colour-blind readers. Shapes come from the tokens.
import { engineDisplayName, engineKey } from '../ui';
import { engines as engineTokens, type EngineId } from '../theme';

export type MarkerShape = (typeof engineTokens)[EngineId]['marker'];

/** The SVG path of a marker centred on (cx, cy) with "radius" r. */
export function markerPath(shape: MarkerShape | string, cx: number, cy: number, r: number): string {
  switch (shape) {
    case 'triangle':
      return `M${cx} ${cy - r}L${cx + r * 0.95} ${cy + r * 0.8}L${cx - r * 0.95} ${cy + r * 0.8}Z`;
    case 'diamond':
      return `M${cx} ${cy - r * 1.1}L${cx + r * 1.1} ${cy}L${cx} ${cy + r * 1.1}L${cx - r * 1.1} ${cy}Z`;
    case 'square':
      return `M${cx - r * 0.85} ${cy - r * 0.85}h${r * 1.7}v${r * 1.7}h${-r * 1.7}Z`;
    case 'pin':
      return `M${cx} ${cy + r * 1.15}L${cx - r * 0.82} ${cy - r * 0.1}A${r * 0.92} ${r * 0.92} 0 1 1 ${cx + r * 0.82} ${cy - r * 0.1}Z`;
    default:
      return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
  }
}

export interface EngineStyle {
  key: EngineId | null;
  name: string;
  monogram: string;
  shape: MarkerShape;
  /** A CSS colour: the engine variable of the active theme. */
  color: string;
}

/** The look of an engine in a chart: colour variable, marker, monogram and name. Unknown ids get a neutral ink mark. */
export function engineStyle(engine: string, label?: string): EngineStyle {
  const key = engineKey(engine);
  if (!key) return { key: null, name: label ?? engineDisplayName(engine) ?? engine, monogram: engine.slice(0, 2).toUpperCase(), shape: 'circle', color: 'var(--ink-2)' };
  const t = engineTokens[key];
  return { key, name: label ?? t.name, monogram: t.monogram, shape: t.marker, color: `var(--eng-${key})` };
}

/** A small inline marker for legends and lane headers. */
export function EngineMarker({ engine, size = 12, className }: { engine: string; size?: number; className?: string }) {
  const s = engineStyle(engine);
  const r = size / 2 - 1;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true" className={className} focusable="false">
      <path d={markerPath(s.shape, size / 2, size / 2, r)} fill={s.color} stroke="var(--bg-1)" strokeWidth="0.75" />
    </svg>
  );
}

/** Hatch patterns that stand in for hue in forced colours, in print and when the Patterns setting is on: one per engine. */
export const PATTERN_ANGLE: Record<EngineId, number> = { ad: 45, gn: 135, vg: 0, b2: 90, db: 22 };
