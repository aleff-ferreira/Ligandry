// The turntable camera of the viewer: a target point, a yaw and pitch, and a distance. Pure functions over a small state
// object, so the projection, the picking ray and the drag mathematics are all tested without a GPU.
import { clamp, lookAt, perspective, vadd, vcross, vdot, vnormalize, vscale, vsub, type Mat4 } from './math';
import type { Vec3 } from './types';

export interface CameraState {
  target: Vec3;
  yaw: number;
  pitch: number;
  distance: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export interface BoundingSphere {
  center: Vec3;
  radius: number;
}

/** Vertical field of view, radians (about 35 degrees: enough perspective to read depth, little distortion). */
export const FOV_Y = 0.62;
export const PITCH_LIMIT = 1.5;
export const DEFAULT_YAW = 0.55;
export const DEFAULT_PITCH = 0.32;
export const MIN_DISTANCE = 3;

const UP: Vec3 = [0, 1, 0];
const tanHalf = Math.tan(FOV_Y / 2);

export function eyeOf(s: CameraState): Vec3 {
  const cp = Math.cos(s.pitch);
  return vadd(s.target, [s.distance * cp * Math.sin(s.yaw), s.distance * Math.sin(s.pitch), s.distance * cp * Math.cos(s.yaw)]);
}

export interface Basis {
  eye: Vec3;
  forward: Vec3;
  right: Vec3;
  up: Vec3;
}

export function basisOf(s: CameraState): Basis {
  const eye = eyeOf(s);
  const forward = vnormalize(vsub(s.target, eye));
  const right = vnormalize(vcross(forward, UP));
  const up = vcross(right, forward);
  return { eye, forward, right, up };
}

export function viewMatrixOf(s: CameraState): Mat4 {
  return lookAt(eyeOf(s), s.target, UP);
}

/** Near and far planes hugging the scene, so the depth buffer spends its precision where the molecules are. */
export function depthRange(s: CameraState, scene: BoundingSphere): { near: number; far: number } {
  const eye = eyeOf(s);
  const dc = Math.hypot(scene.center[0] - eye[0], scene.center[1] - eye[1], scene.center[2] - eye[2]);
  const near = Math.max(0.25, dc - scene.radius * 1.05);
  const far = Math.max(near + 2, dc + scene.radius * 1.05);
  return { near, far };
}

export function projectionOf(s: CameraState, vp: Viewport, scene: BoundingSphere): Mat4 {
  const { near, far } = depthRange(s, scene);
  return perspective(FOV_Y, vp.width / Math.max(1, vp.height), near, far);
}

export interface ScreenPoint {
  /** CSS pixels from the top-left corner of the canvas. */
  x: number;
  y: number;
  /** Distance along the view direction; positive in front of the camera. */
  depth: number;
  front: boolean;
}

export function toScreen(s: CameraState, vp: Viewport, p: Vec3): ScreenPoint {
  const { eye, forward, right, up } = basisOf(s);
  const rel = vsub(p, eye);
  const depth = vdot(rel, forward);
  const aspect = vp.width / Math.max(1, vp.height);
  const safe = depth > 1e-6 ? depth : 1e-6;
  const ndcX = vdot(rel, right) / (safe * tanHalf * aspect);
  const ndcY = vdot(rel, up) / (safe * tanHalf);
  return { x: (ndcX * 0.5 + 0.5) * vp.width, y: (1 - (ndcY * 0.5 + 0.5)) * vp.height, depth, front: depth > 1e-6 };
}

export interface Ray {
  origin: Vec3;
  dir: Vec3;
}

export function pixelRay(s: CameraState, vp: Viewport, px: number, py: number): Ray {
  const { eye, forward, right, up } = basisOf(s);
  const aspect = vp.width / Math.max(1, vp.height);
  const ndcX = (px / Math.max(1, vp.width)) * 2 - 1;
  const ndcY = 1 - (py / Math.max(1, vp.height)) * 2;
  const dir = vnormalize(vadd(vadd(forward, vscale(right, ndcX * tanHalf * aspect)), vscale(up, ndcY * tanHalf)));
  return { origin: eye, dir };
}

/** Pixels one angstrom spans at a given depth, perpendicular to the view direction. */
export function pixelsPerAngstrom(vp: Viewport, depth: number): number {
  return vp.height / 2 / (tanHalf * Math.max(1e-6, depth));
}

/** The distance at which a sphere of `radius` just fits the viewport, with a margin. */
export function fitDistance(radius: number, vp: Viewport, margin = 1.12): number {
  const aspect = vp.width / Math.max(1, vp.height);
  const half = Math.min(FOV_Y / 2, Math.atan(tanHalf * aspect));
  return (Math.max(radius, 1) / Math.sin(half)) * margin;
}

export interface CameraLimits {
  minDistance: number;
  maxDistance: number;
}

export function clampCamera(s: CameraState, limits: CameraLimits): CameraState {
  return { target: s.target, yaw: s.yaw, pitch: clamp(s.pitch, -PITCH_LIMIT, PITCH_LIMIT), distance: clamp(s.distance, limits.minDistance, limits.maxDistance) };
}

export function orbit(s: CameraState, dYaw: number, dPitch: number): CameraState {
  return { ...s, yaw: s.yaw + dYaw, pitch: clamp(s.pitch + dPitch, -PITCH_LIMIT, PITCH_LIMIT) };
}

/** Moves the target in the screen plane by a pointer movement in CSS pixels (the scene follows the pointer). */
export function pan(s: CameraState, vp: Viewport, dxPx: number, dyPx: number): CameraState {
  const { right, up } = basisOf(s);
  const perPixel = (2 * tanHalf * s.distance) / Math.max(1, vp.height);
  return { ...s, target: vadd(s.target, vadd(vscale(right, -dxPx * perPixel), vscale(up, dyPx * perPixel))) };
}

export function dolly(s: CameraState, factor: number, limits: CameraLimits): CameraState {
  return { ...s, distance: clamp(s.distance * factor, limits.minDistance, limits.maxDistance) };
}

export function limitsFor(scene: BoundingSphere): CameraLimits {
  return { minDistance: MIN_DISTANCE, maxDistance: Math.max(60, scene.radius * 8) };
}

/** A camera looking at a sphere from the default angle, close enough to fill the view. */
export function frameSphere(sphere: BoundingSphere, vp: Viewport, from?: Pick<CameraState, 'yaw' | 'pitch'>): CameraState {
  return { target: sphere.center, yaw: from?.yaw ?? DEFAULT_YAW, pitch: from?.pitch ?? DEFAULT_PITCH, distance: fitDistance(sphere.radius, vp) };
}

/** The 2D directions of the three world axes on screen (unit length in the view plane, y down), for the axis triad. */
export function axisDirections(s: CameraState): Record<'x' | 'y' | 'z', { x: number; y: number; depth: number }> {
  const { right, up, forward } = basisOf(s);
  const of = (axis: Vec3) => ({ x: vdot(axis, right), y: -vdot(axis, up), depth: vdot(axis, forward) });
  return { x: of([1, 0, 0]), y: of([0, 1, 0]), z: of([0, 0, 1]) };
}
