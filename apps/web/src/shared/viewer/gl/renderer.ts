// The thin WebGL 2 layer: compiles the programs, owns the GPU buffers of each scene part and draws a frame. It decides
// nothing about the scene (that is scene.ts) or about interaction (that is controller.ts); given instances and a camera,
// it draws them. All state it holds can be rebuilt from the CPU data, which is how a lost context is restored.
import { readRendererInfo } from './info';
import { ContactDepth } from './contact';
import type { ProbeLayer } from '../probe-layer';
import type { BoundingSphere } from '../camera';
import { KEY, lampOf } from '../gpu/light';
import { clamp, type Mat4 } from '../math';
import { SLOT, slotColor, type Palette } from '../palette';
import { CYLINDER_FLOATS, DOT_RADIUS, type PartData } from '../scene';
import type { Vec3 } from '../types';
import { BACKDROP_FRAG, CONTACT_FRAG, CYLINDER_VERT, DOT_FRAG, DOT_VERT, FACE_FRAG, FACE_VERT, FRAME_UNIFORMS, HEADER, ROD_FRAG, SCREEN_VERT, SHADING, SPHERE_FRAG, SPHERE_VERT, SWEEP_VERT } from './shaders';

const SIDES = 24;
/** The sides of the ribbon's ring on a software rasteriser, which draws every vertex on the CPU. */
const SOFT_SIDES = 12;
/** The size of the key light's depth map: its texels are as wide as its shadows are soft. */
const MAP = 640;
const RIBBON = [4, 4, 4, 4, 4, 4, 4, 4];
const ROD = [3, 3, 4, 2];
const DOT_FLOATS = 6;

type Uniforms = Record<string, WebGLUniformLocation | null>;
interface Program {
  program: WebGLProgram;
  u: Uniforms;
}

interface Mesh {
  points: WebGLBuffer | null;
  indices: WebGLBuffer | null;
  count: number;
}

interface Batch {
  vao: WebGLVertexArrayObject | null;
  buffer: WebGLBuffer | null;
  count: number;
}

interface GpuPart {
  spheres: Batch | null;
  bonds: Batch | null;
  ribbon: Batch | null;
}

export interface BoxFrame {
  /** 12 edges as cylinder instances (CYLINDER_FLOATS each). */
  edges: Float32Array;
  center: Vec3;
  half: Vec3;
  faceAlpha: number;
  edgePx: number;
}

/** How a frame is drawn into something other than the visible canvas (an image to save). */
export interface DrawTarget {
  /** Whether the target is multisampled (alpha-to-coverage edges). Defaults to the visible canvas's. */
  aa?: boolean;
  /** More paired depth samples for a settled frame and exports. */
  refined?: boolean;
  framebuffer?: WebGLFramebuffer | null;
  /** Draw the graticule and vignette. Default true. */
  backdrop?: boolean;
  /** Scene parts left out of the image (`selection`: the halos and the measuring line). */
  hide?: string[];
}

export interface Frame {
  view: Mat4;
  proj: Mat4;
  /** Drawing buffer size in device pixels. */
  width: number;
  height: number;
  dpr: number;
  palette: Palette;
  layerAlpha: Float32Array;
  fogNear: number;
  fogFar: number;
  /** Depth from which receptor parts are fully visible, and the length over which they fade in. */
  slabNear: number;
  slabFeather: number;
  box: BoxFrame | null;
  /** What the reader can see of the scene, and all of it: a lamp's depth map is fitted to the two. */
  seen: BoundingSphere;
  scene: BoundingSphere;
}

/** Who looks: the reader, or the key light when it takes its depth map. `plane` gives the reader's depth of a point. */
interface Sight {
  view: Mat4;
  proj: Mat4;
  plane: [number, number, number, number];
  width: number;
  height: number;
  /** The least radius of a line, in pixels. */
  least: number;
}

/** What a pass draws: 0 what is whole, 1 what is partly transparent, over it, and 2 the depth map of the key light. */
type Pass = 0 | 1 | 2;

