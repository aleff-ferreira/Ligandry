// The controller against a recording renderer and a counted fake context (jsdom has no WebGL). What is checked is the logic
// around the GPU, not the pixels: what the controller asks the renderer to hold and when, what it says in words, and what it
// gives back to the page. What only a real context can show (an image target the GPU cannot make, a context the browser takes
// away) is left to the browser specs in e2e/specs/viewer. Time is faked, so a fade runs in frames this file steps by hand.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_BOX, demoLigandPdb, demoReceptorPdb } from './fixtures';
import { Pacer, pacers } from './pacing';
import { atomAt, parseStructure } from './structure';
import { formatDecimal } from '../lib';
import { vdistance } from './math';
import { LAYER } from './scene';
import { createGlViewer } from './webgl-viewer';
import type { GlViewer, StageElements, StageInput, ViewerPoseOverlay } from './types';

const gpu = vi.hoisted(() => ({
  parts: new Map<string, unknown>(),
  log: [] as string[],
  /** The GPU cannot make the target of an image: renderToPixels throws, as the real one does when the framebuffer is incomplete. */
  failImage: false,
  /** The renderer cannot be made (a shader that does not compile, a driver that refuses): its constructor throws, as the real one does. */
  failConstruct: false,
  failProbe: false,
  /** The GPU has room for the whole probe surface and not for the finer one beside it. */
  failFiner: false,
  /** Every frame the renderer was asked for: its pixels, and whether it was the settled picture. */
  draws: [] as { width: number; height: number; refined: boolean }[],
  /** How long the GPU says a frame in motion of so many pixels took (null: it says nothing). */
  cost: null as null | ((pixels: number) => number),
  /** What the page gets when it asks for the WebGPU renderer (null: the browser has none). */
  bench: null as null | ((fallback: () => void) => unknown),
  /** What the context says it draws with (the unmasked renderer), and whether each renderer made was told it is software. */
  renderer: '',
  made: [] as boolean[],
}));

vi.mock('./gpu/spectrometer', () => ({
  openBench: (_canvas: HTMLCanvasElement, fallback: () => void) => Promise.resolve(gpu.bench?.(fallback)),
}));

vi.mock('./gl/renderer', () => ({
  Renderer: class {
    readonly soft: boolean;
    constructor(_gl?: unknown, soft = false) {
      if (gpu.failConstruct) throw new Error('viewer: the shaders did not compile');
      this.soft = soft;
      gpu.made.push(soft);
    }
    maxTargetSize = 4096;
    setPart(id: string, data: unknown): void {
      gpu.log.push(`${id}:${data ? 'set' : 'null'}`);
      if (data) gpu.parts.set(id, data);
      else gpu.parts.delete(id);
    }
    setProbe(mesh: unknown): void {
      if (mesh && (gpu.failProbe || (gpu.failFiner && (mesh as { fine?: object }).fine))) throw new Error('Mesh allocation failed');
      this.setPart('probe', mesh);
    }
    setDots(): void {}
    appendDots(): void {}
    onCost?: (ms: number, pixels: number) => void;
    draw(frame: { width: number; height: number }, target: { refined?: boolean } = {}): void {
      gpu.draws.push({ width: frame.width, height: frame.height, refined: !!target.refined });
      if (gpu.cost && !target.refined) this.onCost?.(gpu.cost(frame.width * frame.height), frame.width * frame.height);
    }
    renderToPixels(): Uint8Array {
      if (gpu.failImage) throw new Error('viewer: the image target is not complete');
      return new Uint8Array(0);
    }
    dispose(): void {
      gpu.log.push('renderer:dispose');
    }
  },
}));

const RECEPTOR = demoReceptorPdb();
const LIGAND = demoLigandPdb();
const LIGAND_ELSEWHERE = demoLigandPdb([6.5, 6, 17]);

/** A pose id as the server writes it: a hash of the run, engine and molecule, then the pose number (runstore.result_key). */
const OPAQUE_ID = '4f2a9c01d3e7b8a2-1';
const OTHER_OPAQUE_ID = '9be01d44a7c3f5e0-2';
const OPAQUE_TOKEN = /[0-9a-f]{16}-\d+/;

interface Stage {
  viewer: GlViewer;
  host: HTMLElement;
  canvas: HTMLCanvasElement;
  tooltip: HTMLElement;
  /** The label on the contact of the residue in front. */
  contact: HTMLElement;
  /** What the scale bar says: how long a number of angstroms the bar stands for, which changes as the camera comes near. */
  scaleLabel: HTMLElement;
  hooks: { onBoxCommit: ReturnType<typeof vi.fn>; onLifecycle: ReturnType<typeof vi.fn>; onInfo: ReturnType<typeof vi.fn>; onSurface: ReturnType<typeof vi.fn>; onAnnounce: ReturnType<typeof vi.fn>; onHandleSelect: ReturnType<typeof vi.fn>; onRenderer: ReturnType<typeof vi.fn>; onResidueHover: ReturnType<typeof vi.fn>; onResidueClick: ReturnType<typeof vi.fn> };
  /** The sentences the live region was given, in order. */
  said: () => string[];
}

const frames = (milliseconds: number): void => {
  vi.advanceTimersByTime(milliseconds);
};

/** The contexts a canvas was given and the ones given back (`WEBGL_lose_context.loseContext`), counted across the stages of a test. */
const contexts = { created: 0, released: 0 };

function makeStage(width = 800, height = 600): Stage {
  const host = document.createElement('div');
  Object.defineProperty(host, 'clientWidth', { value: width, configurable: true });
  Object.defineProperty(host, 'clientHeight', { value: height, configurable: true });
  host.tabIndex = 0;
  document.body.appendChild(host);
  const canvas = document.createElement('canvas');
  // A canvas keeps the one context it was first asked for, as a browser's does; losing it is what `loseContext` does, and it tells
  // the canvas with an event, as the browser does.
  let gl: object | null = null;
  (canvas as unknown as { getContext: () => unknown }).getContext = () => {
    if (!gl) {
      contexts.created += 1;
      gl = {
        getExtension: (name: string) =>
          name === 'WEBGL_lose_context'
            ? {
                loseContext: () => {
                  contexts.released += 1;
                  canvas.dispatchEvent(new Event('webglcontextlost'));
                },
              }
            : name === 'WEBGL_debug_renderer_info' && gpu.renderer
              ? {}
              : null,
        getParameter: (pname: number) => (pname === 0x9246 ? gpu.renderer : ''),
        isContextLost: () => false,
      };
    }
    return gl;
  };
  host.appendChild(canvas);
  const span = () => document.createElement('span');
  const svg = (tag: 'line' | 'text') => document.createElementNS('http://www.w3.org/2000/svg', tag);
  const tooltip = span();
  const contact = span();
  const scaleLabel = span();
  const elements = {
    host,
    swatchRoot: host,
    canvas,
    handles: Object.fromEntries(['centre', 'px', 'nx', 'py', 'ny', 'pz', 'nz'].map((id) => [id, span()])),
    scaleBar: span(),
    scaleLabel,
    triad: { x: { line: svg('line'), label: svg('text') }, y: { line: svg('line'), label: svg('text') }, z: { line: svg('line'), label: svg('text') } },
    hud: span(),
    tooltip,
    contact,
  } as unknown as StageElements;
  const hooks = { onBoxCommit: vi.fn(), onLifecycle: vi.fn(), onInfo: vi.fn(), onSurface: vi.fn(), onAnnounce: vi.fn(), onHandleSelect: vi.fn(), onRenderer: vi.fn(), onResidueHover: vi.fn(), onResidueClick: vi.fn() };
  const viewer = createGlViewer({ elements, hooks });
  return { viewer, host, canvas, tooltip, contact, scaleLabel, hooks, said: () => hooks.onAnnounce.mock.calls.map((call) => String(call[0])) };
}

