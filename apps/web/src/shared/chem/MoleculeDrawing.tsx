// MoleculeDrawing (UX_SPEC 5.6, owner W7): the molecule drawn from server 2D coordinates, one SVG element per bond so
// every bond carries its state, its reason and a hit target. The state encoding uses no hue (L12) and survives forced
// colours: free = thick line plus a bent arrow, frozen = thin line plus a bar, cut = dashed line plus a break, fixed by
// you = the frozen mark plus a dot. The drawing is `role="img"` with a text summary; the BondList is the keyboard and
// screen-reader interface, so no bond here is a tab stop.
import { memo, useId, useMemo, type ReactNode } from 'react';
import { copy } from '../messages';
import { cn } from '../ui';
import { bondSegments, layoutDrawing, stereoOf, stereoShape, type BondGeom } from './drawing-geometry';
import type { AuditCounts, BondKey, BondState, Drawing } from './types';

export type DrawingMode = 'thumbnail' | 'audit' | 'static';

/** What a bond is drawn as: the four states of 5.6 plus the plain line of a molecule with nothing that can twist. */
export type BondLook = 'free' | 'frozen' | 'cut' | 'user' | 'plain';

const DEFAULT_SIZE: Record<DrawingMode, number> = { thumbnail: 32, audit: 300, static: 320 };
/** Below these box sizes (px) the glyphs and the labels would be smudges: line weight and dash carry the state alone. */
const GLYPHS_FROM_SIZE = 56;
const LABELS_FROM_SIZE = 64;
/** A glyph needs a bond at least this long (px) to sit on without hiding it. */
const GLYPH_MIN_BOND_PX = 12;
const ASPECT_TALL = 1.4;

export function bondLook(state: DrawingBondState, reason: string | null): BondLook {
  if (state === 'free') return 'free';
  if (state === 'cut') return 'cut';
  if (state === 'frozen') return reason === 'user' ? 'user' : 'frozen';
  return 'plain';
}
type DrawingBondState = BondState | 'plain';

const STROKE: Record<BondLook, string> = {
  free: 'var(--bond-free)',
  frozen: 'var(--bond-frozen)',
  cut: 'var(--bond-cut)',
  user: 'var(--bond-user)',
  plain: 'var(--ink-2)',
};

interface Widths {
  thick: number;
  thin: number;
  plain: number;
  hit: number;
}

function widthsFor(sizePx: number): Widths {
  if (sizePx >= 160) return { thick: 3, thin: 1.25, plain: 1.6, hit: 14 };
  if (sizePx >= 80) return { thick: 2.6, thin: 1.2, plain: 1.4, hit: 14 };
  return { thick: 2, thin: 1, plain: 1.25, hit: 14 };
}

const clamp = (value: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, value));

/** The text a screen reader gets for the whole drawing: `benznidazole: 5 free bonds, 15 frozen` (server counts). */
export function drawingSummary(name: string, counts: Pick<AuditCounts, 'free' | 'frozen' | 'cut'> | null | undefined): string {
  if (!counts) return copy('flex.drawing.plain_summary', { name });
  if (counts.cut > 0) return copy('flex.drawing.summary_cut', { name, count: counts.free, frozen: counts.frozen, cut: counts.cut });
  return copy('flex.drawing.summary', { name, count: counts.free, frozen: counts.frozen });
}

// ---- glyphs: drawn in screen pixels around the bond's midpoint, the bond axis along +x -----------------------------------------
// The glyphs sit ON the bond but never erase it: a halo only follows the stroke of the glyph itself (never a filled disc).
const ARC = 'M -2.3 3.9 A 4.6 4.6 0 1 1 2.3 3.9';
const HEAD = 'M 0.2 5.3 L 3.3 5.6 L 1.5 2.4 Z';

function Glyph({ look, halo = 'var(--bg-1)' }: { look: BondLook; halo?: string }) {
  switch (look) {
    case 'free':
      return (
        <g data-glyph="free">
          <path d={ARC} fill="none" stroke={halo} strokeWidth="4.6" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          <path d={HEAD} fill={halo} stroke={halo} strokeWidth="2.4" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
          <path d={ARC} fill="none" stroke={STROKE.free} strokeWidth="1.7" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          <path d={HEAD} fill={STROKE.free} stroke={STROKE.free} strokeWidth="0.8" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
        </g>
      );
    case 'frozen':
      return (
        <g data-glyph="frozen">
          <rect x="-1.1" y="-4.4" width="2.2" height="8.8" rx="0.6" fill={STROKE.frozen} />
        </g>
      );
    case 'cut':
      return (
        <g data-glyph="cut">
          <circle r="3.1" fill={halo} />
          <path d="M -3 4.6 L -1 -4.6 M 1 4.6 L 3 -4.6" stroke={STROKE.cut} strokeWidth="1.6" strokeLinecap="round" fill="none" vectorEffect="non-scaling-stroke" />
        </g>
      );
    case 'user':
      return (
        <g data-glyph="user">
          <rect x="-3.2" y="-4.4" width="2.2" height="8.8" rx="0.6" fill={STROKE.user} />
          <circle cx="2.9" cy="-3.1" r="1.9" fill={STROKE.user} />
          <path d="M 0.9 3.3 Q 2.9 -1 4.9 3.3" fill="none" stroke={STROKE.user} strokeWidth="1.5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </g>
      );
    case 'plain':
      return null;
  }
}

