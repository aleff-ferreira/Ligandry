// The contour art of the Home hero (decorative, aria-hidden): an invented landscape, as the lines of its levels and, under
// the lamp of the bench, as sheets of the plate's own material laid one on another (optics.css has their light and shade).
// It fades in once (opacity only, 8.8) and is static under reduced motion. Seeded, so the picture is the same on every visit.
import { useId, useMemo } from 'react';
import { cn } from './cn';
import { contourPaths } from './contours';

/** How high a sheet stands over the one below it, in the units of the picture. */
const STEP = 5;

export function ContourField({ className, seed = 7, width = 960, height = 360, levels = 9, align = 'xMaxYMid' }: { className?: string; seed?: number; width?: number; height?: number; levels?: number; align?: 'xMaxYMid' | 'xMidYMid' }) {
  const paths = useMemo(() => contourPaths({ width, height, seed, levels }), [width, height, seed, levels]);
  const id = `sheet-${useId().replace(/\W/g, '')}`;
  return (
    <svg className={cn('contour-field fade-in', className)} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio={`${align} slice`} aria-hidden="true" focusable="false">
      <filter id={id} filterUnits="userSpaceOnUse" x="-40" y="-40" width={width + 80} height={height + 80} colorInterpolationFilters="sRGB">
        {[0.4, 1].map((h, i) => (
          <feGaussianBlur key={h} in="SourceAlpha" stdDeviation={0.75 * h * STEP} result={`blur${i}`} />
        ))}
        {[0.4, 1].map((h, i) => (
          <feOffset key={h} in={`blur${i}`} dx={0.742 * h * STEP} dy={1.194 * h * STEP} result={`cast${i}`} />
        ))}
        <feMerge result="casts">
          <feMergeNode in="cast0" />
          <feMergeNode in="cast1" />
        </feMerge>
        <feFlood className="sheet-shade" />
        <feComposite in2="casts" operator="in" />
        <feComposite in2="SourceAlpha" operator="out" result="shade" />
        <feFlood className="sheet-face" />
        <feComposite in2="SourceAlpha" operator="in" result="face" />
        <feOffset in="SourceAlpha" dx="0.7" dy="1.1" />
        <feComposite in="SourceAlpha" operator="out" result="edge" />
        <feFlood className="sheet-edge" />
        <feComposite in2="edge" operator="in" result="rim" />
        <feMerge>
          <feMergeNode in="shade" />
          <feMergeNode in="face" />
          <feMergeNode in="rim" />
        </feMerge>
      </filter>
      {paths.map((p) => (
        <g key={p.index}>
          <path d={p.d} className="sheet" filter={`url(#${id})`} />
          <path
            d={p.d}
            style={{ opacity: 0.3 + (p.index / Math.max(1, levels - 1)) * 0.65 }}
            fill="none"
            stroke="currentColor"
            strokeWidth={p.index === levels - 1 ? 1.4 : 1}
            vectorEffect="non-scaling-stroke"
          />
        </g>
      ))}
    </svg>
  );
}