const input = (poses: ViewerPoseOverlay[], extra: Partial<StageInput> = {}): StageInput => ({
  structureText: RECEPTOR,
  poses,
  box: null,
  editable: false,
  cube: false,
  surface: false,
  activeHandle: 'centre',
  measure: 'distance',
  showRoles: false,
  ...extra,
});

const press = (host: HTMLElement, key: string): void => {
  host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
};

beforeEach(() => {
  gpu.parts.clear();
  gpu.log.length = 0;
  gpu.failImage = false;
  gpu.failConstruct = false;
  gpu.failProbe = false;
  gpu.failFiner = false;
  gpu.draws.length = 0;
  gpu.cost = null;
  gpu.bench = null;
  gpu.renderer = '';
  gpu.made.length = 0;
  // What one test's GPU could hold says nothing about the next one's.
  pacers.webgl2 = new Pacer();
  pacers.webgpu = new Pacer();
  contexts.created = 0;
  contexts.released = 0;
  vi.useFakeTimers();
});

afterEach(() => {
  document.body.replaceChildren();
});

describe('moving the viewer between displays', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('re-sizes a fixed CSS viewport, draws once per density change and stops listening when closed', () => {
    const original = window.matchMedia.bind(window);
    const queries: MediaQueryList[] = [];
    vi.spyOn(window, 'matchMedia').mockImplementation(query => {
      const list = original(query);
      if (query.startsWith('(resolution:')) {
        const events = new EventTarget();
        list.addEventListener = events.addEventListener.bind(events);
        list.removeEventListener = events.removeEventListener.bind(events);
        list.dispatchEvent = events.dispatchEvent.bind(events);
        queries.push(list);
      }
      return list;
    });
    vi.stubGlobal('devicePixelRatio', 3);
    const { viewer, canvas, host } = makeStage(325, 256);
    viewer.update(input([]));
    frames(400);
    expect([canvas.width, canvas.height]).toEqual([975, 768]);
    const frame = Number(host.dataset.frame);
    for (const [i, ratio] of [1.5, 3, 2, 3].entries()) {
      vi.stubGlobal('devicePixelRatio', ratio);
      queries[i]!.dispatchEvent(new Event('change'));
      frames(200);
      expect([canvas.width, canvas.height]).toEqual([Math.round(325 * ratio), 256 * ratio]);
      expect(Number(host.dataset.frame)).toBe(frame + i + 1);
      expect(queries[i + 1]!.media).toBe(`(resolution: ${ratio}dppx)`);
    }
    viewer.dispose();
    queries.at(-1)!.dispatchEvent(new Event('change'));
    expect(queries).toHaveLength(5);
  });

  it('bounds the additional pixels without shrinking an existing desktop render target', () => {
    vi.stubGlobal('devicePixelRatio', 4);
    for (const [width, height, expected] of [[320, 240, 1280], [960, 540, 1920], [1440, 900, 2880]] as const) {
      const { viewer, canvas } = makeStage(width, height);
      viewer.update(input([]));
      frames(300);
      expect(canvas.width).toBe(expected);
      viewer.dispose();
    }
  });
});

describe('a view in motion on a GPU that is short of time', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  /** Turns the scene with the keyboard for `count` frames: each press sets a goal the camera glides to. */
  const turn = (host: HTMLElement, count: number): void => {
    for (let i = 0; i < count; i += 1) {
      press(host, 'ArrowLeft');
      frames(16);
    }
  };

  it('draws every pixel while the frames are on time, in motion and at rest', () => {
    const { viewer, host, canvas } = makeStage(800, 600);
    viewer.update(input([]));
    frames(400);
    gpu.cost = () => 6;
    turn(host, 120);
    expect(gpu.draws.some((draw) => !draw.refined)).toBe(true);
    expect(new Set(gpu.draws.map((draw) => `${draw.width}x${draw.height}`))).toEqual(new Set(['800x600']));
    expect(host.dataset.scale).toBeUndefined();
    expect([canvas.width, canvas.height]).toEqual([800, 600]);
  });

  it('draws the frames in motion with fewer pixels once they are late, never under the floor, and the picture at rest in full', () => {
    const { viewer, host, canvas } = makeStage(800, 600);
    viewer.update(input([]));
    frames(400);
    // Fifty-two milliseconds over the whole view and twenty-one over the fewest pixels allowed: the floor is where it ends.
    gpu.cost = (pixels) => 4 + pixels / 10_000;
    turn(host, 60);
    const moving = gpu.draws.filter((draw) => !draw.refined);
    expect(moving[0]).toEqual({ width: 800, height: 600, refined: false });
    // On a display of one device pixel to the CSS pixel the floor is six tenths of each edge.
    expect(moving.at(-1)).toEqual({ width: 480, height: 360, refined: false });
    expect(Math.min(...moving.map((draw) => draw.width))).toBe(480);
    expect(host.dataset.scale).toBe('0.6');
    expect([canvas.width, canvas.height]).toEqual([480, 360]);
    // The camera comes to rest: the picture that stays is drawn in full, and the stage says so.
    frames(3000);
    expect(gpu.draws.at(-1)).toEqual({ width: 800, height: 600, refined: true });
    expect(host.dataset.scale).toBe('1');
    expect([canvas.width, canvas.height]).toEqual([800, 600]);
  });

  it('keeps a sharper floor where a CSS pixel is many device pixels', () => {
    vi.stubGlobal('devicePixelRatio', 3);
    const { viewer, host } = makeStage(325, 256);
    viewer.update(input([]));
    frames(400);
    gpu.cost = (pixels) => 4 + pixels / 4_000;
    turn(host, 60);
    // Three tenths of 975 by 768: nine tenths of a CSS pixel along each edge.
    expect(gpu.draws.filter((draw) => !draw.refined).at(-1)).toEqual({ width: 292, height: 230, refined: false });
    expect(host.dataset.scale).toBe('0.3');
  });

  it('gives the WebGL canvas\'s buffers back while WebGPU draws over it, and fills it at once when WebGPU is lost', async () => {
    vi.stubGlobal('navigator', Object.assign(Object.create(window.navigator) as Navigator, { gpu: {} }));
    const surface = document.createElement('canvas');
    surface.dataset.presentation = 'direct';
    const drawn: { width: number; height: number; refined: boolean }[] = [];
    let lose = (): void => {};
    gpu.bench = (fallback) => {
      lose = fallback;
      return {
        surface, maxTargetSize: 4096, ready: Promise.resolve(),
        setPart(): void {}, setProbe(): void {}, setDots(): void {}, appendDots(): void {},
        draw(frame: { width: number; height: number }, target: { refined?: boolean } = {}): void {
          drawn.push({ width: frame.width, height: frame.height, refined: !!target.refined });
          // The real one shows its canvas with its first whole picture.
          surface.style.visibility = 'visible';
        },
        renderToPixels: () => Promise.resolve(new Uint8Array(0)),
        dispose(): void { surface.remove(); },
      };
    };
    const { viewer, host, canvas } = makeStage(800, 600);
    viewer.update(input([]));
    await vi.advanceTimersByTimeAsync(400);
    expect(host.dataset.renderer).toBe('webgpu');
    expect(drawn.at(-1)).toEqual({ width: 800, height: 600, refined: true });
    // The WebGL picture stays under the first WebGPU one. The frame after that needs it no more.
    turn(host, 4);
    expect([canvas.width, canvas.height]).toEqual([1, 1]);
    expect(drawn.at(-1)).toEqual({ width: 800, height: 600, refined: false });
    const before = gpu.draws.length;
    lose();
    expect(host.dataset.renderer).toBe('webgl2');
    expect(surface.isConnected).toBe(false);
    expect([canvas.width, canvas.height]).toEqual([800, 600]);
    expect(gpu.draws.length).toBe(before + 1);
    viewer.dispose();
  });
});

