// The 3D viewer in a real browser (UX_SPEC 4.2, 6.5, 8.8, 9.1): headless Chromium with SwiftShader gives WebGL 2, so the
// canvas is really drawn. The checks are on state and on what the person can see and do: the canvas is not blank, a handle
// drags and the numbers follow, the keys still work, a lost context shows the honest fallback and comes back, reduced
// motion cuts instead of tweening, and axe finds nothing serious.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { FAKE_ROOT } from '../../helpers/fake-api';
import { expectNoSeriousAxeViolations, signIn } from '../../helpers';
import { unexplainedDisabled } from '../plan/disabled';
import { installDouble } from '../plan/double';

const SCENARIO = { state: 'ready' } as const;
// The example protein of the product: 14,938 atoms, 2 chains (UX_SPEC 4.1).
const TR = readFileSync(resolve(FAKE_ROOT, '../../ligandry/samples/tr.pdb'), 'utf8');
const BOX = { center: [58.99, 58.47, 49.19] as [number, number, number], size: [30, 26.25, 26.25] as [number, number, number] };

const stage = (page: Page): Locator => page.locator('[data-viewer-stage]');

async function openPocket(page: Page): Promise<void> {
  await page.route('**/api/receptors/*/structure*', (route) => route.fulfill({ status: 200, contentType: 'chemical/x-pdb', body: TR }));
  await installDouble(page, {
    draft: {
      target: { receptor_id: 'tgt-tr' },
      pocket: { box: BOX, spacing: 0.375, padding: 4, source: { way: 'coordinates', detail: null }, pocket_id: null, reference_file_id: null },
      molecules: { library_id: 'lib-example', selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 42 },
    },
  });
  await signIn(page, '/screens/new/pocket', SCENARIO);
  await ready(page);
  // A viewer that is off screen draws nothing (UX_SPEC 9.2), so bring it into view before looking at it or pointing at it.
  await stage(page).scrollIntoViewIfNeeded();
  await settle(page);
}

/** The first frame is drawn and the camera has settled (the frame counter stops moving). */
async function ready(page: Page): Promise<void> {
  await expect(stage(page)).toHaveAttribute('data-gl', 'ready', { timeout: 30_000 });
  await settle(page);
}

/** Waits until no new frame has been drawn for a while. A software GL frame can take a third of a second, so "a while" is long. */
async function settle(page: Page, quietMs = 1500): Promise<number> {
  let last = Number((await stage(page).getAttribute('data-frame')) ?? '0');
  let since = Date.now();
  for (let i = 0; i < 120; i += 1) {
    await page.waitForTimeout(100);
    const now = Number((await stage(page).getAttribute('data-frame')) ?? '0');
    if (now !== last) {
      last = now;
      since = Date.now();
    } else if (Date.now() - since >= quietMs && now > 0) return now;
  }
  return last;
}

/**
 * Counts the animation frames the viewer has asked for and has not been given yet, for `atRest`. Call it before the page is opened.
 */
async function countFramesAsked(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const waiting = new Set<number>();
    const ask = window.requestAnimationFrame.bind(window);
    const cancel = window.cancelAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => {
      // Only the viewer's own frames count. The rest of the page animates on its own account.
      if (!/webgl-viewer|spectrometer|shared\/viewer\//.test(new Error().stack ?? '')) return ask(callback);
      const id = ask((now) => {
        waiting.delete(id);
        callback(now);
      });
      waiting.add(id);
      return id;
    };
    window.cancelAnimationFrame = (id) => {
      waiting.delete(id);
      cancel(id);
    };
    (window as unknown as { __viewerFramesAsked: () => number }).__viewerFramesAsked = () => waiting.size;
  });
}

/**
 * Waits until the viewer is at rest: it waits for no animation frame and has drawn none for a while. The quiet period of `settle`
 * alone does not say so on a slow runner. The frames of a glide drawn in software can come more than five seconds apart there,
 * while the glide's clock advances at most 50 ms a frame. The run of 2026-12-19 on `main` failed specs that way (frames drawn
 * after the "rest", a view still on its way Home after half a minute) on a runner that took about one and a half times as long for
 * the other specs as the one that had passed them the day before. Needs `countFramesAsked`.
 */
async function atRest(page: Page, quietMs = 1500): Promise<number> {
  const look = (): Promise<[number, number]> =>
    stage(page).evaluate((node) => [
      Number(node.getAttribute('data-frame') ?? '0'),
      (window as unknown as { __viewerFramesAsked: () => number }).__viewerFramesAsked(),
    ]);
  let [last] = await look();
  let since = Date.now();
  // A glide is some twenty frames. A spec has three minutes on CI, and a hang should still show soon on a development machine.
  const until = since + (process.env.CI ? 100_000 : 20_000);
  while (Date.now() < until) {
    await page.waitForTimeout(100);
    const [now, asked] = await look();
    if (now !== last || asked > 0) {
      last = now;
      since = Date.now();
    } else if (Date.now() - since >= quietMs && now > 0) return now;
  }
  return last;
}

/**
 * What the canvas shows: how many distinct colours, and how many pixels sit on an edge (a step of colour to the pixel on the
 * right). A blank stage has the faint graticule and a gradient, so almost no hard edges; atoms and tubes make thousands.
 */
