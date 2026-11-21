// Dragging the box in 3D: a face handle follows the pointer along its own axis, the centre moves in the screen plane.
import { describe, expect, it } from 'vitest';
import { dragBox, faceDragAmount, planeDragDelta } from './boxDrag';
import { pixelsPerAngstrom, type CameraState } from './camera';

// Looking straight down -z: +x is right on screen, +y is up (screen y grows downward).
const cam: CameraState = { target: [0, 0, 0], yaw: 0, pitch: 0, distance: 60 };
const vp = { width: 800, height: 600 };
const pxPerA = pixelsPerAngstrom(vp, 60);
const box = { center: [0, 0, 0] as [number, number, number], size: [20, 20, 20] as [number, number, number] };

describe('faceDragAmount', () => {
  it('turns pointer travel along the axis into angstroms', () => {
    const amount = faceDragAmount(cam, vp, [10, 0, 0], [1, 0, 0], [400, 300], [400 + 2 * pxPerA, 300]);
    expect(amount).toBeCloseTo(2, 3);
  });
  it('is negative against the axis and ignores motion across it', () => {
    expect(faceDragAmount(cam, vp, [10, 0, 0], [1, 0, 0], [400, 300], [400 - pxPerA, 300])).toBeCloseTo(-1, 3);
    expect(faceDragAmount(cam, vp, [10, 0, 0], [1, 0, 0], [400, 300], [400, 500])).toBeCloseTo(0, 6);
  });
  it('is bounded when the axis points at the camera', () => {
    // The z axis is edge-on: a 60 px move must not become a huge number of angstroms.
    const amount = faceDragAmount(cam, vp, [0, 0, 10], [0, 0, 1], [400, 300], [400, 360]);
    expect(Math.abs(amount)).toBeLessThanOrEqual(10.0001);
  });
});

describe('planeDragDelta', () => {
  it('moves a point in the screen plane by what the pointer travelled there', () => {
    const delta = planeDragDelta(cam, vp, [0, 0, 0], [400, 300], [400 + 3 * pxPerA, 300 - 2 * pxPerA]);
    expect(delta[0]).toBeCloseTo(3, 3);
    expect(delta[1]).toBeCloseTo(2, 3);
    expect(delta[2]).toBeCloseTo(0, 3);
  });
});

describe('dragBox', () => {
  const snap = { step: 0.25 };
  it('grows the +x face by the drag, snapped to the grid, leaving the opposite face fixed', () => {
    const next = dragBox(box, 'px', cam, vp, [400, 300], [400 + 3.1 * pxPerA, 300], false, snap);
    expect(next.size[0]).toBeCloseTo(23, 2); // 3.1 snaps to 3.0
    expect(next.center[0] - next.size[0] / 2).toBeCloseTo(-10, 2);
  });
  it('shrinks it when dragged inward', () => {
    const next = dragBox(box, 'px', cam, vp, [400, 300], [400 - 4 * pxPerA, 300], false, snap);
    expect(next.size[0]).toBeCloseTo(16, 2);
  });
  it('grows the -x face when dragged to the left', () => {
    const next = dragBox(box, 'nx', cam, vp, [400, 300], [400 - 2 * pxPerA, 300], false, snap);
    expect(next.size[0]).toBeCloseTo(22, 2);
    expect(next.center[0] + next.size[0] / 2).toBeCloseTo(10, 2);
  });
  it('keeps a cube a cube', () => {
    const next = dragBox(box, 'py', cam, vp, [400, 300], [400, 300 - 2 * pxPerA], true, snap);
    expect(next.size).toEqual([22, 22, 22]);
  });
  it('moves the centre with the centre handle and leaves the size', () => {
    const next = dragBox(box, 'centre', cam, vp, [400, 300], [400 + 5 * pxPerA, 300], false, snap);
    expect(next.center[0]).toBeCloseTo(5, 2);
    expect(next.size).toEqual([20, 20, 20]);
  });
  it('is relative to where the drag began, so it never drifts', () => {
    const a = dragBox(box, 'px', cam, vp, [400, 300], [400 + pxPerA, 300], false, snap);
    const b = dragBox(box, 'px', cam, vp, [400, 300], [400 + pxPerA, 300], false, snap);
    expect(a).toEqual(b);
  });
});