const FRAME_NAMES = ['uView', 'uProj', 'uPlane', 'uSlab', 'uViewport', 'uPalette', 'uLayerAlpha'];
const SHADING_NAMES = ['uBg', 'uAmbient', 'uFog', 'uAA', 'uRatio', 'uForced', 'uPass', 'uKeyMap', 'uToKey', 'uTexel'];
// What casts no shadow: marks on the scene that are not matter.
const WEIGHTLESS = ['selection', 'contacts'];

function compile(gl: WebGL2RenderingContext, vertex: string, fragment: string, names: string[]): Program {
  const make = (type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) throw new Error('viewer: no shader object');
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const log = gl.getShaderInfoLog(shader) ?? '';
      gl.deleteShader(shader);
      throw new Error(`viewer: shader did not compile: ${log}`);
    }
    return shader;
  };
  const vs = make(gl.VERTEX_SHADER, vertex);
  const fs = make(gl.FRAGMENT_SHADER, fragment);
  const program = gl.createProgram();
  if (!program) throw new Error('viewer: no program object');
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? '';
    gl.deleteProgram(program);
    throw new Error(`viewer: program did not link: ${log}`);
  }
  const u: Uniforms = {};
  for (const name of names) u[name] = gl.getUniformLocation(program, name);
  return { program, u };
}

export class Renderer {
  readonly msaa: boolean;
  /**
   * A software rasteriser draws every pixel on the CPU, and the whole light costs it a second a frame. A frame in motion on such a machine leaves out
   * what only the eye at rest asks for (the shadow of the key light, the dark in the creases, the smooth edge of a mesh); the picture at rest, and
   * every image saved, is drawn whole.
   */
  lite = false;
  /** Whether this renderer was made for a software rasteriser: its ribbon has a ring of fewer sides (a build of the receptor with fewer steps goes with it). */
  readonly soft: boolean;
  /** Told how long the GPU took over a frame in motion drawn on the canvas, and how many pixels the frame had. */
  onCost?: (ms: number, pixels: number) => void;
  #timing: WebGLSync | null = null;
  readonly #depth: ContactDepth | null;
  readonly #contact: Program | null;
  readonly #gl: WebGL2RenderingContext;
  readonly #sphere: Program;
  readonly #cylinder: Program;
  readonly #backbone: Program;
  readonly #boxFace: Program;
  readonly #dot: Program;
  readonly #backdrop: Program;
  // The key light's depth map, and one empty texel that stands for it while it is drawn and where there is none.
  readonly #maps: (WebGLTexture | null)[];
  #lamp: WebGLFramebuffer | null = null;
  #toKey: { matrix: Mat4; texel: number } | null = null;
  readonly #quad: WebGLBuffer | null;
  readonly #bonds: Mesh;
  readonly #tubes: Mesh;
  readonly #buffers: (WebGLBuffer | null)[] = [];
  readonly #cubeVao: WebGLVertexArrayObject | null;
  readonly #cubeIndexCount: number;
  readonly #emptyVao: WebGLVertexArrayObject | null;
  readonly #edges: Batch;
  readonly #parts = new Map<string, GpuPart>();
  #probePrograms?: [surface: Program, cut: Program];
  #probe?: ReturnType<ProbeLayer['upload']>;
  #dotVao: WebGLVertexArrayObject | null = null;
  #dotBuf: WebGLBuffer | null = null;
  #dotCount = 0;
  #dotMirror: Float32Array = new Float32Array(0);

