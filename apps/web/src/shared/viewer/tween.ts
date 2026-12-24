// Motion for the viewer (UX_SPEC 8.8): critically damped following for the camera, a linear-in-time fade for layers.
// Nothing here loops by itself: the caller steps it from requestAnimationFrame only while `step` says it is moving, so an
// idle viewer draws no frames. Under reduced motion every goal is reached at once (the camera tween is a cut).
import type { CameraState } from './camera';
import { vsub } from './math';
import type { Vec3 } from './types';

/** Critically damped smoothing (no overshoot). `omega` is the stiffness in 1/s: about 4/omega seconds to settle. */
export function smoothDamp(position: number, velocity: number, goal: number, omega: number, dt: number): [number, number] {
  const x = position - goal;
  const decay = Math.exp(-omega * dt);
  const temp = (velocity + omega * x) * dt;
  return [goal + (x + temp) * decay, (velocity - omega * temp) * decay];
}

export const easeOutCubic = (t: number): number => 1 - (1 - Math.min(1, Math.max(0, t))) ** 3;

export const CAMERA_OMEGA = 15;
/** The stiffness of a flight (to the pocket, to a contact): all but there in six tenths of a second, so that the eye can follow where it is going. */
export const FLIGHT_OMEGA = 9;
const POSITION_EPS = 0.004;
const ANGLE_EPS = 0.0004;
const LOG_EPS = 0.0004;

/** The camera the user sees (`current`) follows the camera they asked for (`goal`). A direct drag moves both. */
export class CameraRig {
  current: CameraState;
  goal: CameraState;
  private velocity = { tx: 0, ty: 0, tz: 0, yaw: 0, pitch: 0, logd: 0 };
  /** How stiffly the camera follows its goal: that of the person's hand, or that of a flight. */
  omega = CAMERA_OMEGA;

  constructor(initial: CameraState) {
    this.current = { ...initial, target: [...initial.target] };
    this.goal = { ...initial, target: [...initial.target] };
  }

  /** Both at once: a pointer drag follows the hand without lag. */
  setBoth(next: CameraState): void {
    this.omega = CAMERA_OMEGA;
    this.current = { ...next, target: [...next.target] };
    this.goal = { ...next, target: [...next.target] };
    this.velocity = { tx: 0, ty: 0, tz: 0, yaw: 0, pitch: 0, logd: 0 };
  }

  setGoal(next: CameraState, immediate: boolean, flight = false): void {
    this.omega = flight ? FLIGHT_OMEGA : CAMERA_OMEGA;
    this.goal = { ...next, target: [...next.target] };
    if (immediate) this.setBoth(next);
  }

  /** Advances by `dt` seconds. Returns true while the camera is still moving. */
  step(dt: number, immediate: boolean): boolean {
    if (immediate) {
      this.setBoth(this.goal);
      return false;
    }
    const v = this.velocity;
    const c = this.current;
    const g = this.goal;
    const [tx, vtx] = smoothDamp(c.target[0], v.tx, g.target[0], this.omega, dt);
    const [ty, vty] = smoothDamp(c.target[1], v.ty, g.target[1], this.omega, dt);
    const [tz, vtz] = smoothDamp(c.target[2], v.tz, g.target[2], this.omega, dt);
    const [yaw, vyaw] = smoothDamp(c.yaw, v.yaw, g.yaw, this.omega, dt);
    const [pitch, vpitch] = smoothDamp(c.pitch, v.pitch, g.pitch, this.omega, dt);
    const [logd, vlogd] = smoothDamp(Math.log(c.distance), v.logd, Math.log(g.distance), this.omega, dt);
    this.current = { target: [tx, ty, tz], yaw, pitch, distance: Math.exp(logd) };
    this.velocity = { tx: vtx, ty: vty, tz: vtz, yaw: vyaw, pitch: vpitch, logd: vlogd };
    if (this.atGoal()) {
      this.current = { ...this.goal, target: [...this.goal.target] };
      this.velocity = { tx: 0, ty: 0, tz: 0, yaw: 0, pitch: 0, logd: 0 };
      return false;
    }
    return true;
  }

  atGoal(): boolean {
    const dt: Vec3 = vsub(this.current.target, this.goal.target);
    return (
      Math.hypot(dt[0], dt[1], dt[2]) < POSITION_EPS &&
      Math.abs(this.current.yaw - this.goal.yaw) < ANGLE_EPS &&
      Math.abs(this.current.pitch - this.goal.pitch) < ANGLE_EPS &&
      Math.abs(Math.log(this.current.distance) - Math.log(this.goal.distance)) < LOG_EPS
    );
  }
}

/** A value that moves toward 0 or 1 in a fixed time (a layer fading in or out). */
export class Fade {
  value: number;
  target: number;

  constructor(initial: number) {
    this.value = initial;
    this.target = initial;
  }

  to(target: number, immediate: boolean): void {
    this.target = target;
    if (immediate) this.value = target;
  }

  /** Returns true while it is still moving. */
  step(dt: number, seconds: number): boolean {
    if (this.value === this.target) return false;
    const stepSize = dt / Math.max(1e-3, seconds);
    this.value = this.value < this.target ? Math.min(this.target, this.value + stepSize) : Math.max(this.target, this.value - stepSize);
    return this.value !== this.target;
  }

  /** The eased opacity to draw with. */
  get opacity(): number {
    return easeOutCubic(this.value);
  }
}