function lineProps(look: BondLook, w: Widths, dashed: boolean) {
  const width = look === 'free' ? w.thick : look === 'plain' ? w.plain : w.thin;
  return {
    stroke: STROKE[look],
    strokeWidth: width,
    strokeLinecap: 'round' as const,
    strokeDasharray: look === 'cut' ? '5 3.5' : dashed ? '2.5 2.5' : undefined,
    vectorEffect: 'non-scaling-stroke' as const,
    fill: 'none',
  };
}

interface Props {
  drawing: Drawing | null;
  /** The molecule's name, for the summary and the labels. */
  name: string;
  mode?: DrawingMode;
  /** Box size in px: 24, 32 and 200 are the sizes it is held legible at (13.5). */
  size?: number;
  /** The `role="img"` text; build it with `drawingSummary` from the audit's own counts. */
  summary?: string;
  /** The bond the list row under focus or hover refers to. */
  highlight?: BondKey | null;
  /** The bond picked in the drawing or the list. */
  selected?: BondKey | null;
  /** A short label for the highlighted bond (`C9-N11`). */
  highlightLabel?: string | null;
  /** The freeze preview: bonds drawn with a dashed outline are the ones that would be frozen (5.6, never applied here). */
  outlined?: ReadonlySet<BondKey> | null;
  onBondHover?: (key: BondKey | null) => void;
  onBondSelect?: (key: BondKey) => void;
  /** The legend of 5.6 is on in `audit` and `static`; a thumbnail has none. */
  legend?: boolean;
  className?: string;
}

/** A rounded outline around a bond, `r` drawing units from its axis: the freeze preview's mark. */
function capsule(bond: BondGeom, r: number): string {
  const nx = (-(bond.b.y - bond.a.y) / bond.length) * r;
  const ny = ((bond.b.x - bond.a.x) / bond.length) * r;
  const { a, b } = bond;
  return `M ${a.x + nx} ${a.y + ny} L ${b.x + nx} ${b.y + ny} A ${r} ${r} 0 0 1 ${b.x - nx} ${b.y - ny} L ${a.x - nx} ${a.y - ny} A ${r} ${r} 0 0 1 ${a.x + nx} ${a.y + ny} Z`;
}

function atomLabel(atom: BondGeom['a']['atom'], fontPx: number, u: number): ReactNode {
  const small = fontPx * 0.78 * u;
  const hasH = atom.el !== 'C' && atom.el !== 'H' && atom.h > 0;
  const charge = atom.charge === 0 ? '' : atom.charge === 1 ? '+' : atom.charge === -1 ? '−' : `${Math.abs(atom.charge)}${atom.charge > 0 ? '+' : '−'}`;
  return (
    <>
      <tspan fontSize={atom.el === 'H' ? small : undefined}>{atom.el}</tspan>
      {hasH ? <tspan fontSize={small}>H</tspan> : null}
      {hasH && atom.h > 1 ? (
        <tspan fontSize={small * 0.85} dy={fontPx * 0.18 * u}>
          {atom.h}
        </tspan>
      ) : null}
      {charge ? (
        <tspan fontSize={small} dy={-fontPx * 0.35 * u}>
          {charge}
        </tspan>
      ) : null}
    </>
  );
}

