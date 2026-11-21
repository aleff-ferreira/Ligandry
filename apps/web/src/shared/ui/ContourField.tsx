// The contour art of the Home hero (decorative, aria-hidden). The lines fade in level by level once (opacity only, 8.8)
// and are static under reduced motion. Seeded, so the picture is the same on every visit.
import { useMemo } from 'react';
import { cn } from './cn';
import { contourPaths } from './contours';

export function ContourField({ className, seed = 7, width = 960, height = 360, levels = 9, align = 'xMaxYMid' }: { className?: string; seed?: number; width?: number; height?: number; levels?: number; align?: 'xMaxYMid' | 'xMidYMid' }) {
  const paths = useMemo(() => contourPaths({ width, height, seed, levels }), [width, height, seed, levels]);
  return (
    <svg className={cn('contour-field', className)} viewBox={`0 0 ${width} ${height}`} preserveAspectRatio={`${align} slice`} aria-hidden="true" focusable="false">
      {paths.map((p) => (
        <path
          key={p.index}
          d={p.d}
          className="fade-in"
          style={{ ['--i' as string]: p.index, opacity: 0.3 + (p.index / Math.max(1, levels - 1)) * 0.65 }}
          fill="none"
          stroke="currentColor"
          strokeWidth={p.index === levels - 1 ? 1.4 : 1}
          vectorEffect="non-scaling-stroke"
          strokeLinejoin="round"
          strokeLinecap="round"
        />
      ))}
    </svg>
  );
}