async function inkOf(page: Page): Promise<{ colours: number; edges: number }> {
  const png = await page.locator('[data-viewer-stage] canvas').screenshot();
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const c = document.createElement('canvas');
    c.width = image.width;
    c.height = image.height;
    const ctx = c.getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    const seen = new Set<number>();
    let edges = 0;
    for (let y = 0; y < c.height; y += 1) {
      for (let x = 0; x < c.width; x += 1) {
        const i = (y * c.width + x) * 4;
        seen.add((data[i]! << 16) | (data[i + 1]! << 8) | data[i + 2]!);
        if (x + 1 < c.width) {
          const j = i + 4;
          if (Math.abs(data[i]! - data[j]!) + Math.abs(data[i + 1]! - data[j + 1]!) + Math.abs(data[i + 2]! - data[j + 2]!) > 45) edges += 1;
        }
      }
    }
    return { colours: seen.size, edges: edges / (c.width * c.height) };
  }, png.toString('base64'));
}

async function centre(locator: Locator): Promise<{ x: number; y: number }> {
  const box = await locator.boundingBox();
  if (!box) throw new Error('not on screen');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

async function sizeX(page: Page): Promise<number> {
  return Number.parseFloat((await page.getByLabel('Size X').inputValue()).replace(',', '.'));
}

test.describe('the 3D viewer on a dense display', () => {
  const viewport = { width: 393, height: 852 };
  test.use({ viewport, deviceScaleFactor: 3, reducedMotion: 'reduce' });

  test('the same CSS viewport follows the display scale, including a change without a resize event', async ({ page }) => {
    await signIn(page, '/screens/run-finished/results/benznidazole', SCENARIO);
    const host = stage(page);
    await host.scrollIntoViewIfNeeded();
    await ready(page);
    const device = await page.context().newCDPSession(page);
    const pixels = () => host.evaluate(el => {
      // The picture is on the WebGPU canvas once that renderer draws. The WebGL canvas under it is then idle at 1 × 1.
      const canvases = [...el.querySelectorAll('canvas')];
      const canvas = canvases.find(c => c.dataset.presentation && c.style.visibility === 'visible') ?? canvases[0]!;
      return [canvas.width, canvas.height];
    });
    const [width, height] = await host.evaluate(el => [el.clientWidth, el.clientHeight] as const);
    expect(width * height * 9).toBeLessThan(1920 * 1080);
    expect(await pixels()).toEqual([width * 3, height * 3]);
    for (const deviceScaleFactor of [1.5, 3]) {
      await device.send('Emulation.setDeviceMetricsOverride', { ...viewport, deviceScaleFactor, mobile: false });
      // The emulation protocol can change the scale silently. The next ordinary draw must still see it.
      await host.press('ArrowRight');
      await expect.poll(pixels).toEqual([Math.round(width * deviceScaleFactor), Math.round(height * deviceScaleFactor)]);
    }
    const rested = await settle(page, 450);
    await page.waitForTimeout(300);
    expect(Number(await host.getAttribute('data-frame'))).toBe(rested);
  });
});

test.describe('the 3D viewer', () => {
  test('AC-NEW.POCKET-02: the canvas draws the protein and the box, a handle drags and the numbers follow, Undo takes it back', async ({ page }) => {
    await openPocket(page);

    const ink = await inkOf(page);
    expect(ink.colours, 'a drawn canvas has many colours').toBeGreaterThan(40);
    expect(ink.edges, 'tubes and sticks make edges').toBeGreaterThan(0.004);

    // The box readout carries its units, and the numbers are the draft's.
    await expect(page.locator('[data-viewer-hud]')).toContainText('30.0 × 26.3 × 26.3 Å');
    await expect(page.locator('[data-viewer-scale]')).toBeVisible();

    // Drag the +X face handle along where its axis points on screen: the box grows by what the pointer travelled.
    const before = await sizeX(page);
    const from = await centre(page.locator('[data-handle="px"]'));
    const middle = await centre(page.locator('[data-handle="centre"]'));
    const length = Math.hypot(from.x - middle.x, from.y - middle.y);
    const ux = (from.x - middle.x) / length;
    const uy = (from.y - middle.y) / length;
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + ux * 24, from.y + uy * 24, { steps: 4 });
    await expect(page.locator('[data-viewer-stage]')).toHaveAttribute('data-dragging', 'true');
    await page.mouse.move(from.x + ux * 48, from.y + uy * 48, { steps: 4 });
    // The numbers follow the handle while it is still held (a live preview); the edit itself is one step, at release.
    await expect.poll(() => sizeX(page), { message: 'Size X follows the handle while it is dragged' }).toBeGreaterThan(before + 0.4);
    await expect(page.locator('[data-viewer-stage]')).toHaveAttribute('data-dragging', 'true');
    await page.mouse.up();
    await expect(page.locator('[data-viewer-stage]')).not.toHaveAttribute('data-dragging', 'true');
    await expect.poll(() => sizeX(page), { message: 'Size X keeps the value after release' }).toBeGreaterThan(before + 0.4);
    await expect(page.locator('[data-box-handle="px"]')).toHaveAttribute('aria-pressed', 'true');

    // One drag is one edit: one Undo restores the size.
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => sizeX(page)).toBeCloseTo(before, 1);

    expect(await unexplainedDisabled(page)).toEqual([]);
    await expectNoSeriousAxeViolations(page);
  });

  test('the keyboard still nudges the box from the handle buttons, and the canvas takes keys of its own', async ({ page }) => {
    await countFramesAsked(page);
    await openPocket(page);
    const x0 = Number.parseFloat((await page.getByLabel('Centre X').inputValue()).replace(',', '.'));
    await page.getByRole('button', { name: 'Centre', exact: true }).focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(async () => Number.parseFloat((await page.getByLabel('Centre X').inputValue()).replace(',', '.'))).toBeCloseTo(x0 + 0.5, 2);

    // The canvas region is one tab stop; the arrow keys orbit it, Home brings it back, Escape lets go.
    const region = stage(page);
    await region.focus();
    const axis = page.locator('[data-viewer-stage] svg line').first();
    const rest = await axis.getAttribute('x2');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => axis.getAttribute('x2'), { timeout: 30_000 }).not.toBe(rest);
    await settle(page);
    await page.keyboard.press('Home');
    // The way back is a glide, and it takes as long as its frames do.
    await atRest(page);
    await expect.poll(() => axis.getAttribute('x2'), { timeout: 30_000 }).toBe(rest);
    await page.keyboard.press('?');
    await expect(page.locator('[data-viewer-help]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-viewer-help]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(region).not.toBeFocused();
  });

  test('a mouse drag orbits and the wheel zooms, and the scale bar keeps its units', async ({ page }) => {
    await openPocket(page);
    const label = page.locator('[data-viewer-stage] canvas');
    const box = (await label.boundingBox())!;
    const scale = page.locator('[data-viewer-stage] [data-viewer-scale]').locator('xpath=preceding-sibling::span');
    const text0 = await scale.textContent();
    expect(text0).toMatch(/\d+(\.\d+)? Å/);
    const axis = page.locator('[data-viewer-stage] svg line').first();
    const rest = await axis.getAttribute('x2');
    // Away from the box handles, the readout and the toolbar: empty stage on the left.
    const startX = box.x + 40;
    const startY = box.y + box.height * 0.55;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX + 90, startY + 20, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => axis.getAttribute('x2'), { timeout: 30_000 }).not.toBe(rest);
    await settle(page);
    const widthBefore = (await page.locator('[data-viewer-scale]').boundingBox())!.width;
    for (let i = 0; i < 6; i += 1) await page.mouse.wheel(0, -240);
    await settle(page);
    const text1 = await scale.textContent();
    const widthAfter = (await page.locator('[data-viewer-scale]').boundingBox())!.width;
    expect(text1 !== text0 || widthAfter !== widthBefore, 'zooming changes the scale bar').toBe(true);
  });

  test('a lost graphics context shows the honest fallback and the view comes back when it is restored', async ({ page }) => {
    await openPocket(page);
    await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('[data-viewer-stage] canvas')!;
      const gl = canvas.getContext('webgl2')!;
      (window as unknown as { __lose: WEBGL_lose_context }).__lose = gl.getExtension('WEBGL_lose_context')!;
      (window as unknown as { __lose: WEBGL_lose_context }).__lose.loseContext();
    });
    await expect(page.locator('[data-viewer-fallback]')).toContainText('3D view needs WebGL 2');
    await page.evaluate(() => (window as unknown as { __lose: WEBGL_lose_context }).__lose.restoreContext());
    await expect(page.locator('[data-viewer-fallback]')).toHaveCount(0, { timeout: 30_000 });
    await ready(page);
    await settle(page);
    expect((await inkOf(page)).colours).toBeGreaterThan(40);
  });

  test('toggling the surface draws dots, and the toggle says it is on', async ({ page }) => {
    await countFramesAsked(page);
    await openPocket(page);
    const before = await inkOf(page);
    await page.getByRole('button', { name: 'Surface' }).click();
    await expect(page.getByRole('button', { name: 'Surface' })).toHaveAttribute('aria-pressed', 'true');
    // The surface fades in over some twenty frames. A page that draws them in software takes a second or two for each, and a screenshot
    // waits for frames of its own: it looks once the viewer is at rest, and does not ask for a picture of a stage that is still drawing.
    await atRest(page);
    await expect.poll(async () => (await inkOf(page)).edges, { timeout: 30_000 }).toBeGreaterThan(before.edges * 1.05);
    await page.getByText('van der Waals', { exact: true }).click();
    await expect(page.getByText('Heavy atoms at their van der Waals radii.', { exact: false })).toBeVisible();
    await page.getByText('Contact dots', { exact: true }).click();
    await expect(page.getByText('Heavy atoms at their van der Waals radii.', { exact: false })).toHaveCount(0);
  });

  test('leaving the viewer releases the WebGL box and the indexed surface before returning the context', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'gpu', { value: undefined });
      const prototype = WebGL2RenderingContext.prototype;
      const { createBuffer, deleteBuffer } = prototype;
      const buffers = new Set<WebGLBuffer>();
      (window as unknown as { __viewerBuffers: Set<WebGLBuffer> }).__viewerBuffers = buffers;
      prototype.createBuffer = function () {
        const buffer = createBuffer.call(this);
        if (buffer && this.canvas instanceof HTMLCanvasElement && this.canvas.closest('[data-viewer-stage]')) buffers.add(buffer);
        return buffer;
      };
      prototype.deleteBuffer = function (buffer) {
        if (buffer) buffers.delete(buffer);
        deleteBuffer.call(this, buffer);
      };
    });
    await openMolecule(page);
    const allocated = () => page.evaluate(() => (window as unknown as { __viewerBuffers: Set<WebGLBuffer> }).__viewerBuffers.size);
    await expect(stage(page)).toHaveAttribute('data-renderer', 'webgl2');
    await page.getByRole('button', { name: 'Surface', exact: true }).click();
    await page.getByRole('radio', { name: 'Probe surface' }).click();
    await expect(page.locator('[data-probe-grid]')).toBeVisible({ timeout: 30_000 });
    expect(await allocated()).toBeGreaterThan(8);
    await page.getByRole('link', { name: 'Results', exact: true }).first().click();
    // The surface fades in over several frames, and a page that is still drawing them in software takes the click late.
    await expect(stage(page)).toHaveCount(0, { timeout: 90_000 });
    await expect.poll(allocated).toBe(0);
  });

  test('the probe surface loads locally, stays idle and returns to the same pocket @forced-colors @light @motion', async ({ page }) => {
    const workers: string[] = [];
    page.on('worker', worker => workers.push(worker.url()));
    await countFramesAsked(page);
    await openMolecule(page);
    await page.getByRole('button', { name: 'Surface', exact: true }).click();
    await page.getByRole('radio', { name: 'Probe surface' }).click();
    const status = page.locator('[data-probe-grid]');
    await expect(status).toContainText('1.4 Å probe', { timeout: 30_000 });
    await expect(status).toHaveAttribute('data-probe-grid', '0.64');
    expect(workers.some(url => new URL(url).origin === new URL(page.url()).origin && url.includes('probe.worker'))).toBe(true);
    await stage(page).scrollIntoViewIfNeeded();
    // The surface fades in over several frames. The count of frames at rest is taken when the viewer waits for none.
    const last = await atRest(page);
    expect((await inkOf(page)).colours).toBeGreaterThan(2);
    await page.waitForTimeout(800);
    expect(Number(await stage(page).getAttribute('data-frame'))).toBe(last);
    await expectNoSeriousAxeViolations(page);
    await page.setViewportSize({ width: 390, height: 844 });
    const buttons = page.getByRole('radiogroup', { name: 'Receptor surface' });
    await buttons.scrollIntoViewIfNeeded();
    for (const option of await buttons.getByRole('radio').all()) {
      await expect(option).toBeInViewport({ ratio: 1 });
      expect(await option.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    }
    await page.getByRole('radio', { name: 'Contact dots' }).click();
    await expect(status).toHaveCount(0);
    await expect(page.getByText('Protein backbone', { exact: true })).toBeVisible();
  });

  test('under reduced motion a camera move is a cut: one frame, not a glide @motion', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openPocket(page);
    const region = stage(page);
    await region.focus();
    const frames = async () => Number((await region.getAttribute('data-frame')) ?? '0');
    const start = await frames();
    await page.keyboard.press('ArrowRight');
    await settle(page);
    expect((await frames()) - start, 'a cut draws one frame').toBeLessThanOrEqual(2);
  });

  test('a camera move glides when motion is allowed: several frames, then it rests', async ({ page }) => {
    await countFramesAsked(page);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await openPocket(page);
    const region = stage(page);
    await region.focus();
    const frames = async () => Number((await region.getAttribute('data-frame')) ?? '0');
    const start = await frames();
    await page.keyboard.press('ArrowRight');
    // A software frame on a loaded two-core runner can take longer than any quiet period, which would end the wait in the middle of the glide
    // (the replay of CI's conditions saw 7 frames at the first count and 10 after it, and the run of 2026-12-19 two more after five quiet
    // seconds): wait until the viewer waits for no frame, and then for a quiet that is long next to a frame there.
    const quiet = process.env.CI ? 5_000 : 1_500;
    await atRest(page, quiet);
    const used = (await frames()) - start;
    expect(used, 'a glide draws several frames').toBeGreaterThan(3);
    const rested = await frames();
    await page.waitForTimeout(quiet);
    expect(await frames(), 'an idle viewer draws nothing').toBe(rested);
  });

  test('under forced colours the scene is drawn in the system colours and the legend keeps its shapes and words @forced-colors', async ({ page }) => {
    await signIn(page, '/screens/run-finished/results/benznidazole', SCENARIO);
    await ready(page);
    await stage(page).scrollIntoViewIfNeeded();
    await settle(page);
    const ink = await inkOf(page);
    expect(ink.colours, 'the scene is drawn').toBeGreaterThan(8);
    expect(ink.edges, 'with edges').toBeGreaterThan(0.0005);
    await expect(page.locator('[data-viewer-legend]')).toContainText('Docked ligand');
    await expectNoSeriousAxeViolations(page);
  });

  test('the molecule page draws the pose over the receptor with its legend @light', async ({ page }) => {
    await signIn(page, '/screens/run-finished/results/benznidazole', SCENARIO);
    await ready(page);
    await expect(page.locator('[data-viewer-legend]')).toContainText('Docked ligand');
    const ink = await inkOf(page);
    expect(ink.colours).toBeGreaterThan(40);
    await expectNoSeriousAxeViolations(page);
  });
});