function MoleculeDrawingImpl({ drawing, name, mode = 'audit', size, summary, highlight = null, selected = null, highlightLabel = null, outlined = null, onBondHover, onBondSelect, legend, className }: Props) {
  const titleId = useId();
  const layout = useMemo(() => (drawing && drawing.atoms.length > 0 ? layoutDrawing(drawing) : null), [drawing]);
  const boxSize = size ?? DEFAULT_SIZE[mode];
  const showLegend = legend ?? mode !== 'thumbnail';

  if (!layout) {
    return mode === 'thumbnail' ? (
      <span className={cn('inline-flex items-center justify-center rounded-1 border border-dashed border-line-2 text-ink-3', className)} style={{ width: boxSize, height: boxSize }} role="img" aria-label={copy('flex.drawing.none')} data-molecule-drawing="none" />
    ) : (
      <p className={cn('rounded-2 border border-dashed border-line-2 p-3 text-sm text-ink-2', className)} data-molecule-drawing="none">
        {copy('flex.drawing.none')}
      </p>
    );
  }

  const vb = layout.viewBox;
  const maxH = mode === 'thumbnail' ? boxSize : boxSize * ASPECT_TALL;
  const fit = Math.min(boxSize / vb.w, maxH / vb.h);
  // A thumbnail is exactly its box (size x size, centred in it), so a table of them lines up; the audit drawing is as tall as it is.
  const width = mode === 'thumbnail' ? boxSize : vb.w * fit;
  const height = mode === 'thumbnail' ? boxSize : vb.h * fit;
  const u = 1 / fit;
  const bondPx = layout.medianBond * fit;
  const roles = mode !== 'thumbnail';
  const glyphs = roles && boxSize >= GLYPHS_FROM_SIZE && bondPx >= GLYPH_MIN_BOND_PX;
  const labels = roles && boxSize >= LABELS_FROM_SIZE;
  const widths = widthsFor(boxSize);
  const glyphScale = clamp((bondPx * 0.3) / 5, 0.8, 1.3);
  const fontPx = clamp(bondPx * 0.8, 8, 12.5);
  const interactive = mode === 'audit';
  const thumbWidth = boxSize >= 28 ? 1.4 : 1.2;

  return (
    <div className={cn('inline-flex max-w-full flex-col gap-2', className)} data-molecule-drawing={mode}>
      <div className={cn('inline-flex max-w-full overflow-hidden', mode === 'thumbnail' ? '' : 'rounded-2 border border-line bg-surface-1 p-1')}>
        <svg
          role="img"
          aria-labelledby={titleId}
          viewBox={`${vb.x} ${vb.y} ${vb.w} ${vb.h}`}
          width={width}
          height={height}
          style={mode === 'thumbnail' ? undefined : { maxWidth: '100%', height: 'auto' }}
          preserveAspectRatio="xMidYMid meet"
        >
          <title id={titleId}>{summary ?? copy('flex.drawing.plain_summary', { name })}</title>
          {layout.bonds.map((bond) => {
            const state = bond.bond.state;
            const look = roles ? bondLook(state, bond.bond.reason) : 'plain';
            const isHot = roles && (highlight === bond.key || selected === bond.key);
            const clearA = bond.a.labelled && labels ? fontPx * 0.62 * u : 0;
            const clearB = bond.b.labelled && labels ? fontPx * 0.62 * u : 0;
            const segments = bondSegments(bond, Math.max(3.4 * u, bond.length * 0.12), clearA, clearB);
            // A stereo bond is a single bond drawn as a wedge or a hash, whatever else it is told to wear.
            const stereo = bond.bond.order === 1 ? stereoOf(bond.bond) : null;
            const shape = stereo ? stereoShape(bond, stereo, clearA, clearB) : null;
            const thin = roles ? lineProps(look, widths, false) : { ...lineProps('plain', widths, false), strokeWidth: thumbWidth };
            return (
              <g key={bond.key} data-bond={bond.key} data-state={state} data-reason={bond.bond.reason ?? ''} data-look={look} data-highlight={isHot ? 'true' : undefined}>
                {roles && outlined?.has(bond.key) ? <path d={capsule(bond, 7 * u)} fill="none" stroke="var(--ink-1)" strokeWidth={1.6} strokeDasharray="3 2.5" vectorEffect="non-scaling-stroke" data-role="outline" /> : null}
                {isHot ? <line x1={bond.a.x} y1={bond.a.y} x2={bond.b.x} y2={bond.b.y} stroke="var(--ink-1)" strokeOpacity={0.3} strokeWidth={13} strokeLinecap="round" vectorEffect="non-scaling-stroke" data-role="highlight" /> : null}
                {shape?.kind === 'wedge' ? (
                  <polygon points={shape.points.map(([x, y]) => `${x},${y}`).join(' ')} fill={thin.stroke} stroke={thin.stroke} strokeWidth={thin.strokeWidth * 0.5} strokeLinejoin="round" vectorEffect="non-scaling-stroke" data-role="wedge" />
                ) : shape?.kind === 'hash' ? (
                  <g data-role="hash">
                    {shape.lines.map((s, i) => (
                      <line key={i} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} {...thin} strokeLinecap="butt" data-role="stroke" />
                    ))}
                  </g>
                ) : (
                  segments.map((s, i) => (
                    <line key={i} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} {...thin} strokeDasharray={s.dashed && look !== 'cut' ? '2.5 2.5' : thin.strokeDasharray} data-role="stroke" />
                  ))
                )}
                {glyphs && look !== 'plain' ? (
                  <g transform={`translate(${bond.mx} ${bond.my}) rotate(${Math.abs(bond.angle) > 90 ? bond.angle + 180 : bond.angle}) scale(${u * glyphScale})`}>
                    <Glyph look={look} />
                  </g>
                ) : null}
                {interactive ? (
                  <line
                    x1={bond.a.x}
                    y1={bond.a.y}
                    x2={bond.b.x}
                    y2={bond.b.y}
                    stroke="currentColor"
                    strokeOpacity={0}
                    strokeWidth={widths.hit}
                    strokeLinecap="round"
                    vectorEffect="non-scaling-stroke"
                    pointerEvents="stroke"
                    style={{ cursor: onBondSelect ? 'pointer' : undefined }}
                    data-role="hit"
                    onMouseEnter={onBondHover ? () => onBondHover(bond.key) : undefined}
                    onMouseLeave={onBondHover ? () => onBondHover(null) : undefined}
                    onClick={onBondSelect ? () => onBondSelect(bond.key) : undefined}
                  />
                ) : null}
              </g>
            );
          })}
          {labels
            ? layout.atoms
                .filter((a) => a.labelled)
                .map((a) => (
                  <text
                    key={a.atom.i}
                    x={a.x}
                    y={a.y}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={fontPx * u}
                    fill="var(--ink-1)"
                    stroke="var(--bg-1)"
                    strokeWidth={3 * u}
                    paintOrder="stroke"
                    style={{ fontFamily: 'var(--font-sans)', fontWeight: 600 }}
                    data-atom={a.atom.i}
                  >
                    {atomLabel(a.atom, fontPx, u)}
                  </text>
                ))
            : null}
          {labels && highlightLabel && highlight
            ? (() => {
                const hot = layout.bonds.find((b) => b.key === highlight);
                if (!hot) return null;
                const off = 15 * u;
                const nx = -Math.sin((hot.angle * Math.PI) / 180);
                const ny = Math.cos((hot.angle * Math.PI) / 180);
                return (
                  <text x={hot.mx + nx * off} y={hot.my + ny * off} textAnchor="middle" dominantBaseline="central" fontSize={10.5 * u} fill="var(--ink-1)" stroke="var(--bg-1)" strokeWidth={3 * u} paintOrder="stroke" style={{ fontFamily: 'var(--font-mono)' }} data-role="bond-label">
                    {highlightLabel}
                  </text>
                );
              })()
            : null}
        </svg>
      </div>
      {showLegend ? <DrawingLegend plain={layout.bonds.some((b) => b.bond.state === 'plain')} /> : null}
    </div>
  );
}

