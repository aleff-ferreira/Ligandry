// Pure helpers for the overlays drawn over the canvas: the scale bar (angstroms are always visible) and the axis triad.
import type { Viewport } from './camera';

const NICE_LENGTHS = [0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500];
const BAR_MIN_PX = 48;
const BAR_MAX_PX = 150;

export interface ScaleBar {
  /** Length of the bar in angstroms: 1, 2, 5, 10, 20, 50 and so on. */
  angstrom: number;
  /** Its width in CSS pixels at the focus plane. */
  px: number;
}

/** The longest "nice" length that fits in the bar's width range, given how many pixels an angstrom spans. */
export function niceScaleBar(pxPerAngstrom: number): ScaleBar {
  let chosen = NICE_LENGTHS[0]!;
  for (const length of NICE_LENGTHS) {
    if (length * pxPerAngstrom <= BAR_MAX_PX) chosen = length;
    else break;
  }
  if (chosen * pxPerAngstrom < BAR_MIN_PX && chosen === NICE_LENGTHS[NICE_LENGTHS.length - 1]) return { angstrom: chosen, px: chosen * pxPerAngstrom };
  return { angstrom: chosen, px: Math.max(8, chosen * pxPerAngstrom) };
}

export const TRIAD_RADIUS = 22;

/** Whether a canvas of this size is worth drawing the optional overlays on (a narrow phone gets the essentials). */
export function roomyEnough(vp: Viewport): boolean {
  return vp.width >= 420 && vp.height >= 240;
}