describe('a GPU whose frames are late whatever their size', () => {
  it('keeps its pixels: fewer of them were tried and did not help', () => {
    const { viewer, host } = makeStage(800, 600);
    viewer.update(input([]));
    frames(400);
    gpu.cost = () => 40;
    for (let i = 0; i < 480; i += 1) {
      press(host, 'ArrowLeft');
      frames(16);
    }
    const moving = gpu.draws.filter((draw) => !draw.refined);
    expect(moving.some((draw) => draw.width < 800)).toBe(true);
    expect(moving.at(-1)).toEqual({ width: 800, height: 600, refined: false });
    // Frames this long could be another program's, so each judgement takes twelve of them: tried twice in the first
    // seconds, then left alone for a growing while.
    expect(moving.filter((draw) => draw.width < 800).length).toBeLessThan(0.1 * moving.length);
  });
});

describe('how a docked atom is named in the tooltip and the live region (F217)', () => {
  it('uses the label the page gave the pose, never the opaque id the server keys it by', () => {
    const { viewer, host, tooltip, said } = makeStage();
    viewer.update(input([{ id: OPAQUE_ID, label: 'rank 1', structureText: LIGAND }]));
    frames(400);
    // The keyboard walk starts on the pose's first atom: the live region and the tooltip beside the ring say where it is.
    press(host, ']');
    expect(said().at(-1)).toMatch(/^Atom 1 of \d+: rank 1 · C C1 · -?\d+\.\d\d, -?\d+\.\d\d, -?\d+\.\d\d Å$/);
    expect(tooltip.textContent).toMatch(/^rank 1 · C C1 · /);
    // Two atoms make a distance, three an angle: the sentences name each atom by element, atom and pose.
    press(host, 'Enter');
    press(host, ']');
    press(host, 'Enter');
    expect(said().at(-1)).toBe('Distance 1.39 Å between C C1 rank 1 and C C2 rank 1.');
    for (const sentence of said()) expect(sentence).not.toMatch(OPAQUE_TOKEN);
    expect(tooltip.textContent).not.toMatch(OPAQUE_TOKEN);
    viewer.update(input([{ id: OPAQUE_ID, label: 'rank 1', structureText: LIGAND }], { measure: 'angle' }));
    press(host, ']');
    press(host, 'Enter');
    press(host, ']');
    press(host, 'Enter');
    press(host, ']');
    press(host, 'Enter');
    expect(said().at(-1)).toMatch(/^Angle \d+\.\d degrees at C C\d rank 1, between C C\d rank 1 and C C\d rank 1\.$/);
    expect(said().at(-1)).not.toMatch(OPAQUE_TOKEN);
  });

  it('follows a new label of the same pose, even when its coordinates did not change', () => {
    const { viewer, host, tooltip, said } = makeStage();
    viewer.update(input([{ id: OPAQUE_ID, label: 'rank 1', structureText: LIGAND }]));
    frames(400);
    viewer.update(input([{ id: OPAQUE_ID, label: 'rank 2', structureText: LIGAND }]));
    press(host, ']');
    expect(said().at(-1)).toMatch(/^Atom 1 of \d+: rank 2 · C C1 · /);
    expect(said().at(-1)).not.toContain('rank 1');
    // The tooltip that is showing is not left with the old name either.
    viewer.update(input([{ id: OPAQUE_ID, label: 'rank 3', structureText: LIGAND }]));
    expect(tooltip.textContent).toMatch(/^rank 3 · C C1 · /);
  });

  // The demo ligand draws eleven atoms (the four hydrogens on carbon are left out), and the keyboard walk takes the first pose's
  // atoms before the second's.
  const LIGAND_ATOMS = 11;

  it('tells two poses of the same label apart by their engines: the main pose and the comparison pose are both rank 1', () => {
    const { viewer, host, said } = makeStage();
    viewer.update(
      input([
        { id: OPAQUE_ID, label: 'rank 1', structureText: LIGAND, engine: 'autodock-gpu' },
        { id: OTHER_OPAQUE_ID, label: 'rank 1', structureText: LIGAND_ELSEWHERE, engine: 'gnina' },
      ]),
    );
    frames(400);
    press(host, ']');
    expect(said().at(-1)).toContain('rank 1 (AutoDock-GPU) · C C1');
    for (let i = 0; i < LIGAND_ATOMS; i += 1) press(host, ']');
    expect(said().at(-1)).toContain('rank 1 (GNINA) · C C1');
    // A pose of its own name is not given an engine it does not need.
    viewer.update(
      input([
        { id: OPAQUE_ID, label: 'rank 1', structureText: LIGAND, engine: 'autodock-gpu' },
        { id: OTHER_OPAQUE_ID, label: 'rank 2', structureText: LIGAND_ELSEWHERE, engine: 'gnina' },
      ]),
    );
    press(host, ']');
    expect(said().at(-1)).toMatch(/: rank \d · /);
    expect(said().at(-1)).not.toContain('(');
  });

  it('numbers two poses that share a label and have no engine to tell them apart, in the order the page lists them', () => {
    const { viewer, host, said } = makeStage();
    viewer.update(
      input([
        { id: OPAQUE_ID, label: 'ref', structureText: LIGAND },
        { id: OTHER_OPAQUE_ID, label: 'ref', structureText: LIGAND_ELSEWHERE },
      ]),
    );
    frames(400);
    press(host, ']');
    expect(said().at(-1)).toMatch(/: ref \(1\) · C C1 · /);
    for (let i = 0; i < LIGAND_ATOMS; i += 1) press(host, ']');
    expect(said().at(-1)).toMatch(/: ref \(2\) · C C1 · /);
  });
});

