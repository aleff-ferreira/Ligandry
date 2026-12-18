// The magnitude ramp of the backbone (a number per residue drawn as a colour): how many steps it has, which palette slots they are, and which step a value falls in.
// A module of its own so the always-loaded shell can draw the legend without loading the palette's colour arithmetic, which belongs to the renderer's chunk.

/** Steps of the ramp, quiet end first. */
export const RAMP_STEPS = 8;

/** The palette slot of the quiet end; the steps follow it (palette.ts keeps the slots before it). */
export const RAMP_FIRST_SLOT = 42;

/** The ramp slot of a value on a scale from `min` to `max`: the quiet end for a value at or below `min`, the loud end at or above `max`. */
export function rampSlot(value: number, min: number, max: number): number {
  if (!Number.isFinite(value) || !(max > min)) return RAMP_FIRST_SLOT;
  const t = Math.min(1, Math.max(0, (value - min) / (max - min)));
  return RAMP_FIRST_SLOT + Math.min(RAMP_STEPS - 1, Math.floor(t * RAMP_STEPS));
}

/** The step (0 to RAMP_STEPS - 1) a value falls in. */
export function rampStep(value: number, min: number, max: number): number {
  return rampSlot(value, min, max) - RAMP_FIRST_SLOT;
}
