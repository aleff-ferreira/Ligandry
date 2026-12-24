// GPU integration check, run with Vite on localhost. Uses test primitives only.
// --enable-unsafe-webgpu is confined to this disposable Chromium process. LIGANDRY_PLAIN=1 leaves it out, where the
// browser offers WebGPU without it: the GPU's clock is then rounded as it is for any page.
// LIGANDRY_PRESENTATION=copy checks the path of a display that cannot take the device's swapchain.
import { chromium } from 'playwright';
const hardware = process.env.LIGANDRY_ANGLE === 'vulkan';
const headless = process.env.LIGANDRY_HEADED !== '1';
const vulkan = ['--enable-features=Vulkan', ...(headless ? ['--disable-vulkan-surface', '--disable-features=VulkanFromANGLE'] : [])];
const browser = await chromium.launch({
  executablePath: process.env.LIGANDRY_CHROMIUM,
  headless,
  args: [...(process.env.LIGANDRY_PLAIN === '1' ? [] : ['--enable-unsafe-webgpu']), '--enable-gpu', '--ignore-gpu-blocklist',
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
  const report = await page.evaluate(async ([hardware, copy]) => {
    if (copy) {
      // What such a display looks like to the page: a canvas with no WebGPU context to give.
      const getContext = globalThis.HTMLCanvasElement.prototype.getContext;
      globalThis.HTMLCanvasElement.prototype.getContext = function (type, ...rest) { return type === 'webgpu' ? null : getContext.call(this, type, ...rest); };
    }
    const { openBench } = await import('/src/shared/viewer/gpu/spectrometer.ts');
    const { FIRST, sampleOf, SETTLED } = await import('/src/shared/viewer/gpu/light.ts');
    const { buildPalette } = await import('/src/shared/viewer/palette.ts');
    const { makeFrame } = await import('/src/shared/viewer/gl/frame.ts');
    const { LAYER } = await import('/src/shared/viewer/scene.ts');
    const canvas = globalThis.document.createElement('canvas');
    let lost = 0;
    const renderer = await openBench(canvas, () => lost++, !hardware);
    if (!renderer) throw Error('WebGPU unavailable');
    try {
      const width = 65, height = 65;
      const palette = buildPalette(() => null, true);
      // Fully saturated primaries in forced-colour mode, seen through clear air, isolate blend maths.
      const { fog } = palette;
      palette.fog = 0;
      const colours = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      colours.forEach((value, i) => palette.data.set(value, (16 + i) * 3));
      palette.bg = [0, 0, 0];
      const layerAlpha = new Float32Array([1, 1, .5, .25, .125, .375, .25, .125, .5, .25]);
      const frame = makeFrame({ camera: { target: [0, 0, 0], distance: 30, yaw: 0, pitch: 0 },
        bounds: { center: [0, 0, 0], radius: 18 }, focusRadius: 12, layerAlpha, width, height,
        viewport: { width, height }, ratio: 1, palette, box: null, dragging: false });
      const ids = Array.from({ length: 16 }, (_, i) => i);
      const layer = i => 2 + i % 8;
      // Every picture of a settled frame has a ray of its own, up to 1.2 pixels from the middle of a pixel. All those of the
      // centre pixel meet a sphere of .9 whole, also the farthest.
      const scene = (order, opaque = -1, radius = .9) => {
        for (const id of ids) renderer.setPart(String(id), null);
        for (const i of order) renderer.setPart(String(i), {
          spheres: new Float32Array([0, 0, 8 - i, radius, 16 + i % 3, i === opaque ? LAYER.RECEPTOR : layer(i)]),
          ribbon: new Float32Array(), cylinders: new Float32Array(),
        });
      };
      // What the canvas says it was given of a settled frame, in order: the pictures its mean held, and whether it was the last.
      let told = [];
      const { progress } = renderer;
      renderer.progress = (done, last) => { told.push({ done, last }); progress.call(renderer, done, last); };
      // A settled frame that takes more than six seconds is content with fewer pictures, as happens in software. Its clock
      // stands still there, so that every one has them all and can be compared with another.
      if (!hardware) {
        const { settled } = renderer;
        renderer.settled = async (...args) => {
          performance.now = () => 0;
          try { return await settled.apply(renderer, args); } finally { delete performance.now; }
        };
      }
      // Waits for the settled frame asked for last. `ready` is its first appearance, `turn` its end.
      const settle = async () => {
        await renderer.ready;
        await renderer.turn;
        const { settled, pictures } = renderer.surface.dataset;
        if (settled !== 'true' || Number(pictures) !== SETTLED) throw Error('A settled frame ended after ' + pictures + ' of ' + SETTLED + ' pictures');
      };
      // Only ever more light: the first mean has smooth edges, every other one holds more pictures, and the last says so.
      const deepens = means => means.length > 0 && means[0].done >= FIRST
        && means.every(({ done, last }, i) => (!i || done > means[i - 1].done) && last === (i === means.length - 1));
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
      // unsuccessful pass must stay private, even on a direct swapchain,
      // and what is shown only ever gains light.
      renderer.target.grid = 1;
      const context = renderer.context;
      const direct = 'getCurrentTexture' in context;
      const method = direct ? 'getCurrentTexture' : 'putImageData';
      const publish = context[method].bind(context);
      let publications = 0;
      context[method] = (...args) => { publications++; return publish(...args); };
      told = [];
      renderer.draw(frame, { refined: true });
      await settle();
      delete context[method];
      if (lost) throw Error('Unexpected WebGPU error');
      const shown = told.map(({ done }) => done);
      if (!deepens(told) || publications !== told.length || renderer.target.grid <= 1) throw Error('Dense frame published ' + publications + ' times: ' + JSON.stringify(told));
      // A view at rest is finished: nothing more is asked of the GPU.
      const { queue } = renderer.device;
      const submit = queue.submit.bind(queue);
      let submissions = 0;
      queue.submit = (...args) => { submissions++; return submit(...args); };
      for (let i = 0; i < 12; i++) await new Promise(done => globalThis.requestAnimationFrame(done));
      if (submissions || publications !== told.length) throw Error('The GPU was given ' + submissions + ' more submissions after the settled frame');
      const readback = globalThis.document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      readback.drawImage(renderer.surface, 0, 0);
      const visible = Array.from(readback.getImageData(32, 32, 1, 1).data);
      check(visible, reference(ids));
      // A view in motion is drawn and shown by one submission, inside its animation frame: nothing comes back from
      // the GPU in between. So the GPU itself must hold back a picture whose fragments did not fit. The screen keeps
      // the last whole picture and the view is drawn again in smaller tiles.
      const motion = { shown: 0 };
      const screen = () => {
        const { width: w, height: h } = renderer.surface;
        readback.clearRect(0, 0, 300, 150);
        readback.drawImage(renderer.surface, 0, 0);
        return { w, h, data: readback.getImageData(0, 0, w, h).data };
      };
      const middle = shot => Array.from(shot.data.slice(4 * (shot.w * (shot.h >> 1) + (shot.w >> 1)), 4 * (shot.w * (shot.h >> 1) + (shot.w >> 1)) + 4));
      const same = (a, b) => a.w === b.w && a.h === b.h && a.data.every((byte, i) => byte === b.data[i]);
      context[method] = (...args) => { motion.shown++; return publish(...args); };
      // A frame in motion says what it cost, once, before it is ready: no more than the time the answer took.
      const costs = [];
      renderer.onCost = (ms, pixels) => costs.push({ ms, pixels, gpu: renderer.gpu });
      scene(short);
      const asked = performance.now();
      renderer.draw(frame);
      if (submissions !== 1) throw Error('A frame in motion took ' + submissions + ' submissions');
      delete queue.submit;
      if ('settled' in renderer.surface.dataset) throw Error('A frame in motion passes for a settled one');
      // Read in the task that drew it: this is what the single submission put on the canvas.
      const moving = direct ? screen() : null;
      await renderer.ready;
      const waited = performance.now() - asked;
      const sparse = screen();
      check(middle(sparse), reference(short));
      if (direct && !same(moving, sparse)) throw Error('A frame in motion was not shown by the submission that drew it');
      if (motion.shown !== 1) throw Error('A frame in motion was shown ' + motion.shown + ' times');
      if (costs.length !== 1 || costs[0].pixels !== width * height || !(costs[0].ms > 0 && costs[0].ms <= waited)) throw Error('Cost of a frame in motion: ' + JSON.stringify({ costs, waited }));
      // Sixteen layers over most of the view do not fit the storage undivided.
      scene(ids, -1, 9);
      renderer.target.grid = 1;
      motion.shown = 0;
      renderer.draw(frame);
      if (direct && !same(screen(), sparse)) throw Error('An incomplete frame in motion reached the screen');
      await renderer.ready;
      const crowded = screen();
      check(middle(crowded), reference(ids));
      motion.grid = renderer.target.grid;
      if (motion.grid <= 1 || motion.shown !== (direct ? 2 : 1)) throw Error('Dense frame in motion: ' + JSON.stringify(motion));
      // Divided, the next frame is whole in the submission that draws it, and the same picture.
      renderer.draw(frame);
      if (direct && !same(screen(), crowded)) throw Error('A divided frame in motion was not shown at once');
      await renderer.ready;
      if (!same(screen(), crowded)) throw Error('A frame in motion depends on the frame before it');
      // Twice the layers overflow the tiles that held sixteen. The verdict over all tiles holds the picture back again.
      const twice = ids.flatMap(i => [i, i + 16]);
      for (const i of ids) renderer.setPart(String(i + 16), {
        spheres: new Float32Array([0, 0, 7.5 - i, 9, 16 + (i + 16) % 3, layer(i + 16)]), ribbon: new Float32Array(), cylinders: new Float32Array(),
      });
      motion.shown = 0;
      renderer.draw(frame);
      if (direct && !same(screen(), crowded)) throw Error('An incomplete divided frame in motion reached the screen');
      await renderer.ready;
      const doubled = screen();
      check(middle(doubled), reference(twice));
      motion.finer = renderer.target.grid;
      if (motion.finer <= motion.grid || motion.shown !== (direct ? 2 : 1)) throw Error('Doubled frame in motion: ' + JSON.stringify(motion));
      // A view in motion may be drawn with fewer pixels than the picture on screen. Held back, it shows that picture at
      // its own size. The division carries over to the new size, so only a forced one overflows here.
      const small = makeFrame({ camera: { target: [0, 0, 0], distance: 30, yaw: 0, pitch: 0 },
        bounds: { center: [0, 0, 0], radius: 18 }, focusRadius: 12, layerAlpha, width: 49, height: 49,
        viewport: { width: 49, height: 49 }, ratio: 1, palette, box: null, dragging: false });
      renderer.draw(small);
      const carried = renderer.target.grid;
      await renderer.ready;
      const reduced = screen();
      check(middle(reduced), reference(twice));
      if (carried !== motion.finer || reduced.w !== 49 || reduced.h !== 49) throw Error('A smaller frame in motion: ' + JSON.stringify({ carried, w: reduced.w, h: reduced.h }));
      if (direct) {
        renderer.draw(frame);
        await renderer.ready;
        renderer.draw(small);
        await renderer.ready;
        renderer.target.grid = 1;
        scene(short);
        for (const i of ids) renderer.setPart(String(i + 16), null);
        renderer.draw(small);
        await renderer.ready;
        const before = screen();
        check(middle(before), reference(short));
        // The sparse picture is on screen at 49 pixels. A crowded frame at 65, undivided, is held back: the canvas
        // takes the new size and shows the sparse picture, enlarged.
        scene(ids, -1, 9);
        renderer.draw(frame);
        const enlarged = screen();
        await renderer.ready;
        if (enlarged.w !== 65 || middle(enlarged).some((v, i) => Math.abs(v - middle(before)[i]) > 2)) throw Error('Held picture at a new size: ' + JSON.stringify(middle(enlarged)));
        check(middle(screen()), reference(ids));
      }
      for (const i of ids) renderer.setPart(String(i + 16), null);
      // A window being resized asks for a settled picture in every frame, and each is handed to the GPU a few rays at a time.
      // The one in flight is shown once, the newest follows it, and the ones between are never begun.
      scene(short);
      const turned = yaw => makeFrame({ camera: { target: [0, 0, 0], distance: 30, yaw, pitch: 0 },
        bounds: { center: [0, 0, 0], radius: 18 }, focusRadius: 12, layerAlpha, width, height,
        viewport: { width, height }, ratio: 1, palette, box: null, dragging: false });
      renderer.draw(turned(0), { refined: true });
      await settle();
      motion.shown = 0;
      told = [];
      const began = renderer.sequence;
      renderer.draw(turned(.1), { refined: true });
      // Its first ray is with the GPU once the microtasks of this task have run.
      for (let i = 0; i < 4 && renderer.sequence === began; i++) await Promise.resolve();
      if (renderer.sequence !== began + 1) throw Error('The settled picture did not begin');
      for (const yaw of [.2, .3, .4]) renderer.draw(turned(yaw), { refined: true });
      await settle();
      const newest = screen();
      const [once, ...rest] = told;
      motion.begun = renderer.sequence - began;
      if (motion.begun !== 2 || once.done < FIRST || once.last || !deepens(rest) || motion.shown !== told.length) throw Error('Four settled pictures in a row: ' + JSON.stringify({ begun: motion.begun, shown: motion.shown, told }));
      renderer.draw(turned(.4), { refined: true });
      await settle();
      if (!same(screen(), newest)) throw Error('The newest settled picture is not the one left on screen');
      // A view that moves again ends the settled picture on its way, which never comes back over the frame in motion.
      renderer.draw(turned(.5), { refined: true });
      await renderer.ready;
      if (renderer.surface.dataset.settled !== 'false') throw Error('The settled picture was over before the view moved');
      told = [];
      renderer.draw(turned(.8));
      await renderer.ready;
      const moved = screen();
      await renderer.turn;
      if (told.length || same(moved, newest) || !same(screen(), moved)) throw Error('A settled picture came back over a frame in motion: ' + JSON.stringify(told));
      // The image of the view "as shown" is drawn off screen with the screen's backdrop. It is the settled picture
      // byte for byte, and it does not depend on what the canvas holds when it is asked for.
      const upright = pixels => {
        const data = new Uint8Array(pixels.length);
        for (let y = 0; y < height; y++) data.set(pixels.subarray(4 * width * (height - 1 - y), 4 * width * (height - y)), 4 * width * y);
        return { w: width, h: height, data };
      };
      const view = { ...turned(.4), palette: buildPalette(() => null, false) };
      renderer.draw(view, { refined: true });
      await settle();
      const settled = screen();
      renderer.draw({ ...view, width: 33, height: 33 });
      await renderer.ready;
      if (screen().w !== 33) throw Error('The frame in motion did not reach the canvas');
      if (!same(upright(await renderer.renderToPixels(view, { backdrop: true })), settled)) throw Error('The image as shown is not the settled picture');
      motion.backdrop = !same(upright(await renderer.renderToPixels(view)), settled);
      // An image asked for while a settled picture is on its way, with another waiting behind it, ends neither: the
      // screen is left with the newest one.
      renderer.draw(turned(.5), { refined: true });
      const first = renderer.sequence;
      for (let i = 0; i < 4 && renderer.sequence === first; i++) await Promise.resolve();
      const image = renderer.renderToPixels(turned(.6));
      renderer.draw(turned(.7), { refined: true });
      await image;
      await settle();
      const left = screen();
      renderer.draw(turned(.7), { refined: true });
      await settle();
      if (!same(screen(), left)) throw Error('An image ended the settled picture that waited behind another');
      delete context[method];
      delete motion.shown;
      if (lost) throw Error('Unexpected WebGPU error in motion');
      // The GPU's own clock, where the device has one and the frame goes straight to the canvas. Every frame in motion
      // is read. A million crowded pixels are more work between the two readings than four thousand sparse ones, and
      // the cost is that work, the hand-over and the 3 ms of the browser, unless the answer itself came sooner.
      const clock = { queries: !!renderer.clock };
      // The readings are resolved into a small buffer of their own. Chromium before 149 works over the whole buffer
      // they are resolved into and refuses a large one with an error, which this browser would not show.
      const resolved = [];
      const { resolveQuerySet } = globalThis.GPUCommandEncoder.prototype;
      globalThis.GPUCommandEncoder.prototype.resolveQuerySet = function (set, first, count, buffer, offset) {
        resolved.push(buffer.size);
        return resolveQuerySet.call(this, set, first, count, buffer, offset);
      };
      if (direct && renderer.clock) {
        const large = { ...frame, width: 1024, height: 1024 };
        const time = async (view, parts, radius) => {
          scene(parts, -1, radius);
          costs.length = 0;
          const began = performance.now();
          for (let i = 0; i < 8; i++) {
            renderer.draw(view);
            await renderer.ready;
          }
          const took = performance.now() - began;
          // The GPU cannot have worked on a frame for longer than the frame took to be answered, and the cost holds its work.
          if (costs.length < 8 || costs.some(({ ms, gpu }) => !(gpu >= 0 && ms >= gpu && ms <= took))) throw Error('Clock of a frame in motion: ' + JSON.stringify({ costs, took }));
          return Math.min(...costs.map(({ gpu }) => gpu));
        };
        clock.sparseMs = await time(frame, short, .4);
        clock.crowdedMs = await time(large, ids, 9);
        if (!(clock.crowdedMs > clock.sparseMs)) throw Error('The clock read no more work for a crowded picture: ' + JSON.stringify(clock));
        clock.resolvedInto = Math.max(...resolved);
        if (resolved.length < 16 || clock.resolvedInto > 256) throw Error('The readings were resolved into a buffer of ' + clock.resolvedInto + ' bytes');
        // Back to the settled picture that was on screen, so that what follows finds the storage and the set it left.
        scene(short);
        renderer.draw(turned(.7), { refined: true });
        await settle();
        if (lost) throw Error('Unexpected WebGPU error with the clock');
      } else if (costs.some(({ gpu }) => gpu !== undefined) || resolved.length) throw Error('A reading of a clock that is not there: ' + JSON.stringify({ costs, resolved }));
      globalThis.GPUCommandEncoder.prototype.resolveQuerySet = resolveQuerySet;
      renderer.onCost = undefined;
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
      // The settled frame reuses native-size buffers for all its subpixel rays: a few with a soft edge of half a
      // pixel, then the ones that light it, which have none. Compute the coverage of a centred sphere independently
      // from the angular distance of each ray to its centre. Compare transparent edge pixels too.
      const singleRadius = 4;
      scene([0], 0, singleRadius);
      const cutout = await renderer.renderToPixels(frame, { transparent: true });
      if (renderer.target.width !== width || renderer.target.height !== height) throw Error('Supersized intermediate');
      const distance = -(frame.view[14] + frame.view[10] * 8);
      const pixel = 2 * distance / (frame.proj[5] * height);
      const rays = Array.from({ length: SETTLED }, (_, i) => ({ offset: sampleOf(i < FIRST ? i : i - FIRST).pixel, edge: i < FIRST ? .5 : 1e-3 }));
      const clamp = x => Math.max(0, Math.min(1, x));
      let edgePixels = 0, maxEdgeError = 0;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        let alpha = 0;
        for (const { offset: [a, b], edge } of rays) {
          const u = ((x + .5 + a) * 2 / width - 1) / frame.proj[0];
          const v = ((y + .5 + b) * 2 / height - 1) / frame.proj[5];
          const q = u * u + v * v;
          const separation2 = distance * distance * q / (1 + q);
          alpha += clamp(.5 + (singleRadius ** 2 - separation2) / (2 * singleRadius * edge * pixel)) / SETTLED;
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
      // The farthest sphere, opaque, through the air this palette has.
      scene([15], 15);
      const forcedRed = centre(await renderer.renderToPixels({ ...frame, palette: { ...palette, fog } }));
      const info = renderer.device.adapterInfo;
      const summary = { vendor: info.vendor, architecture: info.architecture, presentation: renderer.surface.dataset.presentation,
        layers: ids.length, differentBytes, actual: centre(forward), expected: reference(ids), occluded, transparent: centre(png),
        dense: centre(dense), denseGrid, denseDifferentBytes, seamBytes, shown, visible, motion, clock, edgePixels, maxEdgeError, historyIndependent: true, forcedRed };
      renderer.device.destroy();
      for (let i = 0; i < 50 && !lost; i++) await new Promise(resolve => setTimeout(resolve, 20));
      if (lost !== 1) throw Error('Device loss did not trigger exactly one recovery');
      return { ...summary, deviceLossCallbacks: lost };
    } finally { renderer.dispose(); }
  }, [hardware, process.env.LIGANDRY_PRESENTATION === 'copy']);
  console.log(JSON.stringify(report, null, 2));
  // Under forced colours the person chose the colour, so nothing changes it: no light, and no air. Judged last, when everything else has been told.
  if (report.forcedRed.join() !== '255,0,0,255') throw Error('Forced colours: pure red was drawn as ' + report.forcedRed);
} finally { await browser.close(); }