/** One bond in its encoding, a few pixels wide: the legend rows and the BondList state cells use it. */
export function BondSample({ look, width = 40 }: { look: BondLook; width?: number }) {
  const w = widthsFor(220);
  const line = lineProps(look, w, false);
  return (
    <svg width={width} height={width * 0.45} viewBox="0 0 40 18" aria-hidden="true" focusable="false" className="shrink-0" data-sample={look}>
      <line x1="2" y1="9" x2="38" y2="9" {...line} />
      <g transform="translate(20 9)">
        <Glyph look={look} />
      </g>
    </svg>
  );
}

/** The legend of 5.6: always present beside a drawing that wears roles, one sample and one sentence per encoding. */
export function DrawingLegend({ plain = false, className }: { plain?: boolean; className?: string }) {
  const items: { look: BondLook; text: string }[] = [
    { look: 'free', text: copy('flex.legend.free') },
    { look: 'frozen', text: copy('flex.legend.frozen') },
    { look: 'cut', text: copy('flex.legend.cut') },
    { look: 'user', text: copy('flex.legend.user') },
  ];
  if (plain) items.push({ look: 'plain', text: copy('flex.legend.plain') });
  return (
    <ul aria-label={copy('flex.drawing.legend')} className={cn('m-0 grid list-none gap-1 p-0 text-xs text-ink-2', className)} data-drawing-legend="">
      {items.map((item) => (
        <li key={item.look} className="flex items-center gap-2" data-legend={item.look}>
          <BondSample look={item.look} />
          <span>{item.text}</span>
        </li>
      ))}
    </ul>
  );
}

function sameDrawing(prev: Props, next: Props): boolean {
  if (prev.drawing !== next.drawing || prev.name !== next.name || prev.mode !== next.mode || prev.size !== next.size || prev.className !== next.className) return false;
  // A thumbnail is the skeleton only (memoised): nothing about highlights or summaries redraws it.
  if (next.mode === 'thumbnail') return prev.summary === next.summary;
  return (
    prev.summary === next.summary &&
    prev.highlight === next.highlight &&
    prev.selected === next.selected &&
    prev.highlightLabel === next.highlightLabel &&
    prev.outlined === next.outlined &&
    prev.legend === next.legend &&
    prev.onBondHover === next.onBondHover &&
    prev.onBondSelect === next.onBondSelect
  );
}

export const MoleculeDrawing = memo(MoleculeDrawingImpl, sameDrawing);
