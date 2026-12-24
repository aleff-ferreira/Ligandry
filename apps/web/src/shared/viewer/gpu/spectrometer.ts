import type { DrawTarget, Frame } from '../gl/renderer';
import { SLOT_COUNT } from '../palette';
import type { ProbeMesh } from '../probe-surface';
import { DOT_RADIUS, type PartData } from '../scene';
import bench from './bench.wgsl?raw';
import { enough, FIRST, KEY, lampOf, sampleOf, SETTLED, type Lamp } from './light';
import resolve from './resolve.wgsl?raw';

// For each shape: its fragment, the widths of its attributes, its vertices, and the fragment that draws it into a lamp's map.
const shapes = {
  probe: ['solvent', [3, 3], 0, 'lampSkin'],
  atom: ['sphere', [4, 2], 4, 'lampSphere'],
  rod: ['cylinder', [3, 3, 4, 2], 4, 'lampRod'],
  sweep: ['spline', [4, 4, 4, 4, 4, 4, 4, 4], 58, 'lampSkin'],
  samplePoint: ['disc', [3, 3], 4, null],
  screen: ['faces', [], 4, null],
} as const;
type Shape = keyof typeof shapes;
type Batch = { shape: Shape; buffer: GPUBuffer; indices?: GPUBuffer; count: number; fine?: number };
// 33 vec4s of frame numbers, then one vec4 for each palette slot (the layout of `Frame` in bench.wgsl; a test keeps its array as long as the palette).
const uniformBytes = (33 + SLOT_COUNT) * 16;
const meanFormat = 'rgba16float';
const colourFormat = 'rgba8unorm';
const normalFormat = 'rg16float';
const depthFormat = 'depth24plus-stencil8';
const hazeFormat = 'rg16float';
// The key's map of a frame in motion, whose texels are as wide as its shadows are soft, and the two of a settled picture.
const softMap = 640;
const sharpMap = 1536;
// What casts no shadow: marks on the scene that are not matter.
const weightless = ['selection', 'dots', 'contacts'];
// A dense transparent view can be resolved in smaller rectangles, reusing
// the node storage. Cap the number of replays, never the layers per pixel.
const maxGrid = 8;
/** Pictures handed to the GPU in one submission, at most, and the time one submission should take. */
const maxBatch = 8;
const batchMs = 13;
const countsBytes = maxBatch * maxGrid * maxGrid * Uint32Array.BYTES_PER_ELEMENT;
// The capacity, then the fragment count of each tile of a frame in motion (`tally` in resolve.wgsl).
const tallyBytes = (1 + maxGrid * maxGrid) * Uint32Array.BYTES_PER_ELEMENT;
// Where the two readings of the GPU's clock are put in the buffer that takes the counters, behind every counter.
const stampsAt = countsBytes - 16;
type Rect = { x: number; y: number; width: number; height: number };

/**
 * The time the GPU worked between two readings of its own clock, in milliseconds. `stamps` holds the two readings in
 * nanoseconds, each a 64-bit number as two words with the low one first. Nothing where the clock was not read (it
 * left zeros) or ran backwards.
 */
export function worked(stamps: ArrayLike<number>): number | undefined {
  const ms = ((stamps[3]! - stamps[1]!) * 2 ** 32 + stamps[2]! - stamps[0]!) / 1e6;
  return (stamps[0] || stamps[1]) && ms >= 0 ? ms : undefined;
}

/**
 * What a frame in motion cost, in milliseconds. `told` is the time until the browser said the GPU had finished it.
 * That includes waits that fewer pixels do not shorten: for the display, which a browser in a window reports by,
 * for another program's turn on the GPU, and for the answer itself. Where the GPU's own clock was read, a frame's
 * own time is the time its commands took to hand over (`sent`), the time the GPU worked on them (`gpu`) and 3 ms for
 * the browser to put the picture on the display: about what its answer adds to a frame that waits for nothing.
 *
 * The clock says whether a frame had room. A frame whose own time is 15 ms or less (just under the late threshold
 * at 60 Hz) costs that, and never more than `told`. How late a late frame was is the browser's to say, so such a frame costs
 * `told`, as it does without a clock: the wait behind a frame is what shows whether fewer pixels cure it. A GPU that
 * saves power changes its clock with its load, and its own time over a frame stays much the same while that wait
 * comes and goes. Every frame costs `told` once the answers have fallen behind the frames (`lag` of 24 or more,
 * below): frames are then being lost whatever the clock reads, and a clock that read too little hides nothing.
 */
export function cost(told: number, sent: number, gpu?: number, lag = 0): number {
  const own = gpu === undefined ? told : sent + gpu + 3;
  return lag > 23 || own > 15 ? told : Math.min(told, own);
}

/**
 * How far the answers have fallen behind the frames, from 0 to 36: up by one for a frame that was answered after the
 * next picture was asked for (`late`), down by two for one that was not. In a window the answers of a heavy view come
 * late for a dozen or two frames in a row now and then, though every second still shows 59 frames or more: that
 * seldom reaches 24. A view that cannot keep up has nearly every answer late, and stays near 36.
 */
export function lagging(lag: number, late: boolean): number {
  return Math.max(0, Math.min(36, lag + (late ? 1 : -2)));
}

function tiles(width: number, height: number, grid: number): Rect[] {
  const result: Rect[] = [];
  const dx = Math.ceil(width / grid), dy = Math.ceil(height / grid);
  for (let y = 0; y < height; y += dy) {
    for (let x = 0; x < width; x += dx) {
      result.push({ x, y, width: Math.min(dx, width - x), height: Math.min(dy, height - y) });
    }
  }
  return result;
}

