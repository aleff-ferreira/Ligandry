import type { DrawTarget, Frame } from '../gl/renderer';
import { sweep } from '../gl/sweep';
import { SLOT_COUNT } from '../palette';
import type { PartData } from '../scene';
import bench from './bench.wgsl?raw';
import resolve from './resolve.wgsl?raw';

const shapes = {
  atom: ['sphere', [4, 2], 4],
  rod: ['cylinder', [3, 3, 4], 4],
  sweep: ['spline', [4, 4, 4, 4, 4, 4], 50],
  samplePoint: ['disc', [3, 3], 4],
  screen: ['faces', [], 4],
} as const;
type Shape = keyof typeof shapes;
type Batch = { shape: Shape; buffer: GPUBuffer; count: number };
// 17 vec4s of frame numbers, then one vec4 for each palette slot (the layout of `Frame` in bench.wgsl; a test keeps its array as long as the palette).
const uniformBytes = (17 + SLOT_COUNT) * 16;
const litFormat = 'rgba16float';
const geometryFormat = 'rgba32float';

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
      label: shape, layout, primitive,
      vertex: { module, entryPoint: shape, buffers: stride ? [{ arrayStride: stride, stepMode: 'instance', attributes }] : [] },
      fragment: { module, entryPoint, targets: [{ format: litFormat }, { format: geometryFormat }] },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' },
    });
  }));
  const composite = await d.createRenderPipelineAsync({
    label: 'Per-sample transmission',
    layout: d.createPipelineLayout({ bindGroupLayouts: [scene, gbuffer] }), primitive,
    vertex: { module, entryPoint: 'screen' },
    fragment: { module, entryPoint: 'resolve', targets: [{ format }] },
  });
  return { scene, gbuffer, gather, composite };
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
  const uniforms = make(uniformBytes, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
  const lists = make((pixels + 1) * 4, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC);
  // Shared across samples, not a fixed number per pixel. Overflow is checked
  // asynchronously and causes a complete scene replay on the fallback.
  const slots = Math.min(Math.max(65536, pixels * 3), Math.floor(d.limits.maxStorageBufferBindingSize / 16));
  const pool = make(slots * 16, GPUBufferUsage.STORAGE);
  const scene = d.createBindGroup({ layout: pipes.scene, entries: [uniforms, lists, pool].map((buffer, binding) => ({ binding, resource: { buffer } })) });
  const view = [color, geometry, depth].map(t => t.createView());
  const textures = d.createBindGroup({ layout: pipes.gbuffer, entries: view.slice(0, 2).map((resource, binding) => ({ binding, resource })) });
  return {
    width, height, view, lists, scene, textures, uniforms, slots,
    destroy() { for (const object of [color, geometry, depth, lists, pool, uniforms]) object.destroy(); },
  };
}