describe('the keyboard walk reaches the hetero groups of the receptor (N009)', () => {
  it('ends on the zinc: the walk is the pose, the pocket residues, then the cofactors, metals and ions, and Previous from nowhere starts there', () => {
    const forward = makeStage();
    forward.viewer.update(input([{ id: OPAQUE_ID, label: 'rank 1', structureText: LIGAND }]));
    frames(400);
    press(forward.host, ']');
    const total = Number(/^Atom 1 of (\d+):/.exec(forward.said().at(-1) ?? '')?.[1]);
    expect(total).toBeGreaterThan(LIGAND_ATOMS_OF_DEMO);
    for (let i = 1; i < total; i += 1) press(forward.host, ']');
    expect(forward.said().at(-1)).toMatch(new RegExp(`^Atom ${total} of ${total}: .*ZN`));
    const back = makeStage();
    back.viewer.update(input([{ id: OPAQUE_ID, label: 'rank 1', structureText: LIGAND }]));
    frames(400);
    press(back.host, '[');
    expect(back.said().at(-1)).toMatch(new RegExp(`^Atom ${total} of ${total}: .*ZN`));
  });
});

/** The demo ligand draws eleven atoms (the four hydrogens on carbon are left out). */
const LIGAND_ATOMS_OF_DEMO = 11;

describe('a pose that is taken away and shown again while it fades out (F219)', () => {
  const KEY = `pose:${OPAQUE_ID}`;
  const POSE: ViewerPoseOverlay = { id: OPAQUE_ID, label: 'rank 1', structureText: LIGAND };
  const poseCounts = (hooks: Stage['hooks']): number[] => hooks.onInfo.mock.calls.map((call) => (call[0] as { poseCount: number }).poseCount);

  it('is still drawn after the fade-out it interrupted would have ended, and the page still counts it', () => {
    const { viewer, hooks } = makeStage();
    viewer.update(input([POSE]));
    frames(400);
    expect(gpu.parts.has(KEY)).toBe(true);
    viewer.update(input([]));
    frames(32); // two frames into the 0.24 s fade-out
    viewer.update(input([POSE]));
    frames(1000); // far past where the first fade-out would have ended
    expect(gpu.parts.has(KEY), 'the renderer still holds the pose the page says is shown').toBe(true);
    expect(gpu.log.at(-1)).not.toBe(`${KEY}:null`);
    expect(poseCounts(hooks).at(-1)).toBe(1);
  });

  it('is the same pose, not a second one: nothing is built or uploaded again for it, and nothing is taken away', () => {
    const { viewer } = makeStage();
    viewer.update(input([POSE]));
    frames(400);
    const made = gpu.log.filter((entry) => entry === `${KEY}:set`).length;
    viewer.update(input([]));
    frames(32);
    viewer.update(input([POSE]));
    frames(1000);
    expect(gpu.log.filter((entry) => entry === `${KEY}:set`).length).toBe(made);
    expect(gpu.log.filter((entry) => entry === `${KEY}:null`)).toHaveLength(0);
  });

  it('draws the new coordinates when the pose comes back moved', () => {
    const { viewer } = makeStage();
    viewer.update(input([POSE]));
    frames(400);
    viewer.update(input([]));
    frames(32);
    viewer.update(input([{ ...POSE, structureText: LIGAND_ELSEWHERE }]));
    frames(1000);
    const part = gpu.parts.get(KEY) as { center: number[] } | undefined;
    expect(part, 'the pose is drawn').toBeDefined();
    expect(part!.center[1]).toBeGreaterThan(3); // the ligand of the second file lies 6 A along y
  });

  it('is brought back the same way where motion is reduced and the removal was at once', () => {
    document.documentElement.setAttribute('data-motion', 'reduce');
    try {
      const { viewer, hooks } = makeStage();
      viewer.update(input([POSE]));
      frames(100);
      viewer.update(input([]));
      viewer.update(input([POSE])); // before a frame has taken the pose away
      frames(1000);
      expect(gpu.parts.has(KEY)).toBe(true);
      expect(poseCounts(hooks).at(-1)).toBe(1);
    } finally {
      document.documentElement.removeAttribute('data-motion');
    }
  });

  it('is taken out of the renderer when it is not shown again, once its fade-out has ended', () => {
    const { viewer, hooks } = makeStage();
    viewer.update(input([POSE]));
    frames(400);
    viewer.update(input([]));
    expect(gpu.parts.has(KEY), 'still there while it fades').toBe(true);
    frames(1000);
    expect(gpu.parts.has(KEY)).toBe(false);
    expect(poseCounts(hooks).at(-1)).toBe(0);
  });
});

describe('a WebGPU canvas that does not hold the picture asked for', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  /** A WebGPU renderer that records what it is asked for. It begins a frame in motion only while `room` is true. */
  const bench = () => {
    vi.stubGlobal('navigator', Object.assign(Object.create(window.navigator) as Navigator, { gpu: {} }));
    const surface = document.createElement('canvas');
    surface.dataset.presentation = 'direct';
    const state = { surface, room: true, begun: [] as boolean[], images: [] as Record<string, unknown>[] };
    gpu.bench = () => ({
      surface, maxTargetSize: 4096, ready: Promise.resolve(),
      setPart(): void {}, setProbe(): void {}, setDots(): void {}, appendDots(): void {},
      draw(_frame: unknown, target: { refined?: boolean } = {}): boolean {
        surface.style.visibility = 'visible';
        state.begun.push(!!target.refined || state.room);
        return state.begun.at(-1)!;
      },
      renderToPixels(frame: { width: number; height: number }, target: Record<string, unknown> = {}): Promise<Uint8Array> {
        state.images.push({ width: frame.width, height: frame.height, ...target });
        return Promise.resolve(new Uint8Array(frame.width * frame.height * 4));
      },
      dispose(): void { surface.remove(); },
    });
    return state;
  };

  it('asks again in the next animation frame for a frame in motion that the GPU had no room for', async () => {
    const state = bench();
    const { viewer, host, canvas } = makeStage(800, 600);
    viewer.update(input([]));
    await vi.advanceTimersByTimeAsync(400);
    expect(host.dataset.renderer).toBe('webgpu');
    // A drag that stops: the pointer goes down, moves one step and is held still.
    canvas.setPointerCapture = () => undefined;
    canvas.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, clientX: 100, clientY: 100, bubbles: true }));
    state.room = false;
    canvas.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 140, clientY: 100, bubbles: true }));
    frames(16);
    expect(state.begun.at(-1)).toBe(false);
    // Nothing else moves, and the labels are already at the new place: the frame is asked for until there is room.
    const asked = state.begun.length;
    frames(48);
    expect(state.begun.length).toBeGreaterThan(asked);
    expect(state.begun.at(-1)).toBe(false);
    state.room = true;
    frames(32);
    expect(state.begun.at(-1)).toBe(true);
    // And once it is drawn, no more: a view at rest asks for nothing.
    const drawn = state.begun.length;
    frames(400);
    expect(state.begun.length).toBe(drawn);
    viewer.dispose();
  });

  it('draws the image of the view as shown off screen, with the screen\'s backdrop and at the screen\'s size', async () => {
    const state = bench();
    // jsdom has no 2D canvas: the image ends where its pixels would be put into one.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const copied = vi.spyOn(state.surface, 'toBlob');
    const { viewer, host } = makeStage(80, 60);
    viewer.update(input([]));
    await vi.advanceTimersByTimeAsync(400);
    expect(host.dataset.renderer).toBe('webgpu');
    await viewer.snapshot('theme');
    // The canvas shows the settled picture a moment after it is asked for, and a frame in motion at other times: it is
    // never what the file is made from.
    expect(state.images).toEqual([{ width: 80, height: 60, hide: [], backdrop: true }]);
    expect(copied).not.toHaveBeenCalled();
    viewer.dispose();
  });
});