// ---- the tools of the second round: measuring, keyboard atoms, images, link, full screen, bond orders, renderer ---------------

/** Where the page is, and the molecule page opened with the example protein as its receptor. */
async function openMolecule(page: Page, receptor = true, route = '/screens/run-finished/results/benznidazole'): Promise<void> {
  if (receptor) await page.route('**/api/runs/*/receptor', (route) => route.fulfill({ status: 200, contentType: 'chemical/x-pdb', body: TR }));
  await signIn(page, route, SCENARIO);
  await ready(page);
  // The protein comes on its own request, after the pose, and the first time the viewer is given it the whole scene is framed again.
  // A spec that has turned the view by then finds it moved, and on a runner that draws in software the protein can arrive after the
  // quiet period of `settle` has passed. So wait for the viewer's own sentence about the protein it has built ("2 chains, 14,938
  // atoms."; the page writes a "plotted atoms" one from the file before that), and only then for the frames to stop.
  if (receptor) await expect(page.locator('[data-viewer-summary]')).toContainText(/\d+ chains?, [\d,]+ atoms\./, { timeout: 30_000 });
  await stage(page).scrollIntoViewIfNeeded();
  await settle(page);
}

const live = (page: Page): Locator => page.locator('[data-live-region="polite"]');

/** Whether this browser draws in software, by the same name the product reads. */
async function drawsInSoftware(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    const name = ext && gl ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
    return /swiftshader|llvmpipe|softpipe|lavapipe|microsoft basic render|\bwarp\b|software/i.test(name);
  });
}

