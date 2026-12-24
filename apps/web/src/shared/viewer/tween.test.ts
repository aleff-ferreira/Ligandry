// Motion: critically damped following that never overshoots, a fade, and the camera cutting under reduced motion.
import { describe, expect, it } from 'vitest';
import { CAMERA_OMEGA, CameraRig, easeOutCubic, FLIGHT_OMEGA, Fade, smoothDamp } from './tween';

describe('smoothDamp', () => {
  it('reaches the goal without overshooting', () => {
    let x = 0;
    let v = 0;
    let previous = 0;
    for (let i = 0; i < 200; i += 1) {
      [x, v] = smoothDamp(x, v, 10, 15, 1 / 60);
      expect(x).toBeLessThanOrEqual(10 + 1e-9);
      expect(x).toBeGreaterThanOrEqual(previous - 1e-9);
      previous = x;
    }
    expect(x).toBeCloseTo(10, 3);
  });

  it('stays put at the goal', () => {
    expect(smoothDamp(5, 0, 5, 15, 0.016)).toEqual([5, 0]);
  });
});

describe('easeOutCubic', () => {
  it('runs from 0 to 1, fast first', () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(0.5)).toBeGreaterThan(0.5);
    expect(easeOutCubic(-1)).toBe(0);
    expect(easeOutCubic(2)).toBe(1);
  });
});

describe('CameraRig', () => {
  const start = { target: [0, 0, 0] as [number, number, number], yaw: 0, pitch: 0, distance: 50 };
  const goal = { target: [10, 0, -4] as [number, number, number], yaw: 1, pitch: 0.4, distance: 25 };

  it('glides to the goal over several frames, then rests', () => {
    const rig = new CameraRig(start);
    rig.setGoal(goal, false);
    let frames = 0;
    while (rig.step(1 / 60, false) && frames < 600) frames += 1;
    expect(frames).toBeGreaterThan(5);
    expect(frames).toBeLessThan(120);
    expect(rig.current).toEqual(rig.goal);
  });

  it('flies more slowly than it follows a hand, never overshoots, and is taken over by the hand at once', () => {
    const framesTo = (flight: boolean) => {
      const rig = new CameraRig(start);
      rig.setGoal(goal, false, flight);
      let n = 0;
      let last = start.distance;
      while (rig.step(1 / 60, false) && n < 600) {
        n += 1;
        expect(rig.current.distance, 'it does not pass its goal').toBeGreaterThanOrEqual(goal.distance - 1e-9);
        expect(rig.current.distance).toBeLessThanOrEqual(last + 1e-9);
        last = rig.current.distance;
      }
      return n;
    };
    const hand = framesTo(false);
    const flight = framesTo(true);
    expect(FLIGHT_OMEGA).toBeLessThan(CAMERA_OMEGA);
    expect(flight).toBeGreaterThan(hand * 1.3);
    // How far round it has turned after a given time: a flight is under way at a fifth of a second, and all but there at six tenths.
    const turned = (seconds: number, flightOn: boolean) => {
      const r = new CameraRig(start);
      r.setGoal(goal, false, flightOn);
      for (let i = 0; i < Math.round(seconds * 60); i += 1) r.step(1 / 60, false);
      return r.current.yaw / goal.yaw;
    };
    expect(turned(0.2, true)).toBeLessThan(0.6);
    expect(turned(0.2, false)).toBeGreaterThan(0.75);
    expect(turned(0.6, true)).toBeGreaterThan(0.95);
    const rig = new CameraRig(start);
    rig.setGoal(goal, false, true);
    expect(rig.omega).toBe(FLIGHT_OMEGA);
    rig.setGoal({ ...goal, yaw: 2 }, false);
    expect(rig.omega, 'a goal set by the hand is followed as the hand is').toBe(CAMERA_OMEGA);
    rig.setGoal(goal, false, true);
    rig.setBoth(start);
    expect(rig.omega).toBe(CAMERA_OMEGA);
  });

  it('cuts under reduced motion: the goal is the camera at once', () => {
    const rig = new CameraRig(start);
    rig.setGoal(goal, true);
    expect(rig.current.yaw).toBe(1);
    expect(rig.step(1 / 60, true)).toBe(false);
    expect(rig.current.distance).toBe(25);
  });

  it('follows a direct drag with no lag', () => {
    const rig = new CameraRig(start);
    rig.setBoth({ ...start, yaw: 0.3 });
    expect(rig.current.yaw).toBe(0.3);
    expect(rig.goal.yaw).toBe(0.3);
    expect(rig.atGoal()).toBe(true);
  });
});

describe('Fade', () => {
  it('moves toward its target in a fixed time and eases the opacity', () => {
    const fade = new Fade(0);
    fade.to(1, false);
    expect(fade.step(0.12, 0.24)).toBe(true);
    expect(fade.value).toBeCloseTo(0.5, 6);
    expect(fade.opacity).toBeGreaterThan(0.5);
    expect(fade.step(0.2, 0.24)).toBe(false);
    expect(fade.value).toBe(1);
  });

  it('jumps when asked to', () => {
    const fade = new Fade(1);
    fade.to(0, true);
    expect(fade.value).toBe(0);
    expect(fade.step(0.1, 0.24)).toBe(false);
  });
});
