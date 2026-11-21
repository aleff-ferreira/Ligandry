// Dragging the search box in 3D. A face handle moves along its own axis: the pointer movement is projected onto where that
// axis points on screen. The centre handle moves in the plane through the box centre that faces the camera. Both are
// relative to where the drag started, so the result never drifts, and both end in `nudgeBox` / a rounded centre.
import { basisOf, pixelRay, toScreen, type CameraState, type Viewport } from './camera';
import { faceOf, handleDirection, nudgeBox } from './box';
import { vadd, vdot, vscale, vsub } from './math';
import type { BoxHandleId, Vec3, ViewerBox } from './types';

/** However edge-on an axis points, a pointer movement of this many pixels is at most one angstrom (no runaway). */
const MIN_PIXELS_PER_ANGSTROM = 6;

export type Pixel = readonly [number, number];

/** Angstroms a face handle moved along its axis when the pointer went from `start` to `now`. */
export function faceDragAmount(camera: CameraState, vp: Viewport, anchor: Vec3, axis: Vec3, start: Pixel, now: Pixel): number {
  const a = toScreen(camera, vp, anchor);
  const b = toScreen(camera, vp, vadd(anchor, axis));
  const sx = b.x - a.x;
  const sy = b.y - a.y;
  const len = Math.hypot(sx, sy);
  const ux = len > 1e-9 ? sx / len : 0;
  const uy = len > 1e-9 ? sy / len : -1;
  const along = (now[0] - start[0]) * ux + (now[1] - start[1]) * uy;
  return along / Math.max(len, MIN_PIXELS_PER_ANGSTROM);
}

/** The world translation of a point on the plane facing the camera through `anchor`, for a pointer movement. */
export function planeDragDelta(camera: CameraState, vp: Viewport, anchor: Vec3, start: Pixel, now: Pixel): Vec3 {
  const { forward } = basisOf(camera);
  const hit = (px: Pixel): Vec3 => {
    const ray = pixelRay(camera, vp, px[0], px[1]);
    const denom = vdot(ray.dir, forward);
    if (Math.abs(denom) < 1e-6) return anchor;
    const t = vdot(vsub(anchor, ray.origin), forward) / denom;
    return vadd(ray.origin, vscale(ray.dir, t));
  };
  return vsub(hit(now), hit(start));
}

const snapTo = (value: number, step: number): number => (step > 0 ? Math.round(value / step) * step : value);

export interface DragSnap {
  /** Grid for a face drag, angstroms. */
  step: number;
}

/** The box after dragging `handle` from `start` to `now`, given the box as it was when the drag began. */
export function dragBox(
  begin: ViewerBox,
  handle: BoxHandleId,
  camera: CameraState,
  vp: Viewport,
  start: Pixel,
  now: Pixel,
  cube: boolean,
  snap: DragSnap,
): ViewerBox {
  const face = faceOf(handle);
  if (!face) {
    const delta = planeDragDelta(camera, vp, begin.center, start, now);
    const center: Vec3 = [0, 1, 2].map((i) => Math.round((begin.center[i]! + snapTo(delta[i]!, snap.step)) * 100) / 100) as Vec3;
    return { center, size: [...begin.size] };
  }
  const axis = handleDirection(handle)!;
  const anchor: Vec3 = [begin.center[0] + axis[0] * begin.size[0] / 2, begin.center[1] + axis[1] * begin.size[1] / 2, begin.center[2] + axis[2] * begin.size[2] / 2];
  const amount = snapTo(faceDragAmount(camera, vp, anchor, axis, start, now), snap.step);
  return nudgeBox(begin, handle, face.idx, amount * face.sign, cube);
}
