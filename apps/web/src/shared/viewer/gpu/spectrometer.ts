import type { DrawTarget, Frame } from '../gl/renderer';
import { sweep } from '../gl/sweep';
import { SLOT_COUNT } from '../palette';
import type { ProbeMesh } from '../probe-surface';
import type { PartData } from '../scene';
import bench from './bench.wgsl?raw';
import resolve from './resolve.wgsl?raw';

const shapes = {
  atom: ['sphere', [4, 2], 4],
  rod: ['cylinder', [3, 3, 4], 4],
  sweep: ['spline', [4, 4, 4, 4, 4, 4], 50],
  probe: ['solvent', [3, 3], 0],
  samplePoint: ['disc', [3, 3], 4],
  screen: ['faces', [], 4],
} as const;
type Shape = keyof typeof shapes;
type Batch = { shape: Shape; buffer: GPUBuffer; indices?: GPUBuffer; count: number };
// 17 vec4s of frame numbers, then one vec4 for each palette slot (the layout of `Frame` in bench.wgsl; a test keeps its array as long as the palette).
const uniformBytes = (17 + SLOT_COUNT) * 16;
const litFormat = 'rgba16float';
const geometryFormat = 'rgba32float';
// A dense transparent view can be resolved in smaller rectangles, reusing
// the node storage. Cap the number of replays, never the layers per pixel.
const maxGrid = 8;
const samples = 4;
const countsBytes = samples * maxGrid * maxGrid * Uint32Array.BYTES_PER_ELEMENT;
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
  const scene = d.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.VERTEX | fragment, buffer: { type: 'uniform' } },
    { binding: 1, visibility: fragment, buffer: { type: 'storage' } },
    { binding: 2, visibility: fragment, buffer: { type: 'storage' } },
  ] });
  const gbuffer = d.createBindGroupLayout({ entries: [0, 1].map(binding => ({
    binding, visibility: fragment, texture: { sampleType: 'unfilterable-float' as const },
  })) });
  const layout = d.createPipelineLayout({ bindGroupLayouts: [scene] });
  const primitive = { topology: 'triangle-strip' } as const;
  const gather = {} as Record<Shape, GPURenderPipeline>;
  await Promise.all((Object.keys(shapes) as Shape[]).map(async shape => {
    const [entryPoint, widths] = shapes[shape];
    let stride = 0;
    const attributes = widths.map((width, shaderLocation) => {
      const offset = stride;
      stride += width * 4;
      return { shaderLocation, offset, format: ('float32x' + width) as GPUVertexFormat };
    });
    gather[shape] = await d.createRenderPipelineAsync({
      label: shape, layout,
      primitive: shape === 'probe' ? { topology: 'triangle-list' } : primitive,
      vertex: { module, entryPoint: shape, buffers: stride ? [{ arrayStride: stride, stepMode: shape === 'probe' ? 'vertex' : 'instance', attributes }] : [] },
      fragment: { module, entryPoint, targets: [{ format: litFormat }, { format: geometryFormat }] },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
  }));
  // What a frame in motion shows: the picture kept from the frame before, a sampler for it, the draft of a view
  // resolved in tiles, and the fragment count of each tile (read where the verdict is made, once a vertex).
  const shown = d.createBindGroupLayout({ entries: [
    { binding: 0, visibility: fragment, texture: {} },
    { binding: 1, visibility: fragment, sampler: {} },
    { binding: 2, visibility: fragment, texture: {} },
    { binding: 3, visibility: GPUShaderStage.VERTEX, buffer: { type: 'read-only-storage' } },
  ] });
  const fullscreen = (entryPoint: string, targets: GPUColorTargetState[], vertex = 'screen', groups = [scene, gbuffer]) => d.createRenderPipelineAsync({
    label: entryPoint, layout: d.createPipelineLayout({ bindGroupLayouts: groups }), primitive,
    vertex: { module, entryPoint: vertex },
    fragment: { module, entryPoint, targets },
  });
  const sum = { srcFactor: 'one', dstFactor: 'one' } as const;
  const both = [{ format }, { format }];
  const [composite, integrate, finish, direct, gate] = await Promise.all([
    fullscreen('resolve', [{ format }]),
    fullscreen('resolve', [{ format: litFormat, blend: { color: sum, alpha: sum } }]),
    fullscreen('finish', [{ format }]),
    fullscreen('direct', both, 'screen', [scene, gbuffer, shown]),
    fullscreen('gate', both, 'judge', [scene, gbuffer, shown]),
  ]);
  return { scene, gbuffer, shown, gather, composite, integrate, finish, direct, gate };
}

type Optics = Awaited<ReturnType<typeof compile>>;

// The storage every frame shares, sized for the settled picture: the numbers of each ray, the head of each
// pixel's list and the nodes the lists are made of.
function shelves(d: GPUDevice, pipes: Optics, pixels: number) {
  const make = (size: number, usage: number) => d.createBuffer({ size, usage });
  const uniforms = Array.from({ length: samples }, () => make(uniformBytes, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST));
  const lists = make((pixels + 1) * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC);
  // One sample at a time. Reserve three fragments per pixel, at least
  // 256 KiB, and replay crowded tiles before publishing a frame.
  const slots = Math.min(Math.max(16_384, pixels * 3), Math.floor(d.limits.maxStorageBufferBindingSize / 16));
  const pool = make(slots * 16, GPUBufferUsage.STORAGE);
  const tally = make(tallyBytes, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
  d.queue.writeBuffer(tally, 0, new Uint32Array([slots]));
  const scene = uniforms.map(u => d.createBindGroup({ layout: pipes.scene,
    entries: [u, lists, pool].map((buffer, binding) => ({ binding, resource: { buffer } })),
  }));
  return { pixels, lists, tally, scene, uniforms, slots,
    destroy() { for (const buffer of [lists, pool, tally, ...uniforms]) buffer.destroy(); } };
}

// The pictures one frame is gathered into, at the frame's own size: a view in motion that is drawn with fewer
// pixels clears and stores fewer too. `grid` is how finely a frame of this size is divided to fit the nodes.
function targets(d: GPUDevice, pipes: Optics, width: number, height: number) {
  const texture = (format: GPUTextureFormat) => d.createTexture({
    size: [width, height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const color = texture(litFormat);
  const geometry = texture(geometryFormat);
  const depth = texture('depth32float');
  const view = [color, geometry, depth].map(t => t.createView());
  const read = (source: GPUTextureView) => d.createBindGroup({ layout: pipes.gbuffer,
    entries: [{ binding: 0, resource: source }, { binding: 1, resource: view[1]! }],
  });
  const textures = read(view[0]!);
  let total: { texture: GPUTexture; view: GPUTextureView; textures: GPUBindGroup } | undefined;
  return {
    width, height, view, textures, grid: 1,
    accumulation() {
      if (!total) {
        const target = texture(litFormat);
        const pixels = target.createView();
        total = { texture: target, view: pixels, textures: read(pixels) };
      }
      return total;
    },
    destroy() {
      total?.texture.destroy();
      for (const object of [color, geometry, depth]) object.destroy();
    },
  };
}

function uniforms(frame: Frame, backdrop: number, refined: boolean) {
  const { palette: p, box } = frame;
  const a = new Float32Array(uniformBytes / 4);
  a.set(frame.view); a.set(frame.proj, 16);
  a.set([frame.width, frame.height, frame.dpr, 0,
    frame.fogNear, frame.fogFar, frame.slabNear, frame.slabFeather,
    p.ambient, p.rim, p.fog, Number(p.dark), frame.dotPx, backdrop, Number(refined), Number(p.forced)], 32);
  if (box) a.set([...box.center, box.faceAlpha, ...box.half, box.edgePx * frame.dpr], 48);
  a.set(frame.layerAlpha, 56);
  for (let j = 0; j < p.data.length; j += 3) a.set(p.data.subarray(j, j + 3), 68 + j / 3 * 4);
  a.set(p.bg, 68);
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
    const { spheres, segments } = sweep(data);
    const batches: Batch[] = [];
    if (spheres.length) batches.push(this.upload('atom', spheres));
    if (segments.length) batches.push(this.upload(segments === data.tube ? 'rod' : 'sweep', segments));
    if (data.cylinders.length) batches.push(this.upload('rod', data.cylinders));
    this.parts.set(id, batches);
  }

  setProbe(mesh: ProbeMesh | null) {
    this.clear('probe');
    if (!mesh) return;
    const { indices, vertices } = mesh;
    const batch = this.upload('probe', vertices);
    try {
      batch.indices = this.device.createBuffer({ size: indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      this.device.queue.writeBuffer(batch.indices, 0, indices.buffer, indices.byteOffset, indices.byteLength);
      batch.count = indices.length;
      this.parts.set('probe', [batch]);
    } catch (error) {
      batch.buffer.destroy();
      batch.indices?.destroy();
      throw error;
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

  // Sizes the working set for a frame, uploads its numbers and says how its passes are encoded.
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
      s = this.store = shelves(d, this.pipes, pixels);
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
    const total = refined ? t.accumulation() : null;
    const count = total ? samples : 1;
    const data = uniforms(frame, opts.transparent ? -1 : Number(!exportImage || !!opts.backdrop), refined);
    for (let i = 0; i < count; i++) {
      data[35] = total ? i + 1 : 0;
      d.queue.writeBuffer(s.uniforms[i]!, 0, data);
    }
    const revision = ++this.revision;
    if (box) {
      if (!this.edges) this.edges = this.upload('rod', box.edges);
      else d.queue.writeBuffer(this.edges.buffer, 0, box.edges.buffer, box.edges.byteOffset, box.edges.byteLength);
    }
    const full = { x: 0, y: 0, width, height };
    const bytes = (1 + pixels) * 4;
    const gather = (encoder: GPUCommandEncoder, tile: Rect, clear: boolean, scene: GPUBindGroup) => {
      const pass = encoder.beginRenderPass({
        colorAttachments: t.view.slice(0, 2).map(view => ({ view, loadOp: clear ? 'clear' : 'load', storeOp: 'store' })),
        depthStencilAttachment: { view: t.view[2]!, depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'discard' },
      });
      pass.setViewport(0, 0, width, height, 0, 1);
      pass.setScissorRect(tile.x, tile.y, tile.width, tile.height);
      pass.setBindGroup(0, scene);
      const draw = ({ shape, buffer, indices, count }: Batch) => {
        pass.setPipeline(this.pipes.gather[shape]);
        pass.setVertexBuffer(0, buffer);
        if (indices) {
          pass.setIndexBuffer(indices, 'uint32');
          pass.drawIndexed(count);
        } else pass.draw(shapes[shape][2], count);
      };
      for (const [id, parts] of this.parts) if (!opts.hide?.includes(id)) parts.forEach(draw);
      if (box && this.edges) {
        draw(this.edges);
        pass.setPipeline(this.pipes.gather.screen);
        pass.draw(4);
      }
      pass.end();
    };
    // One ray: every tile is gathered, then resolved into `view`. `note` files the tile's fragment count.
    const ray = (encoder: GPUCommandEncoder, sample: number, areas: Rect[], view: GPUTextureView, pipeline: GPURenderPipeline, note: (index: number) => void) => {
      const scene = s.scene[sample]!;
      if (areas.length > 1) {
        // Establish all opaque neighbours before resolving across tile edges.
        encoder.clearBuffer(s.lists, 0, bytes);
        gather(encoder, full, true, scene);
      }
      for (const [i, area] of areas.entries()) {
        encoder.clearBuffer(s.lists, 0, i === 0 ? bytes : 4);
        gather(encoder, area, areas.length === 1, scene);
        const index = sample * areas.length + i;
        const blend = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: index === 0 ? 'clear' : 'load', storeOp: 'store' }] });
        blend.setScissorRect(area.x, area.y, area.width, area.height);
        blend.setPipeline(pipeline);
        blend.setBindGroup(0, scene);
        blend.setBindGroup(1, t.textures);
        blend.draw(4);
        blend.end();
        note(index);
      }
    };
    return { s, t, total, count, revision, full, bytes, gather, ray };
  }

  private async render(frame: Frame, out: GPUTexture, opts: DrawTarget & { transparent?: boolean }, exportImage: boolean,
                 transfer?: { buffer: GPUBuffer; bytesPerRow: number }) {
    const { width, height } = frame;
    const d = this.device;
    const { s, t, total, count, revision, full, ray } = this.begin(frame, opts, exportImage);
    // A texture transfer already crosses the GPU/CPU boundary. Map its
    // counters and padded image together, in the same queue submission.
    const read = transfer?.buffer ?? this.counters();
    const end = transfer ? transfer.bytesPerRow * height : 0;
    let grid = t.grid;
    try {
      for (;;) {
        let encoder = d.createCommandEncoder();
        const areas = grid === 1 ? [full] : tiles(width, height, grid);
        const view = out.createView();
        // Each ray sees its own full depth field and sorted fragments. Reuse
        // the working set and accumulate only resolved, premultiplied light.
        // All passes belong to this frame. No prior camera or pose is sampled.
        for (let sample = 0; sample < count; sample++) {
          ray(encoder, sample, areas, total?.view ?? view, total ? this.pipes.integrate : this.pipes.composite,
            index => encoder.copyBufferToBuffer(s.lists, 0, read, end + 4 * index, 4));
          // The settled picture on screen is not urgent. The GPU is handed one ray at a time, so a view
          // that starts to move again waits for one ray at most, and the rays left are not drawn.
          if (!exportImage && sample < count - 1) {
            d.queue.submit([encoder.finish()]);
            await d.queue.onSubmittedWorkDone();
            if (revision !== this.revision || this.dead) return false;
            encoder = d.createCommandEncoder();
          }
        }
        if (total) {
          const finish = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] });
          finish.setPipeline(this.pipes.finish);
          finish.setBindGroup(0, s.scene[0]!);
          finish.setBindGroup(1, total.textures);
          finish.draw(4);
          finish.end();
        }
        if (transfer) encoder.copyTextureToBuffer({ texture: out }, transfer, [width, height]);
        d.queue.submit([encoder.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const counts = new Uint32Array(read.getMappedRange(end, 4 * areas.length * count));
        const peak = Math.max(...counts);
        if (peak <= s.slots) {
          if (grid > 1 && revision === this.revision && counts.reduce((a, b) => a + b, 0) < 0.7 * s.slots) t.grid = 1;
          return true;
        }
        if (grid >= maxGrid) throw Error('Transparency storage exhausted');
        grid = t.grid = Math.min(maxGrid, grid * Math.ceil(Math.sqrt(peak / s.slots)));
        if (revision !== this.revision || this.dead) {
          if (exportImage) throw Error('View changed during transparency export');
          return false;
        }
        read.unmap();
      }
    } finally {
      if (!transfer) this.recycle(read);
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
    const { s, t, revision, full, bytes, gather, ray } = this.begin(frame, opts, false);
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
    if (draft) {
      encoder.clearBuffer(s.tally, 4);
      ray(encoder, 0, areas, draft.createView(), this.pipes.composite, index => {
        encoder.copyBufferToBuffer(s.lists, 0, read, 4 * index, 4);
        encoder.copyBufferToBuffer(s.lists, 0, s.tally, 4 * index + 4, 4);
      });
    } else {
      encoder.clearBuffer(s.lists, 0, bytes);
      gather(encoder, full, true, s.scene[0]!);
    }
    this.fit(width, height);
    const pass = encoder.beginRenderPass({ colorAttachments: [ctx.getCurrentTexture(), next].map(texture => ({
      view: texture.createView(), loadOp: 'clear' as const, storeOp: 'store' as const })),
      timestampWrites: querySet && { querySet, endOfPassWriteIndex: 1 } });
    pass.setPipeline(draft ? this.pipes.gate : this.pipes.direct);
    pass.setBindGroup(0, s.scene[0]!);
    pass.setBindGroup(1, t.textures);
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

  // A settled picture takes four rays and is in no hurry. Its fragment counters are read before it is
  // shown, and the swapchain is acquired only for the single, complete result, which also becomes the
  // picture kept for the frames that follow.
  private async settle(ctx: GPUCanvasContext, frame: Frame, opts: DrawTarget) {
    const id = ++this.sequence;
    const { width, height } = frame;
    const d = this.device;
    const image = this.image(width, height);
    let shown = false;
    this.pending++;
    try {
      if (!await this.render(frame, image, opts, false)) return false;
      if (this.dead || id <= this.presented) return false;
      this.fit(width, height);
      const encoder = d.createCommandEncoder();
      encoder.copyTextureToTexture({ texture: image }, { texture: ctx.getCurrentTexture() }, [width, height]);
      d.queue.submit([encoder.finish()]);
      this.presented = id;
      this.release(this.kept);
      this.kept = image;
      return shown = true;
    } finally {
      this.pending--;
      if (!shown) this.release(image);
    }
  }

  // Some Linux headless and remote compositors expose a hardware device but
  // cannot import its swapchain. Render the same WGSL into a private texture
  // there. Copy asynchronously, with back pressure and monotonically ordered
  // presentation. Ordinary displays never pay for a full-frame readback.
  private async present(ctx: CanvasRenderingContext2D, frame: Frame, opts: DrawTarget) {
    const id = ++this.sequence;
    const { width, height } = frame;
    const d = this.device;
    const bytesPerRow = Math.ceil(width / 64) * 256;
    const size = bytesPerRow * height + countsBytes;
    // Each copy is encoded immediately after its render in one queue submission.
    // Only the read buffers need separate ownership while the CPU presents.
    if (!this.presentation || this.presentation.width !== width || this.presentation.height !== height) {
      this.presentation?.destroy();
      this.presentation = d.createTexture({ format: this.format, size: [width, height], usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    }
    let read = this.spareImages.pop();
    if (read && read.size !== size) { read.destroy(); read = undefined; }
    read ??= d.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const start = performance.now();
    this.pending++;
    try {
      if (!await this.render(frame, this.presentation, opts, false, { buffer: read, bytesPerRow })) return false;
      if (!opts.refined) this.onCost?.(performance.now() - start, width * height);
      if (!this.dead && id > this.presented) {
        this.fit(width, height);
        const pixels = new Uint8ClampedArray(read.getMappedRange(0, size - countsBytes));
        ctx.putImageData(new ImageData(pixels, bytesPerRow / 4, height), 0, 0, 0, 0, width, height);
        this.presented = id;
        return true;
      }
      return false;
    } finally {
      this.pending--;
      read.unmap();
      if (!this.dead && this.spareImages.length < 3) this.spareImages.push(read);
      else read.destroy();
    }
  }

  /** False when a frame in motion was not begun, because the GPU still holds the frames before it. */
  draw(frame: Frame, opts: DrawTarget = {}): boolean {
    if (this.dead) return true;
    try {
      const ctx = this.context;
      const ask = ++this.asked;
      const paint = () => 'getCurrentTexture' in ctx ? opts.refined ? this.settle(ctx, frame, opts) : this.show(ctx, frame, opts)
        : this.pending < 3 || opts.refined ? this.present(ctx, frame, opts) : undefined;
      // A settled picture is handed to the GPU ray by ray, and a newer picture ends it. A window being resized asks
      // for one in every frame: so that one of them is ever finished, the newest waits for the one in flight, and
      // the ones between are never begun. A view in motion does not wait.
      const shown = opts.refined ? this.turn.then(async () => ask === this.asked && !this.dead && !!await paint()) : paint();
      if (opts.refined) this.turn = shown!.catch(() => {});
      if (!shown) return false;
      this.ready = shown.then(whole => { if (whole && !this.dead) this.surface.style.visibility = 'visible'; }, () => this.fail());
    } catch { this.fail(); }
    return true;
  }

  /** `backdrop` keeps the graticule the screen has, so the image is the settled picture as it is shown. */
  async renderToPixels(frame: Frame, opts: DrawTarget & { transparent?: boolean } = {}) {
    // A settled picture on its way to the screen is handed over ray by ray. Let it finish with the working set, and
    // the one that may wait behind it: this picture would end it, and nothing would ask for it again.
    for (let turn; turn !== this.turn;) await (turn = this.turn);
    await this.ready;
    const { width, height } = frame;
    const d = this.device;
    const out = d.createTexture({ format: this.format, size: [width, height], usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const bytesPerRow = Math.ceil(width / 64) * 256;
    const read = d.createBuffer({ size: bytesPerRow * height + countsBytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    try {
      await this.render(frame, out, { ...opts, refined: true }, true, { buffer: read, bytesPerRow });
      const src = new Uint8Array(read.getMappedRange(0, bytesPerRow * height));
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
