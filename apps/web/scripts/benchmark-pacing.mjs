// Frame pacing of the real viewer, in the real page, under real input.
//
// benchmark-viewer.mjs times the renderer alone. This one opens a results page of the built application (served by the
// fake API), drags the scene round with the pointer or a finger for a set time and records what a person would feel:
// how often the browser offered a frame, how often the viewer drew one, how long each took from the start of its
// animation frame until the GPU had finished it, and how many reached the screen each second.
//
//   npm run build                      (or LIGANDRY_WEB_OUT=<dir> npx vite build --mode production)
//   node scripts/benchmark-pacing.mjs  > pacing.json
//
// Environment:
//   LIGANDRY_WEB_OUT      the built application to serve (default ../../ligandry/web)
//   LIGANDRY_ORIGIN       an origin that already serves it with the fake API (then nothing is started here)
//   FAKE_API_PORT         the port the fake API is started on (default: any free one, so that two runs never share a server)
//   LIGANDRY_PROFILE      desktop (1920x1080 @1), laptop (1440x900 @2), phone (390x844 @3, touch), tablet (820x1180 @2, touch)
//   LIGANDRY_RENDERER     webgpu (default) or webgl2
//   LIGANDRY_SCENE        backbone (default), probe, envelope or dots
//   LIGANDRY_FULLSCREEN   1 to measure the viewer in full screen
//   LIGANDRY_SECONDS      how long the drag lasts (default 20)
//   LIGANDRY_CPU          CPU slowdown factor applied through the DevTools protocol (default 1; 4 is a mid-range phone)
//   LIGANDRY_GPU_LOAD     milliseconds of unrelated GPU work injected into every frame (default 0): an emulation of a
//                         slower or shared GPU, never a measurement of one
//   LIGANDRY_GPU_PASSES   that work as a fixed number of passes, not timed on the spot: the same work for two builds
//                         compared on a GPU that other programs use meanwhile
//   LIGANDRY_GPU_SLOW     an emulation of a slower GPU (WebGPU only): so many steps of work of its own for every pixel of a
//                         frame, inside the frame's own commands. Unlike LIGANDRY_GPU_LOAD it shrinks with the picture, so
//                         it is the load that fewer pixels do cure. 1,000 steps were about half a millisecond for each
//                         million pixels on an RTX 4090 at full clock; LIGANDRY_GPU_CLOCK=1 reports what it came to
//   LIGANDRY_GPU_SLOW_SIZE  <width>x<height>: that work over a picture of a fixed size instead, which no change of the
//                         view's size shortens: how much of its own work a frame can carry here before frames are lost
//   LIGANDRY_PLAIN        1 to start the browser without --enable-unsafe-webgpu, where it offers WebGPU without it: the
//                         GPU's clock is then rounded as it is for any page (to about 0.07 ms in Chromium 156)
//   LIGANDRY_ANGLE        vulkan (default on Linux), or another ANGLE backend
//   LIGANDRY_HEADED       1 to run in a window
//   LIGANDRY_CHROMIUM     a Chromium binary other than Playwright's
//   LIGANDRY_RAW          1 to add every frame to the report with the moment it began, so that the seconds in which
//                         another program held the GPU can be told from the rest
//   LIGANDRY_GPU_CLOCK    1 to read the GPU's own clock for every batch of commands (WebGPU timestamp queries, where the
//                         browser offers them): how long the GPU worked on a frame, whenever the browser says it finished
//
// Nothing here changes the page: the recorder wraps requestAnimationFrame and the GPU queue from an init script. With
// LIGANDRY_GPU_CLOCK it also asks for a device that can write timestamps and adds two empty passes that write one before
// and one after each batch of commands.
//
// A shared machine shows in these numbers. Where Linux says so, the report's `host` block gives the time the processes of
// this run's control group, and of the whole machine, stood waiting for a CPU while frames were counted: a run in which
// that is more than a little is a measurement of the machine's other work, not of the viewer.
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const env = process.env;
const here = import.meta.dirname;
const profileName = env.LIGANDRY_PROFILE || 'desktop';
const PROFILES = {
  desktop: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, touch: false },
  laptop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, touch: false },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, touch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' },
  tablet: { viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, touch: true,
    userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' },
};
const profile = PROFILES[profileName];
if (!profile) throw Error('LIGANDRY_PROFILE must be one of ' + Object.keys(PROFILES).join(', '));
const renderer = env.LIGANDRY_RENDERER || 'webgpu';
const scene = env.LIGANDRY_SCENE || 'backbone';
const seconds = Number(env.LIGANDRY_SECONDS || 20);
const cpu = Number(env.LIGANDRY_CPU || 1);
const gpuLoad = Number(env.LIGANDRY_GPU_LOAD || 0);
const gpuPasses = Number(env.LIGANDRY_GPU_PASSES || 0);
const fullscreen = env.LIGANDRY_FULLSCREEN === '1';
const gpuClock = env.LIGANDRY_GPU_CLOCK === '1';
const gpuSlow = Number(env.LIGANDRY_GPU_SLOW || 0);
const gpuSlowSize = /^\d+x\d+$/.test(env.LIGANDRY_GPU_SLOW_SIZE || '') ? env.LIGANDRY_GPU_SLOW_SIZE.split('x').map(Number) : null;
const headless = env.LIGANDRY_HEADED !== '1';
const backend = env.LIGANDRY_ANGLE || 'vulkan';

