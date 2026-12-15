// GPU integration check, run with Vite on localhost. Uses test primitives only.
// --enable-unsafe-webgpu is confined to this disposable Chromium process.
import { chromium } from 'playwright';
const hardware = process.env.LIGANDRY_ANGLE === 'vulkan';
const browser = await chromium.launch({
  executablePath: process.env.LIGANDRY_CHROMIUM,
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist',
    ...(hardware ? ['--use-gl=angle', '--use-angle=vulkan', '--enable-features=Vulkan', '--disable-vulkan-surface', '--disable-features=VulkanFromANGLE']
      : ['--enable-unsafe-swiftshader'])],
});
try {
  const page = await browser.newPage();
  page.on('console', msg => { if (msg.type() === 'warning' || msg.type() === 'error') console.error(msg.text()); });
  await page.goto(process.env.LIGANDRY_DEV_ORIGIN || 'http://127.0.0.1:5173/');
  await page.waitForTimeout(550);
  const report = await page.evaluate(async hardware => {
    const { openBench } = await import('/src/shared/viewer/gpu/spectrometer.ts');
    const { buildPalette } = await import('/src/shared/viewer/palette.ts');
    const { makeFrame } = await import('/src/shared/viewer/gl/frame.ts');
    const canvas = globalThis.document.createElement('canvas');
    let lost = 0;
    const renderer = await openBench(canvas, () => lost++, !hardware);
    if (!renderer) throw Error('WebGPU unavailable');
    try {
      const width = 65, height = 65;
      const palette = buildPalette(() => null, true);
      // Fully saturated primaries in forced-colour mode isolate blend maths.
      const colours = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      colours.forEach((value, i) => palette.data.set(value, (16 + i) * 3));
      palette.bg = [0, 0, 0];
      const layerAlpha = new Float32Array([1, 1, .5, .25, .125, .375, .25, .125, .5, .25]);
      const frame = makeFrame({ camera: { target: [0, 0, 0], distance: 30, yaw: 0, pitch: 0 },
        bounds: { center: [0, 0, 0], radius: 16 }, focusRadius: 12, layerAlpha, width, height,
        viewport: { width, height }, ratio: 1, palette, box: null, dragging: false });
      const ids = Array.from({ length: 16 }, (_, i) => i);
      const layer = i => 2 + i % 8;
      const scene = (order, opaque = -1) => {
        for (const id of ids) renderer.setPart(String(id), null);
        for (const i of order) renderer.setPart(String(i), {
          spheres: new Float32Array([0, 0, 8 - i, .4, 16 + i % 3, i === opaque ? 1 : layer(i)]),
          tube: new Float32Array(), cylinders: new Float32Array(),
        });
      };
      const centre = pixels => Array.from(pixels.slice(4 * 2112, 4 * 2113));
      const check = (actual, expected) => {
        if (actual.some((v, i) => Math.abs(v - expected[i]) > 1)) throw Error(JSON.stringify({ actual, expected }));
      };
      const encode = x => Math.round(255 * (x > 0.0031308 ? 1.055 * x ** (1 / 2.4) - .055 : 12.92 * x));
      const reference = (order, opaque = -1, alpha = false) => {
        let trans = 1;
        const rgb = [0, 0, 0];
        for (const i of order) {
          const a = i === opaque ? 1 : layerAlpha[layer(i)];
          rgb[i % 3] += trans * a;
          trans *= 1 - a;
        }
        return [...rgb.map(x => encode(alpha ? x / (1 - trans) : x)), alpha ? Math.round(255 * (1 - trans)) : 255];
      };
      scene(ids);
      const forward = await renderer.renderToPixels(frame);
      check(centre(forward), reference(ids));
      scene([...ids].reverse());
      const reversed = await renderer.renderToPixels(frame);
      const differentBytes = reversed.reduce((n, byte, i) => n + Number(byte !== forward[i]), 0);
      if (differentBytes) throw Error('Submission order changed ' + differentBytes + ' bytes');
      scene(ids, 3);
      const occluded = centre(await renderer.renderToPixels(frame));
      check(occluded, reference(ids, 3));
      const short = ids.slice(0, 3);
      scene(short);
      const png = await renderer.renderToPixels(frame, { transparent: true });
      check(centre(png), reference(short, -1, true));
      check(Array.from(png.slice(0, 4)), [0, 0, 0, 0]);
      renderer.draw(frame, { refined: true });
      await renderer.ready;
      if (lost) throw Error('Unexpected WebGPU error');
      const info = renderer.device.adapterInfo;
      const summary = { vendor: info.vendor, architecture: info.architecture, presentation: renderer.surface.dataset.presentation,
        layers: ids.length, differentBytes, actual: centre(forward), expected: reference(ids), occluded, transparent: centre(png) };
      renderer.device.destroy();
      for (let i = 0; i < 50 && !lost; i++) await new Promise(resolve => setTimeout(resolve, 20));
      if (lost !== 1) throw Error('Device loss did not trigger exactly one recovery');
      return { ...summary, deviceLossCallbacks: lost };
    } finally { renderer.dispose(); }
  }, hardware);
  console.log(JSON.stringify(report, null, 2));
} finally { await browser.close(); }