function uniforms(frame: Frame, scale: number, backdrop: number, refined: boolean) {
  const { palette: p, box } = frame;
  const a = new Float32Array(uniformBytes / 4);
  a.set(frame.view); a.set(frame.proj, 16);
  a.set([frame.width * scale, frame.height * scale, frame.dpr * scale, scale,
    frame.fogNear, frame.fogFar, frame.slabNear, frame.slabFeather,
    p.ambient, p.rim, p.fog, Number(p.dark), frame.dotPx * scale, backdrop, Number(refined), Number(p.forced)], 32);
  if (box) a.set([...box.center, box.faceAlpha, ...box.half, box.edgePx * frame.dpr * scale], 48);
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

  private sequence = 0;
  private presented = 0;
  private pending = 0;
  private spareImages: GPUBuffer[] = [];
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
    for (const batch of this.parts.get(id) ?? []) batch.buffer.destroy();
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

  setDots(data: Float32Array) {
    this.clear('dots');
    this.appendDots(data);
  }

  appendDots(data: Float32Array) {
    if (!data.length) return;
    const dots = this.parts.get('dots') ?? [];
    dots.push(this.upload('samplePoint', data));
    this.parts.set('dots', dots);
  }

  private render(frame: Frame, out: GPUTexture, opts: DrawTarget & { transparent?: boolean }, exportImage: boolean) {
    const { width, height, box } = frame;
    const d = this.device;
    const limit = d.limits.maxTextureDimension2D;
    const refined = !!opts.refined;
    const rate = refined && width * height <= 1350000 && Math.max(width, height) * 2 <= limit ? 2 : 1;
    const w = width * rate, h = height * rate;
    if ((w * h + 1) * 4 > d.limits.maxStorageBufferBindingSize || Math.max(w, h) > limit) throw Error('Frame exceeds WebGPU limits');
    if (!this.target || this.target.width < w || this.target.height < h || this.target.width * this.target.height > 6 * w * h) {
      this.target?.destroy();
      this.target = targets(d, this.pipes, w * h, w, h);
    }
    const t = this.target;
    d.queue.writeBuffer(t.uniforms, 0, uniforms(frame, rate, opts.transparent ? -1 : Number(!exportImage), refined));
    const encoder = d.createCommandEncoder();
    encoder.clearBuffer(t.lists, 0, (1 + w * h) * 4);
    const pass = encoder.beginRenderPass({
      colorAttachments: t.view.slice(0, 2).map(view => ({ view, loadOp: 'clear', storeOp: 'store' })),
      depthStencilAttachment: { view: t.view[2]!, depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'discard' },
    });
    pass.setViewport(0, 0, w, h, 0, 1);
    pass.setScissorRect(0, 0, w, h);
    pass.setBindGroup(0, t.scene);
    const draw = ({ shape, buffer, count }: Batch) => {
      pass.setPipeline(this.pipes.gather[shape]);
      pass.setVertexBuffer(0, buffer);
      pass.draw(shapes[shape][2], count);
    };
    for (const [id, parts] of this.parts) if (!opts.hide?.includes(id)) parts.forEach(draw);
    if (box) {
      if (!this.edges) this.edges = this.upload('rod', box.edges);
      else d.queue.writeBuffer(this.edges.buffer, 0, box.edges.buffer, box.edges.byteOffset, box.edges.byteLength);
      draw(this.edges);
      pass.setPipeline(this.pipes.gather.screen);
      pass.draw(4);
    }
    pass.end();
    const blend = encoder.beginRenderPass({ colorAttachments: [{ view: out.createView(), loadOp: 'clear', storeOp: 'store' }] });
    blend.setPipeline(this.pipes.composite);
    blend.setBindGroup(0, t.scene);
    blend.setBindGroup(1, t.textures);
    blend.draw(4);
    blend.end();
    const counter = this.spare.pop() ?? d.createBuffer({ size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    encoder.copyBufferToBuffer(t.lists, 0, counter, 0, 4);
    d.queue.submit([encoder.finish()]);
    return counter.mapAsync(GPUMapMode.READ).then(() => {
      const overflow = new Uint32Array(counter.getMappedRange())[0]! > t.slots;
      counter.unmap();
      if (this.dead || this.spare.length >= 4) counter.destroy();
      else this.spare.push(counter);
      if (overflow) throw Error('Transparency storage exhausted');
    });
  }

  // Some Linux headless and remote compositors expose a hardware device but
  // cannot import its swapchain. Render the same WGSL into a private texture
  // there. Copy asynchronously, with back pressure and monotonically ordered
  // presentation. Ordinary displays never pay for a full-frame readback.
  private async present(ctx: CanvasRenderingContext2D, frame: Frame, opts: DrawTarget) {
    if (this.pending >= 3 && !opts.refined) return;
    const id = ++this.sequence;
    const { width, height } = frame;
    const d = this.device;
    const bytesPerRow = Math.ceil(width / 64) * 256;
    const size = bytesPerRow * height;
    const out = d.createTexture({ format: this.format, size: [width, height], usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    let read = this.spareImages.pop();
    if (read && read.size !== size) { read.destroy(); read = undefined; }
    read ??= d.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    this.pending++;
    try {
      const count = this.render(frame, out, opts, false);
      const encoder = d.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture: out }, { buffer: read, bytesPerRow }, [width, height]);
      d.queue.submit([encoder.finish()]);
      await Promise.all([count, read.mapAsync(GPUMapMode.READ)]);
      if (!this.dead && id > this.presented && width === this.surface.width && height === this.surface.height) {
        const pixels = new Uint8ClampedArray(read.getMappedRange());
        ctx.putImageData(new ImageData(pixels, bytesPerRow / 4, height), 0, 0, 0, 0, width, height);
        this.presented = id;
      }
    } finally {
      out.destroy();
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
        ? this.render(frame, this.context.getCurrentTexture(), opts, false)
        : this.present(this.context, frame, opts)).then(() => { this.surface.style.visibility = 'visible'; }, () => this.fail());
    } catch { this.fail(); }
  }

  async renderToPixels(frame: Frame, opts: DrawTarget & { transparent?: boolean } = {}) {
    const { width, height } = frame;
    const d = this.device;
    const out = d.createTexture({ format: this.format, size: [width, height], usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    const bytesPerRow = Math.ceil(width / 64) * 256;
    const read = d.createBuffer({ size: bytesPerRow * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    try {
      const done = this.render(frame, out, { ...opts, refined: true }, true);
      const encoder = d.createCommandEncoder();
      encoder.copyTextureToBuffer({ texture: out }, { buffer: read, bytesPerRow }, [width, height]);
      d.queue.submit([encoder.finish()]);
      await Promise.all([done, read.mapAsync(GPUMapMode.READ)]);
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
    if ('configure' in context) context.configure({ device, format, alphaMode: 'opaque' });
    surface.dataset.presentation = direct ? 'direct' : 'copy';
    const pipes = await compile(device, format);
    return new Spectrometer(surface, context, device, pipes, format, fallback);
  } catch (error) { device.destroy(); throw error; }
}