// ---- the host -------------------------------------------------------------------------------------------------------
// Milliseconds that tasks stood ready and waiting for a CPU so far: in this process's control group, and on the machine.
const stalled = () => {
  const total = (path) => {
    try {
      return Number(/^some .*total=(\d+)/m.exec(readFileSync(path, 'utf8'))[1]) / 1000;
    } catch {
      return null;
    }
  };
  let group = null;
  try {
    group = /^0::(.+)$/m.exec(readFileSync('/proc/self/cgroup', 'utf8'))[1];
  } catch { /* not Linux, or not the unified hierarchy */ }
  return { group, own: group ? total(`/sys/fs/cgroup${group}/cpu.pressure`) : null, machine: total('/proc/pressure/cpu') };
};
// The processes this run started (the browser's among them), so that what other processes did to the GPU can be told apart.
const descendants = () => {
  try {
    const parent = new Map();
    for (const name of readdirSync('/proc')) {
      if (!/^\d+$/.test(name)) continue;
      try {
        const stat = readFileSync(`/proc/${name}/stat`, 'utf8');
        parent.set(Number(name), Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]));
      } catch { /* it has ended */ }
    }
    const mine = new Set([process.pid]);
    for (let grew = true; grew;) {
      grew = false;
      for (const [pid, from] of parent) if (mine.has(from) && !mine.has(pid)) grew = mine.add(pid) && true;
    }
    return [...mine];
  } catch {
    return null;
  }
};

// ---- the page under test -------------------------------------------------------------------------------------------
let server = null;
let origin = env.LIGANDRY_ORIGIN;
if (!origin) {
  // A port nobody listens on. A server that another run left there would answer for this one, with another build.
  const free = () => new Promise((done, fail) => {
    const probe = createServer().once('error', fail);
    probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
  });
  const port = Number(env.FAKE_API_PORT) || await free();
  origin = `http://127.0.0.1:${port}`;
  if (await fetch(`${origin}/api/health`).then((r) => r.ok, () => false)) throw Error(`another server already answers on ${origin}`);
  const out = resolve(env.LIGANDRY_WEB_OUT || resolve(here, '../../../ligandry/web'));
  server = spawn(process.execPath, ['fake-api/server.mjs', '--port', String(port), '--static', out], { cwd: resolve(here, '..'), stdio: 'ignore' });
  let gone = false;
  server.once('exit', () => { gone = true; });
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (gone) throw Error('the fake API could not start on ' + origin);
    try {
      if ((await fetch(`${origin}/api/health`)).ok) break;
    } catch { /* not listening yet */ }
    if (Date.now() > deadline) {
      server.kill('SIGKILL');
      throw Error('the fake API did not answer on ' + origin);
    }
    await new Promise((r) => setTimeout(r, 150));
  }
}

