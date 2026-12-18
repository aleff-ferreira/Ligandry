// The thin WebGL 2 layer: compiles the programs, owns the GPU buffers of each scene part and draws a frame. It decides
// nothing about the scene (that is scene.ts) or about interaction (that is controller.ts); given instances and a camera,
// it draws them. All state it holds can be rebuilt from the CPU data, which is how a lost context is restored.
import { readRendererInfo } from './info';
import { ContactDepth } from './contact';
import { sweep } from './sweep';
import type { ProbeLayer } from '../probe-layer';
import type { Mat4 } from '../math';
import { SLOT, slotColor, type Palette } from '../palette';
import { CYLINDER_FLOATS, type PartData } from '../scene';
import type { Vec3 } from '../types';
import { BACKDROP_FRAG, BACKDROP_VERT, CONTACT_FRAG, CYLINDER_FRAG, CYLINDER_VERT, DOT_FRAG, DOT_VERT, FACE_FRAG, FACE_VERT, FRAME_UNIFORMS, HEADER, SHADING, SPHERE_FRAG, SPHERE_VERT, SWEEP_VERT } from './shaders';

const SIDES = 24;
const LITE_SIDES = 16;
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
  continuous: boolean;
  spheres: Batch | null;
  bonds: Batch | null;
  tubes: Batch | null;
}

export interface BoxFrame {
  /** 12 edges as cylinder instances (CYLINDER_FLOATS each). */
  edges: Float32Array;
  center: Vec3;
  half: Vec3;
  faceAlpha: number;
  edgePx: number;
  edgeAlpha: number;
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
  dotPx: number;
}