describe('saving an image that the GPU cannot make (F220)', () => {
  it('answers null for every image drawn off screen, which is what the page turns into "could not be made", and does not reject', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { viewer } = makeStage();
    viewer.update(input([{ id: OPAQUE_ID, label: 'rank 1', structureText: LIGAND }]));
    frames(400);
    gpu.failImage = true;
    for (const variant of ['white', 'publication', 'transparent'] as const) await expect(viewer.snapshot(variant), variant).resolves.toBeNull();
    // The cause is not lost with the sentence: it is in the console for whoever looks.
    expect(error).toHaveBeenCalled();
  });

  it('answers null, not a failure, when the viewer has no context any more', async () => {
    const { viewer } = makeStage();
    viewer.dispose();
    await expect(viewer.snapshot('white')).resolves.toBeNull();
  });
});

describe('giving the WebGL context back when the viewer goes (F222)', () => {
  it('releases the context of a viewer whose canvas has left the page, once for each context it made', () => {
    for (let i = 1; i <= 3; i += 1) {
      const { viewer, host, hooks } = makeStage();
      viewer.update(input([{ id: OPAQUE_ID, label: 'rank 1', structureText: LIGAND }]));
      frames(100);
      expect(contexts.created).toBe(i);
      // The page takes the canvas away (React removes the DOM, then runs the cleanup that disposes the viewer).
      host.remove();
      viewer.dispose();
      viewer.dispose(); // asking twice gives nothing back twice
      expect(contexts.released, `after ${i} viewers`).toBe(i);
      // Giving the context back must not read as the browser losing it: the viewer is gone and says nothing more.
      expect(hooks.onLifecycle).not.toHaveBeenCalledWith('lost');
    }
    expect(contexts.created).toBe(contexts.released);
  });

  // N010: a viewer that cannot be made has no dispose to give its context back; the stage that failed is taken out of the page and Try again makes a new canvas.
  it('gives the context back when the renderer cannot be made, and still says why', () => {
    gpu.failConstruct = true;
    expect(() => makeStage()).toThrow('the shaders did not compile');
    expect(contexts.created).toBe(1);
    expect(contexts.released).toBe(1);
  });

  it('keeps the context of a canvas that is still in the page: it can be given to a new viewer, which a context lost on purpose could not serve', () => {
    const { viewer, host } = makeStage();
    viewer.update(input([]));
    frames(100);
    viewer.dispose();
    expect(contexts.released).toBe(0);
    expect(host.isConnected).toBe(true);
  });
});

describe('a prepared receptor, whose ions are ATOM records (F218)', () => {
  it('tells the legend about its metals, which are drawn', () => {
    const { viewer, hooks } = makeStage();
    // The prepared receptor is a PDBQT converted to PDB: the zinc of the demo protein is an ATOM record there.
    viewer.update(input([], { structureText: RECEPTOR.replace(/^HETATM/gm, 'ATOM  ') }));
    const info = hooks.onInfo.mock.calls.at(-1)![0] as { cofactors: string[] };
    expect(info.cofactors).toEqual(['ZN']);
    expect(gpu.parts.has('receptor')).toBe(true);
  });
});