// ---- the recorder (runs in the page before any of its code) ---------------------------------------------------------
function recorder({ gpuLoad, gpuPasses, webgl, gpuClock, gpuSlow, gpuSlowSize }) {
  // The viewer asks for WebGPU wherever the browser offers it. A WebGL run hides the offer.
  if (webgl) Object.defineProperty(globalThis.Navigator.prototype, 'gpu', { get: () => undefined, configurable: true });
  const now = () => performance.now();
  const { document } = globalThis;
  const P = (globalThis.__pacing = { on: false, frames: [], submits: [], presents: [], reads: [], load: null, notes: [] });
  let current = null;          // the animation frame being run
  let stage = null;
  const drawn = () => {
    stage ??= document.querySelector('[data-viewer-stage]');
    return stage ? Number(stage.dataset.frame || 0) : 0;
  };

  // Every animation frame the browser offers, whether or not the viewer draws in it.
  const nativeRaf = globalThis.requestAnimationFrame.bind(globalThis);
  let scheduled = false;
  let queue = [];
  const cancelled = new Set();
  let nextId = 1;
  const pump = (stamp) => {
    scheduled = false;
    const run = queue;
    queue = [];
    const frame = { stamp, start: now(), end: 0, before: drawn(), after: 0, gl: null, glDone: null, scale: null };
    current = frame;
    for (const [id, callback] of run) {
      if (cancelled.delete(id)) continue;
      try { callback(stamp); } catch (error) { console.error(error); }
    }
    frame.end = now();
    frame.after = drawn();
    frame.scale = stage ? Number(stage.dataset.scale || 1) : null;
    current = null;
    if (P.on) {
      P.frames.push(frame);
      if (frame.after !== frame.before) fence(frame);
    }
    if (P.on || queue.length) schedule();
  };
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    nativeRaf(pump);
  };
  globalThis.requestAnimationFrame = (callback) => {
    const id = nextId++;
    queue.push([id, callback]);
    schedule();
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => { cancelled.add(id); };
  // Recording starts while the viewer is idle, so every picture can be paired with the frame that drew it. `mark` opens
  // the window that is counted, after the warm-up.
  P.start = () => { P.on = true; P.frames.length = P.submits.length = P.presents.length = P.reads.length = 0; P.mark = null; schedule(); };
  P.count = () => { P.mark = now(); };
  P.stop = () => { P.on = false; };

  // WebGL presents by itself at the end of the frame. A fence after the viewer's draw says when the GPU finished it.
  let glContext = null;
  const viewerGl = () => {
    if (glContext) return glContext;
    const canvas = stage?.querySelector('canvas');
    if (!canvas || stage.dataset.renderer !== 'webgl2') return null;
    glContext = canvas.getContext('webgl2');
    return glContext;
  };
  const channel = new MessageChannel();
  let polling = [];
  channel.port1.onmessage = () => {
    const t = now();
    polling = polling.filter(({ gl, sync, frame }) => {
      const status = gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (status === gl.SIGNALED || gl.isContextLost()) {
        frame.glDone = t;
        gl.deleteSync(sync);
        return false;
      }
      return t - frame.start < 400;
    });
    // One poll per millisecond is as fine as the answer needs to be, and leaves the main thread to the page.
    if (polling.length) setTimeout(() => channel.port2.postMessage(0), 1);
  };
  function fence(frame) {
    const gl = viewerGl();
    if (!gl) return;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!sync) return;
    gl.flush();
    frame.gl = true;
    polling.push({ gl, sync, frame });
    if (polling.length === 1) channel.port2.postMessage(0);
  }

  // WebGPU: when each batch of commands was handed to the queue and when the GPU had finished it, and every time a
  // picture was put on the canvas.
  if (globalThis.GPUQueue) {
    const { GPUQueue, GPUBuffer, GPUCanvasContext, GPUAdapter, GPUDevice, GPUCommandEncoder, GPUTexture, GPUBufferUsage, GPUTextureUsage, GPUMapMode } = globalThis;
    const mapAsync = GPUBuffer.prototype.mapAsync;
    const submit = GPUQueue.prototype.submit;
    GPUQueue.prototype.submit = function (...args) {
      const result = submit.apply(this, args);
      if (P.on && !this.__load) {
        const record = { t: now(), frame: current ? P.frames.length : -1, done: null, gpu: null };
        P.submits.push(record);
        this.onSubmittedWorkDone().then(() => { record.done = now(); }, () => {});
        // The GPU's own clock, read before the first and after the last command of each batch (see below).
        for (const batch of args[0] ?? []) {
          const stamps = batch.__stamps;
          if (!stamps) continue;
          mapAsync.call(stamps.read, GPUMapMode.READ).then(() => {
            const [from, to] = new BigUint64Array(stamps.read.getMappedRange());
            if (to > from) record.gpu = (record.gpu ?? 0) + Number(to - from) / 1e6;
            stamps.read.unmap();
            stamps.clock.spare.push(stamps.read);
          }, () => {});
        }
      }
      return result;
    };
    // The GPU's own clock. A timestamp can only be written at the edge of a pass, so an empty pass at each end of every
    // batch of commands writes one. The two are resolved and copied out inside the same batch: batches run in the order
    // they are handed over, so one pair of queries serves them all.
    if (gpuClock) {
      const requestDevice = GPUAdapter.prototype.requestDevice;
      GPUAdapter.prototype.requestDevice = function (descriptor = {}, ...rest) {
        if (!this.features.has('timestamp-query')) {
          P.notes.push('this adapter has no timestamp queries');
          return requestDevice.call(this, descriptor, ...rest);
        }
        return requestDevice.call(this, { ...descriptor, requiredFeatures: [...new Set([...(descriptor.requiredFeatures ?? []), 'timestamp-query'])] }, ...rest);
      };
      const createCommandEncoder = GPUDevice.prototype.createCommandEncoder;
      GPUDevice.prototype.createCommandEncoder = function (...args) {
        const encoder = createCommandEncoder.apply(this, args);
        encoder.__device = this;
        if (P.on && this.features.has('timestamp-query')) {
          const clock = (this.__clock ??= { device: this, spare: [], set: this.createQuerySet({ type: 'timestamp', count: 2 }),
            solved: this.createBuffer({ size: 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }) });
          encoder.__clock = clock;
          encoder.beginComputePass({ timestampWrites: { querySet: clock.set, beginningOfPassWriteIndex: 0 } }).end();
        }
        return encoder;
      };
      const finish = GPUCommandEncoder.prototype.finish;
      GPUCommandEncoder.prototype.finish = function (...args) {
        const clock = this.__clock;
        let read = null;
        if (clock) {
          this.beginComputePass({ timestampWrites: { querySet: clock.set, endOfPassWriteIndex: 1 } }).end();
          this.resolveQuerySet(clock.set, 0, 2, clock.solved, 0);
          read = clock.spare.pop() ?? clock.device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
          this.copyBufferToBuffer(clock.solved, 0, read, 0, 16);
        }
        const batch = finish.apply(this, args);
        if (read) batch.__stamps = { read, clock };
        return batch;
      };
    }
    // A slower GPU: a pass of its own over a picture the size of the canvas, before the pass that fills the canvas. It is
    // part of the frame's own commands and has as many pixels as the frame, so drawing the view smaller makes it shorter.
    if (gpuSlow > 0) {
      const createCommandEncoder = GPUDevice.prototype.createCommandEncoder;
      GPUDevice.prototype.createCommandEncoder = function (...args) {
        const encoder = createCommandEncoder.apply(this, args);
        encoder.__device = this;
        return encoder;
      };
      const createView = GPUTexture.prototype.createView;
      GPUTexture.prototype.createView = function (...args) {
        const view = createView.apply(this, args);
        if (this.__canvas) view.__size = [this.width, this.height];
        return view;
      };
      const burners = new WeakMap();
      const beginRenderPass = GPUCommandEncoder.prototype.beginRenderPass;
      GPUCommandEncoder.prototype.beginRenderPass = function (descriptor, ...rest) {
        const canvas = [...(descriptor.colorAttachments ?? [])][0]?.view?.__size;
        const size = canvas && canvas[0] > 1 ? (gpuSlowSize ?? canvas) : null;
        const device = this.__device;
        if (size && device) {
          let burner = burners.get(device);
          if (!burner) {
            const module = device.createShaderModule({ code: `
              @group(0) @binding(0) var<uniform> steps: u32;
              @vertex fn v(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f { return vec4f(f32(i32(i & 1u) * 4 - 1), f32(i32(i >> 1u) * 4 - 1), 0, 1); }
              @fragment fn f(@builtin(position) p: vec4f) -> @location(0) vec4f {
                var q = p.xy * 0.01; var a = 0.0;
                for (var i = 0u; i < steps; i++) { q = vec2f(sin(q.x * 1.7 + q.y), cos(q.y * 1.3 - q.x)); a += q.x * q.y; }
                return vec4f(fract(a), 0, 0, 1);
              }` });
            const pipeline = device.createRenderPipeline({ layout: 'auto', vertex: { module }, fragment: { module, targets: [{ format: 'rgba8unorm' }] } });
            const steps = device.createBuffer({ size: 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
            device.queue.writeBuffer(steps, 0, new Uint32Array([gpuSlow]));
            burner = { pipeline, group: device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: steps } }] }), targets: new Map() };
            burners.set(device, burner);
            P.slow = { steps: gpuSlow, size: gpuSlowSize };
          }
          const key = size.join('x');
          let target = burner.targets.get(key);
          if (!target) {
            if (burner.targets.size >= 8) {
              for (const old of burner.targets.values()) old.destroy();
              burner.targets.clear();
            }
            target = device.createTexture({ size, format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT });
            burner.targets.set(key, target);
          }
          const pass = beginRenderPass.call(this, { colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'discard' }] });
          pass.setPipeline(burner.pipeline);
          pass.setBindGroup(0, burner.group);
          pass.draw(3);
          pass.end();
        }
        return beginRenderPass.call(this, descriptor, ...rest);
      };
    }
    // The viewer reads its fragment counters back after every frame: when that answer came is what its pacer is told.
    GPUBuffer.prototype.mapAsync = function (...args) {
      const result = mapAsync.apply(this, args);
      if (P.on && current) {
        const record = { start: current.start, done: null };
        P.reads.push(record);
        result.then(() => { record.done = now(); }, () => {});
      }
      return result;
    };
    const getCurrentTexture = GPUCanvasContext.prototype.getCurrentTexture;
    GPUCanvasContext.prototype.getCurrentTexture = function (...args) {
      if (P.on && this.canvas.width > 1) P.presents.push({ t: now(), frame: current ? P.frames.length : -1, submit: P.submits.length });
      const texture = getCurrentTexture.apply(this, args);
      texture.__canvas = true;
      return texture;
    };
  }
  const { CanvasRenderingContext2D } = globalThis;
  const putImageData = CanvasRenderingContext2D.prototype.putImageData;
  CanvasRenderingContext2D.prototype.putImageData = function (...args) {
    if (P.on && this.canvas.dataset.presentation === 'copy') P.presents.push({ t: now(), frame: current ? P.frames.length : -1, submit: -1, copy: true });
    return putImageData.apply(this, args);
  };

  // An emulation of a slower or shared GPU: unrelated work of a set length in every frame, on a context of its own.
  if (gpuLoad > 0) {
    const start = () => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1024;
      const gl = canvas.getContext('webgl2', { antialias: false, powerPreference: 'high-performance' });
      if (!gl) return P.notes.push('no context for the GPU load');
      const shader = (type, source) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, source);
        gl.compileShader(s);
        return s;
      };
      const program = gl.createProgram();
      gl.attachShader(program, shader(gl.VERTEX_SHADER, '#version 300 es\nvoid main(){vec2 p=vec2(float((gl_VertexID<<1)&2),float(gl_VertexID&2));gl_Position=vec4(p*2.-1.,0.,1.);}'));
      gl.attachShader(program, shader(gl.FRAGMENT_SHADER, '#version 300 es\nprecision highp float;uniform float uSeed;out vec4 o;void main(){vec2 p=gl_FragCoord.xy*.01+uSeed;float a=0.;for(int i=0;i<160;i++){p=vec2(sin(p.x*1.7+p.y),cos(p.y*1.3-p.x));a+=p.x*p.y;}o=vec4(fract(a),0.,0.,1.);}'));
      gl.linkProgram(program);
      gl.useProgram(program);
      const seed = gl.getUniformLocation(program, 'uSeed');
      const pixel = new Uint8Array(4);
      // How long one pass takes here, so that the number asked for is in milliseconds whatever the GPU.
      const time = (passes) => {
        const t = now();
        for (let i = 0; i < passes; i++) { gl.uniform1f(seed, i); gl.drawArrays(gl.TRIANGLES, 0, 3); }
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        return now() - t;
      };
      time(4);
      const one = Math.max(0.02, (time(40) - time(8)) / 32);
      const passes = gpuPasses || Math.max(1, Math.round(gpuLoad / one));
      P.load = { askedMs: gpuLoad, passMs: +one.toFixed(3), passes, fixed: gpuPasses > 0 };
      const tick = () => {
        for (let i = 0; i < passes; i++) { gl.uniform1f(seed, i); gl.drawArrays(gl.TRIANGLES, 0, 3); }
        gl.flush();
        nativeRaf(tick);
      };
      nativeRaf(tick);
    };
    globalThis.addEventListener('DOMContentLoaded', start, { once: true });
  }
}