test.describe('the 3D viewer: measuring and the keyboard', () => {
  test('three atoms picked from the keyboard make an angle: the ring, the readout in degrees, the words, and Escape clears', async ({ page }) => {
    await openMolecule(page);
    // The tool says what it measures; the default is a distance.
    await page.getByRole('button', { name: 'Measure' }).click();
    await page.getByRole('radio', { name: 'Angle' }).click();
    await expect(stage(page)).toHaveAttribute('data-measure', 'angle');
    await page.keyboard.press('Escape'); // closes the panel
    await stage(page).focus();
    for (let atom = 0; atom < 3; atom += 1) {
      await page.keyboard.press(']');
      await page.keyboard.press('Enter');
    }
    await expect(page.locator('[data-viewer-hud]')).toHaveText(/Angle \d+\.\d°$/, { timeout: 30_000 });
    // The pose is said by its label ("rank 1"), never by its id: the server's ids are a hash and a number (F217). The mock API gives
    // readable ids, so the label is what these two specs have to find in the sentence, and the id what they have to miss.
    await expect.poll(async () => (await live(page).textContent()) ?? '', { timeout: 30_000 }).toMatch(/^Angle \d+\.\d degrees at [A-Z][a-z]? \S+ rank 1, between [A-Z][a-z]? \S+ rank 1 and [A-Z][a-z]? \S+ rank 1\.$/);
    // Escape clears the picks and leaves the focus where it is; the readout goes.
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-viewer-hud]')).not.toContainText('Angle');                 // the box lines stay; the measurement goes
    await expect(stage(page)).toBeFocused();
    await expect.poll(async () => (await live(page).textContent()) ?? '').toBe('Selection cleared.');
  });

  test('two atoms make a distance in angstroms', async ({ page }) => {
    await openMolecule(page);
    await stage(page).focus();
    await page.keyboard.press(']');
    await page.keyboard.press('Enter');
    await page.keyboard.press(']');
    await page.keyboard.press(']');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-viewer-hud]')).toHaveText(/Distance \d+\.\d\d Å$/, { timeout: 30_000 });
  });

  test('the bracket keys walk the ligand first and then the pocket, say where they are, and wrap', async ({ page }) => {
    await openMolecule(page);
    await stage(page).focus();
    await page.keyboard.press(']');
    await expect.poll(async () => (await live(page).textContent()) ?? '', { timeout: 30_000 }).toMatch(/^Atom 1 of \d+: rank 1 · [A-Z][a-z]? \S+ · -?\d+\.\d\d, -?\d+\.\d\d, -?\d+\.\d\d Å$/);
    const total = Number(/of (\d+):/.exec((await live(page).textContent()) ?? '')![1]);
    expect(total).toBeGreaterThan(20);
    // The tooltip carries the same words next to the ringed atom, for anyone looking.
    await expect(page.locator('[data-viewer-tooltip]')).toBeVisible();
    // Back from the first wraps to the last, which is a pocket residue's atom, named with its residue, not the ligand's.
    await page.keyboard.press('[');
    await expect.poll(async () => (await live(page).textContent()) ?? '', { timeout: 30_000 }).toMatch(new RegExp(`^Atom ${total} of ${total}: [A-Z][a-z]? \\S+ · [A-Z]{3} \\d+ [A-Z] · -?\\d+\\.\\d\\d, -?\\d+\\.\\d\\d, -?\\d+\\.\\d\\d Å$`));
  });

  test('the key list names the atom keys', async ({ page }) => {
    await openMolecule(page, false);
    await stage(page).focus();
    await page.keyboard.press('?');
    const help = page.locator('[data-viewer-help]');
    await expect(help).toContainText('[ and ]: step to the previous or next atom');
    await expect(help).toContainText('Enter or M: add the ringed atom to the measurement');
  });
});

