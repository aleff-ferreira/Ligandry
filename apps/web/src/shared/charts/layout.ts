// Label and tooltip placement that never overlaps and never leaves the chart (UX_SPEC 8.10: a label never hides data).
// Pure arithmetic on pixel boxes.

export interface LabelRequest {
  id: string;
  /** Where the label wants its centre. */
  x: number;
  width: number;
}

/**
 * Left edges for labels that want to be centred on `x` but must stay inside [min, max] and keep `gap` pixels apart.
 * Labels are laid out left to right; a pile-up at the right edge is pushed back left.
 */
export function placeLabels(labels: readonly LabelRequest[], min: number, max: number, gap = 6): Map<string, number> {
  const sorted = [...labels].sort((a, b) => a.x - b.x);
  const lefts = sorted.map((l) => Math.min(max - l.width, Math.max(min, l.x - l.width / 2)));
  for (let i = 1; i < sorted.length; i++) {
    const prevEnd = (lefts[i - 1] as number) + (sorted[i - 1] as LabelRequest).width + gap;
    if ((lefts[i] as number) < prevEnd) lefts[i] = prevEnd;
  }
  for (let i = sorted.length - 1; i >= 0; i--) {
    const limit = i === sorted.length - 1 ? max - (sorted[i] as LabelRequest).width : (lefts[i + 1] as number) - gap - (sorted[i] as LabelRequest).width;
    if ((lefts[i] as number) > limit) lefts[i] = limit;
  }
  return new Map(sorted.map((l, i) => [l.id, Math.max(min, lefts[i] as number)]));
}

export interface Box {
  w: number;
  h: number;
}

/** A tooltip beside an anchor point: right and below by default, flipped to the other side near an edge. */
export function tooltipPosition(anchor: { x: number; y: number }, size: Box, bounds: Box, offset = 14): { left: number; top: number } {
  let left = anchor.x + offset;
  if (left + size.w > bounds.w) left = anchor.x - offset - size.w;
  let top = anchor.y + offset;
  if (top + size.h > bounds.h) top = anchor.y - offset - size.h;
  return { left: Math.max(0, Math.min(bounds.w - size.w, left)), top: Math.max(0, Math.min(bounds.h - size.h, top)) };
}

/** Rough text width in pixels for a monospace label (the chart labels are mono): `chars * 0.6 * fontSize`. */
export const monoWidth = (text: string, fontSize = 12): number => Math.ceil(text.length * fontSize * 0.6);