describe('probe surface lifetime', () => {
  class WorkerDouble {
    static requests: WorkerDouble[] = [];
    onmessage?: (message: { data: object }) => void;
    onerror?: () => void;
    terminate = vi.fn();
    postMessage = vi.fn();
    constructor() {
      WorkerDouble.requests.push(this);
    }
  }

  const projection = { surface: true, probe: true };
  const mesh = { vertices: Float32Array.of(0, 0, 1, 0, 0, 1), indices: Uint32Array.of(0, 1, 2), spacing: 0.4 };

  beforeEach(() => {
    WorkerDouble.requests = [];
    vi.stubGlobal('Worker', WorkerDouble);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('cancels a previous receptor, keeps one task across pose changes and ignores late responses', async () => {
    const { viewer, hooks } = makeStage();
    viewer.update(input([], projection));
    const old = WorkerDouble.requests[0]!;
    const submitted = old.postMessage.mock.calls[0]!;
    expect(submitted).toHaveLength(1);
    expect(Object.keys(submitted[0]).sort()).toEqual(['xyz', 'z']);
    expect(submitted[0].xyz.length).toBe(3 * submitted[0].z.length);
    old.onmessage?.({ data: { fraction: 0.38 } });
    expect(hooks.onSurface).toHaveBeenLastCalledWith({ state: 'working', fraction: 0.38 });
    viewer.update(input([{ id: OPAQUE_ID, label: 'rank 1', structureText: LIGAND }], projection));
    expect(WorkerDouble.requests).toHaveLength(1);
    viewer.update(input([], { ...projection, structureText: LIGAND_ELSEWHERE }));
    expect(old.terminate).toHaveBeenCalledOnce();
    expect(WorkerDouble.requests).toHaveLength(2);
    old.onmessage?.({ data: { mesh } });
    old.onerror?.();
    expect(gpu.parts.has('probe')).toBe(false);
    expect(hooks.onSurface).toHaveBeenLastCalledWith({ state: 'working', fraction: 0 });
    await WorkerDouble.requests[1]!.onmessage?.({ data: { mesh } });
    expect(gpu.parts.get('probe')).toMatchObject(mesh);
    expect(hooks.onSurface).toHaveBeenLastCalledWith({ state: 'done', fraction: 1, spacing: 0.4 });
    viewer.update(input([], { surface: true, envelope: true }));
    expect(gpu.parts.has('probe')).toBe(false);
    expect(gpu.parts.has('envelope')).toBe(true);
    viewer.dispose();
  });

  it('retains the mesh across context loss and restores it without another construction', async () => {
    const { viewer, canvas } = makeStage();
    viewer.update(input([], projection));
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    await WorkerDouble.requests[0]!.onmessage?.({ data: { mesh } });
    expect(gpu.parts.has('probe')).toBe(false);
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(gpu.parts.get('probe')).toMatchObject(mesh);
    expect(WorkerDouble.requests).toHaveLength(1);
    viewer.dispose();
  });

  it('restores the receptor if the new context cannot allocate the probe', async () => {
    const { viewer, canvas, hooks } = makeStage();
    viewer.update(input([], projection));
    canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
    await WorkerDouble.requests[0]!.onmessage?.({ data: { mesh } });
    gpu.failProbe = true;
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    expect(hooks.onLifecycle).toHaveBeenLastCalledWith('ready');
    expect(hooks.onSurface).toHaveBeenLastCalledWith({ state: 'unavailable', fraction: 0 });
    expect(gpu.parts.has('receptor')).toBe(true);
    expect(gpu.parts.has('probe')).toBe(false);
    viewer.dispose();
  });

  it('does not label the backbone as a finished probe when the worker is blocked or exceeds its budget', () => {
    const { viewer, hooks } = makeStage();
    viewer.update(input([], projection));
    WorkerDouble.requests[0]!.onmessage?.({ data: { mesh: null } });
    expect(hooks.onSurface).toHaveBeenLastCalledWith({ state: 'unavailable', fraction: 0 });
    viewer.update(input([]));
    viewer.update(input([], projection));
    WorkerDouble.requests[1]!.onerror?.();
    expect(hooks.onSurface).toHaveBeenLastCalledWith({ state: 'unavailable', fraction: 0 });
    expect(gpu.parts.has('probe')).toBe(false);
    expect(gpu.parts.has('receptor')).toBe(true);
    viewer.update(input([]));
    vi.stubGlobal('Worker', undefined);
    viewer.update(input([], projection));
    expect(hooks.onSurface).toHaveBeenLastCalledWith({ state: 'unavailable', fraction: 0 });
    viewer.dispose();
  });

  it('cancels on toggle and disposal, and a late completion never hides the live structure', () => {
    const { viewer, hooks } = makeStage();
    viewer.update(input([], projection));
    viewer.update(input([]));
    expect(WorkerDouble.requests[0]!.terminate).toHaveBeenCalledOnce();
    WorkerDouble.requests[0]!.onmessage?.({ data: { mesh } });
    expect(hooks.onSurface).toHaveBeenLastCalledWith({ state: 'idle', fraction: 0 });
    viewer.update(input([], projection));
    viewer.dispose();
    hooks.onSurface.mockClear();
    WorkerDouble.requests[1]!.onmessage?.({ data: { mesh } });
    expect(WorkerDouble.requests[1]!.terminate).toHaveBeenCalledOnce();
    expect(hooks.onSurface).not.toHaveBeenCalled();
    expect(gpu.parts.has('probe')).toBe(false);
  });

  describe('the finer surface around the pocket', () => {
    const whole = { ...mesh, spacing: 0.64 };
    const finer = { ...mesh, vertices: Float32Array.of(0, 0, 1.1, 0, 0, 1), spacing: 0.2 };
    const pose = (structureText = LIGAND): ViewerPoseOverlay[] => [{ id: OPAQUE_ID, label: 'rank 1', structureText }];
    const done = (extra: object = {}) => ({ state: 'done', fraction: 1, spacing: 0.64, ...extra });
    /** A viewer with the whole surface on show. */
    const surfaced = async (poses = pose(), extra: Partial<StageInput> = {}, shown = whole) => {
      const stage = makeStage();
      stage.viewer.update(input(poses, { ...projection, ...extra }));
      expect(WorkerDouble.requests).toHaveLength(1);
      await WorkerDouble.requests[0]!.onmessage?.({ data: { mesh: shown } });
      return stage;
    };

    it('is asked for once, around the pose, when the whole one is on show', async () => {
      const { viewer, hooks } = await surfaced();
      expect(hooks.onSurface).toHaveBeenLastCalledWith(done());
      expect(WorkerDouble.requests).toHaveLength(2);
      const [first, second] = WorkerDouble.requests.map((w) => w.postMessage.mock.calls);
      expect(second).toHaveLength(1);
      const { xyz, z, region } = second![0]![0] as { xyz: Float32Array; z: Uint8Array; region: { center: number[]; radius: number } };
      expect({ xyz, z }).toEqual(first![0]![0]);
      expect(region.radius).toBe(16);
      const atoms = parseStructure(LIGAND);
      region.center.forEach((x, axis) => expect(x).toBeCloseTo(atoms.xyz.filter((_, i) => i % 3 === axis).reduce((sum, v) => sum + v, 0) / atoms.count, 4));
      viewer.update(input(pose(), projection));
      expect(WorkerDouble.requests).toHaveLength(2);
      viewer.dispose();
    });

    it('is worked out around the box where there is no pose', async () => {
      const { viewer } = await surfaced([], { box: DEMO_BOX });
      expect(WorkerDouble.requests).toHaveLength(2);
      expect(WorkerDouble.requests[1]!.postMessage.mock.calls[0]![0].region).toEqual({ center: DEMO_BOX.center, radius: 16 });
      viewer.dispose();
    });

    it('is drawn with the whole one, and the page is told how fine it is', async () => {
      const { viewer, hooks } = await surfaced();
      const worker = WorkerDouble.requests[1]!;
      hooks.onSurface.mockClear();
      await worker.onmessage?.({ data: { fraction: 0.5 } });
      expect(hooks.onSurface, 'the whole surface is on show, so nothing is in the making').not.toHaveBeenCalled();
      await worker.onmessage?.({ data: { mesh: finer } });
      expect(hooks.onSurface.mock.calls).toEqual([[done({ fine: 0.2 })]]);
      expect(gpu.parts.get('probe')).toMatchObject({ ...whole, fine: finer });
      expect(worker.terminate).toHaveBeenCalledOnce();
      viewer.dispose();
    });

    it('is there after a context loss, also when it arrives in the meantime', async () => {
      const { viewer, canvas } = await surfaced();
      canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
      gpu.parts.clear();
      await WorkerDouble.requests[1]!.onmessage?.({ data: { mesh: finer } });
      canvas.dispatchEvent(new Event('webglcontextrestored'));
      expect(gpu.parts.get('probe')).toMatchObject({ ...whole, fine: finer });
      expect(WorkerDouble.requests).toHaveLength(2);
      viewer.dispose();
    });

    it('leaves the whole one as it is when it cannot be worked out', async () => {
      for (const fail of [(w: WorkerDouble) => w.onmessage?.({ data: { mesh: null } }), (w: WorkerDouble) => w.onerror?.()]) {
        WorkerDouble.requests = [];
        const { viewer, hooks } = await surfaced();
        const shown = gpu.parts.get('probe');
        await fail(WorkerDouble.requests[1]!);
        expect(hooks.onSurface).toHaveBeenLastCalledWith(done());
        expect(gpu.parts.get('probe')).toBe(shown);
        viewer.dispose();
      }
    });

    it('gives way to the whole one alone when the GPU has no room for both', async () => {
      const { viewer, hooks } = await surfaced();
      gpu.failFiner = true;
      await WorkerDouble.requests[1]!.onmessage?.({ data: { mesh: finer } });
      expect(hooks.onSurface).toHaveBeenLastCalledWith(done());
      expect(gpu.parts.get('probe')).toMatchObject({ ...whole, fine: undefined });
      viewer.dispose();
    });

    it('is given up with the surface, the protein or the viewer, and a late answer changes nothing', async () => {
      const ends: ((stage: Stage) => void)[] = [
        ({ viewer }) => viewer.update(input(pose())),
        ({ viewer }) => viewer.update(input(pose(), { ...projection, structureText: LIGAND_ELSEWHERE })),
        ({ viewer }) => viewer.dispose(),
      ];
      for (const end of ends) {
        WorkerDouble.requests = [];
        const stage = await surfaced();
        const worker = WorkerDouble.requests[1]!;
        end(stage);
        expect(worker.terminate).toHaveBeenCalled();
        stage.hooks.onSurface.mockClear();
        gpu.log.length = 0;
        await worker.onmessage?.({ data: { mesh: finer } });
        expect(stage.hooks.onSurface).not.toHaveBeenCalled();
        expect(gpu.log).toEqual([]);
        stage.viewer.dispose();
      }
    });

    it('is not asked for where the whole one is fine enough', async () => {
      const { viewer } = await surfaced(pose(), {}, { ...mesh, spacing: 0.28 });
      expect(WorkerDouble.requests).toHaveLength(1);
      viewer.dispose();
    });

    it('waits for a pocket to look at', async () => {
      const { viewer } = await surfaced([]);
      expect(WorkerDouble.requests).toHaveLength(1);
      viewer.update(input(pose(), projection));
      expect(WorkerDouble.requests).toHaveLength(2);
      viewer.dispose();
    });

    it('is asked for again when the pose is far from the last one, and only then', async () => {
      const { viewer, hooks } = await surfaced();
      viewer.update(input(pose(LIGAND_ELSEWHERE), projection));
      expect(WorkerDouble.requests, 'six angstroms away is still in the ball').toHaveLength(2);
      viewer.update(input(pose(demoLigandPdb([6.5, 0, 6])), projection));
      expect(WorkerDouble.requests).toHaveLength(3);
      const [, old, next] = WorkerDouble.requests;
      expect(old!.terminate).toHaveBeenCalledOnce();
      await old!.onmessage?.({ data: { mesh: finer } });
      expect(hooks.onSurface).toHaveBeenLastCalledWith(done());
      await next!.onmessage?.({ data: { mesh: finer } });
      expect(hooks.onSurface).toHaveBeenLastCalledWith(done({ fine: 0.2 }));
      viewer.dispose();
    });
  });
});

describe('the contacts of the pose on show', () => {
  const pose = (): ViewerPoseOverlay[] => [{ id: 'p1', label: 'Pose 1', structureText: LIGAND }];
  const receptor = parseStructure(RECEPTOR);
  const ligand = parseStructure(LIGAND);
  const zinc = receptor.names.indexOf('ZN');
  const oxygen = ligand.names.indexOf('O1');
  const apart = Math.round(vdistance(atomAt(receptor, zinc), atomAt(ligand, oxygen)) * 100) / 100;
  const agreeing = { residue: 'A:ZN100', atom: 'ZN', ligandElement: 'O', ligandIndex: oxygen, distance: apart };
  const disagreeing = { ...agreeing, distance: apart + 0.4 };
  const lines = () => gpu.parts.get('contacts') as { cylinderCount: number; cylinders: Float32Array } | undefined;

  it('draws a pair as dashes when the files agree with its distance, and a pair they do not agree with not at all', () => {
    const only = makeStage();
    only.viewer.update(input(pose(), { contacts: { pose: 'p1', pairs: [agreeing] } }));
    const dashes = lines()!.cylinderCount;
    expect(dashes).toBeGreaterThanOrEqual(3);
    expect(gpu.parts.has('spot')).toBe(false);
    only.viewer.dispose();
    gpu.parts.clear();
    const both = makeStage();
    both.viewer.update(input(pose(), { contacts: { pose: 'p1', pairs: [agreeing, disagreeing] } }));
    expect(lines()!.cylinderCount).toBe(dashes);
    both.viewer.dispose();
    gpu.parts.clear();
    const wrong = makeStage();
    wrong.viewer.update(input(pose(), { contacts: { pose: 'p1', pairs: [disagreeing] } }));
    expect(lines()).toBeUndefined();
    wrong.viewer.dispose();
  });

  it('draws the residue in front again, thicker, and says its contact on a label that rides on the line', () => {
    const { viewer, contact } = makeStage();
    viewer.update(input(pose(), { contacts: { pose: 'p1', pairs: [agreeing, { ...agreeing, distance: apart + 0.01 }], spot: null } }));
    frames(400);
    expect(contact.hidden).not.toBe(false);
    const thin = lines()!.cylinders[6]!;
    const pairs = [agreeing];
    viewer.update(input(pose(), { contacts: { pose: 'p1', pairs, spot: 'A:ZN100' } }));
    frames(400);
    const spot = gpu.parts.get('spot') as { sphereCount: number; spheres: Float32Array };
    expect(spot.sphereCount).toBeGreaterThan(0);
    expect(lines()!.cylinders[6]!, 'the line of the residue in front is thicker').toBeGreaterThan(thin);
    expect(contact.textContent).toBe(`A:ZN100 ZN to ${ligand.names[oxygen]}: ${formatDecimal(apart, 2)} Å`);
    expect(contact.hidden).toBe(false);
    viewer.update(input(pose(), { contacts: { pose: 'p1', pairs, spot: null } }));
    expect(gpu.parts.has('spot')).toBe(false);
    frames(100);
    expect(contact.hidden).toBe(true);
    viewer.dispose();
  });

  it('turns the camera to the contact of a residue on request, and says no to a residue that has none', () => {
    const { viewer, contact, host } = makeStage();
    viewer.update(input(pose(), { contacts: { pose: 'p1', pairs: [agreeing], spot: 'A:ZN100' } }));
    frames(300);
    const before = contact.style.transform;
    expect(viewer.look('A:LEU1')).toBe(false);
    expect(viewer.look('A:ZN100')).toBe(true);
    const drawn = Number(host.dataset.frame);
    frames(1200);
    expect(Number(host.dataset.frame)).toBeGreaterThan(drawn);
    // The middle of the contact is at the middle of the view: the label stands a little right of it and above.
    expect(contact.style.transform).toBe('translate3d(408px, 272px, 0)');
    expect(contact.style.transform).not.toBe(before);
    viewer.dispose();
  });

  it('says the atom of the pose by the server\'s name for it, as the table does, whatever the file calls the atom', () => {
    const { viewer, contact } = makeStage();
    viewer.update(input(pose(), { contacts: { pose: 'p1', pairs: [{ ...agreeing, ligandAtom: 'O21' }], spot: 'A:ZN100' } }));
    frames(400);
    expect(contact.textContent).toBe(`A:ZN100 ZN to O21: ${formatDecimal(apart, 2)} Å`);
    viewer.dispose();
  });

  it('draws the dashes on the layer of their pose, so that the pose and its lines are shown and hidden together, and not with the box', () => {
    const { viewer } = makeStage();
    viewer.update(input(pose(), { contacts: { pose: 'p1', pairs: [agreeing] } }));
    // A cylinder is twelve numbers; the tenth is its layer.
    expect(lines()!.cylinders[9]).toBe(LAYER.POSE);
    viewer.dispose();
  });

  it('puts the residue the keyboard cursor stands in in front, as the pointer does, and takes it away with the cursor', () => {
    const { viewer, host, hooks } = makeStage();
    viewer.update(input(pose(), { contacts: { pose: 'p1', pairs: [agreeing] } }));
    frames(300);
    // The walk goes through the atoms of the pose first (no residue) and then through those of the pocket.
    for (let i = 0; i < 80 && !hooks.onResidueHover.mock.calls.some(([r]) => r); i += 1) press(host, ']');
    const keys = hooks.onResidueHover.mock.calls.map(([r]) => r as string | null).filter(Boolean);
    expect(keys[0]).toMatch(/^A:[A-Z0-9]{2,3}\d+$/);
    hooks.onResidueHover.mockClear();
    expect(viewer.clearSelection()).toBe(true);
    expect(hooks.onResidueHover).toHaveBeenLastCalledWith(null);
    viewer.dispose();
  });

  it('draws nothing without the pose its pairs belong to, and takes its lines away with them', () => {
    const { viewer, contact } = makeStage();
    viewer.update(input([], { contacts: { pose: 'p1', pairs: [agreeing], spot: 'A:ZN100' } }));
    expect(lines()).toBeUndefined();
    expect(viewer.look('A:ZN100')).toBe(false);
    viewer.update(input(pose(), { contacts: { pose: 'p1', pairs: [agreeing], spot: 'A:ZN100' } }));
    expect(lines()).toBeDefined();
    viewer.update(input(pose(), { contacts: null }));
    expect(lines()).toBeUndefined();
    expect(gpu.parts.has('spot')).toBe(false);
    frames(100);
    expect(contact.hidden).toBe(true);
    viewer.dispose();
  });
});

describe('the way into the pocket', () => {
  const pose = (): ViewerPoseOverlay[] => [{ id: 'p1', label: 'Pose 1', structureText: LIGAND }];
  /** The scale bar once the view has settled, and the one a moment after it opened, for a stage left alone. */
  const leftAlone = (): { opening: string; settled: string } => {
    const { viewer, scaleLabel } = makeStage();
    viewer.update(input(pose()));
    frames(120);
    const opening = scaleLabel.textContent ?? '';
    frames(1700);
    const settled = scaleLabel.textContent ?? '';
    viewer.dispose();
    return { opening, settled };
  };

  it('is the whole protein first, and then a flight into the pocket', () => {
    const { opening, settled } = leftAlone();
    expect(opening).toBeTruthy();
    expect(settled).toBeTruthy();
    expect(settled, 'the pocket is nearer than the whole protein, so the scale bar says less').not.toBe(opening);
  });

  it('ends in the pocket when the first picture is only possible after the pause: what was never drawn is not drawn after the pocket', () => {
    const { settled } = leftAlone();
    const observers: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) {
        observers.push(callback);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    });
    try {
      // A host with no room (a tab that was open in the background, a panel not yet laid out) draws nothing for a while.
      const { viewer, scaleLabel, host } = makeStage(0, 0);
      viewer.update(input(pose()));
      frames(600);
      Object.defineProperty(host, 'clientWidth', { value: 800, configurable: true });
      Object.defineProperty(host, 'clientHeight', { value: 600, configurable: true });
      for (const callback of observers) callback();
      frames(1700);
      expect(scaleLabel.textContent, 'the pocket, and not the whole protein a moment after it').toBe(settled);
      viewer.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('is a cut where motion is reduced: the view opens in the pocket', () => {
    const { settled } = leftAlone();
    document.documentElement.setAttribute('data-motion', 'reduce');
    try {
      const { viewer, scaleLabel } = makeStage();
      viewer.update(input(pose()));
      frames(120);
      expect(scaleLabel.textContent).toBe(settled);
      frames(1700);
      expect(scaleLabel.textContent).toBe(settled);
      viewer.dispose();
    } finally {
      document.documentElement.removeAttribute('data-motion');
    }
  });

  it('is not made for a person who has moved the camera before the pause is over', () => {
    const { opening, settled } = leftAlone();
    const { viewer, scaleLabel, host } = makeStage();
    viewer.update(input(pose()));
    frames(120);
    press(host, 'ArrowLeft');
    frames(1700);
    expect(scaleLabel.textContent, 'they turned the view and it stays the whole protein').toBe(opening);
    expect(scaleLabel.textContent).not.toBe(settled);
    viewer.dispose();
  });
});

describe('a picture drawn by a software rasteriser', () => {
  const SWIFTSHADER = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)';
  const pose = (): ViewerPoseOverlay[] => [{ id: 'p1', label: 'Pose 1', structureText: LIGAND }];

  it('is told so: only a name that says software is taken for it', () => {
    const real = makeStage();
    real.viewer.dispose();
    gpu.renderer = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4090, OpenGL 4.5)';
    const gpuStage = makeStage();
    gpuStage.viewer.dispose();
    gpu.renderer = SWIFTSHADER;
    const soft = makeStage();
    soft.viewer.dispose();
    expect(gpu.made).toEqual([false, false, true]);
  });

  it('draws the ribbon of the protein in fewer steps, and the camera goes where it is going at once', () => {
    const steps = (): number => {
      const { viewer } = makeStage();
      viewer.update(input(pose()));
      frames(50);
      const n = (gpu.parts.get('receptor') as { ribbonCount: number }).ribbonCount;
      viewer.dispose();
      return n;
    };
    const full = steps();
    gpu.renderer = SWIFTSHADER;
    const soft = steps();
    expect(soft).toBeGreaterThan(0);
    expect(soft, 'half the steps in an interval, a little over because of the ends').toBeLessThan(0.6 * full);
    // A flight at a few frames a second is no flight: the view opens in the pocket, as it does where motion is reduced.
    const { viewer, scaleLabel } = makeStage();
    viewer.update(input(pose()));
    frames(120);
    const opening = scaleLabel.textContent;
    frames(1700);
    expect(scaleLabel.textContent).toBe(opening);
    viewer.dispose();
  });
});
