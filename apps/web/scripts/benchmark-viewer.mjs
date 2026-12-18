// Run with the local Vite dev server. Uses the same camera, scene builders and GPU synchronization as Doctor.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const backend = process.env.LIGANDRY_ANGLE;
const webgpu = process.env.LIGANDRY_RENDERER === 'webgpu';
const stream = process.env.LIGANDRY_STREAM === '1';
if (stream && (!webgpu || process.env.LIGANDRY_REFINED === '1')) throw Error('Streaming measures WebGPU interaction only');
const samples = Number(process.env.LIGANDRY_FRAMES || 120);
if (!Number.isSafeInteger(samples) || samples < 1) throw Error('LIGANDRY_FRAMES must be a positive integer');
const headless = process.env.LIGANDRY_HEADED !== '1';
const vulkan = ['--enable-features=Vulkan', ...(headless ? ['--disable-vulkan-surface', '--disable-features=VulkanFromANGLE'] : [])];
const browser = await chromium.launch({
  executablePath: process.env.LIGANDRY_CHROMIUM,
  headless,
  args: [
    '--enable-gpu', '--ignore-gpu-blocklist',
    ...(webgpu ? ['--enable-unsafe-webgpu'] : []),
    ...(backend ? ['--use-gl=angle', '--use-angle=' + backend] : []),
    ...(backend === 'vulkan' ? vulkan : []),
    ...(backend === 'swiftshader' ? ['--enable-unsafe-swiftshader'] : []),
  ],
});
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on('console', (msg) => { if (/GL_|WebGL/.test(msg.text())) console.error(msg.text().slice(0, 240)); });
  // Load only the renderer modules. The normal app shell connects to Vite
  // and a reload of unrelated generated assets can interrupt a long run.
  const fixture = new URL('/__viewer_test__', process.env.LIGANDRY_DEV_ORIGIN || 'http://127.0.0.1:5173/');
  await page.route(fixture.href, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto(fixture.href);
  // Let the empty document paint before creating the first GPU context.
  await page.evaluate(() => new Promise(done => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(done))));
  const pdb = readFileSync(resolve('../../ligandry/samples/tr.pdb'), 'utf8');
  const report = await page.evaluate(async ({ pdb, samples, preference, paced, webgpu, probe, refined, fullHD, stream }) => {
    const module = (name) => import('/src/shared/viewer/' + name + '.ts');
    const { Renderer } = await module('gl/renderer');
    const { readRendererInfo } = await module('gl/info');
    const { makeFrame } = await module('gl/frame');
    const { probeSurface } = await module('probe-surface');
    const { prepareProbe } = await module('probe-layer');
    const { parseStructure } = await module('structure');
    const { buildReceptor, buildPose, buildPocket, selectPocket, LAYER, LAYER_COUNT } = await module('scene');
    const { fitDistance } = await module('camera');
    const { buildPalette, SLOT } = await module('palette');
    const { demoLigandPdb, syntheticProteinPdb, demoReceptorPdb } = await module('fixtures');
    const canvas = globalThis.document.createElement('canvas');
    if (paced) {
      canvas.style.cssText = 'position:fixed;inset:0;z-index:2147483647';
      globalThis.document.body.appendChild(canvas);
    }
    const gl = webgpu ? null : canvas.getContext('webgl2', { alpha: false, antialias: true, stencil: true, powerPreference: preference });
    let lost = false;
    const geometry = webgpu
      ? await (await module('gpu/spectrometer')).openBench(canvas, () => { lost = true; }, false, preference)
      : gl && new Renderer(gl);
    if (!geometry) throw new Error('Requested renderer unavailable');
    const info = gl ? readRendererInfo(gl) : {
      vendor: geometry.device.adapterInfo.vendor, architecture: geometry.device.adapterInfo.architecture,
      presentation: geometry.surface.dataset.presentation, software: geometry.device.adapterInfo.isFallbackAdapter,
    };
    if (paced && webgpu) canvas.after(geometry.surface);
    const rows = [];
    const palette = buildPalette(() => null, false);
    const layerAlpha = new Float32Array(LAYER_COUNT).fill(1);
    const pixel = new Uint8Array(4);
    const models = fullHD ? [['TR', pdb]] : [['helix', demoReceptorPdb()], ['medium', syntheticProteinPdb()], ['TR', pdb]];
    const sizes = fullHD ? [[1920, 1080]] : [[640, 400], [1440, 900], [1920, 1080]];
    for (const [label, text] of models) {
      const s = parseStructure(text);
      const center = label === 'TR' ? [58.99, 58.47, 49.19] : s.bounds.center;
      const box = { center, size: [30, 26.25, 26.25] };
      const pose = parseStructure(demoLigandPdb(center));
      const receptor = buildReceptor(s).part;
      const pocket = selectPocket(s, { ligand: pose.xyz, box });
      const bounds = { center: receptor.center, radius: receptor.radius };
      let mesh = null;
      if (probe) {
        // Time just the same worker kernel. The render loop below includes
        // presentation but excludes mesh generation and the one-time upload.
        const start = performance.now();
        const surface = probeSurface(s);
        if (!surface) throw new Error('Probe unavailable for ' + label);
        mesh = { buildMs: +(performance.now() - start).toFixed(1), spacing: surface.spacing,
          vertices: surface.vertices.length / 6, triangles: surface.indices.length / 3 };
        geometry.setProbe(prepareProbe(surface));
      } else geometry.setPart('receptor', receptor);
      geometry.setPart('pocket', buildPocket(s, pocket.residues));
      geometry.setPart('pose', buildPose(pose, 'benchmark', LAYER.POSE, SLOT.CARBON_POSE).part);
      for (const [width, height] of sizes) {
        canvas.width = width;
        canvas.height = height;
        const viewport = { width, height };
        const distance = fitDistance(23, viewport);
        const times = [];
        const intervals = [];
        let previous = 0;
        const warmup = info.software ? 2 : 12;
        const first = webgpu ? geometry.sequence : 0;
        const outstanding = [];
        let seen = 0, changes = 0, throttled = 0;
        if (paced && webgpu) {
          geometry.surface.style.width = width + 'px';
          geometry.surface.style.height = height + 'px';
        }
        for (let i = -warmup; i < samples; i++) {
          if (paced) {
            const stamp = await new Promise((next) => globalThis.requestAnimationFrame(next));
            if (i >= 0) intervals.push(stamp - previous);
            previous = stamp;
          }
          if (stream && i >= 0) {
            // Count changes on animation frames. Multiple canvas writes
            // before the same callback represent one observable update.
            if (i > 0 && geometry.presented !== seen) changes++;
            seen = geometry.presented;
          }
          const watermark = webgpu ? geometry.sequence : 0;
          const start = performance.now();
          const camera = { target: center, yaw: 0.4 + i * 0.025, pitch: 0.3, distance };
          geometry.draw(makeFrame({ camera, viewport, bounds, palette, layerAlpha, focusRadius: 23, section: probe ? 1 : 0,
            width, height, ratio: 1, box, dragging: !refined }), { refined });
          if (stream && i >= 0) {
            const id = geometry.sequence;
            times.push(null);
            if (watermark === id) throttled++;
            else outstanding.push(geometry.ready.then(() => {
              // A direct swap chain is written by the submission that draws the frame, inside this animation
              // frame: this is the time until the GPU had finished it. Copy mode: until it was on the canvas,
              // unless a newer frame got there first.
              if (info.presentation === 'direct' ? geometry.presented >= id : geometry.presented === id) times[i] = performance.now() - start;
            }));
            if (lost) throw Error('Device lost during streaming measurement');
            continue;
          }
          if (webgpu) {
            await geometry.ready;
            // Copy mode has already mapped the completed frame. Direct
            // mode enqueues one last copy to the swap chain.
            if (info.presentation === 'direct') await geometry.device.queue.onSubmittedWorkDone();
            if (geometry.presented !== first + i + warmup + 1) throw Error('A frame did not reach the canvas');
          } else if (!paced) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          if (lost || gl?.isContextLost()) throw new Error(`Context lost during ${label} ${width}x${height} frame ${i}`);
          if (i >= 0) times.push(performance.now() - start);
          if (!paced && i % 16 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
        }
        if (stream) {
          await Promise.all(outstanding);
          await geometry.device.queue.onSubmittedWorkDone();
          if (lost) throw Error('Device lost during streaming measurement');
          if (geometry.presented !== seen) changes++;
        }
        const glError = gl?.getError();
        if (gl && (glError !== gl.NO_ERROR || gl.isContextLost())) throw new Error([label, width, height, glError, gl.isContextLost()].join(' '));
        const ordered = times.filter(ms => ms !== null).sort((a, b) => a - b);
        if (ordered.length === 0) throw Error('No frames reached the canvas');
        const percentile = (p) => +ordered[Math.ceil(p * ordered.length) - 1].toFixed(2);
        const cadence = paced ? {
          rafHz: +(1000 * intervals.length / intervals.reduce((a, b) => a + b)).toFixed(2),
          intervalP95Ms: +[...intervals].sort((a, b) => a - b)[Math.ceil(.95 * samples) - 1].toFixed(3),
          longFrames: intervals.filter((ms) => ms > 20).length,
          intervals,
        } : null;
        const verifiedPresentations = webgpu ? ordered.length : null;
        if (stream) {
          cadence.throttled = throttled;
          cadence.superseded = samples - throttled - ordered.length;
          cadence.updates = changes;
          cadence.updatesHz = +(1000 * changes / intervals.reduce((a, b) => a + b)).toFixed(2);
        }
        rows.push({ cadence, mesh, label, verifiedPresentations, receptorAtoms: s.count, width, height, medianMs: percentile(.5), p95Ms: percentile(.95),
          framesPerDrawSecond: stream ? null : +(1000 * samples / times.reduce((a, b) => a + b)).toFixed(1), times });
      }
    }
    geometry.dispose();
    return { info, quality: refined ? 'settled' : 'interactive', view: probe ? 'probe' : 'backbone', browser: navigator.userAgent, samples, preference, renderer: webgpu ? 'webgpu' : 'webgl2',
      mode: stream ? 'animation-frame to GPU completion, frames not awaited' : webgpu ? (paced ? 'animation-frame with GPU completion' : 'GPU completion') :
        (paced ? 'animation-frame (CPU submit)' : 'synchronized readback'), rows };
  }, { pdb, webgpu, samples, stream, probe: process.env.LIGANDRY_PROBE === '1', paced: stream || process.env.LIGANDRY_PACED === '1',
    refined: process.env.LIGANDRY_REFINED === '1', fullHD: process.env.LIGANDRY_TR_1080P === '1',
    preference: process.env.LIGANDRY_POWER || 'high-performance' });
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
