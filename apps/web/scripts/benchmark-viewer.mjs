// Run with the local Vite dev server. Uses the same camera, scene builders and GPU synchronization as Doctor.
import { chromium } from 'playwright';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const backend = process.env.LIGANDRY_ANGLE;
const webgpu = process.env.LIGANDRY_RENDERER === 'webgpu';
const browser = await chromium.launch({
  executablePath: process.env.LIGANDRY_CHROMIUM,
  args: [
    '--enable-gpu', '--ignore-gpu-blocklist',
    ...(webgpu ? ['--enable-unsafe-webgpu'] : []),
    ...(backend ? ['--use-gl=angle', '--use-angle=' + backend] : []),
    ...(backend === 'vulkan' ? ['--enable-features=Vulkan', '--disable-vulkan-surface', '--disable-features=VulkanFromANGLE'] : []),
    ...(backend === 'swiftshader' ? ['--enable-unsafe-swiftshader'] : []),
  ],
});
try {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  page.on('console', (msg) => { if (/GL_|WebGL/.test(msg.text())) console.error(msg.text().slice(0, 240)); });
  const origin = process.env.LIGANDRY_DEV_ORIGIN ?? 'http://127.0.0.1:5173/';
  await page.goto(origin);
  await page.waitForTimeout(500);
  const pdb = readFileSync(resolve('../../ligandry/samples/tr.pdb'), 'utf8');
  const report = await page.evaluate(async ({ pdb, samples, preference, paced, webgpu, probe }) => {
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
    for (const [label, text] of [['helix', demoReceptorPdb()], ['medium', syntheticProteinPdb()], ['TR', pdb]]) {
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
      for (const [width, height] of [[640, 400], [1440, 900], [1920, 1080]]) {
        canvas.width = width;
        canvas.height = height;
        const viewport = { width, height };
        const distance = fitDistance(23, viewport);
        const times = [];
        const intervals = [];
        let previous = 0;
        const warmup = info.software ? 2 : 12;
        for (let i = -warmup; i < samples; i++) {
          if (paced) {
            const stamp = await new Promise((next) => globalThis.requestAnimationFrame(next));
            if (i >= 0) intervals.push(stamp - previous);
            previous = stamp;
          }
          const start = performance.now();
          const camera = { target: center, yaw: 0.4 + i * 0.025, pitch: 0.3, distance };
          geometry.draw(makeFrame({ camera, viewport, bounds, palette, layerAlpha, focusRadius: 23, section: probe ? 1 : 0, width, height, ratio: 1, box, dragging: true }));
          if (webgpu) await geometry.ready;
          else if (!paced) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
          if (lost) throw new Error('Device lost during measurement');
          if (i >= 0) times.push(performance.now() - start);
          if (!paced && i % 16 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
        }
        const glError = gl?.getError();
        if (gl && (glError !== gl.NO_ERROR || gl.isContextLost())) throw new Error([label, width, height, glError, gl.isContextLost()].join(' '));
        const ordered = [...times].sort((a, b) => a - b);
        const percentile = (p) => +ordered[Math.ceil(p * samples) - 1].toFixed(2);
        const cadence = paced ? {
          rafHz: +(1000 * intervals.length / intervals.reduce((a, b) => a + b)).toFixed(2),
          intervalP95Ms: +[...intervals].sort((a, b) => a - b)[Math.ceil(.95 * samples) - 1].toFixed(3),
          longFrames: intervals.filter((ms) => ms > 20).length,
          intervals,
        } : null;
        rows.push({ cadence, mesh, label, receptorAtoms: s.count, width, height, medianMs: percentile(.5), p95Ms: percentile(.95),
          framesPerDrawSecond: +(1000 * samples / times.reduce((a, b) => a + b)).toFixed(1), times });
      }
    }
    geometry.dispose();
    return { info, view: probe ? 'probe' : 'backbone', browser: navigator.userAgent, samples, preference, renderer: webgpu ? 'webgpu' : 'webgl2',
      mode: webgpu ? (paced ? 'animation-frame with GPU completion' : 'GPU completion') :
        (paced ? 'animation-frame (CPU submit)' : 'synchronized readback'), rows };
  }, { pdb, webgpu, probe: process.env.LIGANDRY_PROBE === '1', paced: process.env.LIGANDRY_PACED === '1', samples: Number(process.env.LIGANDRY_FRAMES || 120), preference: process.env.LIGANDRY_POWER || 'high-performance' });
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser.close();
}
