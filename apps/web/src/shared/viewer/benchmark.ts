// Times the renderer on a protein-sized test scene (see browserCheck.ts). Everything that touches the browser is a
// dependency handed in, so a test can run the whole procedure against a stub and a fake clock: what is checked there is the
// procedure (warm-up, the median, the time budget, cleaning up), and what is measured in a browser is the browser's.
import { fitDistance, type CameraState } from './camera';
import type { ViewerBrowserReport } from './browserCheck';
import { demoLigandPdb, syntheticProteinPdb } from './fixtures';
import { makeFrame } from './gl/frame';
import { readRendererInfo } from './gl/info';
import { Renderer } from './gl/renderer';
import { parseColor } from './color';
import { buildPalette } from './palette';
import { buildPocket, buildPose, buildReceptor, LAYER, LAYER_COUNT, selectPocket } from './scene';
import { SLOT } from './palette';
import { parseStructure } from './structure';
import { themeColors } from '../theme';
import type { ViewerBox } from './types';

/** What the procedure needs from the browser. */
export interface BenchmarkDeps {
  createContext: () => WebGL2RenderingContext | null;
  /** Builds the test scene on the context; `draw(i)` draws frame i (the camera turns a little each time). */
  makeDrawer: (gl: WebGL2RenderingContext) => { atoms: number; draw: (index: number) => void; dispose: () => void };
  now: () => number;
  /** Waits for the GPU to finish what was drawn, so the time includes the GPU's work and not only the call. */
  settle: (gl: WebGL2RenderingContext) => void;
  yieldToBrowser: () => Promise<void>;
}

export interface BenchmarkOptions {
  frames?: number;
  warmup?: number;
  /** Stop timing after this long (software rendering can take seconds a frame); at least `minFrames` are still timed. */
  budgetMs?: number;
  minFrames?: number;
}

export function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

const SETTLE_PIXEL = new Uint8Array(4);

function syntheticDrawer(gl: WebGL2RenderingContext) {
  const protein = parseStructure(syntheticProteinPdb());
  const centre: [number, number, number] = [protein.bounds!.center[0], protein.bounds!.center[1], protein.bounds!.center[2]];
  const ligand = parseStructure(demoLigandPdb(centre));
  // What the viewer would draw in this browser: on a software rasteriser it builds a lighter ribbon and leaves out, for a frame in motion, what only
  // the eye at rest asks for. The test scene is made the same way, so the number the Doctor reports is the cost of the view as this browser has it.
  const soft = readRendererInfo(gl).software;
  const receptor = buildReceptor(protein, null, soft);
  const pose = buildPose(ligand, 'test', LAYER.POSE, SLOT.CARBON_POSE);
  const selected = selectPocket(protein, { ligand: ligand.xyz, box: null });
  const pocket = buildPocket(protein, selected.residues);
  const box: ViewerBox = { center: centre, size: [20, 18, 22] };

  const renderer = new Renderer(gl, soft);
  renderer.setPart('receptor', receptor.part);
  renderer.setPart('pocket', pocket);
  renderer.setPart('pose', pose.part);

  // The colours do not change what is timed; the dark theme's tokens are as good as any.
  const dark = themeColors.dark as unknown as Record<string, string>;
  const palette = buildPalette((name) => {
    const token = dark[name.replace(/^--/, '')];
    return token ? (parseColor(token)?.rgb ?? null) : null;
  }, false);
  const viewport = { width: 640, height: 400 };
  const bounds = { center: receptor.part.center, radius: receptor.part.radius };
  const layerAlpha = new Float32Array(LAYER_COUNT).fill(1);
  const focusRadius = Math.hypot(box.size[0], box.size[1], box.size[2]) / 2 + 6;
  const distance = fitDistance(focusRadius, viewport);

  return {
    atoms: protein.count + ligand.count,
    draw(index: number) {
      const camera: CameraState = { target: centre, yaw: 0.4 + index * 0.12, pitch: 0.3, distance };
      renderer.draw(makeFrame({ camera, viewport, bounds, palette, layerAlpha, focusRadius, width: viewport.width, height: viewport.height, ratio: 1, box, dragging: false }));
    },
    dispose: () => renderer.dispose(),
  };
}

export function browserDeps(): BenchmarkDeps {
  return {
    createContext: () => {
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 400;
      return canvas.getContext('webgl2', { antialias: true, alpha: false, depth: true, stencil: true, powerPreference: 'high-performance' });
    },
    makeDrawer: syntheticDrawer,
    now: () => performance.now(),
    settle: (gl) => gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, SETTLE_PIXEL),
    yieldToBrowser: () => new Promise((resolve) => setTimeout(resolve, 0)),
  };
}

export async function measureViewer(deps: BenchmarkDeps = browserDeps(), options: BenchmarkOptions = {}): Promise<ViewerBrowserReport> {
  const { frames = 30, warmup = 3, budgetMs = 8000, minFrames = 8 } = options;
  const gl = deps.createContext();
  if (!gl) return { webgl2: false, renderer: '', software: false, atoms: 0, frames: 0, medianMs: null };
  const info = readRendererInfo(gl);
  let drawer: ReturnType<BenchmarkDeps['makeDrawer']> | null = null;
  try {
    drawer = deps.makeDrawer(gl);
    const times: number[] = [];
    const started = deps.now();
    for (let i = 0; i < warmup + frames; i += 1) {
      const t0 = deps.now();
      drawer.draw(i);
      deps.settle(gl);
      const t1 = deps.now();
      if (i >= warmup) times.push(t1 - t0);
      // A software renderer can take seconds a frame: stop after the budget once there are enough frames for a median.
      if (times.length >= minFrames && t1 - started > budgetMs) break;
      await deps.yieldToBrowser();
    }
    return { webgl2: true, renderer: info.renderer, software: info.software, atoms: drawer.atoms, frames: times.length, medianMs: median(times) };
  } catch (error) {
    return { webgl2: true, renderer: info.renderer, software: info.software, atoms: 0, frames: 0, medianMs: null, reason: error instanceof Error ? error.message : String(error) };
  } finally {
    drawer?.dispose();
    // This context was made for the check alone: give it back now rather than leave it to the collector.
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
