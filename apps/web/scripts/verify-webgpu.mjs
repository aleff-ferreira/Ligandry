// GPU integration check, run with Vite on localhost. Uses test primitives only.
// --enable-unsafe-webgpu is confined to this disposable Chromium process.
import { chromium } from 'playwright';
const hardware = process.env.LIGANDRY_ANGLE === 'vulkan';
const headless = process.env.LIGANDRY_HEADED !== '1';
const vulkan = ['--enable-features=Vulkan', ...(headless ? ['--disable-vulkan-surface', '--disable-features=VulkanFromANGLE'] : [])];
const browser = await chromium.launch({
  executablePath: process.env.LIGANDRY_CHROMIUM,
  headless,
  args: ['--enable-unsafe-webgpu', '--enable-gpu', '--ignore-gpu-blocklist',
    ...(hardware ? ['--use-gl=angle', '--use-angle=vulkan', ...vulkan]
      : ['--enable-unsafe-swiftshader'])],
});
try {
  const page = await browser.newPage();
  page.on('console', msg => { if (msg.type() === 'warning' || msg.type() === 'error') console.error(msg.text()); });
  // Load only the renderer modules. The normal app shell connects to Vite
  // and a reload of unrelated generated assets can interrupt a long run.
  const fixture = new URL('/__viewer_test__', process.env.LIGANDRY_DEV_ORIGIN || 'http://127.0.0.1:5173/');
  await page.route(fixture.href, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }));
  await page.goto(fixture.href);
  // Let the empty document paint before creating the first GPU context.
  await page.evaluate(() => new Promise(done => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(done))));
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
        bounds: { center: [0, 0, 0], radius: 18 }, focusRadius: 12, layerAlpha, width, height,
        viewport: { width, height }, ratio: 1, palette, box: null, dragging: false });
      const ids = Array.from({ length: 16 }, (_, i) => i);
      const layer = i => 2 + i % 8;
      const scene = (order, opaque = -1, radius = .4) => {
        for (const id of ids) renderer.setPart(String(id), null);
        for (const i of order) renderer.setPart(String(i), {
          spheres: new Float32Array([0, 0, 8 - i, radius, 16 + i % 3, i === opaque ? 1 : layer(i)]),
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
      // Cover a substantial fraction of the viewport with all layers. This
      // exceeds the shared list allocation even though no pixel needs more
      // than 16 fragments. Neither export may lose a layer at a tile seam.
      scene(ids, -1, 9);
      const dense = await renderer.renderToPixels(frame, { transparent: true });
      const denseGrid = renderer.target.grid;
      if (denseGrid <= 1) throw Error('Dense test did not exercise threshold recovery');
      check(centre(dense), reference(ids, -1, true));
      scene([...ids].reverse(), -1, 9);
      const denseReversed = await renderer.renderToPixels(frame, { transparent: true });
      const denseDifferentBytes = denseReversed.reduce((n, byte, i) => n + Number(byte !== dense[i]), 0);
      if (denseDifferentBytes) throw Error('Dense transparency changed ' + denseDifferentBytes + ' bytes');
      // Force the first visible frame through the overflow path. Each
      // unsuccessful pass must stay private, even on a direct swapchain.
      renderer.target.grid = 1;
      const context = renderer.context;
      const direct = 'getCurrentTexture' in context;
      const method = direct ? 'getCurrentTexture' : 'putImageData';
      const publish = context[method].bind(context);
      let publications = 0;
      context[method] = (...args) => { publications++; return publish(...args); };
      renderer.draw(frame, { refined: true });
      await renderer.ready;
      delete context[method];
      if (lost) throw Error('Unexpected WebGPU error');
      if (publications !== 1 || renderer.target.grid <= 1) throw Error('Dense frame published ' + publications + ' times');
      const readback = globalThis.document.createElement('canvas').getContext('2d');
      readback.drawImage(renderer.surface, 0, 0);
      const visible = Array.from(readback.getImageData(32, 32, 1, 1).data);
      check(visible, reference(ids));
      // The lit reference has an opaque depth discontinuity through the
      // centre. A tiled resolve must see the same neighbour normals and
      // shadows as the full frame. Compare every channel on an odd viewport.
      const shaded = { ...frame, palette: buildPalette(() => null, false) };
      scene([0, 3, 4], 3, 6);
      renderer.target.grid = 1;
      const lit = await renderer.renderToPixels(shaded);
      renderer.target.grid = 3;
      const split = await renderer.renderToPixels(shaded);
      const seamBytes = split.reduce((n, byte, i) => n + Number(byte !== lit[i]), 0);
      if (seamBytes) throw Error('Tile boundaries changed ' + seamBytes + ' bytes');
      // The settled frame reuses a native-size buffer for four subpixel rays.
      // Compute the coverage of a centred sphere independently from the angular
      // distance of each ray to its centre. Compare transparent edge pixels too.
      const singleRadius = 4;
      scene([0], 0, singleRadius);
      const cutout = await renderer.renderToPixels(frame, { transparent: true });
      if (renderer.target.width !== width || renderer.target.height !== height) throw Error('Supersized intermediate');
      const distance = -(frame.view[14] + frame.view[10] * 8);
      const footprint = distance / (frame.proj[5] * height);
      const clamp = x => Math.max(0, Math.min(1, x));
      let edgePixels = 0, maxEdgeError = 0;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        let alpha = 0;
        for (const [a, b] of [[-1,-3], [3,-1], [1,3], [-3,1]]) {
          const u = ((x + .5 + a / 8) * 2 / width - 1) / frame.proj[0];
          const v = ((y + .5 + b / 8) * 2 / height - 1) / frame.proj[5];
          const q = u * u + v * v;
          const separation2 = distance * distance * q / (1 + q);
          alpha += .25 * clamp(.5 + (singleRadius ** 2 - separation2) / (2 * singleRadius * footprint));
        }
        // renderToPixels follows the bottom-up WebGL readback contract.
        const at = 4 * (x + width * (height - 1 - y));
        maxEdgeError = Math.max(maxEdgeError, Math.abs(cutout[at + 3] - Math.round(255 * alpha)));
        if (alpha > .01 && alpha < .99) {
          edgePixels++;
          check(Array.from(cutout.slice(at, at + 3)), [255, 0, 0]);
        }
      }
      if (edgePixels < 32 || maxEdgeError > 1) throw Error('Sphere coverage ' + JSON.stringify({edgePixels, maxEdgeError}));
      scene([]);
      const cleared = await renderer.renderToPixels(frame, { transparent: true });
      if (cleared.some(Boolean)) throw Error('Past geometry present on the empty canvas');
      scene([0], 0, singleRadius);
      const repeated = await renderer.renderToPixels(frame, { transparent: true });
      if (repeated.some((b, i) => b !== cutout[i])) throw Error('Settled rendering depends on frame history');
      const info = renderer.device.adapterInfo;
      const summary = { vendor: info.vendor, architecture: info.architecture, presentation: renderer.surface.dataset.presentation,
        layers: ids.length, differentBytes, actual: centre(forward), expected: reference(ids), occluded, transparent: centre(png),
        dense: centre(dense), denseGrid, denseDifferentBytes, seamBytes, publications, visible, edgePixels, maxEdgeError, historyIndependent: true };
      renderer.device.destroy();
      for (let i = 0; i < 50 && !lost; i++) await new Promise(resolve => setTimeout(resolve, 20));
      if (lost !== 1) throw Error('Device loss did not trigger exactly one recovery');
      return { ...summary, deviceLossCallbacks: lost };
    } finally { renderer.dispose(); }
  }, hardware);
  console.log(JSON.stringify(report, null, 2));
} finally { await browser.close(); }
