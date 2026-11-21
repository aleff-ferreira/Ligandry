// The turntable camera: basis, projection and picking rays agree with each other, and the limits hold.
import { describe, expect, it } from 'vitest';
import {
  axisDirections,
  basisOf,
  clampCamera,
  depthRange,
  dolly,
  eyeOf,
  fitDistance,
  frameSphere,
  limitsFor,
  orbit,
  pan,
  pixelRay,
  pixelsPerAngstrom,
  PITCH_LIMIT,
  toScreen,
  type CameraState,
} from './camera';
import { vdot, vlength } from './math';

const cam: CameraState = { target: [10, 20, 30], yaw: 0.7, pitch: 0.3, distance: 50 };
const vp = { width: 800, height: 500 };

describe('camera basis', () => {
  it('is orthonormal and looks at the target', () => {
    const { eye, forward, right, up } = basisOf(cam);
    expect(vlength(forward)).toBeCloseTo(1, 6);
    expect(vlength(right)).toBeCloseTo(1, 6);
    expect(vlength(up)).toBeCloseTo(1, 6);
    expect(vdot(forward, right)).toBeCloseTo(0, 6);
    expect(vdot(forward, up)).toBeCloseTo(0, 6);
    expect(vdot(right, up)).toBeCloseTo(0, 6);
    expect(Math.hypot(eye[0] - 10, eye[1] - 20, eye[2] - 30)).toBeCloseTo(50, 5);
    expect(vdot(forward, [10 - eye[0], 20 - eye[1], 30 - eye[2]])).toBeGreaterThan(0);
  });

  it('puts the eye on the +z axis at yaw 0 and pitch 0', () => {
    const eye = eyeOf({ target: [0, 0, 0], yaw: 0, pitch: 0, distance: 10 });
    expect(eye[0]).toBeCloseTo(0, 6);
    expect(eye[1]).toBeCloseTo(0, 6);
    expect(eye[2]).toBeCloseTo(10, 6);
  });
});

describe('projection and rays', () => {
  it('projects the target to the middle of the viewport', () => {
    const p = toScreen(cam, vp, cam.target);
    expect(p.x).toBeCloseTo(400, 4);
    expect(p.y).toBeCloseTo(250, 4);
    expect(p.depth).toBeCloseTo(50, 4);
    expect(p.front).toBe(true);
  });

  it('is undone by a ray from the same pixel', () => {
    const world: [number, number, number] = [14, 17, 33];
    const p = toScreen(cam, vp, world);
    const ray = pixelRay(cam, vp, p.x, p.y);
    // The point lies on the ray: the distance from the point to the line is zero.
    const rel = [world[0] - ray.origin[0], world[1] - ray.origin[1], world[2] - ray.origin[2]] as [number, number, number];
    const along = vdot(rel, ray.dir);
    const off = Math.hypot(rel[0] - along * ray.dir[0], rel[1] - along * ray.dir[1], rel[2] - along * ray.dir[2]);
    expect(off).toBeLessThan(1e-3);
    expect(along).toBeGreaterThan(0);
  });

  it('marks a point behind the camera as not in front', () => {
    const { eye, forward } = basisOf(cam);
    const behind: [number, number, number] = [eye[0] - forward[0] * 5, eye[1] - forward[1] * 5, eye[2] - forward[2] * 5];
    expect(toScreen(cam, vp, behind).front).toBe(false);
  });

  it('says how many pixels an angstrom spans, consistently with the projection', () => {
    const { right } = basisOf(cam);
    const a = toScreen(cam, vp, cam.target);
    const b = toScreen(cam, vp, [cam.target[0] + right[0], cam.target[1] + right[1], cam.target[2] + right[2]]);
    expect(b.x - a.x).toBeCloseTo(pixelsPerAngstrom(vp, 50), 3);
  });
});

describe('framing', () => {
  it('fits a sphere inside the viewport', () => {
    const sphere = { center: [3, 4, 5] as [number, number, number], radius: 30 };
    const framed = frameSphere(sphere, vp);
    for (const sign of [-1, 1]) {
      const { right, up } = basisOf(framed);
      for (const dir of [right, up]) {
        const p = toScreen(framed, vp, [3 + sign * dir[0] * 30, 4 + sign * dir[1] * 30, 5 + sign * dir[2] * 30]);
        expect(p.x).toBeGreaterThanOrEqual(0);
        expect(p.x).toBeLessThanOrEqual(vp.width);
        expect(p.y).toBeGreaterThanOrEqual(0);
        expect(p.y).toBeLessThanOrEqual(vp.height);
      }
    }
  });

  it('needs a larger distance in a narrow viewport', () => {
    expect(fitDistance(20, { width: 300, height: 500 })).toBeGreaterThan(fitDistance(20, { width: 900, height: 500 }));
  });

  it('puts the near and far planes around the scene', () => {
    const { near, far } = depthRange(cam, { center: cam.target, radius: 20 });
    expect(near).toBeCloseTo(50 - 21, 3);
    expect(far).toBeCloseTo(50 + 21, 3);
    expect(near).toBeGreaterThan(0);
  });
});

describe('moving the camera', () => {
  it('orbits and keeps the pitch away from the poles', () => {
    expect(orbit(cam, 0.5, 0).yaw).toBeCloseTo(1.2, 6);
    expect(orbit(cam, 0, 10).pitch).toBe(PITCH_LIMIT);
    expect(orbit(cam, 0, -10).pitch).toBe(-PITCH_LIMIT);
  });

  it('pans by moving the target in the screen plane, following the pointer', () => {
    const moved = pan(cam, vp, 100, 0);
    const { right } = basisOf(cam);
    const shift = [moved.target[0] - cam.target[0], moved.target[1] - cam.target[1], moved.target[2] - cam.target[2]] as [number, number, number];
    expect(vdot(shift, right)).toBeLessThan(0); // the scene moves right, so the target moves left
    expect(vlength(shift)).toBeCloseTo(100 / pixelsPerAngstrom(vp, 50), 3);
  });

  it('dollies within limits', () => {
    const limits = limitsFor({ center: [0, 0, 0], radius: 40 });
    expect(dolly(cam, 0.001, limits).distance).toBe(limits.minDistance);
    expect(dolly(cam, 1000, limits).distance).toBe(limits.maxDistance);
    expect(dolly(cam, 0.5, limits).distance).toBeCloseTo(25, 6);
    expect(clampCamera({ ...cam, pitch: 9, distance: 1 }, limits).pitch).toBe(PITCH_LIMIT);
  });

  it('describes the world axes on screen with unit-length projections at most', () => {
    const axes = axisDirections(cam);
    for (const key of ['x', 'y', 'z'] as const) expect(Math.hypot(axes[key].x, axes[key].y)).toBeLessThanOrEqual(1 + 1e-9);
    // Looking down -z, +x points right and +y up.
    const front = axisDirections({ target: [0, 0, 0], yaw: 0, pitch: 0, distance: 10 });
    expect(front.x.x).toBeCloseTo(1, 6);
    expect(front.y.y).toBeCloseTo(-1, 6); // screen y is down
  });
});