test.describe('the 3D viewer: images, link and full screen', () => {
  test.use({ permissions: ['clipboard-read', 'clipboard-write'] });

  /** Saves the image in a variant from the menu and returns the file's bytes. */
  async function save(page: Page, variant: string): Promise<{ name: string; bytes: Buffer }> {
    await page.getByRole('button', { name: 'Save image' }).click();
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 120_000 }), page.locator(`[data-snapshot="${variant}"]`).click()]);
    const path = await download.path();
    return { name: download.suggestedFilename(), bytes: readFileSync(path) };
  }

  type Variant = 'theme' | 'transparent' | 'white' | 'publication';

  /**
   * Reads the four saved images in the page and compares them with one another. The molecule fills the corners of this view,
   * so no corner is "empty"; what must hold is that the pictures agree: where the cut-out is opaque it has the colours of the
   * picture with the theme's background, where it is cut away the white picture is white, and only the publication image has
   * a scale bar.
   */
  async function facts(page: Page, files: Record<Variant, Buffer>): Promise<{
    size: Record<Variant, [number, number]>;
    minAlpha: Record<'theme' | 'white' | 'publication', number>;
    cutShare: number;
    opaquePixels: number;
    matteAgrees: number;
    whereCutIsWhite: number;
    darkRun: Record<'white' | 'publication', number>;
    publicationCorner: number[];
  }> {
    return page.evaluate(async (base64) => {
      const read = async (b64: string): Promise<{ width: number; height: number; data: Uint8ClampedArray }> => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], { type: 'image/png' }));
        const canvas = document.createElement('canvas');
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
        ctx.drawImage(bitmap, 0, 0);
        return { width: bitmap.width, height: bitmap.height, data: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data };
      };
      const theme = await read(base64.theme);
      const clear = await read(base64.transparent);
      const white = await read(base64.white);
      const pub = await read(base64.publication);
      const minAlpha = (img: { data: Uint8ClampedArray }): number => {
        let m = 255;
        for (let i = 3; i < img.data.length; i += 4) m = Math.min(m, img.data[i]!);
        return m;
      };
      let cut = 0;
      let opaque = 0;
      let agree = 0;
      let whiteOnCut = 0;
      let seen = 0;
      const n = clear.width * clear.height;
      for (let k = 0; k < n; k += 1) {
        const i = k * 4;
        const a = clear.data[i + 3]!;
        if (a <= 8) {
          cut += 1;
          if (white.data[i]! >= 248 && white.data[i + 1]! >= 248 && white.data[i + 2]! >= 248) whiteOnCut += 1;
        } else if (a === 255) {
          opaque += 1;
          if (Math.abs(clear.data[i]! - theme.data[i]!) <= 6 && Math.abs(clear.data[i + 1]! - theme.data[i + 1]!) <= 6 && Math.abs(clear.data[i + 2]! - theme.data[i + 2]!) <= 6) agree += 1;
        }
        seen += 1;
      }
      // The longest run of very dark pixels in a row near the bottom: a scale bar is a straight rule, a tube never is dark and straight.
      const run = (img: { width: number; height: number; data: Uint8ClampedArray }, rows: number): number => {
        let best = 0;
        for (let y = img.height - rows; y < img.height; y += 1) {
          let r = 0;
          for (let x = 0; x < img.width; x += 1) {
            const i = (y * img.width + x) * 4;
            if (Math.max(img.data[i]!, img.data[i + 1]!, img.data[i + 2]!) < 60) {
              r += 1;
              best = Math.max(best, r);
            } else r = 0;
          }
        }
        return best;
      };
      return {
        size: { theme: [theme.width, theme.height], transparent: [clear.width, clear.height], white: [white.width, white.height], publication: [pub.width, pub.height] },
        minAlpha: { theme: minAlpha(theme), white: minAlpha(white), publication: minAlpha(pub) },
        cutShare: cut / seen,
        opaquePixels: opaque,
        matteAgrees: opaque === 0 ? 0 : agree / opaque,
        whereCutIsWhite: cut === 0 ? 0 : whiteOnCut / cut,
        darkRun: { white: run(white, 60), publication: run(pub, 120) },
        publicationCorner: Array.from(pub.data.slice(0, 4)),
      };
    }, { theme: files.theme.toString('base64'), transparent: files.transparent.toString('base64'), white: files.white.toString('base64'), publication: files.publication.toString('base64') });
  }

  test('four images: the theme background, a cut-out, white, and a publication image with a scale bar and twice the pixels', async ({ page }) => {
    test.setTimeout(240_000);
    await openMolecule(page);
    const box = (await page.locator('[data-viewer-stage] canvas').boundingBox())!;
    const css: [number, number] = [Math.round(box.width), Math.round(box.height)];

    const theme = await save(page, 'theme');
    const transparent = await save(page, 'transparent');
    const white = await save(page, 'white');
    const publication = await save(page, 'publication');
    expect([theme.name, transparent.name, white.name, publication.name]).toEqual(['ligandry-3d-view.png', 'ligandry-3d-view-transparent.png', 'ligandry-3d-view-white.png', 'ligandry-3d-view-publication.png']);

    const f = await facts(page, { theme: theme.bytes, transparent: transparent.bytes, white: white.bytes, publication: publication.bytes });
    // As many pixels as the screen shows, and twice as many for the publication image.
    expect(f.size.theme).toEqual(css);
    expect(f.size.transparent).toEqual(css);
    expect(f.size.white).toEqual(css);
    expect(f.size.publication, 'twice the pixels of the screen').toEqual([css[0] * 2, css[1] * 2]);
    // The background-carrying images are opaque everywhere; the cut-out is cut away where nothing is drawn and not where something is.
    expect(f.minAlpha).toEqual({ theme: 255, white: 255, publication: 255 });
    expect(f.cutShare, 'much of the view is cut away').toBeGreaterThan(0.3);
    expect(f.opaquePixels, 'and the molecule is not').toBeGreaterThan(5000);
    expect(f.matteAgrees, 'what is opaque has the colours of the picture on the theme background').toBeGreaterThan(0.97);
    expect(f.whereCutIsWhite, 'what is cut away is white in the white picture').toBeGreaterThan(0.99);
    // The publication image is white all the way to its corner and carries a scale bar, drawn into it; the plain white one has none.
    expect(f.publicationCorner).toEqual([255, 255, 255, 255]);
    expect(f.darkRun.publication, 'a scale bar: a dark straight rule at the foot').toBeGreaterThan(120);
    expect(f.darkRun.white, 'and none on the plain white image').toBeLessThan(40);
    await expect.poll(async () => (await live(page).textContent()) ?? '').toBe('Image saved.');
  });

  test('copy link puts the address of the page on the clipboard and says so', async ({ page }) => {
    await openMolecule(page, false);
    await page.getByRole('button', { name: 'Copy link to this page (the camera is not included)' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(page.url());
    await expect.poll(async () => (await live(page).textContent()) ?? '').toBe('Link copied');
  });

  test('full screen takes the frame, the view follows its size, and the button says whether it is on', async ({ page }) => {
    await openMolecule(page, false);
    const supported = await page.evaluate(() => document.fullscreenEnabled);
    const button = page.getByRole('button', { name: 'Full screen' });
    if (!supported) {
      await expect(button, 'no button where the API is absent').toHaveCount(0);
      return;
    }
    const before = (await page.locator('[data-viewer-stage] canvas').boundingBox())!;
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.hasAttribute('data-viewer-frame') ?? false)).toBe(true);
    await expect.poll(async () => (await page.locator('[data-viewer-stage] canvas').boundingBox())!.height, { message: 'the view grows to the screen' }).toBeGreaterThan(before.height);
    await settle(page);
    expect((await inkOf(page)).colours, 'and is still drawn').toBeGreaterThan(40);
    await page.getByRole('button', { name: 'Full screen' }).click();
    await expect(page.getByRole('button', { name: 'Full screen' })).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
  });
});

