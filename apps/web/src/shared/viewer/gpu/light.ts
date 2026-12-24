// The light of the stage, which every frame shares: a broad key light above the reader's left shoulder and a sky around the
// scene, brighter towards the reader. Both stay with the reader while the molecule turns. A frame in motion estimates them;
// a settled one is the mean of many pictures, each lit from one point of the key and one direction of the sky, with a depth
// map taken from each (Haeberli and Akeley's accumulation, SIGGRAPH 1990). Both add up to the same light, all of it white.
import { clamp, multiply, perspective, vadd, vcross, vdot, vnormalize, vscale, type Mat4 } from '../math';
import type { Vec3 } from '../types';

/** Towards the key light, as the reader sees it: left, up and in front. The interface's edges are lit from the same side. */
export const KEY: Vec3 = vnormalize([-0.46, 0.74, 0.62]);
/** The angular radius of the key, in radians: what makes a shadow soft. */
export const KEY_RADIUS = 0.21;
/** Where the sky is brightest, and by how much its radiance leans that way (`bench.wgsl` has the same two numbers). */
export const SKY: Vec3 = vnormalize([-0.1, 0.42, 0.9]);
export const SKY_LEAN = 0.78;

/** Pictures in a settled frame: the first few carry the estimate of a frame in motion, so nothing jumps when the view stops. */
export const FIRST = 8;
export const SETTLED = 136;
/** The directions of the sky come in sets of so many, and the light is balanced after each. */
export const SET = 16;

/**
 * How many pictures a settled frame is to have, when `done` of them took `ms` so far. A GPU that is still at work after six
 * seconds stops at the end of a set, with two sets at least: the light is right then, and only its finest grain is missing.
 */
export const enough = (done: number, ms: number): number =>
  ms < 6000 ? SETTLED : Math.min(SETTLED, FIRST + SET * Math.max(2, Math.ceil((done - FIRST) / SET)));

const fract = (x: number): number => x - Math.floor(x);
const around = (axis: Vec3, cos: number, turn: number): Vec3 => {
  const u = vnormalize(vcross(axis, Math.abs(axis[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
  const v = vcross(axis, u);
  const sin = Math.sqrt(Math.max(0, 1 - cos * cos));
  const angle = 2 * Math.PI * turn;
  return vadd(vscale(axis, cos), vadd(vscale(u, sin * Math.cos(angle)), vscale(v, sin * Math.sin(angle))));
};

export interface Sample {
  key: Vec3;
  sky: Vec3;
  /** Where in the pixel the ray goes, in pixels from its centre. */
  pixel: [number, number];
  /** A layer casts a shadow in this picture if it is more opaque than this. */
  veil: number;
}

/**
 * The `i`-th picture of a settled frame. The directions of the sky come in sets of sixteen, each spread evenly over the
 * sphere with the density of its radiance, so the light is already balanced after one set.
 */
export function sampleOf(i: number): Sample {
  const set = Math.floor(i / SET);
  // Bit reversal: any few of a set are spread out too.
  const j = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15][i % SET]!;
  const u = (j + fract(0.5 + set * 0.618034)) / SET;
  const lean = SKY_LEAN;
  const cos = clamp((Math.sqrt((1 - lean) ** 2 + 4 * lean * u) - 1) / lean, -1, 1);
  const r = 0.44 * Math.sqrt(-2 * Math.log(1 - 0.97 * fract(0.5 + i * 0.754878)));
  const turn = 2 * Math.PI * fract(0.5 + i * 0.56984);
  return {
    key: around(KEY, Math.cos(KEY_RADIUS * Math.sqrt(fract(0.25 + i * 0.819173))), fract(i * 0.671044)),
    sky: around(SKY, cos, fract(j * 0.618034 + set * 0.754878)),
    pixel: i < 1 ? [0, 0] : [r * Math.cos(turn), r * Math.sin(turn)],
    veil: fract(0.5 + i * 0.618034),
  };
}

export interface Sphere {
  center: Vec3;
  radius: number;
}

export interface Lamp {
  view: Mat4;
  proj: Mat4;
  /** From the reader's view space to the map: x and y from 0 to 1 (y down) and depth from 0 to 1, after division by w. */
  toMap: Mat4;
  /** The reader's depth of a point of the lamp's own view: `dot(plane.xyz, p) + plane.w`. */
  plane: [number, number, number, number];
  /** The size of one texel at the middle of what is seen, in angstroms. */
  texel: number;
}

/** The inverse of a rotation and a translation. */
function unview(m: Mat4): Mat4 {
  const out = new Float32Array(16);
  for (let r = 0; r < 3; r += 1) for (let c = 0; c < 3; c += 1) out[4 * c + r] = m[4 * r + c]!;
  for (let r = 0; r < 3; r += 1) out[12 + r] = -(out[r]! * m[12]! + out[4 + r]! * m[13]! + out[8 + r]! * m[14]!);
  out[15] = 1;
  return out;
}

/**
 * A lamp far away in the direction `dir` (in the reader's view space) that sees what the reader sees (`seen`) and everything
 * that can stand in its light (`scene`), both spheres in the molecule's space. `size` is the edge of its map in texels.
 */
export function lampOf(dir: Vec3, eye: Mat4, seen: Sphere, scene: Sphere, size: number): Lamp {
  const back = unview(eye);
  const turn = (v: Vec3): Vec3 => [
    back[0]! * v[0] + back[4]! * v[1] + back[8]! * v[2],
    back[1]! * v[0] + back[5]! * v[1] + back[9]! * v[2],
    back[2]! * v[0] + back[6]! * v[1] + back[10]! * v[2],
  ];
  const f = turn(dir);
  const s = vnormalize(vcross(Math.abs(f[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0], f));
  const u = vcross(f, s);
  const offset: Vec3 = [scene.center[0] - seen.center[0], scene.center[1] - seen.center[1], scene.center[2] - seen.center[2]];
  const toward = Math.max(seen.radius, vdot(offset, f) + scene.radius);
  const away = Math.max(seen.radius, scene.radius - vdot(offset, f));
  const distance = 14 * Math.max(seen.radius, toward);
  const at = vadd(seen.center, vscale(f, distance));
  const view = new Float32Array([s[0], u[0], f[0], 0, s[1], u[1], f[1], 0, s[2], u[2], f[2], 0, -vdot(s, at), -vdot(u, at), -vdot(f, at), 1]);
  // A little wider than what is seen: the filter reads a few texels past the edge.
  const half = seen.radius * (1 + 8 / size);
  const proj = perspective(2 * Math.atan(half / distance), 1, distance - 1.02 * toward, distance + 1.02 * away);
  const unit = new Float32Array([0.5, 0, 0, 0, 0, -0.5, 0, 0, 0, 0, 0.5, 0, 0.5, 0.5, 0.5, 1]);
  const across = multiply(eye, unview(view));
  return {
    view,
    proj,
    toMap: multiply(unit, multiply(proj, multiply(view, back))),
    plane: [-across[2]!, -across[6]!, -across[10]!, -across[14]!],
    texel: (2 * half) / size,
  };
}
