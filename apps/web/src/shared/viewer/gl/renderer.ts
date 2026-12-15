// The thin WebGL 2 layer: compiles the programs, owns the GPU buffers of each scene part and draws a frame. It decides
// nothing about the scene (that is scene.ts) or about interaction (that is controller.ts); given instances and a camera,
// it draws them. All state it holds can be rebuilt from the CPU data, which is how a lost context is restored.
import { readRendererInfo } from './info';
import { ContactDepth } from './contact';
import { sweep, FRAME_FLOATS } from './sweep';
import type { Mat4 } from '../math';
import { SLOT, slotColor, type Palette } from '../palette';
import { CYLINDER_FLOATS, SPHERE_FLOATS, type PartData } from '../scene';
import type { RGB } from '../color';
import type { Vec3 } from '../types';
import { BACKDROP_FRAG, BACKDROP_VERT, CONTACT_FRAG, CYLINDER_FRAG, CYLINDER_VERT, DOT_FRAG, DOT_VERT, FACE_FRAG, FACE_VERT, SPHERE_FRAG, SPHERE_VERT, SWEEP_VERT } from './shaders';

const SIDES = 24;
const LITE_SIDES = 16;
const DOT_FLOATS = 6;

type Uniforms = Record<string, WebGLUniformLocation | null>;
interface Program {
  program: WebGLProgram;
  u: Uniforms;
}

interface GpuPart {
  continuous: boolean;
  sphereVao: WebGLVertexArrayObject | null;
  sphereBuf: WebGLBuffer | null;
  sphereCount: number;
  cylinderVao: WebGLVertexArrayObject | null;
  cylinderBuf: WebGLBuffer | null;
  cylinderCount: number;
  tubeVao: WebGLVertexArrayObject | null;
  tubeBuf: WebGLBuffer | null;
  tubeCount: number;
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
  private readonly depth: ContactDepth | null;
  private readonly contact: Program | null;
  private readonly gl: WebGL2RenderingContext;
  private readonly sphere: Program;
  private readonly cylinder: Program;
  private readonly backbone: Program;
  private readonly face: Program;
  private readonly dot: Program;
  private readonly backdrop: Program;
  private readonly quad: WebGLBuffer | null;
  private readonly cylinderMesh: WebGLBuffer | null;
  private readonly cylinderIndices: WebGLBuffer | null;
  private readonly cylinderIndexCount: number;
  private readonly liteMesh: WebGLBuffer | null;
  private readonly liteIndices: WebGLBuffer | null;
  private readonly liteIndexCount: number;
  private readonly cubeVao: WebGLVertexArrayObject | null;
  private readonly cubeIndexCount: number;
  private readonly emptyVao: WebGLVertexArrayObject | null;
  private readonly edgeVao: WebGLVertexArrayObject | null;
  private readonly edgeBuf: WebGLBuffer | null;
  private readonly parts = new Map<string, GpuPart>();
  private dotVao: WebGLVertexArrayObject | null = null;
  private dotBuf: WebGLBuffer | null = null;
  private dotCapacity = 0;
  private dotCount = 0;
  private dotMirror: Float32Array = new Float32Array(0);
  private readonly pointRange: [number, number];

  constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.msaa = (gl.getParameter(gl.SAMPLES) as number) > 0;
    this.depth = gl.getParameter(gl.STENCIL_BITS) === 8 && gl.getParameter(gl.DEPTH_BITS) === 24 && !readRendererInfo(gl).software ? new ContactDepth(gl) : null;
    this.contact = this.depth ? compile(gl, BACKDROP_VERT, CONTACT_FRAG, ['uProj', 'uViewport', 'uDepth', 'uPairs']) : null;
    const range = gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE) as Float32Array;
    this.pointRange = [range[0] ?? 1, range[1] ?? 1];
    const shared = [...FRAME_NAMES, ...SHADING_NAMES];
    this.sphere = compile(gl, SPHERE_VERT, SPHERE_FRAG, shared);
    this.cylinder = compile(gl, CYLINDER_VERT, CYLINDER_FRAG, [...shared, 'uPixelRadius', 'uUnlit', 'uOpacity']);
    this.backbone = compile(gl, SWEEP_VERT, CYLINDER_FRAG, [...shared, 'uUnlit', 'uOpacity']);
    this.face = compile(gl, FACE_VERT, FACE_FRAG, [...FRAME_NAMES, 'uCenter', 'uHalf', 'uColor', 'uFaceAlpha']);
    this.dot = compile(gl, DOT_VERT, DOT_FRAG, [...shared, 'uPointSize', 'uDotColor']);
    this.backdrop = compile(gl, BACKDROP_VERT, BACKDROP_FRAG, ['uViewport', 'uBg', 'uGridMinor', 'uGridMajor', 'uGridPx', 'uVignette']);

    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

    // One cylinder mesh: four rings (A end, A mid, B mid, B end) so the colour switches sharply at the middle of a bond.
    const rings: [number, number][] = [[0, 0], [0.5, 0], [0.5, 1], [1, 1]];
    const mesh = new Float32Array(rings.length * SIDES * 4);
    rings.forEach(([t, side], ring) => {
      for (let i = 0; i < SIDES; i += 1) {
        const a = (i / SIDES) * Math.PI * 2;
        mesh.set([Math.cos(a), Math.sin(a), t, side], (ring * SIDES + i) * 4);
      }
    });
    const indices: number[] = [];
    for (const [r0, r1] of [[0, 1], [2, 3]] as const) {
      for (let i = 0; i < SIDES; i += 1) {
        const j = (i + 1) % SIDES;
        const a = r0 * SIDES + i;
        const b = r0 * SIDES + j;
        const c = r1 * SIDES + i;
        const d = r1 * SIDES + j;
        indices.push(a, c, b, b, c, d);
      }
    }
    this.cylinderIndexCount = indices.length;
    this.cylinderMesh = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cylinderMesh);
    gl.bufferData(gl.ARRAY_BUFFER, mesh, gl.STATIC_DRAW);
    this.cylinderIndices = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.cylinderIndices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);

    // The backbone tube has thousands of segments of one colour: a lighter mesh, two rings of eight, no colour split.
    const lite = new Float32Array(2 * LITE_SIDES * 4);
    for (let ring = 0; ring < 2; ring += 1) {
      for (let i = 0; i < LITE_SIDES; i += 1) {
        const a = (i / LITE_SIDES) * Math.PI * 2;
        lite.set([Math.cos(a), Math.sin(a), ring, ring], (ring * LITE_SIDES + i) * 4);
      }
    }
    const liteIdx: number[] = [];
    for (let i = 0; i < LITE_SIDES; i += 1) {
      const j = (i + 1) % LITE_SIDES;
      liteIdx.push(i, LITE_SIDES + i, j, j, LITE_SIDES + i, LITE_SIDES + j);
    }
    this.liteIndexCount = liteIdx.length;
    this.liteMesh = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.liteMesh);
    gl.bufferData(gl.ARRAY_BUFFER, lite, gl.STATIC_DRAW);
    this.liteIndices = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.liteIndices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(liteIdx), gl.STATIC_DRAW);

    // The box faces: a unit cube scaled by the box's half sizes in the vertex shader.
    const cube = new Float32Array([-1, -1, -1, 1, -1, -1, -1, 1, -1, 1, 1, -1, -1, -1, 1, 1, -1, 1, -1, 1, 1, 1, 1, 1]);
    const cubeIndices = new Uint16Array([0, 1, 3, 0, 3, 2, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 3, 7, 2, 7, 6, 0, 2, 6, 0, 6, 4, 1, 3, 7, 1, 7, 5]);
    this.cubeIndexCount = cubeIndices.length;
    this.cubeVao = gl.createVertexArray();
    gl.bindVertexArray(this.cubeVao);
    const cubeBuf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, cubeBuf);
    gl.bufferData(gl.ARRAY_BUFFER, cube, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
    const cubeIdx = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, cubeIdx);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, cubeIndices, gl.STATIC_DRAW);

    this.emptyVao = gl.createVertexArray();
    this.edgeBuf = gl.createBuffer();
    this.edgeVao = this.makeCylinderVao(this.edgeBuf, new Float32Array(12 * CYLINDER_FLOATS), true);
    gl.bindVertexArray(null);
  }

  private makeCylinderVao(buffer: WebGLBuffer | null, data: Float32Array, dynamic: boolean, lite = false): WebGLVertexArrayObject | null {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, lite ? this.liteMesh : this.cylinderMesh);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lite ? this.liteIndices : this.cylinderIndices);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    const stride = CYLINDER_FLOATS * 4;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 3, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, stride, 12);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 4, gl.FLOAT, false, stride, 24);
    gl.vertexAttribDivisor(3, 1);
    return vao;
  }

  private makeSweepVao(buffer: WebGLBuffer, data: Float32Array): WebGLVertexArrayObject | null {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.liteMesh);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.liteIndices);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    for (let i = 0; i < 6; i++) {
      gl.enableVertexAttribArray(i + 1);
      gl.vertexAttribPointer(i + 1, 4, gl.FLOAT, false, FRAME_FLOATS * 8, i * 16);
      gl.vertexAttribDivisor(i + 1, 1);
    }
    return vao;
  }

  private makeSphereVao(buffer: WebGLBuffer | null, data: Float32Array): WebGLVertexArrayObject | null {
    const gl = this.gl;
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const stride = SPHERE_FLOATS * 4;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 16);
    gl.vertexAttribDivisor(2, 1);
    return vao;
  }

  private release(part: GpuPart): void {
    const gl = this.gl;
    gl.deleteVertexArray(part.sphereVao);
    gl.deleteBuffer(part.sphereBuf);
    gl.deleteVertexArray(part.cylinderVao);
    gl.deleteBuffer(part.cylinderBuf);
    gl.deleteVertexArray(part.tubeVao);
    gl.deleteBuffer(part.tubeBuf);
  }

  /** Uploads (or replaces, or with null removes) a scene part. */
  setPart(id: string, data: PartData | null): void {
    const existing = this.parts.get(id);
    if (existing) {
      this.release(existing);
      this.parts.delete(id);
    }
    if (!data) return;
    const gl = this.gl;
    const { spheres, segments } = sweep(data);
    const continuous = segments !== data.tube;
    const sphereBuf = spheres.length ? gl.createBuffer() : null;
    const cylinderBuf = data.cylinderCount ? gl.createBuffer() : null;
    const tubeBuf = data.tubeCount ? gl.createBuffer() : null;
    this.parts.set(id, {
      continuous,
      sphereBuf,
      sphereVao: sphereBuf ? this.makeSphereVao(sphereBuf, spheres) : null,
      sphereCount: spheres.length / SPHERE_FLOATS,
      cylinderBuf,
      cylinderVao: cylinderBuf ? this.makeCylinderVao(cylinderBuf, data.cylinders, false) : null,
      cylinderCount: data.cylinderCount,
      tubeBuf,
      tubeVao: tubeBuf && (continuous ? this.makeSweepVao(tubeBuf, segments) : this.makeCylinderVao(tubeBuf, segments, false, true)),
      tubeCount: data.tubeCount,
    });
    gl.bindVertexArray(null);
  }

  /** Replaces the dot surface with these dots (x, y, z, nx, ny, nz each); an empty array clears it. */
  setDots(points: Float32Array): void {
    this.dotMirror = points;
    this.dotCount = points.length / DOT_FLOATS;
    this.uploadDots(true);
  }

  /** Adds dots to the surface (the slices of a surface computed over several frames). */
  appendDots(points: Float32Array): void {
    if (points.length === 0) return;
    const before = this.dotCount;
    this.dotCount += points.length / DOT_FLOATS;
    const grew = this.dotCount > this.dotCapacity;
    if (grew) {
      const next = new Float32Array(Math.max(4096, Math.ceil(this.dotCount * 1.5)) * DOT_FLOATS);
      next.set(this.dotMirror.subarray(0, before * DOT_FLOATS));
      this.dotMirror = next;
    }
    this.dotMirror.set(points, before * DOT_FLOATS);
    if (grew) this.uploadDots(true);
    else {
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dotBuf);
      gl.bufferSubData(gl.ARRAY_BUFFER, before * DOT_FLOATS * 4, points);
    }
  }

  private uploadDots(reallocate: boolean): void {
    const gl = this.gl;
    if (!this.dotBuf) this.dotBuf = gl.createBuffer();
    if (!this.dotVao) {
      this.dotVao = gl.createVertexArray();
      gl.bindVertexArray(this.dotVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.dotBuf);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, DOT_FLOATS * 4, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 3, gl.FLOAT, false, DOT_FLOATS * 4, 12);
      gl.bindVertexArray(null);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.dotBuf);
    if (reallocate) {
      // Leave room to grow, so a surface computed in slices does not reallocate on every slice.
      this.dotCapacity = this.dotMirror.length / DOT_FLOATS;
      gl.bufferData(gl.ARRAY_BUFFER, this.dotCapacity * DOT_FLOATS * 4, gl.DYNAMIC_DRAW);
      if (this.dotMirror.length > 0) gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.dotMirror);
    }
  }

  private setFrame(p: Program, frame: Frame, shaded: boolean, aa = this.msaa, veil = false): void {
    const gl = this.gl;
    gl.useProgram(p.program);
    gl.uniformMatrix4fv(p.u.uView!, false, frame.view);
    gl.uniformMatrix4fv(p.u.uProj!, false, frame.proj);
    gl.uniform2f(p.u.uViewport!, frame.width, frame.height);
    gl.uniform3fv(p.u.uPalette!, frame.palette.data);
    gl.uniform1fv(p.u.uLayerAlpha!, frame.layerAlpha);
    if (!shaded) return;
    gl.uniform1f(p.u.uVeil!, veil ? 1 : 0);
    gl.uniform3f(p.u.uBg!, frame.palette.bg[0], frame.palette.bg[1], frame.palette.bg[2]);
    gl.uniform3f(p.u.uRimColor!, frame.palette.ink[0], frame.palette.ink[1], frame.palette.ink[2]);
    gl.uniform1f(p.u.uRim!, frame.palette.rim);
    gl.uniform1f(p.u.uAmbient!, frame.palette.ambient);
    gl.uniform2f(p.u.uFog!, frame.fogNear, frame.fogFar);
    gl.uniform1f(p.u.uFogStrength!, frame.palette.fog);
    if (p.u.uAA) gl.uniform1f(p.u.uAA, aa ? 1 : 0);
    gl.uniform2f(p.u.uSlab!, frame.slabNear, frame.slabFeather);
    gl.uniform1f(p.u.uMinPx!, 1.1 * frame.dpr);
  }

  draw(frame: Frame, target: DrawTarget = {}): void {
    const gl = this.gl;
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
      gl.useProgram(this.backdrop.program);
      gl.uniform2f(this.backdrop.u.uViewport!, frame.width, frame.height);
      gl.uniform3f(this.backdrop.u.uBg!, bg[0], bg[1], bg[2]);
      const minor = frame.palette.forced ? bg : slotColor(frame.palette, SLOT.GRID);
      const major = frame.palette.forced ? bg : slotColor(frame.palette, SLOT.GRID_MAJOR);
      gl.uniform3f(this.backdrop.u.uGridMinor!, minor[0], minor[1], minor[2]);
      gl.uniform3f(this.backdrop.u.uGridMajor!, major[0], major[1], major[2]);
      gl.uniform1f(this.backdrop.u.uGridPx!, 32 * frame.dpr);
      gl.uniform1f(this.backdrop.u.uVignette!, frame.palette.dark ? 0.24 : 0.05);
      gl.bindVertexArray(this.emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.depthMask(true);

    this.drawGeometry(frame, target, aa, false);
    gl.depthMask(false);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    if (!frame.palette.forced && this.contact && this.depth?.resolve(frame.width, frame.height, target.framebuffer ?? null)) {
      gl.disable(gl.DEPTH_TEST);
      const { program, u } = this.contact;
      gl.useProgram(program);
      gl.uniform1i(u.uDepth!, 0);
      gl.uniform1i(u.uPairs!, target.refined ? 24 : 8);
      gl.uniform2f(u.uViewport!, frame.width, frame.height);
      gl.uniformMatrix4fv(u.uProj!, false, frame.proj);
      gl.bindVertexArray(this.emptyVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.enable(gl.DEPTH_TEST);
    }
    this.drawGeometry(frame, target, aa, true);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    if (frame.box) this.drawBox(frame, frame.box);
    gl.bindVertexArray(null);
  }

  private drawGeometry(frame: Frame, target: DrawTarget, aa: boolean, veil: boolean): void {
    const gl = this.gl;
    // Atoms and end caps: ray-cast spheres, with smooth edges from alpha-to-coverage when the context is multisampled.
    this.setFrame(this.sphere, frame, true, aa, veil);
    if (aa && !veil) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    for (const [id, part] of this.parts) {
      if (target.hide?.includes(id)) continue;
      if (!part.sphereVao || part.sphereCount === 0) continue;
      gl.bindVertexArray(part.sphereVao);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, part.sphereCount);
    }
    gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);

    // The ring indices wind clockwise on the outside. Draw only the visible skin
    // in the translucent pass so its rear wall does not double the opacity.
    if (veil) {
      gl.enable(gl.CULL_FACE);
      gl.frontFace(gl.CW);
    }
    this.setFrame(this.backbone, frame, true, aa, veil);
    gl.uniform1f(this.backbone.u.uOpacity!, 1);
    gl.uniform1f(this.backbone.u.uUnlit!, 0);
    for (const [id, part] of this.parts) {
      if (!part.continuous || target.hide?.includes(id)) continue;
      gl.bindVertexArray(part.tubeVao);
      gl.drawElementsInstanced(gl.TRIANGLES, this.liteIndexCount, gl.UNSIGNED_SHORT, 0, part.tubeCount);
    }

    this.setFrame(this.cylinder, frame, true, aa, veil);
    gl.uniform1f(this.cylinder.u.uPixelRadius!, 0);
    gl.uniform1f(this.cylinder.u.uUnlit!, 0);
    gl.uniform1f(this.cylinder.u.uOpacity!, 1);
    for (const [id, part] of this.parts) {
      if (target.hide?.includes(id)) continue;
      if (part.cylinderVao && part.cylinderCount > 0) {
        gl.bindVertexArray(part.cylinderVao);
        gl.drawElementsInstanced(gl.TRIANGLES, this.cylinderIndexCount, gl.UNSIGNED_SHORT, 0, part.cylinderCount);
      }
      if (!part.continuous && part.tubeVao && part.tubeCount > 0) {
        gl.bindVertexArray(part.tubeVao);
        gl.drawElementsInstanced(gl.TRIANGLES, this.liteIndexCount, gl.UNSIGNED_SHORT, 0, part.tubeCount);
      }
    }

    gl.disable(gl.CULL_FACE);
    gl.frontFace(gl.CCW);
    if (this.dotCount > 0 && this.dotVao) {
      if (aa && !veil) gl.enable(gl.SAMPLE_ALPHA_TO_COVERAGE);
      this.setFrame(this.dot, frame, true, aa, veil);
      const size = Math.min(this.pointRange[1], Math.max(this.pointRange[0], frame.dotPx));
      gl.uniform1f(this.dot.u.uPointSize!, size);
      const c: RGB = slotColor(frame.palette, SLOT.DOT);
      gl.uniform3f(this.dot.u.uDotColor!, c[0], c[1], c[2]);
      gl.bindVertexArray(this.dotVao);
      gl.drawArrays(gl.POINTS, 0, this.dotCount);
      gl.disable(gl.SAMPLE_ALPHA_TO_COVERAGE);
    }

  }

  private drawBox(frame: Frame, box: BoxFrame): void {
    const gl = this.gl;
    const colour = slotColor(frame.palette, SLOT.BOX);
    gl.depthMask(false);
    gl.enable(gl.BLEND);

    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.setFrame(this.face, frame, false);
    gl.uniform3f(this.face.u.uCenter!, box.center[0], box.center[1], box.center[2]);
    gl.uniform3f(this.face.u.uHalf!, box.half[0], box.half[1], box.half[2]);
    gl.uniform3f(this.face.u.uColor!, colour[0], colour[1], colour[2]);
    gl.uniform1f(this.face.u.uFaceAlpha!, box.faceAlpha);
    gl.bindVertexArray(this.cubeVao);
    gl.drawElements(gl.TRIANGLES, this.cubeIndexCount, gl.UNSIGNED_SHORT, 0);

    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    this.setFrame(this.cylinder, frame, true);
    gl.uniform1f(this.cylinder.u.uPixelRadius!, box.edgePx * frame.dpr);
    gl.uniform1f(this.cylinder.u.uUnlit!, 1);
    gl.bindVertexArray(this.edgeVao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.edgeBuf);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, box.edges);
    // Where the edge passes behind an atom it is drawn faintly, so the box is never lost behind the protein.
    gl.depthFunc(gl.GREATER);
    gl.uniform1f(this.cylinder.u.uOpacity!, box.edgeAlpha * 0.3);
    gl.drawElementsInstanced(gl.TRIANGLES, this.cylinderIndexCount, gl.UNSIGNED_SHORT, 0, 12);
    gl.depthFunc(gl.LEQUAL);
    gl.uniform1f(this.cylinder.u.uOpacity!, box.edgeAlpha);
    gl.drawElementsInstanced(gl.TRIANGLES, this.cylinderIndexCount, gl.UNSIGNED_SHORT, 0, 12);

    gl.disable(gl.BLEND);
    gl.depthMask(true);
  }

  /**
   * Draws one frame into an off-screen target and returns its pixels (RGBA, bottom row first, as the GPU holds them). The
   * visible canvas is not touched. The background is the frame's palette `bg`; `samples` is how many samples the target takes
   * (4 is the most asked for, and fewer when the GPU offers fewer).
   */
  renderToPixels(frame: Frame, target: DrawTarget = {}): Uint8Array {
    const gl = this.gl;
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
    return Math.min(this.gl.getParameter(this.gl.MAX_RENDERBUFFER_SIZE) as number, this.gl.getParameter(this.gl.MAX_TEXTURE_SIZE) as number);
  }

  /** Frees every GPU object. The context itself belongs to the caller. */
  dispose(): void {
    const gl = this.gl;
    for (const part of this.parts.values()) this.release(part);
    this.parts.clear();
    this.depth?.dispose();
    if (this.contact) gl.deleteProgram(this.contact.program);
    gl.deleteProgram(this.sphere.program);
    gl.deleteProgram(this.cylinder.program);
    gl.deleteProgram(this.backbone.program);
    gl.deleteProgram(this.face.program);
    gl.deleteProgram(this.dot.program);
    gl.deleteProgram(this.backdrop.program);
    gl.deleteBuffer(this.quad);
    gl.deleteBuffer(this.cylinderMesh);
    gl.deleteBuffer(this.cylinderIndices);
    gl.deleteBuffer(this.liteMesh);
    gl.deleteBuffer(this.liteIndices);
    gl.deleteBuffer(this.edgeBuf);
    gl.deleteBuffer(this.dotBuf);
    gl.deleteVertexArray(this.cubeVao);
    gl.deleteVertexArray(this.emptyVao);
    gl.deleteVertexArray(this.edgeVao);
    gl.deleteVertexArray(this.dotVao);
  }
}