async function compile(d: GPUDevice, format: GPUTextureFormat) {
  const module = d.createShaderModule({ label: 'Spectral bench', code: bench + '\n' + resolve });
  const fragment = GPUShaderStage.FRAGMENT;
  const layoutOf = (entries: GPUBindGroupLayoutEntry[]) => d.createBindGroupLayout({ entries });
  const numbers: GPUBindGroupLayoutEntry = { binding: 0, visibility: GPUShaderStage.VERTEX | fragment, buffer: { type: 'uniform' } };
  const picture = (binding: number, sampleType: GPUTextureSampleType) => ({ binding, visibility: fragment, texture: { sampleType } });
  const lamp = layoutOf([numbers]);
  const scene = layoutOf([
    numbers,
    { binding: 1, visibility: fragment, buffer: { type: 'storage' } },
    { binding: 2, visibility: fragment, buffer: { type: 'storage' } },
    picture(3, 'depth'), picture(4, 'depth'),
    { binding: 5, visibility: fragment, sampler: { type: 'comparison' } },
    { binding: 6, visibility: fragment, texture: { viewDimension: '3d' } },
    { binding: 7, visibility: fragment, sampler: {} },
    { binding: 8, visibility: fragment, texture: { viewDimension: '3d' } },
  ]);
  const gbuffer = layoutOf([picture(0, 'unfilterable-float'), picture(1, 'unfilterable-float'), picture(2, 'depth'), picture(3, 'unfilterable-float')]);
  // The mean of a settled frame before the picture that is added to it.
  const mean = layoutOf([picture(0, 'float')]);
  // What a frame in motion shows: the picture kept from the frame before, a sampler for it, the draft of a view
  // resolved in tiles, and the fragment count of each tile (read where the verdict is made, once a vertex).
  const shown = layoutOf([
    picture(0, 'float'), { binding: 1, visibility: fragment, sampler: {} }, picture(2, 'float'),
    { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
  ]);
  const layout = (...bindGroupLayouts: GPUBindGroupLayout[]) => d.createPipelineLayout({ bindGroupLayouts });
  const primitive = { topology: 'triangle-strip' } as const;
  const solids = [{ format: colourFormat }, { format: normalFormat }] as const;
  // The nearest face of a solid marks the stencil: a front clears it, a back (seen through the section) sets it.
  const marked = { passOp: 'replace' } as const;
  const gather = {} as Record<Shape | 'face', GPURenderPipeline>;
  const shade = {} as Partial<Record<Shape, GPURenderPipeline>>;
  const sceneLayout = layout(scene), lampLayout = layout(lamp);
  const vertexOf = (shape: Shape): GPUVertexState => {
    let stride = 0;
    const attributes = shapes[shape][1].map((width, shaderLocation) => {
      const offset = stride;
      stride += width * 4;
      return { shaderLocation, offset, format: ('float32x' + width) as GPUVertexFormat };
    });
    return { module, entryPoint: shape, buffers: stride ? [{ arrayStride: stride, stepMode: shape === 'probe' ? 'vertex' : 'instance', attributes }] : [] };
  };
  const fullscreen = (entryPoint: string, formats: GPUTextureFormat[], groups: GPUBindGroupLayout[], vertex = 'screen') => d.createRenderPipelineAsync({
    label: entryPoint, layout: layout(...groups), primitive,
    vertex: { module, entryPoint: vertex },
    fragment: { module, entryPoint, targets: formats.map(f => ({ format: f })) },
  });
  const view = [scene, gbuffer];
  const [composite, integrate, finish, direct, gate, occlude, soften, face] = await Promise.all([
    fullscreen('resolve', [format], view),
    fullscreen('integrate', [meanFormat], [...view, mean]),
    fullscreen('finish', [format], [...view, mean]),
    fullscreen('direct', [format, format], [...view, shown]),
    fullscreen('gate', [format, format], [...view, shown], 'judge'),
    fullscreen('occlude', [hazeFormat], view),
    fullscreen('soften', [hazeFormat], view),
    // The plane of the cut adds one bit to the solid behind it.
    d.createRenderPipelineAsync({
      label: 'face', layout: sceneLayout, primitive, vertex: { module, entryPoint: 'plane' },
      fragment: { module, entryPoint: 'face', targets: [
        { format: colourFormat, writeMask: GPUColorWrite.ALPHA, blend: { color: {}, alpha: { srcFactor: 'one', dstFactor: 'one' } } }, { format: normalFormat, writeMask: 0 }] },
      depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: 'less', stencilFront: { compare: 'equal' }, stencilBack: { compare: 'equal' } },
    }),
    ...(Object.keys(shapes) as Shape[]).flatMap(shape => {
      const [entryPoint, , , cast] = shapes[shape];
      const topology: GPUPrimitiveState = shape === 'probe' ? { topology: 'triangle-list' } : shape === 'sweep' ? { ...primitive, cullMode: 'back' } : primitive;
      return [
        d.createRenderPipelineAsync({
          label: shape, layout: sceneLayout, primitive: topology, vertex: vertexOf(shape),
          fragment: { module, entryPoint, targets: solids },
          depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: 'less', ...(shape === 'probe' ? { stencilFront: { passOp: 'zero' }, stencilBack: marked } : {}) },
        }).then(pipeline => gather[shape] = pipeline),
        cast && d.createRenderPipelineAsync({
          label: cast, layout: lampLayout, primitive: topology, vertex: vertexOf(shape),
          fragment: { module, entryPoint: cast, targets: [] },
          depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
        }).then(pipeline => shade[shape] = pipeline),
      ];
    }),
  ] as const) as GPURenderPipeline[];
  gather.face = face!;
  return { scene, lamp, gbuffer, mean, shown, gather, shade, composite: composite!, integrate: integrate!, finish: finish!, direct: direct!, gate: gate!, occlude: occlude!, soften: soften! };
}

type Optics = Awaited<ReturnType<typeof compile>>;