  constructor(gl: WebGL2RenderingContext, soft = false) {
    this.soft = soft;
    this.lite = soft;
    this.#gl = gl;
    this.msaa = (gl.getParameter(gl.SAMPLES) as number) > 0;
    this.#depth = gl.getParameter(gl.STENCIL_BITS) === 8 && gl.getParameter(gl.DEPTH_BITS) === 24 && !readRendererInfo(gl).software ? new ContactDepth(gl) : null;
    this.#contact = this.#depth ? compile(gl, SCREEN_VERT, CONTACT_FRAG, ['uProj', 'uViewport', 'uDepth', 'uPairs', 'uGridFloor']) : null;
    const shared = [...FRAME_NAMES, ...SHADING_NAMES];
    this.#sphere = compile(gl, SPHERE_VERT, SPHERE_FRAG, shared);
    this.#cylinder = compile(gl, CYLINDER_VERT, ROD_FRAG, [...shared, 'uPixelRadius', 'uEdge']);
    this.#backbone = compile(gl, SWEEP_VERT, ROD_FRAG, shared);
    this.#boxFace = compile(gl, FACE_VERT, FACE_FRAG, [...FRAME_NAMES, 'uCenter', 'uHalf', 'uColor', 'uFaceAlpha']);
    this.#dot = compile(gl, DOT_VERT, DOT_FRAG, [...shared, 'uDot']);
    this.#backdrop = compile(gl, SCREEN_VERT, BACKDROP_FRAG, ['uAt', 'uViewport', 'uBg', 'uGridMinor', 'uGridMajor', 'uGridPx', 'uVignette']);

    this.#maps = [1, MAP].map((size) => {
      const map = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, map);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
      for (const filter of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, filter, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
      return map;
    });
    // Software drawing has no time for a second look at the scene.
    if (this.#depth) {
      this.#lamp = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.#lamp);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.#maps[1]!, 0);
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.deleteFramebuffer(this.#lamp);
        this.#lamp = null;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    gl.bindTexture(gl.TEXTURE_2D, null);

    // Keep ownership of every static allocation, including the box buffers.
    const store = (data: Float32Array | Uint16Array) => {
      const target = data instanceof Uint16Array ? gl.ELEMENT_ARRAY_BUFFER : gl.ARRAY_BUFFER;
      const buffer = gl.createBuffer();
      this.#buffers.push(buffer);
      gl.bindBuffer(target, buffer);
      gl.bufferData(target, data, gl.STATIC_DRAW);
      return buffer;
    };
    this.#quad = store(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]));
    // A bond has two halves, so the colour changes sharply at the midpoint, and rings enough along each for its flare.
    // A step of the ribbon is one unsplit pair of rings.
    function rings(sides: number, halves: number, steps: number): Mesh {
      const vertices = new Float32Array(halves * (steps + 1) * sides * 4);
      const indices: number[] = [];
      for (let half = 0; half < halves; ++half) {
        for (let step = 0; step <= steps; ++step) {
          const first = sides * (half * (steps + 1) + step);
          for (let i = 0; i < sides; ++i) {
            const angle = i / sides * Math.PI * 2;
            const a = first + i, b = first + (i + 1) % sides;
            vertices.set([Math.cos(angle), Math.sin(angle), (half + step / steps) / halves, half], 4 * a);
            if (step < steps) indices.push(a, a + sides, b, b, a + sides, b + sides);
          }
        }
      }
      return { points: store(vertices), indices: store(new Uint16Array(indices)), count: indices.length };
    }
    this.#bonds = rings(SIDES, 2, 4);
    this.#tubes = rings(soft ? SOFT_SIDES : SIDES, 1, 1);

    // The box faces: a unit cube scaled by the box's half sizes in the vertex shader.
    const cube = new Float32Array([-1, -1, -1, 1, -1, -1, -1, 1, -1, 1, 1, -1, -1, -1, 1, 1, -1, 1, -1, 1, 1, 1, 1, 1]);
    const cubeIndices = new Uint16Array([0, 1, 3, 0, 3, 2, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 3, 7, 1, 7, 5]);
    this.#cubeIndexCount = cubeIndices.length;
    this.#cubeVao = gl.createVertexArray();
    gl.bindVertexArray(this.#cubeVao);
    store(cube);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    store(cubeIndices);

    this.#emptyVao = gl.createVertexArray();
    this.#edges = this.#batch(new Float32Array(12 * CYLINDER_FLOATS), ROD, this.#bonds, true);
    gl.bindVertexArray(null);
  }

  // The quad, bond and sweep differ only in their base mesh and the layout
  // of one instance. A single upload path keeps attribute strides and offsets
  // tied to that layout. There is no per-frame allocation here.
  #batch(data: Float32Array, widths: number[], mesh?: Mesh, dynamic = false): Batch {
    const gl = this.#gl;
    const vao = gl.createVertexArray(), buffer = gl.createBuffer();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, mesh ? mesh.points : this.#quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, mesh ? 4 : 2, gl.FLOAT, false, 0, 0);
    if (mesh) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.indices);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    const stride = widths.reduce((a, b) => a + b, 0);
    let offset = 0;
    for (let i = 0; i < widths.length; ++i) {
      const width = widths[i]!;
      gl.enableVertexAttribArray(i + 1);
      gl.vertexAttribPointer(i + 1, width, gl.FLOAT, false, 4 * stride, offset);
      gl.vertexAttribDivisor(i + 1, 1);
      offset += width * 4;
    }
    return { vao, buffer, count: data.length / stride };
  }

  #release(part: GpuPart): void {
    for (const batch of [part.spheres, part.bonds, part.ribbon]) {
      if (!batch) continue;
      this.#gl.deleteVertexArray(batch.vao);
      this.#gl.deleteBuffer(batch.buffer);
    }
  }

  /** Uploads or replaces a scene part. Passing null removes it. */
  setPart(id: string, data: PartData | null): void {
    const existing = this.#parts.get(id);
    if (existing) {
      this.#release(existing);
      this.#parts.delete(id);
    }
    if (!data) return;
    this.#parts.set(id, {
      spheres: data.sphereCount ? this.#batch(data.spheres, [4, 2]) : null,
      bonds: data.cylinderCount ? this.#batch(data.cylinders, ROD, this.#bonds) : null,
      ribbon: data.ribbonCount ? this.#batch(data.ribbon, RIBBON, this.#tubes) : null,
    });
    this.#gl.bindVertexArray(null);
  }

  /** The probe surface, with the finer one around the pocket once it is ready. */
  setProbe(mesh: ProbeLayer | null) {
    const gl = this.#gl;
    this.#probe?.dispose();
    this.#probe = undefined;
    if (!mesh) return;
    const head = HEADER + FRAME_UNIFORMS;
    const names = [...FRAME_NAMES, ...SHADING_NAMES, 'uRegion'];
    this.#probePrograms ??= [
      compile(gl, head + mesh.vertex, head + SHADING + mesh.fragment, [...names, 'uFine']),
      compile(gl, SCREEN_VERT, head + SHADING + mesh.cut, [...names, 'uAt', 'uDepth', 'uSees', 'uField', 'uCloser', 'uGrid', 'uFiner', 'uTone', 'uLeast']),
    ];
    this.#probe = mesh.upload(gl);
  }

  /** Replaces the dot surface with these dots (x, y, z, nx, ny, nz each); an empty array clears it. */
  setDots(points: Float32Array): void {
    this.#dotMirror = points;
    this.#dotCount = points.length / DOT_FLOATS;
    this.#uploadDots();
  }

  /** Adds dots to the surface (the slices of a surface computed over several frames). */
  appendDots(points: Float32Array): void {
    if (points.length === 0) return;
    const before = this.#dotCount;
    this.#dotCount += points.length / DOT_FLOATS;
    const grew = this.#dotCount * DOT_FLOATS > this.#dotMirror.length;
    if (grew) {
      const next = new Float32Array(Math.max(4096, Math.ceil(this.#dotCount * 1.5)) * DOT_FLOATS);
      next.set(this.#dotMirror.subarray(0, before * DOT_FLOATS));
      this.#dotMirror = next;
    }
    this.#dotMirror.set(points, before * DOT_FLOATS);
    if (grew) this.#uploadDots();
    else {
      const gl = this.#gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.#dotBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, before * DOT_FLOATS * 4, points);
    }
  }

  #uploadDots(): void {
    const gl = this.#gl;
    if (!this.#dotBuf) this.#dotBuf = gl.createBuffer();
    if (!this.#dotVao) {
      this.#dotVao = gl.createVertexArray();
      gl.bindVertexArray(this.#dotVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.#dotBuf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, DOT_FLOATS * 4, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, DOT_FLOATS * 4, 12);
      gl.bindVertexArray(null);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#dotBuf);
    // The CPU mirror already includes the spare capacity for the next slices.
    gl.bufferData(gl.ARRAY_BUFFER, this.#dotMirror, gl.DYNAMIC_DRAW);
  }

  #setFrame(p: Program, sight: Sight, frame: Frame, solid = false, pass: Pass = 0, aa = false): void {
    const gl = this.#gl;
    const { palette } = frame;
    gl.useProgram(p.program);
    gl.uniformMatrix4fv(p.u.uView!, false, sight.view);
    gl.uniformMatrix4fv(p.u.uProj!, false, sight.proj);
    gl.uniform4fv(p.u.uPlane!, sight.plane);
    gl.uniform4f(p.u.uSlab!, frame.slabNear, frame.slabFeather, solid ? 1 : 0, sight.least);
    gl.uniform2f(p.u.uViewport!, sight.width, sight.height);
    gl.uniform3fv(p.u.uPalette!, palette.data);
    gl.uniform1fv(p.u.uLayerAlpha!, frame.layerAlpha);
    if (p.u.uPass === undefined) return;
    gl.uniform3fv(p.u.uBg!, palette.bg);
    gl.uniform1f(p.u.uAmbient!, palette.ambient);
    gl.uniform3f(p.u.uFog!, frame.fogNear, frame.fogFar, palette.fog);
    gl.uniform1f(p.u.uAA!, aa ? 1 : 0);
    gl.uniform1f(p.u.uRatio!, frame.dpr);
    gl.uniform1i(p.u.uForced!, palette.forced ? 1 : 0);
    gl.uniform1f(p.u.uPass!, pass);
    gl.uniform1i(p.u.uKeyMap!, 1);
    gl.uniform1f(p.u.uTexel!, this.#toKey?.texel ?? 0);
    if (this.#toKey) gl.uniformMatrix4fv(p.u.uToKey!, false, this.#toKey.matrix);
  }

  draw(frame: Frame, target: DrawTarget = {}): void {
    const gl = this.#gl;
    const begun = performance.now();
    const lite = this.lite && !target.refined && target.framebuffer === undefined;
    const aa = lite ? false : (target.aa ?? this.msaa);
    const { palette } = frame;
    const { bg } = palette;
    const source = target.framebuffer ?? null;
    const shows = (id: string) => !target.hide?.includes(id);
    const solid = (!!this.#probe && shows('probe')) || (this.#parts.has('envelope') && shows('envelope'));
    const reader: Sight = { view: frame.view, proj: frame.proj, plane: [0, 0, -1, 0], width: frame.width, height: frame.height, least: 0.62 * frame.dpr };
    gl.disable(gl.BLEND);
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);
    gl.clearDepth(1);

    // The scene as the key light sees it, for the shadows. The light stays with the reader, so every view has its own map.
    const bindMap = (k: number) => {
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.#maps[k]!);
      gl.activeTexture(gl.TEXTURE0);
    };
    this.#toKey = null;
    bindMap(0);
    if (this.#lamp && !palette.forced && !lite) {
      const lamp = lampOf(KEY, frame.view, frame.seen, frame.scene, MAP);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.#lamp);
      gl.viewport(0, 0, MAP, MAP);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      this.#drawGeometry({ ...lamp, width: MAP, height: MAP, least: 0.5 }, frame, shows, solid, 2, false);
      gl.bindFramebuffer(gl.FRAMEBUFFER, source);
      this.#toKey = { matrix: lamp.toMap, texel: lamp.texel };
      bindMap(1);
    }

    gl.viewport(0, 0, frame.width, frame.height);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    // The stage: a faint graticule and a vignette, so the canvas reads as an instrument and not as a black hole. An image
    // saved for a page or a slide asks for none of it (`backdrop: false`): the clear colour alone.
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    if (target.backdrop !== false && !palette.forced) {
      const { program, u } = this.#backdrop;
      gl.useProgram(program);
      gl.uniform1f(u.uAt!, 0.999);
      gl.uniform2f(u.uViewport!, frame.width, frame.height);
      gl.uniform3fv(u.uBg!, bg);
      gl.uniform3fv(u.uGridMinor!, slotColor(palette, SLOT.GRID));
      gl.uniform3fv(u.uGridMajor!, slotColor(palette, SLOT.GRID_MAJOR));
      gl.uniform1f(u.uGridPx!, 32 * frame.dpr);
      gl.uniform1f(u.uVignette!, palette.dark ? 0.24 : 0.05);
      gl.bindVertexArray(this.#emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    this.#drawGeometry(reader, frame, shows, solid, 0, aa);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    const seen = !palette.forced && !lite && !!this.#contact && !!this.#depth?.resolve(frame.width, frame.height, source);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    if (seen) {
      gl.disable(gl.DEPTH_TEST);
      const { program, u } = this.#contact!;
      gl.useProgram(program);
      gl.uniform1i(u.uDepth!, 0);
      gl.uniform1f(u.uGridFloor!, (this.#probe?.grids[0]![3] ?? 0) * 0.65);
      gl.uniform1i(u.uPairs!, target.refined ? 24 : 8);
      gl.uniform2f(u.uViewport!, frame.width, frame.height);
      gl.uniformMatrix4fv(u.uProj!, false, frame.proj);
      gl.bindVertexArray(this.#emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.enable(gl.DEPTH_TEST);
    }
    this.#drawGeometry(reader, frame, shows, solid, 1, aa);
    if (this.#probe && shows('probe')) this.#drawCut(reader, frame, seen, aa);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    if (frame.box) this.#drawBox(reader, frame, frame.box);
    gl.bindVertexArray(null);
    if (this.onCost && !this.#timing && !target.refined && target.framebuffer === undefined) this.#time(begun, frame.width * frame.height);
  }

  // A fence after the frame's commands, looked at every three milliseconds until the GPU has passed it. One frame is
  // timed at a time, so a GPU that is behind is asked for nothing more.
  #time(begun: number, pixels: number): void {
    const gl = this.#gl;
    const sync = (this.#timing = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0));
    if (!sync) return;
    gl.flush();
    const look = (): void => {
      if (this.#timing !== sync) return;
      const ms = performance.now() - begun;
      if (gl.isContextLost()) this.#timing = null;
      else if (gl.getSyncParameter(sync, gl.SYNC_STATUS) !== gl.SIGNALED && ms < 1000) setTimeout(look, 3);
      else {
        this.#timing = null;
        gl.deleteSync(sync);
        // The GPU passed the fence at some moment since the look before this one: the middle of that time is reported.
        this.onCost?.(ms - 1.5, pixels);
      }
    };
    setTimeout(look, 3);
  }

  // The probe surface comes first: its nearest face marks the stencil, 1 where the reader looks through the cut at its inside.
  #drawProbe(sight: Sight, frame: Frame, pass: Pass, aa: boolean): void {
    const gl = this.#gl;
    const probe = this.#probe!, [surface] = this.#probePrograms!;
    this.#setFrame(surface, sight, frame, true, pass, aa);
    gl.uniform4fv(surface.u.uRegion!, probe.region);
    gl.enable(gl.STENCIL_TEST);
    gl.stencilFunc(gl.ALWAYS, 1, 255);
    gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.KEEP, gl.ZERO);
    gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.KEEP, gl.REPLACE);
    // While the surface fades in, its nearest face alone is seen.
    gl.depthMask(true);
    probe.shells.forEach(({ vao, count }, fine) => {
      gl.uniform1i(surface.u.uFine!, fine);
      gl.bindVertexArray(vao);
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0);
    });
    gl.depthMask(pass !== 1);
    gl.disable(gl.STENCIL_TEST);
  }

  // The plane of the cut, wherever nothing stands before it and the inside of the surface lies behind.
  #drawCut(sight: Sight, frame: Frame, sees: boolean, aa: boolean): void {
    const gl = this.#gl;
    const probe = this.#probe!, cut = this.#probePrograms![1];
    const { proj } = frame;
    const at = -(frame.slabNear - 0.5 * frame.slabFeather);
    this.#setFrame(cut, sight, frame, true, 0, aa);
    gl.uniform1f(cut.u.uAt!, -(proj[10]! * at + proj[14]!) / at);
    gl.uniform1i(cut.u.uDepth!, 0);
    gl.uniform1i(cut.u.uSees!, sees ? 1 : 0);
    gl.uniform1f(cut.u.uTone!, frame.palette.dark ? 0.34 : 0.22);
    gl.uniform4fv(cut.u.uRegion!, probe.region);
    ['uField', 'uCloser'].forEach((name, k) => {
      gl.uniform1i(cut.u[name]!, 2 + k);
      gl.activeTexture(gl.TEXTURE2 + k);
      gl.bindTexture(gl.TEXTURE_3D, probe.fields[k]!);
      gl.uniform4fv(cut.u[['uGrid', 'uFiner'][k]!]!, probe.grids[k]!);
    });
    gl.activeTexture(gl.TEXTURE0);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enable(gl.STENCIL_TEST);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
    gl.bindVertexArray(this.#emptyVao);
    // Along a contour of the inside, a sliver of a front face can be the nearest. There the depth below the surface tells.
    for (const [mark, least] of [[1, -0.3], [0, 0.15]] as const) {
      gl.stencilFunc(gl.EQUAL, mark, 255);
      gl.uniform1f(cut.u.uLeast!, least);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    gl.disable(gl.STENCIL_TEST);
  }

  #drawGeometry(sight: Sight, frame: Frame, shows: (id: string) => boolean, solid: boolean, pass: Pass, aa: boolean): void {
    const gl = this.#gl;
    const parts = [...this.#parts].filter(([id]) => shows(id) && (pass < 2 || !WEIGHTLESS.includes(id))).map(([, part]) => part);
    const soft = aa && pass === 0;
    gl.frontFace(gl.CCW);
    if (this.#probe && shows('probe')) this.#drawProbe(sight, frame, pass, aa);

    // Atoms and end caps: ray-cast spheres, with smooth edges from alpha-to-coverage when the context is multisampled.
    this.#setFrame(this.#sphere, sight, frame, solid, pass, aa);
    if (soft) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    for (const { spheres } of parts) {
      if (!spheres?.vao) continue;
      gl.bindVertexArray(spheres.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, spheres.count);
    }
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);

    // The rings of the meshes wind clockwise on the outside. Their inside shows only where the section opens a solid protein.
    gl.frontFace(gl.CW);
    gl.enable(gl.CULL_FACE);
    this.#setFrame(this.#backbone, sight, frame, solid, pass, aa);
    for (const { ribbon } of parts) {
      if (!ribbon?.vao) continue;
      gl.bindVertexArray(ribbon.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, this.#tubes.count, gl.UNSIGNED_SHORT, 0, ribbon.count);
    }
    if (solid && pass === 0) gl.disable(gl.CULL_FACE);
    this.#setFrame(this.#cylinder, sight, frame, solid, pass, aa);
    gl.uniform1f(this.#cylinder.u.uPixelRadius!, 0);
    gl.uniform3f(this.#cylinder.u.uEdge!, 0, 0, 0);
    for (const { bonds } of parts) {
      if (!bonds?.vao) continue;
      gl.bindVertexArray(bonds.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, this.#bonds.count, gl.UNSIGNED_SHORT, 0, bonds.count);
    }
    gl.disable(gl.CULL_FACE);
    gl.frontFace(gl.CCW);

    if (this.#dotCount > 0 && this.#dotVao && pass < 2 && shows('dots')) {
      if (soft) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
      this.#setFrame(this.#dot, sight, frame, solid, pass, aa);
      gl.uniform2f(this.#dot.u.uDot!, DOT_RADIUS, 0.8 * frame.dpr);
      gl.bindVertexArray(this.#dotVao);
      gl.drawArrays(gl.POINTS, 0, this.#dotCount);
      gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    }
  }

  #drawBox(sight: Sight, frame: Frame, box: BoxFrame): void {
    const gl = this.#gl;
    const colour = slotColor(frame.palette, SLOT.BOX);
    gl.depthMask(false);
    gl.enable(gl.BLEND);

    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.#setFrame(this.#boxFace, sight, frame);
    gl.uniform3fv(this.#boxFace.u.uCenter!, box.center);
    gl.uniform3fv(this.#boxFace.u.uHalf!, box.half);
    gl.uniform3fv(this.#boxFace.u.uColor!, colour);
    gl.uniform1f(this.#boxFace.u.uFaceAlpha!, box.faceAlpha);
    gl.bindVertexArray(this.#cubeVao);
    gl.drawElements(gl.TRIANGLES, this.#cubeIndexCount, gl.UNSIGNED_SHORT, 0);

    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    this.#setFrame(this.#cylinder, sight, frame);
    gl.uniform1f(this.#cylinder.u.uPixelRadius!, box.edgePx * 0.5 * frame.dpr);
    // Inked like a reticle: firm arms at the corners and a fine line between them, and firm all along while it is edited.
    const arm = 0.16 * Math.min(...box.half) + 0.6;
    // Under forced colours the wire is as firm everywhere as it is when edited: there is no shade to dim it into.
    const edited = frame.palette.forced ? 1 : clamp((box.edgePx - 1.4) / 0.7, 0, 1);
    gl.bindVertexArray(this.#edges.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#edges.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, box.edges);
    // Where the edge passes behind an atom it is drawn faintly, so the box is never lost behind the protein.
    gl.depthFunc(gl.GREATER);
    gl.uniform3f(this.#cylinder.u.uEdge!, 0.3, arm, edited);
    gl.drawElementsInstanced(gl.TRIANGLES, this.#bonds.count, gl.UNSIGNED_SHORT, 0, 12);
    gl.depthFunc(gl.LEQUAL);
    gl.uniform3f(this.#cylinder.u.uEdge!, 1, arm, edited);
    gl.drawElementsInstanced(gl.TRIANGLES, this.#bonds.count, gl.UNSIGNED_SHORT, 0, 12);

    gl.disable(gl.BLEND);
    gl.depthMask(true);
  }

  /**
   * Draws one frame into an off-screen target and returns its pixels (RGBA, bottom row first, as the GPU holds them). The
   * visible canvas is not touched. The background is the frame's palette `bg`; `samples` is how many samples the target takes
   * (4 is the most asked for, and fewer when the GPU offers fewer).
   */
  renderToPixels(frame: Frame, target: DrawTarget = {}): Uint8Array {
    const gl = this.#gl;
    const { width, height } = frame;
    const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) as number);
    const color = gl.createRenderbuffer();
    const depth = gl.createRenderbuffer();
    const drawing = gl.createFramebuffer();
    const texture = gl.createTexture();
    const resolve = gl.createFramebuffer();
    try {
      gl.bindRenderbuffer(gl.RENDERBUFFER, color);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, width, height);
      gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH24_STENCIL8, width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, drawing);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, color);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, depth);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('viewer: the image target is not complete');
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, resolve);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('viewer: the image target is not complete');

      gl.bindFramebuffer(gl.FRAMEBUFFER, drawing);
      this.draw(frame, { aa: samples > 0, backdrop: false, refined: true, ...target, framebuffer: drawing });

      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, drawing);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resolve);
      gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, resolve);
      const pixels = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return pixels;
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.bindRenderbuffer(gl.RENDERBUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.deleteRenderbuffer(color);
      gl.deleteRenderbuffer(depth);
      gl.deleteFramebuffer(drawing);
      gl.deleteFramebuffer(resolve);
      gl.deleteTexture(texture);
    }
  }

  /** The largest render target the GPU will make along one edge. */
  get maxTargetSize(): number {
    return Math.min(this.#gl.getParameter(this.#gl.MAX_RENDERBUFFER_SIZE) as number, this.#gl.getParameter(this.#gl.MAX_TEXTURE_SIZE) as number);
  }

  /** Frees every GPU object. The context itself belongs to the caller. */
  dispose(): void {
    const gl = this.#gl;
    gl.deleteSync(this.#timing);
    this.#timing = null;
    for (const part of this.#parts.values()) this.#release(part);
    this.#parts.clear();
    this.#depth?.dispose();
    for (const p of [this.#contact, this.#sphere, this.#cylinder, this.#backbone, ...(this.#probePrograms ?? []), this.#boxFace, this.#dot, this.#backdrop]) {
      if (p) gl.deleteProgram(p.program);
    }
    this.setProbe(null);
    gl.deleteFramebuffer(this.#lamp);
    for (const map of this.#maps) gl.deleteTexture(map);
    for (const buffer of this.#buffers) gl.deleteBuffer(buffer);
    gl.deleteBuffer(this.#edges.buffer);
    gl.deleteBuffer(this.#dotBuf);
    gl.deleteVertexArray(this.#cubeVao);
    gl.deleteVertexArray(this.#emptyVao);
    gl.deleteVertexArray(this.#edges.vao);
    gl.deleteVertexArray(this.#dotVao);
  }
}