test.describe('the 3D viewer: what it says about the file and the browser', () => {
  test('a pose file that states its bond orders is drawn with them, and the page says so', async ({ page }) => {
    await openMolecule(page, false);
    await expect(page.locator('[data-viewer-orders="stated"]')).toContainText('Double and triple bonds are drawn as two and three parallel sticks, aromatic bonds as a thick stick beside a thin one.');
  });

  test('the software line is shown exactly when this browser says it draws in software, with the renderer on request', async ({ page }) => {
    await openMolecule(page, false);
    const note = page.locator('[data-viewer-software]');
    if (await drawsInSoftware(page)) {
      await expect(note).toContainText('This browser draws 3D in software, so moving the view can be slow. Turn on hardware acceleration in the browser settings.');
      await note.getByText('Which renderer?').click();
      await expect(note.locator('[data-viewer-renderer]')).toContainText('This browser says it draws with:');
    } else {
      await expect(note).toHaveCount(0);
    }
  });

  test('the pose chosen is part of the address, so a copied link opens the same pose', async ({ page }) => {
    await signIn(page, '/screens/run-finished/results/benznidazole?pose=benznidazole-2', SCENARIO);
    await ready(page);
    expect(new URL(page.url()).searchParams.get('pose'), 'the address keeps the pose, whatever else is on it').toBe('benznidazole-2');
    await expect(page.locator('[data-viewer-legend]')).toContainText('Docked ligand: rank 2');
  });
});

