// One frame's worth of numbers for the renderer, from a camera and a scene's bounds. Pure, so the live canvas, an image
// saved off screen and the Doctor's test drawing all build their frames the same way and cannot drift apart.
import { BOX_EDGES, boxCorners } from '../box';
import { pixelsPerAngstrom, projectionOf, viewMatrixOf, type BoundingSphere, type CameraState, type Viewport } from '../camera';
import { SLOT, type Palette } from '../palette';
import { CYLINDER_FLOATS, LAYER } from '../scene';
import type { ViewerBox } from '../types';
import type { Frame } from './renderer';

/** Receptor parts nearer to the camera than this are faded out: the focus plane minus the radius of what is being looked at. */
export const slabNearOf = (distance: number, focusRadius: number, section = 0): number => Math.max(0.5, distance - 1.05 * focusRadius * (1 - section) + 1.45 * section);
export const slabFeatherOf = (focusRadius: number, section = 0): number => Math.max(5, 0.55 * focusRadius) * (1 - section) + 2.6 * section;

/** The twelve edges of the box as cylinder instances (the radius is ignored: the edges have a constant width on screen). */
export function boxEdges(box: ViewerBox): Float32Array {
  const corners = boxCorners(box);
  const out = new Float32Array(12 * CYLINDER_FLOATS);
  BOX_EDGES.forEach(([a, b], i) => {
    const A = corners[a]!;
    const B = corners[b]!;
    out.set([A[0], A[1], A[2], B[0], B[1], B[2], 0.1, SLOT.BOX, SLOT.BOX, LAYER.BOX], i * CYLINDER_FLOATS);
  });
  return out;
}

export interface FrameRequest {
  camera: CameraState;
  /** The size of the view in CSS pixels. */
  viewport: Viewport;
  bounds: BoundingSphere;
  palette: Palette;
  layerAlpha: Float32Array;
  /** The radius of what is being looked at: it sets how far the fog and the slab reach. */
  focusRadius: number;
  section?: number;
  /** The target's size in device pixels, and how many device pixels one CSS pixel is. */
  width: number;
  height: number;
  ratio: number;
  box: ViewerBox | null;
  /** A handle of the box is being dragged: the edges thicken. */
  dragging: boolean;
}

export function makeFrame(r: FrameRequest): Frame {
  const { camera: cam, box, palette: pal, ratio } = r;
  return {
    view: viewMatrixOf(cam),
    proj: projectionOf(cam, r.viewport, r.bounds),
    width: r.width,
    height: r.height,
    dpr: ratio,
    palette: pal,
    layerAlpha: r.layerAlpha,
    fogNear: Math.max(0.5, cam.distance - 0.8 * r.focusRadius),
    fogFar: cam.distance + 2.4 * r.focusRadius,
    slabNear: slabNearOf(cam.distance, r.focusRadius, r.section),
    slabFeather: slabFeatherOf(r.focusRadius, r.section),
    // Project solvent-contact samples in molecular units, including on high-DPI displays.
    dotPx: Math.min(7 * ratio, Math.max(1.6 * ratio, 0.39 * pixelsPerAngstrom(r.viewport, cam.distance) * ratio)),
    box: box
      ? {
          edges: boxEdges(box),
          center: box.center,
          half: [box.size[0] / 2, box.size[1] / 2, box.size[2] / 2],
          faceAlpha: pal.dark ? (r.dragging ? 0.075 : 0.024) : r.dragging ? 0.095 : 0.038,
          edgePx: r.dragging ? 2.1 : 1.4,
          edgeAlpha: 0.95,
        }
      : null,
  };
}
