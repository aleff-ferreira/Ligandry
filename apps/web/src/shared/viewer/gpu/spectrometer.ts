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
type Rect = { x: number; y: number; width: number; height: number };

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
  const resolveLayout = d.createPipelineLayout({ bindGroupLayouts: [scene, gbuffer] });
  const fullscreen = (entryPoint: string, target: GPUColorTargetState) => d.createRenderPipelineAsync({
    label: entryPoint, layout: resolveLayout, primitive,
    vertex: { module, entryPoint: 'screen' },
    fragment: { module, entryPoint, targets: [target] },
  });
  const sum = { srcFactor: 'one', dstFactor: 'one' } as const;
  const [composite, integrate, finish] = await Promise.all([
    fullscreen('resolve', { format }),
    fullscreen('resolve', { format: litFormat, blend: { color: sum, alpha: sum } }),
    fullscreen('finish', { format }),
  ]);
  return { scene, gbuffer, gather, composite, integrate, finish };
}

type Optics = Awaited<ReturnType<typeof compile>>;

function targets(d: GPUDevice, pipes: Optics, pixels: number, width: number, height: number) {
  const texture = (format: GPUTextureFormat) => d.createTexture({
    size: [width, height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
  });
  const color = texture(litFormat);
  const geometry = texture(geometryFormat);
  const depth = texture('depth32float');
  const make = (size: number, usage: number) => d.createBuffer({ size, usage });
  const uniforms = Array.from({ length: samples }, () => make(uniformBytes, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST));
  const lists = make((pixels + 1) * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC);
  // One sample at a time. Reserve three fragments per pixel, at least
  // 256 KiB, and replay crowded tiles before publishing a frame.
  const slots = Math.min(Math.max(16_384, pixels * 3), Math.floor(d.limits.maxStorageBufferBindingSize / 16));
  const pool = make(slots * 16, GPUBufferUsage.STORAGE);
  const scene = uniforms.map(u => d.createBindGroup({ layout: pipes.scene,
    entries: [u, lists, pool].map((buffer, binding) => ({ binding, resource: { buffer } })),
  }));
  const view = [color, geometry, depth].map(t => t.createView());
  const read = (source: GPUTextureView) => d.createBindGroup({ layout: pipes.gbuffer,
    entries: [{ binding: 0, resource: source }, { binding: 1, resource: view[1]! }],
  });
  const textures = read(view[0]!);
  let total: { texture: GPUTexture; view: GPUTextureView; textures: GPUBindGroup } | undefined;
  return {
    width, height, view, lists, scene, textures, uniforms, slots, grid: 1,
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
      for (const object of [color, geometry, depth, lists, pool, ...uniforms]) object.destroy();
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
  private readonly parts = new Map<string, Batch[]>();
  private target?: ReturnType<typeof targets>;
  private edges?: Batch;
  private dead = false;
  private readonly spare: GPUBuffer[] = [];

  private revision = 0;
  private sequence = 0;
  private presented = 0;
  private pending = 0;
  private spareImages: GPUBuffer[] = [];
  private presentation?: GPUTexture;
  private readonly surfaces: GPUTexture[] = [];
  ready: Promise<void> = Promise.resolve();

  constructor(
    readonly surface: HTMLCanvasElement, private context: GPUCanvasContext | CanvasRenderingContext2D, private device: GPUDevice,
    private pipes: Optics, private format: GPUTextureFormat, private fallback: () => void,
  ) {
    this.maxTargetSize = Math.min(device.limits.maxTextureDimension2D, 4096);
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

  private async render(frame: Frame, out: GPUTexture, opts: DrawTarget & { transparent?: boolean }, exportImage: boolean,
                 transfer?: { buffer: GPUBuffer; bytesPerRow: number }) {
    const { width, height, box } = frame;
    const d = this.device;
    const limit = d.limits.maxTextureDimension2D;
    const refined = !!opts.refined;
    const pixels = width * height;
    if ((pixels + 1) * 4 > d.limits.maxStorageBufferBindingSize || Math.max(width, height) > limit) throw Error('Frame exceeds WebGPU limits');
    if (!this.target || this.target.width < width || this.target.height < height || this.target.width * this.target.height > 6 * pixels) {
      this.target?.destroy();
      this.target = targets(d, this.pipes, pixels, width, height);
    }
    const t = this.target;
    const total = refined ? t.accumulation() : null;
    const count = total ? samples : 1;
    const data = uniforms(frame, opts.transparent ? -1 : Number(!exportImage), refined);
    for (let i = 0; i < count; i++) {
      data[35] = total ? i + 1 : 0;
      d.queue.writeBuffer(t.uniforms[i]!, 0, data);
    }
    const revision = ++this.revision;
    if (box) {
      if (!this.edges) this.edges = this.upload('rod', box.edges);
      else d.queue.writeBuffer(this.edges.buffer, 0, box.edges.buffer, box.edges.byteOffset, box.edges.byteLength);
    }
    const full = { x: 0, y: 0, width, height };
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
    // A texture transfer already crosses the GPU/CPU boundary. Map its
    // counters and padded image together, in the same queue submission.
    const read = transfer?.buffer ?? this.spare.pop() ?? d.createBuffer({ size: countsBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const end = transfer ? transfer.bytesPerRow * height : 0;
    let grid = t.grid;
    try {
      for (;;) {
        const encoder = d.createCommandEncoder();
        const areas = grid === 1 ? [full] : tiles(width, height, grid);
        const bytes = (1 + pixels) * 4;
        const view = out.createView();
        // Each ray sees its own full depth field and sorted fragments. Reuse
        // the working set and accumulate only resolved, premultiplied light.
        // All passes belong to this frame. No prior camera or pose is sampled.
        for (let sample = 0; sample < count; sample++) {
          const scene = t.scene[sample]!;
          if (grid > 1) {
            // Establish all opaque neighbours before resolving across tile edges.
            encoder.clearBuffer(t.lists, 0, bytes);
            gather(encoder, full, true, scene);
          }
          for (const [i, area] of areas.entries()) {
            encoder.clearBuffer(t.lists, 0, i === 0 ? bytes : 4);
            gather(encoder, area, grid === 1, scene);
            const index = sample * areas.length + i;
            const blend = encoder.beginRenderPass({ colorAttachments: [
              { view: total?.view ?? view, loadOp: index === 0 ? 'clear' : 'load', storeOp: 'store' },
            ] });
            blend.setScissorRect(area.x, area.y, area.width, area.height);
            blend.setPipeline(total ? this.pipes.integrate : this.pipes.composite);
            blend.setBindGroup(0, scene);
            blend.setBindGroup(1, t.textures);
            blend.draw(4);
            blend.end();
            encoder.copyBufferToBuffer(t.lists, 0, read, end + 4 * index, 4);
          }
        }
        if (total) {
          const finish = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] });
          finish.setPipeline(this.pipes.finish);
          finish.setBindGroup(0, t.scene[0]!);
          finish.setBindGroup(1, total.textures);
          finish.draw(4);
          finish.end();
        }
        if (transfer) encoder.copyTextureToBuffer({ texture: out }, transfer, [width, height]);
        d.queue.submit([encoder.finish()]);
        await read.mapAsync(GPUMapMode.READ);
        const counts = new Uint32Array(read.getMappedRange(end, 4 * areas.length * count));
        const peak = Math.max(...counts);
        if (peak <= t.slots) {
          if (grid > 1 && revision === this.revision && counts.reduce((a, b) => a + b, 0) < 0.7 * t.slots) t.grid = 1;
          return true;
        }
        if (grid >= maxGrid) throw Error('Transparency storage exhausted');
        grid = t.grid = Math.min(maxGrid, grid * Math.ceil(Math.sqrt(peak / t.slots)));
        if (revision !== this.revision || this.dead) {
          if (exportImage) throw Error('View changed during transparency export');
          return false;
        }
        read.unmap();
      }
    } finally {
      if (!transfer) {
        read.unmap();
        if (this.dead || this.spare.length >= 4) read.destroy();
        else this.spare.push(read);
      }
    }
  }

  // A swapchain texture can become visible while mapAsync is pending.
  // Check the fragment counters first. Keep images on the device, and
  // acquire the swapchain only for the single, complete result.
  private async direct(ctx: GPUCanvasContext, frame: Frame, opts: DrawTarget) {
    if (this.pending >= 3 && !opts.refined) return false;
    const id = ++this.sequence;
    const { width, height } = frame;
    const d = this.device;
    let image = this.surfaces.pop();
    if (image && (image.width !== width || image.height !== height)) { image.destroy(); image = undefined; }
    image ??= d.createTexture({ format: this.format, size: [width, height],
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    this.pending++;
    try {
      if (!await this.render(frame, image, opts, false)) return false;
      if (this.dead || id <= this.presented || width !== this.surface.width || height !== this.surface.height) return false;
      const encoder = d.createCommandEncoder();
      encoder.copyTextureToTexture({ texture: image }, { texture: ctx.getCurrentTexture() }, [width, height]);
      d.queue.submit([encoder.finish()]);
      this.presented = id;
      return true;
    } finally {
      this.pending--;
      if (!this.dead && this.surfaces.length < 3) this.surfaces.push(image);
      else image.destroy();
    }
  }

  // Some Linux headless and remote compositors expose a hardware device but
  // cannot import its swapchain. Render the same WGSL into a private texture
  // there. Copy asynchronously, with back pressure and monotonically ordered
  // presentation. Ordinary displays never pay for a full-frame readback.
  private async present(ctx: CanvasRenderingContext2D, frame: Frame, opts: DrawTarget) {
    if (this.pending >= 3 && !opts.refined) return false;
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
    this.pending++;
    try {
      if (!await this.render(frame, this.presentation, opts, false, { buffer: read, bytesPerRow })) return false;
      if (!this.dead && id > this.presented && width === this.surface.width && height === this.surface.height) {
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

  draw(frame: Frame, opts: DrawTarget = {}) {
    if (this.dead) return;
    try {
      if (this.surface.width !== frame.width) this.surface.width = frame.width;
      if (this.surface.height !== frame.height) this.surface.height = frame.height;
      this.ready = ('getCurrentTexture' in this.context
        ? this.direct(this.context, frame, opts)
        : this.present(this.context, frame, opts)).then(shown => { if (shown && !this.dead) this.surface.style.visibility = 'visible'; }, () => this.fail());
    } catch { this.fail(); }
  }

  async renderToPixels(frame: Frame, opts: DrawTarget & { transparent?: boolean } = {}) {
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
    for (const image of this.surfaces) image.destroy();
    for (const image of this.spareImages) image.destroy();
    this.target?.destroy();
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
  const device = await adapter.requestDevice();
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