test.describe('the Doctor: the 3D view in this browser', () => {
  test('the row is measured here, names the renderer, and says software when it is', async ({ page }) => {
    test.setTimeout(120_000);
    const requests: string[] = [];
    page.on('request', (r) => requests.push(new URL(r.url()).origin));
    await signIn(page, '/doctor', SCENARIO);
    const group = page.locator('[data-doctor-group="browser"]');
    await expect(group.getByRole('heading', { name: 'In this browser' })).toBeVisible();
    await expect(group).toContainText('Measured here, in this browser, from a test drawing. Nothing is sent anywhere.');
    await group.getByRole('button', { name: 'Check 3D in this browser' }).click();
    const row = group.locator('[data-check="browser-3d"]');
    await expect(row).not.toHaveAttribute('data-status', 'pending', { timeout: 90_000 });
    const software = await drawsInSoftware(page);
    await expect(row).toHaveAttribute('data-status', software ? 'note' : /ok|note/);
    await expect(row).toContainText('3D view in this browser');
    // The number is written with its thousands separator ("1,573 ms"): a runner that takes more than a second a frame says so.
    if (software) await expect(row).toContainText(/Works, but this browser draws in software \(about [\d,]+ ms per frame\)\. Turn on hardware acceleration in the browser settings\./);
    else await expect(row).toContainText(/Works/);
    // Nothing left this machine for the check: every request of the page went to the page's own origin.
    expect(new Set(requests.filter((o) => o.startsWith('http'))).size).toBe(1);
    await expectNoSeriousAxeViolations(page);
  });

  test('Check everything runs it too, and Show raw results lists what was measured', async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page, '/doctor', SCENARIO);
    await page.getByRole('button', { name: 'Check everything' }).first().click();
    const row = page.locator('[data-check="browser-3d"]');
    await expect(row).not.toHaveAttribute('data-status', 'pending', { timeout: 90_000 });
    await page.getByRole('button', { name: 'Show raw results' }).click();
    const details = page.locator('[data-row-details="browser-3d"]');
    await expect(details).toContainText('median_ms_per_frame');
    await expect(details).toContainText(/Source: Drew [\d,]+ atoms for \d+ frames on a canvas that is not shown/);
  });
});