// ---- the browser -----------------------------------------------------------------------------------------------------
const vulkan = ['--enable-features=Vulkan', ...(headless ? ['--disable-vulkan-surface', '--disable-features=VulkanFromANGLE'] : [])];
const browser = await chromium.launch({
  executablePath: env.LIGANDRY_CHROMIUM,
  headless,
  args: [
    '--enable-gpu', '--ignore-gpu-blocklist', '--no-sandbox',
    ...(renderer === 'webgpu' && env.LIGANDRY_PLAIN !== '1' ? ['--enable-unsafe-webgpu'] : []),
    '--use-gl=angle', '--use-angle=' + backend,
    ...(backend === 'vulkan' ? vulkan : []),
    ...(backend === 'swiftshader' ? ['--enable-unsafe-swiftshader'] : []),
  ],
});
const quantile = (values, q) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return +sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1))].toFixed(2);
};
try {
  const context = await browser.newContext({
    viewport: profile.viewport, deviceScaleFactor: profile.deviceScaleFactor, hasTouch: profile.touch, isMobile: profile.touch,
    ...(profile.userAgent ? { userAgent: profile.userAgent } : {}), colorScheme: 'dark',
  });
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (error) => problems.push(String(error).slice(0, 300)));
  page.on('console', (msg) => { if (msg.type() === 'error' && !/Failed to load resource/.test(msg.text())) problems.push(msg.text().slice(0, 300)); });
  await page.addInitScript(recorder, { gpuLoad, gpuPasses, webgl: renderer !== 'webgpu', gpuClock, gpuSlow, gpuSlowSize });
  const tr = readFileSync(resolve(here, '../../../ligandry/samples/tr.pdb'), 'utf8');
  await page.route('**/api/runs/*/receptor', (route) => route.fulfill({ status: 200, contentType: 'chemical/x-pdb', body: tr }));
  const token = Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('');
  const session = page.waitForResponse((r) => r.url().includes('/api/session') && r.request().method() === 'POST');
  await page.goto(`${origin}/screens/run-finished/results/benznidazole?state=ready#t=${token}`);
  await session;
  const stage = page.locator('[data-viewer-stage]');
  await stage.waitFor({ state: 'attached', timeout: 30_000 });
  await page.waitForFunction(() => globalThis.document.querySelector('[data-viewer-stage]')?.getAttribute('data-gl') === 'ready', null, { timeout: 60_000 });
  await page.locator('[data-viewer-summary]').filter({ hasText: /\d+ chains?, [\d,.]+ atoms/ }).waitFor({ timeout: 60_000 });
  // The WebGPU renderer takes over from WebGL once its pipelines are compiled.
  if (renderer === 'webgpu') await page.waitForFunction(() => globalThis.document.querySelector('[data-viewer-stage]')?.getAttribute('data-renderer') === 'webgpu', null, { timeout: 60_000 });
  await stage.scrollIntoViewIfNeeded();
  if (scene !== 'backbone') {
    await page.getByRole('button', { name: 'Surface', exact: true }).click();
    const names = { probe: 'Probe surface', envelope: 'van der Waals', dots: 'Contact dots' };
    await page.getByRole('radio', { name: names[scene] }).click();
    if (scene === 'probe') await page.locator('[data-probe-grid]').waitFor({ timeout: 120_000 });
    else await page.waitForTimeout(2500);
  }
  if (fullscreen) {
    await page.getByRole('button', { name: 'Full screen' }).click();
    await page.waitForFunction(() => globalThis.document.fullscreenElement !== null, null, { timeout: 10_000 });
  }
  await stage.scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  const device = await context.newCDPSession(page);
  if (cpu > 1) await device.send('Emulation.setCPUThrottlingRate', { rate: cpu });

  const box = await stage.locator('canvas').first().boundingBox();
  if (!box) throw Error('the viewer is not on screen');
  const cx = box.x + box.width / 2, cy = box.y + box.height * 0.55;
  const reach = Math.min(box.width, box.height) * 0.22;
  const at = (t) => ({ x: cx + reach * Math.cos(t * 2.1), y: cy + reach * 0.6 * Math.sin(t * 1.3) });
  const state = await stage.evaluate((el) => {
    const canvases = [...el.querySelectorAll('canvas')];
    return { renderer: el.dataset.renderer, presentation: canvases[1]?.dataset.presentation ?? null,
      css: [el.clientWidth, el.clientHeight], pixels: canvases.map((c) => [c.width, c.height]), dpr: globalThis.devicePixelRatio };
  });

  // Hold the scene and turn it: pointer events at four times the frame rate, as a mouse or a touch screen sends them.
  await page.evaluate(() => globalThis.__pacing.start());
  const begin = at(0);
  if (profile.touch) await device.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: begin.x, y: begin.y, id: 1 }] });
  else {
    await page.mouse.move(begin.x, begin.y);
    await page.mouse.down();
  }
  // A few frames to warm the pipelines and the governor before anything is counted.
  const warm = Date.now();
  while (Date.now() - warm < 1500) {
    const p = at((Date.now() - warm) / 1000);
    if (profile.touch) device.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: p.x, y: p.y, id: 1 }] }).catch(() => {});
    else device.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'left', buttons: 1 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 4));
  }
  await page.evaluate(() => globalThis.__pacing.count());
  const waited = stalled();
  const started = Date.now();
  while (Date.now() - started < seconds * 1000) {
    const p = at(1.5 + (Date.now() - started) / 1000);
    if (profile.touch) device.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: p.x, y: p.y, id: 1 }] }).catch(() => {});
    else device.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'left', buttons: 1 }).catch(() => {});
    await new Promise((r) => setTimeout(r, 4));
  }
  await page.evaluate(() => globalThis.__pacing.stop());
  const since = stalled();
  const counted = Date.now() - started;
  const pids = descendants();
  if (profile.touch) await device.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  else await page.mouse.up();
  await page.waitForTimeout(600);
  if (cpu > 1) await device.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  const raw = await page.evaluate(() => {
    const { frames, submits, presents, reads, load, slow, notes, mark } = globalThis.__pacing;
    return { frames, submits, presents, reads, load, slow: slow ?? null, notes, mark, origin: globalThis.performance.timeOrigin };
  });
  const after = await stage.evaluate((el) => ({ renderer: el.dataset.renderer, scale: el.dataset.scale ?? null, pixels: [...el.querySelectorAll('canvas')].map((c) => [c.width, c.height]) }));

  // ---- what it means ----------------------------------------------------------------------------------------------
  const all = raw.frames;
  const mark = raw.mark ?? 0;
  const frames = all.filter((f) => f.start >= mark);
  const intervals = frames.slice(1).map((f, i) => f.stamp - frames[i].stamp);
  const elapsed = frames.length > 1 ? frames.at(-1).stamp - frames[0].stamp : 0;
  const period = quantile(intervals, 0.5) ?? 16.67;
  const drew = frames.filter((f) => f.after !== f.before);
  const script = frames.map((f) => f.end - f.start);
  const scales = drew.map((f) => f.scale).filter((v) => v !== null);
  // The time one frame takes: from the start of its animation frame until the GPU has finished everything that puts it on
  // the screen. WebGPU: the presentation's own commands. WebGL: a fence after the draw.
  const times = [];
  const began = [];
  const shown = [];
  // The GPU's own time of the same frames (null where it was not read).
  const worked = [];
  let unpaired = 0;
  const gpu = state.renderer === 'webgpu' || after.renderer === 'webgpu';
  if (gpu) {
    // Commands sent from inside an animation frame draw a picture. Each picture put on the canvas belongs to the oldest
    // of them that the GPU had finished by then and that no later picture has passed.
    const renders = raw.submits.filter((s) => s.frame >= 0);
    let next = 0;
    for (const present of raw.presents) {
      let origin = null, done = null, own = null;
      if (present.frame >= 0) {
        // Drawn and put on the canvas inside the same animation frame.
        origin = all[present.frame];
        own = raw.submits.slice(present.submit).find((s) => s.frame === present.frame) ?? null;
        done = own?.done ?? null;
        while (next < renders.length && renders[next].frame <= present.frame) next++;
      } else {
        // Drawn in an animation frame and shown later. Pictures that were dropped on the way are passed over.
        let pick = -1;
        for (let i = next; i < renders.length && renders[i].t < present.t; i++) {
          if (renders[i].done !== null && renders[i].done <= present.t + 1.5) pick = i;
        }
        if (pick < 0 && next < renders.length && renders[next].t < present.t) pick = next;
        if (pick < 0) { unpaired++; continue; }
        next = pick + 1;
        origin = all[renders[pick].frame];
        own = renders[pick];
        done = present.copy ? present.t : (raw.submits[present.submit]?.done ?? null);
      }
      if (!origin || done === null) { unpaired++; continue; }
      if (present.t >= mark) {
        shown.push(present);
        times.push(done - origin.start);
        began.push(origin.start);
        worked.push(own?.gpu ?? null);
      }
    }
  } else {
    for (const f of drew) {
      shown.push({ t: f.start, frame: all.indexOf(f) });
      if (f.glDone === null) unpaired++;
      else {
        times.push(f.glDone - f.start);
        began.push(f.start);
      }
    }
  }
  // A display refresh shows one picture: of two put on the canvas before the same refresh only the later is seen. A
  // picture presented inside an animation frame goes out with that frame, one presented between two frames with the
  // next. The frames that count as shown are the refreshes that received a picture.
  const refreshes = new Map();
  let upcoming = 0;
  for (const p of shown) {
    let slot = p.frame;
    if (!(slot >= 0)) {
      while (upcoming < all.length && all[upcoming].start <= p.t) upcoming++;
      slot = upcoming;
    }
    if (!refreshes.has(slot)) refreshes.set(slot, all[slot]?.start ?? p.t);
  }
  const reached = [...refreshes.values()];
  // From handing a frame's commands to the queue until the GPU had finished them (the wait in the queue included).
  const work = gpu ? raw.submits.filter((s) => s.frame >= 0 && s.t >= mark && s.done !== null).map((s) => s.done - s.t) : [];
  const clocked = worked.filter((ms) => ms !== null);
  // From the start of an animation frame until the counters of the frame drawn in it had been read back.
  const read = raw.reads.filter((r) => r.start >= mark && r.done !== null).map((r) => r.done - r.start);
  const second = (list, stampOf) => {
    if (!frames.length) return [];
    const counts = new Map();
    for (const item of list) {
      const s = Math.floor((stampOf(item) - frames[0].start) / 1000);
      counts.set(s, (counts.get(s) ?? 0) + 1);
    }
    return Array.from({ length: Math.max(0, Math.floor(elapsed / 1000)) }, (_, s) => counts.get(s) ?? 0);
  };
  const perSecond = second(reached, (t) => t);
  const report = {
    profile: profileName, renderer: after.renderer, presentation: state.presentation, scene, fullscreen, seconds, cpuSlowdown: cpu,
    gpuLoad: raw.load, gpuSlow: raw.slow, headless, backend, browser: await page.evaluate(() => globalThis.navigator.userAgent),
    // Which build answered: the name of its entry script carries a digest of its contents.
    build: await page.evaluate(() => globalThis.document.querySelector('script[type="module"][src]')?.getAttribute('src')?.split('/').pop() ?? null),
    adapter: await page.evaluate(async () => {
      const adapter = await globalThis.navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
      const info = adapter?.info;
      return info ? { vendor: info.vendor, architecture: info.architecture, description: info.description, fallback: info.isFallbackAdapter } : null;
    }),
    stage: { css: state.css, dpr: state.dpr, pixelsBefore: state.pixels, pixelsAfter: after.pixels,
      // The share of each edge a frame in motion was drawn at (1 = every pixel of the settled picture).
      scale: { min: quantile(scales, 0), p50: quantile(scales, 0.5), max: quantile(scales, 1), last: scales.at(-1) ?? null } },
    display: { hz: +(1000 / period).toFixed(2), periodMs: +period.toFixed(2) },
    offered: { frames: frames.length, hz: elapsed ? +(1000 * (frames.length - 1) / elapsed).toFixed(2) : null, intervalP50Ms: quantile(intervals, 0.5), intervalP95Ms: quantile(intervals, 0.95),
      intervalP99Ms: quantile(intervals, 0.99), intervalMaxMs: quantile(intervals, 1), late: intervals.filter((ms) => ms > 1.5 * period).length },
    drawn: { frames: drew.length, perSecond: elapsed ? +(1000 * drew.length / elapsed).toFixed(2) : null },
    // `pictures` counts every picture put on the canvas, `frames` the display refreshes that received one.
    presented: { frames: reached.length, pictures: shown.length, perSecond: elapsed ? +(1000 * reached.length / elapsed).toFixed(2) : null,
      worstSecond: perSecond.length ? Math.min(...perSecond) : null, secondsBelow58: perSecond.filter((n) => n < 58).length },
    frameTime: { samples: times.length, p50Ms: quantile(times, 0.5), p95Ms: quantile(times, 0.95), p99Ms: quantile(times, 0.99), maxMs: quantile(times, 1), over16_7: times.filter((ms) => ms >= 16.7).length, unpaired },
    gpuWork: { samples: work.length, p50Ms: quantile(work, 0.5), p95Ms: quantile(work, 0.95), maxMs: quantile(work, 1) },
    // The GPU's own time over the commands of each shown frame, from its timestamps (LIGANDRY_GPU_CLOCK=1).
    gpuClock: gpuClock ? { samples: clocked.length, p50Ms: quantile(clocked, 0.5), p95Ms: quantile(clocked, 0.95), p99Ms: quantile(clocked, 0.99), maxMs: quantile(clocked, 1) } : null,
    countersRead: { samples: read.length, p50Ms: quantile(read, 0.5), p95Ms: quantile(read, 0.95), maxMs: quantile(read, 1) },
    script: { p50Ms: quantile(script, 0.5), p95Ms: quantile(script, 0.95), maxMs: quantile(script, 1) },
    // What stood waiting for a CPU while frames were counted (null where the system does not say).
    host: { group: since.group, pids, windowMs: counted,
      ownCpuWaitMs: since.own === null || waited.own === null ? null : +(since.own - waited.own).toFixed(1),
      machineCpuWaitMs: since.machine === null || waited.machine === null ? null : +(since.machine - waited.machine).toFixed(1) },
    problems, notes: raw.notes,
  };
  report.meets = {
    sixtyFps: report.presented.perSecond !== null && report.presented.perSecond >= Math.min(59.5, 0.99 * report.display.hz) && report.presented.secondsBelow58 === 0,
    p95Below16_7: report.frameTime.p95Ms !== null && report.frameTime.p95Ms < 16.7,
  };
  if (env.LIGANDRY_RAW === '1') {
    // Moments are milliseconds after the first counted frame, whose time on the wall clock is `epochMs`.
    const zero = frames[0]?.start ?? 0;
    const since = (list) => list.map((v) => +(v - zero).toFixed(1));
    report.raw = { epochMs: Math.round(raw.origin + zero), intervals: intervals.map((v) => +v.toFixed(2)), times: times.map((v) => +v.toFixed(2)),
      gpu: gpuClock ? worked.map((v) => (v === null ? null : +v.toFixed(2))) : undefined,
      beganAt: since(began), offeredAt: since(frames.map((f) => f.start)), scaleAt: frames.map((f) => f.scale), shownAt: since(reached), perSecond };
  }
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
  server?.kill('SIGTERM');
}