// The storage every frame shares, sized for the settled picture: the head of each pixel's list, the nodes the lists are
// made of, the lamps' maps, and for every picture of a submission the numbers of its ray and of its two lamps.
function shelves(d: GPUDevice, pipes: Optics, pixels: number, depths: GPUTexture[]) {
  const make = (size: number, usage: number) => d.createBuffer({ size, usage });
  const lists = make((pixels + 1) * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC);
  // One sample at a time. Reserve three fragments per pixel, at least
  // 256 KiB, and replay crowded tiles before publishing a frame.
  const slots = Math.min(Math.max(16_384, pixels * 3), Math.floor(d.limits.maxStorageBufferBindingSize / 16));
  const pool = make(slots * 16, GPUBufferUsage.STORAGE);
  const tally = make(tallyBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  d.queue.writeBuffer(tally, 0, new Uint32Array([slots]));
  const nearer = d.createSampler({ compare: 'less-equal', magFilter: 'linear', minFilter: 'linear' });
  const smoothly = d.createSampler({ magFilter: 'linear', minFilter: 'linear' });
  const map = (size: number) => d.createTexture({ size: [size, size], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
  const maps = [map(softMap)];
  const views = maps.map(m => m.createView());
  // The two sharp maps are made with the first settled picture that needs them.
  const sharp = () => {
    while (maps.length < 3) views.push(maps[maps.push(map(sharpMap)) - 1]!.createView());
    return views;
  };
  const rays = Array.from({ length: maxBatch }, () => {
    const [main, key, sky] = [0, 1, 2].map(() => make(uniformBytes, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST));
    const lamp = (buffer: GPUBuffer) => d.createBindGroup({ layout: pipes.lamp, entries: [{ binding: 0, resource: { buffer } }] });
    const groups: GPUBindGroup[] = [];
    return { main: main!, key: key!, sky: sky!, lamps: [lamp(key!), lamp(sky!)],
      /** What the shapes and the resolve are bound to, with the soft map (0) or the sharp ones (1). */
      scene(exact: boolean) {
        const [k, s] = exact ? [sharp()[1]!, sharp()[2]!] : [views[0]!, views[0]!];
        return groups[Number(exact)] ??= d.createBindGroup({ layout: pipes.scene, entries: [
          ...[main!, lists, pool].map((buffer, binding) => ({ binding, resource: { buffer } })),
          { binding: 3, resource: k }, { binding: 4, resource: s }, { binding: 5, resource: nearer },
          { binding: 6, resource: depths[0]!.createView() }, { binding: 7, resource: smoothly }, { binding: 8, resource: depths[1]!.createView() },
        ] });
      },
      forget() { groups.length = 0; } };
  });
  return { pixels, lists, tally, rays, views, sharp, slots,
    /** Another surface, another grid of depths. */
    chart(fields: GPUTexture[]) {
      depths = fields;
      for (const r of rays) r.forget();
    },
    destroy() {
      for (const buffer of [lists, pool, tally, ...rays.flatMap(r => [r.main, r.key, r.sky])]) buffer.destroy();
      for (const m of maps) m.destroy();
    } };
}

// The pictures one frame is gathered into, at the frame's own size: a view in motion that is drawn with fewer
// pixels clears and stores fewer too. `grid` is how finely a frame of this size is divided to fit the nodes.
function targets(d: GPUDevice, pipes: Optics, width: number, height: number) {
  const texture = (format: GPUTextureFormat, part = 1) => d.createTexture({
    size: [Math.ceil(width / part), Math.ceil(height / part)], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const colour = texture(colourFormat), normal = texture(normalFormat), depth = texture(depthFormat);
  const made = [colour, normal, depth, texture(hazeFormat, 2), texture(hazeFormat, 2)];
  const solids = [colour.createView(), normal.createView()];
  const haze = made.slice(3).map(t => t.createView());
  const read = (h: GPUTextureView) => d.createBindGroup({ layout: pipes.gbuffer, entries: [...solids, depth.createView({ aspect: 'depth-only' }), h].map((resource, binding) => ({ binding, resource })) });
  let means: { view: GPUTextureView; group: GPUBindGroup }[] | undefined;
  return {
    width, height, solids, depth: depth.createView(), haze, grid: 1,
    /** The solids with the raw openness (0) and with the softened one (1). */
    groups: haze.map(read),
    accumulation() {
      return means ??= [0, 1].map(() => {
        const target = texture(meanFormat);
        made.push(target);
        const view = target.createView();
        return { view, group: d.createBindGroup({ layout: pipes.mean, entries: [{ binding: 0, resource: view }] }) };
      });
    },
    destroy() { for (const object of made) object.destroy(); },
  };
}

// The numbers of a frame that every picture of it shares.
function numbers(frame: Frame, backdrop: number, solid: boolean) {
  const { palette: p, box } = frame;
  const a = new Float32Array(uniformBytes / 4);
  a.set(frame.view); a.set(frame.proj, 16);
  a.set([frame.width, frame.height, frame.dpr, 1,
    frame.fogNear, frame.fogFar, frame.slabNear, frame.slabFeather,
    p.ambient, p.rim, p.fog, Number(p.dark), DOT_RADIUS, backdrop, solid ? 5 : 4, Number(p.forced)], 64);
  if (box) a.set([...box.center, box.faceAlpha, ...box.half, box.edgePx * frame.dpr], 80);
  a.set([0, 0, -1, 0], 88);
  a.set([softMap, solid ? 3 : 0.9], 106);
  a.set(frame.layerAlpha, 120);
  for (let j = 0; j < p.data.length; j += 3) a.set(p.data.subarray(j, j + 3), 132 + j / 3 * 4);
  a.set(p.bg, 132);
  return a;
}

export class Spectrometer {
  readonly maxTargetSize: number;
  /** Told what a frame in motion cost (`cost` above), and how many pixels the frame had. */
  onCost?: (ms: number, pixels: number) => void;
  /** The GPU's own time over the frame last told of, where its clock was read. Kept in development only, for scripts/verify-webgpu.mjs. */
  declare gpu?: number;
  // The GPU's own clock, where the device has one: two readings of it, and the 16 bytes they are resolved into. A
  // buffer of their own, and no larger: Chromium before 149 works over the whole buffer that readings are resolved
  // into, and refuses one of more than about four megabytes, which the list heads of a view of a megapixel are.
  private readonly clock?: GPUQuerySet;
  private readonly solved?: GPUBuffer;
  private readonly parts = new Map<string, Batch[]>();
  private store?: ReturnType<typeof shelves>;
  // The pictures of the settled frame, and those of a view in motion.
  private readonly sets: (ReturnType<typeof targets> | undefined)[] = [];
  /** The set the last frame used (scripts/verify-webgpu.mjs reads its size and sets its grid). */
  target?: ReturnType<typeof targets>;
  private edges?: Batch;
  // The depths below the probe surface and below the finer one around the pocket, and the numbers of both grids and of the
  // ball between them (`field`, `closer` and `region` in bench.wgsl). One empty point stands for a surface that is not there.
  private depths: GPUTexture[] = [];
  private field: number[] = [];
  private dead = false;
  private readonly spare: GPUBuffer[] = [];

  private revision = 0;
  private sequence = 0;
  private presented = 0;
  private pending = 0;
  private flying = 0;
  // How far the answers have fallen behind the frames (`lagging`).
  private lag = 0;
  // Every picture asked for, and the settled picture in flight (or the last one).
  private asked = 0;
  private turn: Promise<unknown> = Promise.resolve();
  private spareImages: GPUBuffer[] = [];
  private presentation?: GPUTexture;
  private readonly surfaces: GPUTexture[] = [];
  // The picture the canvas shows now, held on the device. A frame that outgrows its storage shows it again.
  private kept?: GPUTexture;
  private readonly bilinear: GPUSampler;
  ready: Promise<void> = Promise.resolve();

  constructor(
    readonly surface: HTMLCanvasElement, private context: GPUCanvasContext | CanvasRenderingContext2D, private device: GPUDevice,
    private pipes: Optics, private format: GPUTextureFormat, private fallback: () => void,
  ) {
    this.maxTargetSize = Math.min(device.limits.maxTextureDimension2D, 4096);
    this.bilinear = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.chart();
    if (device.features.has('timestamp-query')) {
      this.clock = device.createQuerySet({ type: 'timestamp', count: 2 });
      this.solved = device.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    }
    void device.lost.then(() => this.fail());
    device.addEventListener('uncapturederror', () => this.fail());
  }

  private fail() {
    if (!this.dead) this.fallback();
  }

  private upload(shape: Shape, data: Float32Array): Batch {
    const buffer = this.device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    this.device.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, data.byteLength);
    return { shape, buffer, count: data.length / shapes[shape][1].reduce<number>((a, b) => a + b, 0) };
  }

  private clear(id: string) {
    this.revision++;
    for (const batch of this.parts.get(id) ?? []) {
      batch.buffer.destroy();
      batch.indices?.destroy();
    }
    this.parts.delete(id);
  }

  setPart(id: string, data: PartData | null) {
    this.clear(id);
    if (!data) return;
    const batches: Batch[] = [];
    if (data.spheres.length) batches.push(this.upload('atom', data.spheres));
    if (data.ribbon.length) batches.push(this.upload('sweep', data.ribbon));
    if (data.cylinders.length) batches.push(this.upload('rod', data.cylinders));
    this.parts.set(id, batches);
  }

  private chart(...meshes: (ProbeMesh | undefined)[]) {
    const old = this.depths;
    const fields = [0, 1].map(k => meshes[k]?.depth ?? { size: [1, 1, 1], origin: [0, 0, 0], data: new Uint8Array(1) });
    this.depths = fields.map(({ size, data }) => {
      const texture = this.device.createTexture({ size, dimension: '3d', format: 'r8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST });
      this.device.queue.writeTexture({ texture }, data as Uint8Array<ArrayBuffer>, { bytesPerRow: size[0]!, rowsPerImage: size[1]! }, size);
      return texture;
    });
    const region = meshes[1]?.region;
    this.field = [...fields.flatMap(({ origin }, k) => [...origin, meshes[k]?.spacing ?? 1]), ...region?.center ?? [0, 0, 0], region?.radius ?? -1e9];
    this.store?.chart(this.depths);
    for (const texture of old) texture.destroy();
  }

  /** The probe surface, and the finer one around the pocket once it is ready. */
  setProbe(mesh: (ProbeMesh & { fine?: ProbeMesh }) | null) {
    this.clear('probe');
    this.chart(mesh ?? undefined, mesh?.fine);
    if (!mesh) return;
    const batches: Batch[] = [];
    this.parts.set('probe', batches);
    for (const [fine, { indices, vertices }] of [mesh, ...mesh.fine ? [mesh.fine] : []].entries()) {
      const batch = this.upload('probe', vertices);
      batches.push(batch);
      batch.fine = fine;
      batch.indices = this.device.createBuffer({ size: indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(batch.indices, 0, indices.buffer, indices.byteOffset, indices.byteLength);
      batch.count = indices.length;
    }
  }

  setDots(data: Float32Array) {
    this.clear('dots');
    this.appendDots(data);
  }

  appendDots(data: Float32Array) {
    if (!data.length) return;
    this.revision++;
    const dots = this.parts.get('dots') ?? [];
    dots.push(this.upload('samplePoint', data));
    this.parts.set('dots', dots);
  }

  // A picture in the canvas's own format that stays on the device: the draft of a view, or the picture kept.
  private image(width: number, height: number) {
    const at = this.surfaces.findIndex(image => image.width === width && image.height === height);
    return at < 0 ? this.device.createTexture({ format: this.format, size: [width, height],
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING }) : this.surfaces.splice(at, 1)[0]!;
  }

  private release(image?: GPUTexture) {
    if (!image) return;
    if (this.dead) return image.destroy();
    // The newest sizes stay. A size the view has left goes first.
    this.surfaces.push(image);
    if (this.surfaces.length > 3) this.surfaces.shift()!.destroy();
  }

  // The canvas takes the size of a picture in the task that fills it, so it never shows an empty buffer.
  private fit(width: number, height: number) {
    const canvas = this.surface;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
  }

  private counters() {
    return this.spare.pop() ?? this.device.createBuffer({ size: countsBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  }

  private recycle(read: GPUBuffer) {
    read.unmap();
    if (this.dead || this.spare.length >= 4) read.destroy();
    else this.spare.push(read);
  }

  // Sizes the working set for a frame and says how its passes are encoded.
  private begin(frame: Frame, opts: DrawTarget & { transparent?: boolean }, exportImage: boolean) {
    const { width, height, box } = frame;
    const d = this.device;
    const refined = !!opts.refined;
    const pixels = width * height;
    if ((pixels + 1) * 4 > d.limits.maxStorageBufferBindingSize || Math.max(width, height) > d.limits.maxTextureDimension2D) throw Error('Frame exceeds WebGPU limits');
    // A view in motion may be drawn with fewer pixels than the settled picture. It borrows the settled
    // storage: only a settled frame gives storage back, as the first one after a larger export does.
    let s = this.store;
    if (!s || s.pixels < pixels || (refined && s.pixels > 2 * pixels)) {
      s?.destroy();
      s = this.store = shelves(d, this.pipes, pixels, this.depths);
    }
    const kind = Number(!refined);
    let t = this.sets[kind];
    if (!t || t.width !== width || t.height !== height) {
      // A view that changes size keeps the division that fitted its fragments: it is the same scene.
      const grid = t?.grid ?? 1;
      t?.destroy();
      t = this.sets[kind] = targets(d, this.pipes, width, height);
      t.grid = grid;
    }
    this.target = t;
    const shows = ([id]: [string, Batch[]]) => !opts.hide?.includes(id);
    const parts = [...this.parts].filter(shows);
    const solid = parts.some(([id]) => id === 'probe' || id === 'envelope');
    const data = numbers(frame, opts.transparent ? -1 : Number(!exportImage || !!opts.backdrop), solid);
    data.set(this.field, 108);
    const revision = ++this.revision;
    if (box) {
      if (!this.edges) this.edges = this.upload('rod', box.edges);
      else d.queue.writeBuffer(this.edges.buffer, 0, box.edges.buffer, box.edges.byteOffset, box.edges.byteLength);
    }
    const full = { x: 0, y: 0, width, height };
    const bytes = (1 + pixels) * 4;
    const store = s, target = t;
    const draw = (pass: GPURenderPassEncoder, pipes: Partial<Record<Shape, GPURenderPipeline>>, { shape, buffer, indices, count, fine }: Batch) => {
      pass.setPipeline(pipes[shape]!);
      pass.setVertexBuffer(0, buffer);
      if (indices) {
        pass.setIndexBuffer(indices, 'uint32');
        pass.drawIndexed(count, 1, 0, 0, fine);
      } else pass.draw(shapes[shape][2], count);
    };
    /**
     * Uploads the numbers of one picture: a frame in motion (`i` null), or the i-th of a settled frame. The first few of
     * those are lit by the same estimate as the frame before them, so the picture sharpens first and its light then deepens.
     */
    const aim = (slot: number, i: number | null) => {
      const ray = store.rays[slot]!;
      const exact = i !== null && i >= FIRST;
      const at = sampleOf(exact ? i - FIRST : i ?? 0);
      const size = exact ? sharpMap : softMap;
      const key = lampOf(exact ? at.key : KEY, frame.view, frame.seen, frame.scene, size);
      const sky = exact ? lampOf(at.sky, frame.view, frame.seen, frame.scene, size) : key;
      data.set(key.toMap, 32);
      data.set(sky.toMap, 48);
      data[67] = i === null ? 1 : exact ? 1e-3 : 0.5;
      data.set([...i === null ? [0, 0] : at.pixel, at.veil, Number(exact), ...exact ? at.key : KEY, key.texel, ...at.sky, sky.texel, i ?? 0, 1 / (1 + (i ?? 0)), size], 92);
      d.queue.writeBuffer(ray.main, 0, data);
      const own = data.slice();
      const lamp = (buffer: GPUBuffer, { view, proj, plane }: Lamp) => {
        own.set(view); own.set(proj, 16);
        own.set([size, size, 0.8, 1e-3], 64);
        own.set(plane, 88);
        own.set([0, 0, exact ? at.veil : 0.5, 2], 92);
        d.queue.writeBuffer(buffer, 0, own);
      };
      lamp(ray.key, key);
      if (exact) lamp(ray.sky, sky);
      return { ray, exact, scene: ray.scene(exact) };
    };
    type Aim = ReturnType<typeof aim>;
    // The depth maps of the lamps: everything of the frame that is matter, as each lamp sees it.
    const lamps = (encoder: GPUCommandEncoder, { ray, exact }: Aim) => {
      for (const [k, map] of (exact ? store.sharp().slice(1) : store.views.slice(0, 1)).entries()) {
        const pass = encoder.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: map, depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'store' } });
        pass.setBindGroup(0, ray.lamps[k]!);
        for (const [id, batches] of parts) if (!weightless.includes(id)) for (const batch of batches) draw(pass, this.pipes.shade, batch);
        pass.end();
      }
    };
    const gather = (encoder: GPUCommandEncoder, tile: Rect, clear: boolean, scene: GPUBindGroup) => {
      const load = clear ? 'clear' : 'load';
      const pass = encoder.beginRenderPass({
        colorAttachments: target.solids.map(view => ({ view, loadOp: load, storeOp: 'store' })),
        depthStencilAttachment: { view: target.depth, depthLoadOp: load, depthClearValue: 1, depthStoreOp: 'store', stencilLoadOp: load, stencilStoreOp: 'store' },
      });
      pass.setViewport(0, 0, width, height, 0, 1);
      pass.setScissorRect(tile.x, tile.y, tile.width, tile.height);
      pass.setBindGroup(0, scene);
      pass.setStencilReference(1);
      const { gather } = this.pipes;
      const probe = parts.find(([id]) => id === 'probe');
      probe?.[1].forEach(batch => draw(pass, gather, batch));
      for (const [id, batches] of parts) if (id !== 'probe') for (const batch of batches) draw(pass, gather, batch);
      if (probe) {
        pass.setPipeline(gather.face);
        pass.draw(4);
      }
      if (box && this.edges) {
        draw(pass, gather, this.edges);
        pass.setPipeline(gather.screen);
        pass.draw(4);
      }
      pass.end();
    };
    const cover = (encoder: GPUCommandEncoder, view: GPUTextureView, pipeline: GPURenderPipeline, groups: GPUBindGroup[], area?: Rect, loadOp: GPULoadOp = 'clear') => {
      const pass = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp, storeOp: 'store' }] });
      if (area) pass.setScissorRect(area.x, area.y, area.width, area.height);
      pass.setPipeline(pipeline);
      groups.forEach((group, i) => pass.setBindGroup(i, group));
      pass.draw(4);
      pass.end();
    };
    // Everything that stands before the light is worked out: the lamps' maps, the solids, and how open they are to the sky.
    const stage = (encoder: GPUCommandEncoder, aimed: Aim) => {
      lamps(encoder, aimed);
      encoder.clearBuffer(store.lists, 0, bytes);
      gather(encoder, full, true, aimed.scene);
      if (aimed.exact || frame.palette.forced) return;
      cover(encoder, target.haze[0]!, this.pipes.occlude, [aimed.scene, target.groups[1]!]);
      cover(encoder, target.haze[1]!, this.pipes.soften, [aimed.scene, target.groups[0]!]);
    };
    // One picture resolved into `view`, whole or tile by tile. `note` files the tile's fragment count.
    const picture = (encoder: GPUCommandEncoder, aimed: Aim, areas: Rect[], view: GPUTextureView, pipeline: GPURenderPipeline, extra: GPUBindGroup[], note: (index: number) => void) => {
      stage(encoder, aimed);
      for (const [i, area] of areas.entries()) {
        if (areas.length > 1) {
          // The whole stage was gathered first, so a neighbour across the edge of a tile is already there.
          encoder.clearBuffer(store.lists, 0, i === 0 ? bytes : 4);
          gather(encoder, area, false, aimed.scene);
        }
        cover(encoder, view, pipeline, [aimed.scene, target.groups[1]!, ...extra], area, i === 0 ? 'clear' : 'load');
        note(i);
      }
    };
    return { s, t, revision, full, aim, stage, picture, cover };
  }

  /**
   * A settled frame: the mean of `SETTLED` pictures, each its own ray through every pixel and its own points of the lights.
   * They are handed to the GPU a few at a time, so a view that starts to move again waits for one submission at most, and
   * `show` is given the mean whenever a submission is complete and whole, and told when it is the last. True once that is in.
   */
  private async settled(frame: Frame, opts: DrawTarget & { transparent?: boolean }, exportImage: boolean, going: (done: number) => boolean,
                        show: (encoder: GPUCommandEncoder, paint: (view: GPUTextureView) => void, done: number, last: boolean) => (() => unknown) | void) {
    const { width, height } = frame;
    const d = this.device;
    const { s, t, revision, full, aim, picture, cover } = this.begin(frame, opts, exportImage);
    const means = t.accumulation();
    const begun = performance.now();
    let grid = t.grid;
    for (;;) {
      const areas = grid === 1 ? [full] : tiles(width, height, grid);
      let done = 0, batch = 2, whole = true, goal = SETTLED;
      while (whole && done < goal) {
        const count = Math.min(batch, goal - done);
        const read = this.counters();
        const encoder = d.createCommandEncoder();
        const start = performance.now();
        for (let k = 0; k < count; k++) {
          const i = done + k;
          picture(encoder, aim(k, i), areas, means[(i + 1) % 2]!.view, this.pipes.integrate, [means[i % 2]!.group],
            tile => encoder.copyBufferToBuffer(s.lists, 0, read, 4 * (k * areas.length + tile), 4));
        }
        d.queue.submit([encoder.finish()]);
        let peak = 0, sum = 0;
        try {
          await read.mapAsync(GPUMapMode.READ);
          for (const fragments of new Uint32Array(read.getMappedRange(0, 4 * areas.length * count))) {
            peak = Math.max(peak, fragments);
            sum += fragments;
          }
        } finally { this.recycle(read); }
        if (this.dead) return false;
        const current = revision === this.revision;
        if (!current && !exportImage) return false;
        if (!current) throw Error('View changed during transparency export');
        if (peak > s.slots) {
          if (grid >= maxGrid) throw Error('Transparency storage exhausted');
          grid = t.grid = Math.min(maxGrid, grid * Math.ceil(Math.sqrt(peak / s.slots)));
          whole = false;
          break;
        }
        if (grid > 1 && sum < 0.7 * s.slots * count) t.grid = 1;
        done += count;
        batch = Math.max(1, Math.min(maxBatch, Math.round(count * batchMs / Math.max(1, performance.now() - start))));
        if (!exportImage && goal === SETTLED) goal = enough(done, performance.now() - begun);
        if (done < FIRST) continue;
        const present = d.createCommandEncoder();
        const last = show(present, view => cover(present, view, this.pipes.finish, [s.rays[0]!.scene(done > FIRST), t.groups[1]!, means[done % 2]!.group]), done, done >= goal);
        d.queue.submit([present.finish()]);
        last?.();
        if (done < goal && !going(done)) return false;
      }
      if (whole) return true;
    }
  }

  // A frame in motion is drawn and shown by one queue submission, inside its animation frame: nothing waits
  // for the CPU to read a counter back. The GPU itself judges the fragment counts (`direct` and `gate` in
  // resolve.wgsl) and shows either the whole new picture or the one already on screen, so an incomplete pass
  // still never becomes visible. The counts are read afterwards, to size the tiles of the frames that follow
  // and to draw this view again when it was the one held back.
  private show(ctx: GPUCanvasContext, frame: Frame, opts: DrawTarget, again = 0): Promise<boolean> | undefined {
    // Two frames the GPU has not finished are enough to wait for: the next animation frame brings a newer view.
    if (this.flying >= 2 && !again) return;
    const start = performance.now();
    const { width, height } = frame;
    const d = this.device;
    const { s, t, revision, full, aim, stage, picture } = this.begin(frame, opts, false);
    const id = again || ++this.sequence;
    const grid = t.grid;
    const areas = grid === 1 ? [full] : tiles(width, height, grid);
    const read = this.counters();
    const next = this.image(width, height);
    const kept = this.kept ?? this.image(1, 1);
    const draft = areas.length > 1 ? this.image(width, height) : undefined;
    const encoder = d.createCommandEncoder();
    // The clock can be read only at the edge of a pass: at the start of an empty one before the frame's commands, and
    // at the end of the pass that fills the canvas, which is the last of them.
    const querySet = this.clock;
    if (querySet) encoder.beginComputePass({ timestampWrites: { querySet, beginningOfPassWriteIndex: 0 } }).end();
    const aimed = aim(0, null);
    if (draft) {
      encoder.clearBuffer(s.tally, 4);
      picture(encoder, aimed, areas, draft.createView(), this.pipes.composite, [], index => {
        encoder.copyBufferToBuffer(s.lists, 0, read, 4 * index, 4);
        encoder.copyBufferToBuffer(s.lists, 0, s.tally, 4 * index + 4, 4);
      });
    } else stage(encoder, aimed);
    this.fit(width, height);
    const pass = encoder.beginRenderPass({ colorAttachments: [ctx.getCurrentTexture(), next].map(texture => ({
      view: texture.createView(), loadOp: 'clear' as const, storeOp: 'store' as const })),
      timestampWrites: querySet && { querySet, endOfPassWriteIndex: 1 } });
    pass.setPipeline(draft ? this.pipes.gate : this.pipes.direct);
    pass.setBindGroup(0, aimed.scene);
    pass.setBindGroup(1, t.groups[1]!);
    pass.setBindGroup(2, d.createBindGroup({ layout: this.pipes.shown, entries: [
      { binding: 0, resource: kept.createView() }, { binding: 1, resource: this.bilinear },
      { binding: 2, resource: (draft ?? kept).createView() }, { binding: 3, resource: { buffer: s.tally } },
    ] }));
    pass.draw(4);
    pass.end();
    if (!draft) encoder.copyBufferToBuffer(s.lists, 0, read, 0, 4);
    if (querySet) {
      // Frames run in the order they are handed over, so one pair of readings serves every frame in flight: each
      // copies its own out before the next one writes.
      encoder.resolveQuerySet(querySet, 0, 2, this.solved!, 0);
      encoder.copyBufferToBuffer(this.solved!, 0, read, stampsAt, 16);
    }
    d.queue.submit([encoder.finish()]);
    const sent = performance.now() - start;
    this.presented = id;
    this.release(kept);
    this.release(draft);
    this.kept = next;
    this.flying++;
    const { asked } = this;
    return (async () => {
      let peak = 0, sum = 0, told = 0, gpu;
      try {
        await read.mapAsync(GPUMapMode.READ);
        told = performance.now() - start;
        this.lag = lagging(this.lag, asked !== this.asked);
        if (querySet) gpu = worked(new Uint32Array(read.getMappedRange(stampsAt, 16)));
        for (const fragments of new Uint32Array(read.getMappedRange(0, 4 * areas.length))) {
          peak = Math.max(peak, fragments);
          sum += fragments;
        }
      } finally {
        this.flying--;
        this.recycle(read);
      }
      if (this.dead) return false;
      if (import.meta.env.DEV) this.gpu = gpu;
      this.onCost?.(cost(told, sent, gpu, this.lag), width * height);
      if (peak <= s.slots) {
        if (grid > 1 && revision === this.revision && sum < 0.7 * s.slots) t.grid = 1;
        return true;
      }
      if (grid >= maxGrid) throw Error('Transparency storage exhausted');
      t.grid = Math.max(t.grid, Math.min(maxGrid, grid * Math.ceil(Math.sqrt(peak / s.slots))));
      // The screen kept its last whole picture. Unless a newer view is on its way, this one is drawn again in smaller tiles.
      return revision === this.revision && !!await this.show(ctx, frame, opts, id);
    })();
  }

  // A settled picture on the canvas. It is shown as soon as its edges are smooth and again as its light deepens, and what
  // is shown is always the picture kept for the frames that follow.
  private settle(ctx: GPUCanvasContext, frame: Frame, opts: DrawTarget, ask: number, first: () => void) {
    const id = ++this.sequence;
    const { width, height } = frame;
    return this.settled(frame, opts, false, () => ask === this.asked, (encoder, paint, done, last) => {
      if (this.dead || id < this.presented) return;
      const image = this.image(width, height);
      paint(image.createView());
      this.fit(width, height);
      encoder.copyTextureToTexture({ texture: image }, { texture: ctx.getCurrentTexture() }, [width, height]);
      this.presented = id;
      this.release(this.kept);
      this.kept = image;
      this.progress(done, last);
      return first;
    });
  }

  // How far a settled picture has come, for whoever waits for the last one (the tests and the captures do).
  private progress(done: number, last: boolean) {
    this.surface.dataset.pictures = String(done);
    this.surface.dataset.settled = String(last);
  }

  // Some Linux headless and remote compositors expose a hardware device but
  // cannot import its swapchain. Render the same WGSL into a private texture
  // there. Copy asynchronously, with back pressure and monotonically ordered
  // presentation. Ordinary displays never pay for a full-frame readback.
  private async present(ctx: CanvasRenderingContext2D, frame: Frame, opts: DrawTarget, ask: number, first: () => void) {
    const id = ++this.sequence;
    const { width, height } = frame;
    const d = this.device;
    const bytesPerRow = Math.ceil(width / 64) * 256;
    const size = bytesPerRow * height;
    if (!this.presentation || this.presentation.width !== width || this.presentation.height !== height) {
      this.presentation?.destroy();
      this.presentation = d.createTexture({ format: this.format, size: [width, height], usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    }
    const texture = this.presentation;
    // Each copy is encoded immediately after its render in one queue submission.
    // Only the read buffers need separate ownership while the CPU presents.
    const readBack = (encoder: GPUCommandEncoder) => {
      let read = this.spareImages.pop();
      if (read && read.size !== size) { read.destroy(); read = undefined; }
      const buffer = read ?? d.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      encoder.copyTextureToBuffer({ texture }, { buffer, bytesPerRow }, [width, height]);
      return async () => {
        try {
          await buffer.mapAsync(GPUMapMode.READ);
          if (this.dead || id < this.presented) return false;
          this.fit(width, height);
          ctx.putImageData(new ImageData(new Uint8ClampedArray(buffer.getMappedRange(0, size)), bytesPerRow / 4, height), 0, 0, 0, 0, width, height);
          this.presented = id;
          return true;
        } finally {
          buffer.unmap();
          if (!this.dead && this.spareImages.length < 3) this.spareImages.push(buffer);
          else buffer.destroy();
        }
      };
    };
    const start = performance.now();
    this.pending++;
    try {
      if (opts.refined) {
        let landed: Promise<unknown> | undefined;
        const whole = await this.settled(frame, opts, false, () => ask === this.asked, (encoder, paint, done, last) => {
          // The bus is the slow part here. Show the first smooth picture and the last one.
          if (!last && landed) return;
          paint(texture.createView());
          const land = readBack(encoder);
          return () => { landed = land().then(shown => { if (shown) { this.progress(done, last); first(); } }); };
        });
        await landed;
        return whole;
      }
      for (;;) {
        const { s, t, revision, full, aim, picture } = this.begin(frame, opts, false);
        const areas = t.grid === 1 ? [full] : tiles(width, height, t.grid);
        const read = this.counters();
        const encoder = d.createCommandEncoder();
        picture(encoder, aim(0, null), areas, texture.createView(), this.pipes.composite, [], index => encoder.copyBufferToBuffer(s.lists, 0, read, 4 * index, 4));
        const land = readBack(encoder);
        d.queue.submit([encoder.finish()]);
        let peak = 0;
        try {
          await read.mapAsync(GPUMapMode.READ);
          peak = Math.max(...new Uint32Array(read.getMappedRange(0, 4 * areas.length)));
        } finally { this.recycle(read); }
        if (this.dead) return false;
        if (peak <= s.slots) {
          const shown = await land();
          this.onCost?.(performance.now() - start, width * height);
          return shown;
        }
        if (t.grid >= maxGrid) throw Error('Transparency storage exhausted');
        t.grid = Math.min(maxGrid, t.grid * Math.ceil(Math.sqrt(peak / s.slots)));
        if (revision !== this.revision) return false;
      }
    } finally { this.pending--; }
  }

  /** False when a frame in motion was not begun, because the GPU still holds the frames before it. */
  draw(frame: Frame, opts: DrawTarget = {}): boolean {
    if (this.dead) return true;
    try {
      const ctx = this.context;
      const ask = ++this.asked;
      const visible = () => { if (!this.dead) this.surface.style.visibility = 'visible'; };
      let seen = visible;
      const first = opts.refined ? new Promise<void>(done => { seen = () => { visible(); done(); }; }) : undefined;
      const paint = () => 'getCurrentTexture' in ctx ? opts.refined ? this.settle(ctx, frame, opts, ask, seen) : this.show(ctx, frame, opts)
        : this.pending < 3 || opts.refined ? this.present(ctx, frame, opts, ask, seen) : undefined;
      // A settled picture is handed to the GPU a little at a time, and a newer picture ends it. A window being resized
      // asks for one in every frame: so that something is always shown, the newest waits until the one in flight has
      // shown its first, and the ones between are never begun. A view in motion does not wait.
      const shown = opts.refined ? this.turn.then(async () => ask === this.asked && !this.dead && !!await paint()) : paint();
      if (!shown) return false;
      if (opts.refined) this.turn = shown.catch(() => {});
      else delete this.surface.dataset.settled;
      const whole = shown.then(done => { if (done) visible(); }, () => this.fail());
      this.ready = first ? Promise.race([first, whole]) : whole;
    } catch { this.fail(); }
    return true;
  }

  /** `backdrop` keeps the graticule the screen has, so the image is the settled picture as it is shown. */
  async renderToPixels(frame: Frame, opts: DrawTarget & { transparent?: boolean } = {}) {
    // Let the settled picture on its way to the screen finish with the working set, and the one that may wait behind it:
    // this picture would end it, and nothing would ask for it again.
    for (let turn; turn !== this.turn;) await (turn = this.turn);
    await this.ready;
    const { width, height } = frame;
    const d = this.device;
    const out = d.createTexture({ format: this.format, size: [width, height], usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const bytesPerRow = Math.ceil(width / 64) * 256;
    const read = d.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    try {
      await this.settled(frame, { ...opts, refined: true }, true, () => true, (encoder, paint, done) => {
        if (done < SETTLED) return;
        paint(out.createView());
        encoder.copyTextureToBuffer({ texture: out }, { buffer: read, bytesPerRow }, [width, height]);
      });
      await read.mapAsync(GPUMapMode.READ);
      const src = new Uint8Array(read.getMappedRange());
      const result = new Uint8Array(width * height * 4);
      for (let y = 0; y < height; y++) result.set(src.subarray(y * bytesPerRow, y * bytesPerRow + width * 4), (height - 1 - y) * width * 4);
      if (this.format === 'bgra8unorm') {
        for (let i = 0; i < result.length; i += 4) {
          const b = result[i]!; result[i] = result[i + 2]!; result[i + 2] = b;
        }
      }
      return result;
    } finally { read.destroy(); out.destroy(); }
  }

  dispose() {
    if (this.dead) return;
    this.dead = true;
    this.surface.remove();
    if ('unconfigure' in this.context) this.context.unconfigure();
    this.presentation?.destroy();
    this.kept?.destroy();
    for (const image of this.surfaces) image.destroy();
    for (const image of this.spareImages) image.destroy();
    this.store?.destroy();
    for (const set of this.sets) set?.destroy();
    this.edges?.buffer.destroy();
    for (const texture of this.depths) texture.destroy();
    for (const buffer of this.spare) buffer.destroy();
    for (const key of this.parts.keys()) this.clear(key);
    this.device.destroy();
  }
}

function canPresent(doc: Document, device: GPUDevice, format: GPUTextureFormat) {
  const mark = doc.createElement('canvas');
  mark.width = mark.height = 1;
  const gpu = mark.getContext('webgpu');
  if (!gpu) return false;
  try {
    gpu.configure({ device, format, alphaMode: 'opaque' });
    const encoder = device.createCommandEncoder();
    encoder.beginRenderPass({ colorAttachments: [{ view: gpu.getCurrentTexture().createView(),
      loadOp: 'clear', clearValue: [1, 0, 0, 1], storeOp: 'store' }] }).end();
    device.queue.submit([encoder.finish()]);
    const probe = doc.createElement('canvas').getContext('2d');
    if (!probe) return false;
    probe.drawImage(mark, 0, 0);
    const pixel = probe.getImageData(0, 0, 1, 1).data;
    return pixel[0]! > 240 && pixel[1]! < 15 && pixel[3] === 255;
  } finally { gpu.unconfigure(); }
}

export async function openBench(canvas: HTMLCanvasElement, fallback: () => void, allowSoftware = false, powerPreference: GPUPowerPreference = 'high-performance') {
  const gpu = navigator.gpu;
  if (!gpu) return;
  let adapter = await gpu.requestAdapter({ powerPreference }).catch(() => null);
  if (!adapter) {
    await new Promise(resolve => setTimeout(resolve, 250));
    adapter = await gpu.requestAdapter();
  }
  if (!adapter || (!allowSoftware && adapter.info?.isFallbackAdapter)) return;
  const surface = canvas.ownerDocument.createElement('canvas');
  surface.className = canvas.className;
  surface.style.cssText = 'visibility:hidden;pointer-events:none;position:absolute;inset:0;width:100%;height:100%';
  surface.setAttribute('aria-hidden', 'true');
  // A device that can read the GPU's clock, where there is one: a frame in motion is then timed by it (`cost`).
  const device = await adapter.requestDevice({ requiredFeatures: adapter.features.has('timestamp-query') ? ['timestamp-query'] : [] });
  try {
    const direct = canPresent(canvas.ownerDocument, device, gpu.getPreferredCanvasFormat());
    const format = direct ? gpu.getPreferredCanvasFormat() : 'rgba8unorm';
    const context = direct ? surface.getContext('webgpu') : surface.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!context) { device.destroy(); return; }
    if ('configure' in context) context.configure({ device, format, alphaMode: 'opaque', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST });
    surface.dataset.presentation = direct ? 'direct' : 'copy';
    const pipes = await compile(device, format);
    return new Spectrometer(surface, context, device, pipes, format, fallback);
  } catch (error) { device.destroy(); throw error; }
}