/** How many pixels of the canvas differ between two screenshots of it (any channel by more than a visible step). */
async function pixelsChanged(page: Page, a: Buffer, b: Buffer): Promise<number> {
  return page.evaluate(
    async ([x, y]) => {
      const draw = async (base64: string) => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const c = document.createElement('canvas');
        c.width = image.width;
        c.height = image.height;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(0, 0, c.width, c.height).data;
      };
      const [da, db] = [await draw(x!), await draw(y!)];
      let n = 0;
      for (let i = 0; i < da.length; i += 4) if (Math.abs(da[i]! - db[i]!) > 24 || Math.abs(da[i + 1]! - db[i + 1]!) > 24 || Math.abs(da[i + 2]! - db[i + 2]!) > 24) n += 1;
      return n;
    },
    [a.toString('base64'), b.toString('base64')],
  );
}

test.describe('the 3D viewer: the audit\'s bond roles on the pose', () => {
  const canvasShot = (page: Page) => page.locator('[data-viewer-stage] canvas').screenshot();

  // These two compare pictures of the canvas, and what they are about is the roles, not the camera's motion. A glide of several frames can
  // end after the quiet period of `settle` on a runner that draws in software (the last frames then land after the first picture was
  // taken, and the pictures differ by the turn that was left), so the camera is asked to cut, as it does for a person who asked for less motion.
  test('are off until asked for, then drawn on the pose with a key whose entries are shapes and sentences, and hidden again', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openMolecule(page);
    await page.getByRole('button', { name: 'Focus pocket' }).click();                       // the docking box is drawn too: frame the molecule
    await settle(page);
    const button = page.getByRole('button', { name: 'Free and frozen bonds' });
    await expect(button).toBeEnabled();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('[data-viewer-role-key]')).toHaveCount(0);
    const off = await canvasShot(page);

    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => (await live(page).textContent()) ?? '').toContain('Bond roles shown.');
    const key = page.locator('[data-viewer-role-key]');
    await expect(key).toBeVisible();
    // The molecule of the example has five free bonds and one frozen by the amide; each role in the key is a drawn glyph and words.
    await expect(key.locator('[data-role]')).toHaveText(['Free bond: a thick sleeve with a collar', 'Frozen bond: a thin cross-bar']);
    await expect(key.locator('svg')).toHaveCount(2);
    await expect(page.locator('[data-viewer-roles]')).toContainText('The audit\'s plan for the molecule, drawn on the pose. It is not measured on this pose.');
    await expect(page.locator('[data-viewer-summary]')).toContainText('Marked on the pose from the audit: 5 free bonds and 1 frozen bond.');
    await settle(page);
    const on = await canvasShot(page);
    expect(await pixelsChanged(page, off, on), 'the canvas now carries the sleeves, barrels and bars').toBeGreaterThan(400);

    await button.click();
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('[data-viewer-role-key]')).toHaveCount(0);
    await settle(page);
    expect(await pixelsChanged(page, off, await canvasShot(page)), 'and hiding them gives the same picture back').toBeLessThan(60);
  });

  test('switching them does not move the camera the person has set, and the toggle is reachable and operable from the keyboard', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openMolecule(page);
    const region = page.getByRole('region', { name: /3D view of the structure/ });
    await region.focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await settle(page);
    const turned = await canvasShot(page);
    const button = page.getByRole('button', { name: 'Free and frozen bonds' });
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await settle(page);
    await page.keyboard.press('Space');
    await expect(button).toHaveAttribute('aria-pressed', 'false');
    await settle(page);
    expect(await pixelsChanged(page, turned, await canvasShot(page)), 'the view is where the person left it').toBeLessThan(60);
  });

  test('are disabled, with the server\'s reason in words, for a GNINA pose that chose its own bonds', async ({ page }) => {
    await openMolecule(page, true, '/screens/run-finished/results/benznidazole?pose=benznidazole-2');
    const button = page.getByRole('button', { name: 'Free and frozen bonds' });
    await expect(button).toBeDisabled();
    await expect(page.locator('[data-why-not]').filter({ hasText: 'GNINA read this molecule as an SDF and chose its own turning bonds' })).toBeVisible();
    expect(await unexplainedDisabled(page)).toEqual([]);
  });

  test('are disabled, with the server\'s reason in words, for a molecule that has no audit', async ({ page }) => {
    await openMolecule(page, true, '/screens/run-finished/results/muscone');
    await expect(page.getByRole('button', { name: 'Free and frozen bonds' })).toBeDisabled();
    await expect(page.locator('[data-why-not]').filter({ hasText: 'came as a PDBQT file from you' })).toBeVisible();
    expect(await unexplainedDisabled(page)).toEqual([]);
  });

  test('with them on, the page has no serious accessibility violation and sends nothing to another origin', async ({ page }) => {
    const origins = new Set<string>();
    page.on('request', (r) => origins.add(new URL(r.url()).origin));
    await openMolecule(page);
    await page.getByRole('button', { name: 'Free and frozen bonds' }).click();
    await expect(page.locator('[data-viewer-role-key]')).toBeVisible();
    await settle(page);
    await expectNoSeriousAxeViolations(page);
    expect([...origins].filter((o) => o !== new URL(page.url()).origin)).toEqual([]);
  });
});