const FRAME_NAMES = ['uView', 'uProj', 'uViewport', 'uPalette', 'uLayerAlpha'];
const SHADING_NAMES = ['uVeil', 'uBg', 'uRimColor', 'uRim', 'uAmbient', 'uFog', 'uFogStrength', 'uAA', 'uSlab', 'uMinPx'];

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
  readonly #quad: WebGLBuffer | null;
  readonly #bonds: Mesh;
  readonly #tubes: Mesh;
  readonly #buffers: (WebGLBuffer | null)[] = [];
  readonly #cubeVao: WebGLVertexArrayObject | null;
  readonly #cubeIndexCount: number;
  readonly #emptyVao: WebGLVertexArrayObject | null;
  readonly #edges: Batch;
  readonly #parts = new Map<string, GpuPart>();
  #probeProgram?: Program;
  #probe?: ReturnType<ProbeLayer['upload']>;
  #dotVao: WebGLVertexArrayObject | null = null;
  #dotBuf: WebGLBuffer | null = null;
  #dotCount = 0;
  #dotMirror: Float32Array = new Float32Array(0);
  readonly #pointRange: [number, number];

  constructor(gl: WebGL2RenderingContext) {
    this.#gl = gl;
    this.msaa = (gl.getParameter(gl.SAMPLES) as number) > 0;
    this.#depth = gl.getParameter(gl.STENCIL_BITS) === 8 && gl.getParameter(gl.DEPTH_BITS) === 24 && !readRendererInfo(gl).software ? new ContactDepth(gl) : null;
    this.#contact = this.#depth ? compile(gl, BACKDROP_VERT, CONTACT_FRAG, ['uProj', 'uViewport', 'uDepth', 'uPairs', 'uGridFloor']) : null;
    const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array;
    this.#pointRange = [range[0] ?? 1, range[1] ?? 1];
    const shared = [...FRAME_NAMES, ...SHADING_NAMES];
    this.#sphere = compile(gl, SPHERE_VERT, SPHERE_FRAG, shared);
    this.#cylinder = compile(gl, CYLINDER_VERT, CYLINDER_FRAG, [...shared, 'uPixelRadius', 'uUnlit', 'uOpacity']);
    this.#backbone = compile(gl, SWEEP_VERT, CYLINDER_FRAG, [...shared, 'uUnlit', 'uOpacity']);
    this.#boxFace = compile(gl, FACE_VERT, FACE_FRAG, [...FRAME_NAMES, 'uCenter', 'uHalf', 'uColor', 'uFaceAlpha']);
    this.#dot = compile(gl, DOT_VERT, DOT_FRAG, [...shared, 'uPointSize', 'uDotColor']);
    this.#backdrop = compile(gl, BACKDROP_VERT, BACKDROP_FRAG, ['uViewport', 'uBg', 'uGridMinor', 'uGridMajor', 'uGridPx', 'uVignette']);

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
    // A bond has two half-cylinders so the colour changes sharply at the
    // midpoint. A backbone segment uses one unsplit pair of lighter rings.
    function rings(sides: number, halves: number): Mesh {
      const vertices = new Float32Array(halves * 2 * sides * 4);
      const indices: number[] = [];
      for (let half = 0; half < halves; ++half) {
        const first = 2 * sides * half;
        for (let i = 0; i < sides; ++i) {
          const angle = i / sides * Math.PI * 2;
          const x = Math.cos(angle), y = Math.sin(angle);
          const a = first + i, b = first + (i + 1) % sides;
          vertices.set([x, y, half / halves, half], 4 * a);
          vertices.set([x, y, (half + 1) / halves, halves === 1 ? 1 : half], 4 * (a + sides));
          indices.push(a, a + sides, b, b, a + sides, b + sides);
        }
      }
      return { points: store(vertices), indices: store(new Uint16Array(indices)), count: indices.length };
    }
    this.#bonds = rings(SIDES, 2);
    this.#tubes = rings(LITE_SIDES, 1);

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
    this.#edges = this.#batch(new Float32Array(12 * CYLINDER_FLOATS), [3, 3, 4], this.#bonds, true);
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
    for (const batch of [part.spheres, part.bonds, part.tubes]) {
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
    const { spheres, segments } = sweep(data);
    const continuous = segments !== data.tube;
    this.#parts.set(id, {
      continuous,
      spheres: spheres.length ? this.#batch(spheres, [4, 2]) : null,
      bonds: data.cylinderCount ? this.#batch(data.cylinders, [3, 3, 4], this.#bonds) : null,
      tubes: data.tubeCount ? this.#batch(segments, continuous ? [4, 4, 4, 4, 4, 4] : [3, 3, 4], this.#tubes) : null,
    });
    this.#gl.bindVertexArray(null);
  }

  setProbe(mesh: ProbeLayer | null) {
    const gl = this.#gl;
    if (this.#probe) {
      gl.deleteVertexArray(this.#probe.vao);
      gl.deleteBuffer(this.#probe.points);
      gl.deleteBuffer(this.#probe.indices);
      this.#probe = undefined;
    }
    if (!mesh) return;
    this.#probeProgram ??= compile(gl, HEADER + FRAME_UNIFORMS + mesh.vertex(SLOT.DOT), HEADER + FRAME_UNIFORMS + SHADING + mesh.fragment, [...FRAME_NAMES, ...SHADING_NAMES, 'uForced']);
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

  #setFrame(p: Program, frame: Frame, shaded: boolean, aa = this.msaa, veil = false): void {
    const gl = this.#gl;
    gl.useProgram(p.program);
    gl.uniformMatrix4fv(p.u.uView!, false, frame.view);
    gl.uniformMatrix4fv(p.u.uProj!, false, frame.proj);
    gl.uniform2f(p.u.uViewport!, frame.width, frame.height);
    gl.uniform3fv(p.u.uPalette!, frame.palette.data);
    gl.uniform1fv(p.u.uLayerAlpha!, frame.layerAlpha);
    if (!shaded) return;
    gl.uniform1f(p.u.uVeil!, veil ? 1 : 0);
    gl.uniform3fv(p.u.uBg!, frame.palette.bg);
    gl.uniform3fv(p.u.uRimColor!, frame.palette.ink);
    gl.uniform1f(p.u.uRim!, frame.palette.rim);
    gl.uniform1f(p.u.uAmbient!, frame.palette.ambient);
    gl.uniform2f(p.u.uFog!, frame.fogNear, frame.fogFar);
    gl.uniform1f(p.u.uFogStrength!, frame.palette.fog);
    if (p.u.uAA) gl.uniform1f(p.u.uAA, aa ? 1 : 0);
    gl.uniform2f(p.u.uSlab!, frame.slabNear, frame.slabFeather);
    gl.uniform1f(p.u.uMinPx!, 1.1 * frame.dpr);
  }

  draw(frame: Frame, target: DrawTarget = {}): void {
    const gl = this.#gl;
    const begun = performance.now();
    const aa = target.aa ?? this.msaa;
    const { bg } = frame.palette;
    gl.viewport(0, 0, frame.width, frame.height);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    gl.clearColor(bg[0], bg[1], bg[2], 1);
    gl.clearDepth(1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    // The stage: a faint graticule and a vignette, so the canvas reads as an instrument and not as a black hole. An image
    // saved for a page or a slide asks for none of it (`backdrop: false`): the clear colour alone.
    gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    if (target.backdrop !== false) {
      gl.useProgram(this.#backdrop.program);
      gl.uniform2f(this.#backdrop.u.uViewport!, frame.width, frame.height);
      gl.uniform3fv(this.#backdrop.u.uBg!, bg);
      const minor = frame.palette.forced ? bg : slotColor(frame.palette, SLOT.GRID);
      const major = frame.palette.forced ? bg : slotColor(frame.palette, SLOT.GRID_MAJOR);
      gl.uniform3fv(this.#backdrop.u.uGridMinor!, minor);
      gl.uniform3fv(this.#backdrop.u.uGridMajor!, major);
      gl.uniform1f(this.#backdrop.u.uGridPx!, 32 * frame.dpr);
      gl.uniform1f(this.#backdrop.u.uVignette!, frame.palette.dark ? 0.24 : 0.05);
      gl.bindVertexArray(this.#emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);

    this.#drawGeometry(frame, target, aa, false);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    if (!frame.palette.forced && this.#contact && this.#depth?.resolve(frame.width, frame.height, target.framebuffer ?? null)) {
      gl.disable(gl.DEPTH_TEST);
      const { program, u } = this.#contact;
      gl.useProgram(program);
      gl.uniform1i(u.uDepth!, 0);
      gl.uniform1f(u.uGridFloor!, (this.#probe?.spacing ?? 0) * 0.65);
      gl.uniform1i(u.uPairs!, target.refined ? 24 : 8);
      gl.uniform2f(u.uViewport!, frame.width, frame.height);
      gl.uniformMatrix4fv(u.uProj!, false, frame.proj);
      gl.bindVertexArray(this.#emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.enable(gl.DEPTH_TEST);
    }
    this.#drawGeometry(frame, target, aa, true);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    if (frame.box) this.#drawBox(frame, frame.box);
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

  #drawGeometry(frame: Frame, target: DrawTarget, aa: boolean, veil: boolean): void {
    const gl = this.#gl;
    // Atoms and end caps: ray-cast spheres, with smooth edges from alpha-to-coverage when the context is multisampled.
    this.#setFrame(this.#sphere, frame, true, aa, veil);
    if (aa && !veil) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    for (const [id, part] of this.#parts) {
      if (target.hide?.includes(id)) continue;
      if (!part.spheres?.vao) continue;
      gl.bindVertexArray(part.spheres.vao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, part.spheres.count);
    }
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);

    if (this.#probe && this.#probeProgram && !target.hide?.includes('probe')) {
      this.#setFrame(this.#probeProgram, frame, true, aa, veil);
      gl.uniform1i(this.#probeProgram.u.uForced!, Number(frame.palette.forced));
      gl.frontFace(gl.CCW);
      gl.bindVertexArray(this.#probe.vao);
      gl.drawElements(gl.TRIANGLES, this.#probe.count, gl.UNSIGNED_INT, 0);
      gl.disable(gl.CULL_FACE);
    }

    // The ring indices wind clockwise on the outside. Draw only the visible skin
    // in the translucent pass so its rear wall does not double the opacity.
    if (veil) {
      gl.enable(gl.CULL_FACE);
      gl.frontFace(gl.CW);
    }
    this.#setFrame(this.#backbone, frame, true, aa, veil);
    gl.uniform1f(this.#backbone.u.uOpacity!, 1);
    gl.uniform1f(this.#backbone.u.uUnlit!, 0);
    for (const [id, part] of this.#parts) {
      if (!part.continuous || !part.tubes?.vao || target.hide?.includes(id)) continue;
      gl.bindVertexArray(part.tubes.vao);
      gl.drawElementsInstanced(gl.TRIANGLES, this.#tubes.count, gl.UNSIGNED_SHORT, 0, part.tubes.count);
    }

    this.#setFrame(this.#cylinder, frame, true, aa, veil);
    gl.uniform1f(this.#cylinder.u.uPixelRadius!, 0);
    gl.uniform1f(this.#cylinder.u.uUnlit!, 0);
    gl.uniform1f(this.#cylinder.u.uOpacity!, 1);
    for (const [id, part] of this.#parts) {
      if (target.hide?.includes(id)) continue;
      if (part.bonds?.vao) {
        gl.bindVertexArray(part.bonds.vao);
        gl.drawElementsInstanced(gl.TRIANGLES, this.#bonds.count, gl.UNSIGNED_SHORT, 0, part.bonds.count);
      }
      if (!part.continuous && part.tubes?.vao) {
        gl.bindVertexArray(part.tubes.vao);
        gl.drawElementsInstanced(gl.TRIANGLES, this.#tubes.count, gl.UNSIGNED_SHORT, 0, part.tubes.count);
      }
    }

    gl.disable(gl.CULL_FACE);
    gl.frontFace(gl.CCW);
    if (this.#dotCount > 0 && this.#dotVao) {
      if (aa && !veil) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
      this.#setFrame(this.#dot, frame, true, aa, veil);
      const size = Math.min(this.#pointRange[1], Math.max(this.#pointRange[0], frame.dotPx));
      gl.uniform1f(this.#dot.u.uPointSize!, size);
      gl.uniform3fv(this.#dot.u.uDotColor!, slotColor(frame.palette, SLOT.DOT));
      gl.bindVertexArray(this.#dotVao);
      gl.drawArrays(gl.POINTS, 0, this.#dotCount);
      gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    }
  }

  #drawBox(frame: Frame, box: BoxFrame): void {
    const gl = this.#gl;
    const colour = slotColor(frame.palette, SLOT.BOX);
    gl.depthMask(false);
    gl.enable(gl.BLEND);

    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.#setFrame(this.#boxFace, frame, false);
    gl.uniform3fv(this.#boxFace.u.uCenter!, box.center);
    gl.uniform3fv(this.#boxFace.u.uHalf!, box.half);
    gl.uniform3fv(this.#boxFace.u.uColor!, colour);
    gl.uniform1f(this.#boxFace.u.uFaceAlpha!, box.faceAlpha);
    gl.bindVertexArray(this.#cubeVao);
    gl.drawElements(gl.TRIANGLES, this.#cubeIndexCount, gl.UNSIGNED_SHORT, 0);

    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    this.#setFrame(this.#cylinder, frame, true);
    gl.uniform1f(this.#cylinder.u.uPixelRadius!, box.edgePx * frame.dpr);
    gl.uniform1f(this.#cylinder.u.uUnlit!, 1);
    gl.bindVertexArray(this.#edges.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.#edges.buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, box.edges);
    // Where the edge passes behind an atom it is drawn faintly, so the box is never lost behind the protein.
    gl.depthFunc(gl.GREATER);
    gl.uniform1f(this.#cylinder.u.uOpacity!, box.edgeAlpha * 0.3);
    gl.drawElementsInstanced(gl.TRIANGLES, this.#bonds.count, gl.UNSIGNED_SHORT, 0, 12);
    gl.depthFunc(gl.LEQUAL);
    gl.uniform1f(this.#cylinder.u.uOpacity!, box.edgeAlpha);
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
    for (const p of [this.#contact, this.#sphere, this.#cylinder, this.#backbone, this.#probeProgram, this.#boxFace, this.#dot, this.#backdrop]) {
      if (p) gl.deleteProgram(p.program);
    }
    this.setProbe(null);
    for (const buffer of this.#buffers) gl.deleteBuffer(buffer);
    gl.deleteBuffer(this.#edges.buffer);
    gl.deleteBuffer(this.#dotBuf);
    gl.deleteVertexArray(this.#cubeVao);
    gl.deleteVertexArray(this.#emptyVao);
    gl.deleteVertexArray(this.#edges.vao);
    gl.deleteVertexArray(this.#dotVao);
  }
}

