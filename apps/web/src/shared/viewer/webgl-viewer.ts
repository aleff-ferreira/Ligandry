// The viewer's controller, loaded on demand (its own chunk). It owns the WebGL context, the camera and everything that
// changes over time: parsing and building the scene from the props the shell hands it, the camera rig, the fading of
// poses, picking, box dragging, and the overlays that sit over the canvas (handles, scale bar, axis triad, readout).
//
// Rules it keeps (UX_SPEC 6.5, 8.8, 9.2): it draws only while something changes (no idle loop), only while the canvas is
// visible, never animates under reduced motion (the camera and fades cut), re-reads the design tokens when the theme
// changes, frees every GPU object on dispose (and gives the context back when its canvas has left the page), and survives a
// lost context by rebuilding from its CPU data.
import { formatCount, formatDecimal } from '../lib';
import { copy } from '../messages';
import { HANDLE_IDS, handlePosition, sameBox } from './box';
import { dragBox } from './boxDrag';
import {
  axisDirections,
  basisOf,
  clampCamera,
  DEFAULT_PITCH,
  DEFAULT_YAW,
  dolly,
  fitDistance,
  frameSphere,
  limitsFor,
  orbit,
  pan,
  pixelRay,
  pixelsPerAngstrom,
  toScreen,
  type BoundingSphere,
  type Viewport,
} from './camera';
import { createCssReader, parseColor, type CssReader, type RGB } from './color';
import { contactRadius, contactView, dashes, keyOfResidue, nearestOf, pairsToDraw, placeContacts, type PlacedContact } from './contacts';
import type { Spectrometer } from './gpu/spectrometer';
import { readRendererInfo } from './gl/info';
import { makeFrame, slabFeatherOf, slabNearOf } from './gl/frame';
import { Renderer, type Frame } from './gl/renderer';
import { MEASURE_ATOMS, candidateOrder, measurementOf, stepIndex, type Candidate, type HeteroPicks } from './measure';
import { vdistance, vdot, vlength } from './math';
import { niceScaleBar, TRIAD_RADIUS } from './overlay';
import { pacers, type Pacer } from './pacing';
import { buildPalette, ENGINE_SLOT, SLOT, slotColor, type Palette } from './palette';
import { RAMP_STEPS } from './ramp';
import { poseNames } from './poseNames';
import { rolesKey } from './roles';
import { pickNearest } from './picking';
import { POCKET_CUTOFF, STICK_RESIDUES } from './limits';
import { buildEnvelope, buildPocket, buildPose, buildReceptor, CYLINDER_FLOATS, LAYER, LAYER_COUNT, pocketNames, POSE_LAYERS, selectPocket, type PartData, type PickSet, type PoseBuild, type ReceptorBuild } from './scene';
import { parseStructure, type Structure } from './structure';
import type { ProbeLayer } from './probe-layer';
import type { ProbeInput } from './probe-surface';
import type { ProbeResponse } from './probe.worker';
import { createDotSurface } from './surface';
import { engines as engineTokens, themeColors } from '../theme';
import { engineKey } from '../ui';
import { flipRows, matteOverWhiteAndBlack, publicationRatio, scaleBarBox, withFullAlpha, type SnapshotVariant } from './snapshot';
import { CameraRig, Fade, smoothDamp } from './tween';
import type { BoxHandleId, GlViewer, GlViewerOptions, MeasureMode, PickInfo, SceneInfo, StageInput, Vec3, ViewerBox, ViewerContacts, ViewerPoseOverlay } from './types';

/** A number as CSS or SVG wants it (no locale, one decimal); on-screen numbers go through shared/lib/format instead. */
const r1 = (v: number): string => String(Math.round(v * 10) / 10);
const r0 = (v: number): string => String(Math.round(v));

const FADE_SECONDS = 0.24;
const SURFACE_BUDGET_MS = 6;
const DENSE_SURFACE_BUDGET = 20_000;
const SURFACE_ATOMS_PER_STEP = 40;
const HOLD_MS = 450;
const CLICK_SLOP = 4;
const ORBIT_PER_PIXEL = 0.0085;
const KEY_ORBIT = 0.13;
const KEY_PAN = 28;
const SELECTION_ALPHA = 0.5;
/** The ball around the pocket whose surface is worked out again on a finer grid, in angstroms, and the grid that needs none. */
const REGION_RADIUS = 16;
const FINE_ENOUGH = 0.35;
/** How long the whole protein is shown before the camera goes into the pocket, in milliseconds. */
const ARRIVAL_PAUSE_MS = 260;
/** A contact line, and the one of the residue in front, as the radius of its dashes in angstroms. */
const CONTACT_RADIUS = 0.035;
const SPOT_RADIUS = 0.055;
/** The residue in front is drawn again with sticks this much thicker. */
const SPOT_SCALE = 1.5;

interface PoseEntry {
  id: string;
  /** What the page calls the pose: the name it has in a sentence (the id is an opaque key). */
  label: string;
  engine: string | undefined;
  text: string;
  structure: Structure;
  part: PartData;
  layer: number;
  colorSlot: number;
  fade: Fade;
  leaving: boolean;
  hydrogensHidden: number;
  /** The pose's file states its bond orders. */
  statesOrders: boolean;
  /** What the pose was last built with, so it is rebuilt when the roles asked for change and never for the same ones. */
  rolesKey: string;
  roles: PoseBuild['roles'];
  /** The ligand's own atoms (the pocket is chosen around these) and the protein trace that rides on the pose, if any. */
  ligandXyz: Float32Array;
  induced: PoseBuild['induced'];
}

interface Pick {
  set: PickSet;
  index: number;
  info: PickInfo;
}

/** An atom the person picked (or the keyboard cursor stands on), with where it is. */
interface Chosen {
  pick: Pick;
  xyz: Vec3;
}

export function createGlViewer(options: GlViewerOptions): GlViewer {
  const { elements: els, hooks } = options;
  const { host, canvas } = els;
  const win = host.ownerDocument.defaultView ?? window;
  const doc = host.ownerDocument;

  // ---- context ----------------------------------------------------------------------------------------------------
  const attributes: WebGLContextAttributes = { antialias: true, alpha: false, depth: true, powerPreference: 'high-performance', preserveDrawingBuffer: false };
  const context = canvas.getContext('webgl2', { ...attributes, stencil: true }) ?? canvas.getContext('webgl2', attributes);
  if (!context) throw new Error('viewer: WebGL 2 is not available');
  const gl: WebGL2RenderingContext = context;
  type Backend = Renderer | Spectrometer;
  let renderer: Backend | null;
  // What this GPU draws in time is learned from the frames it draws anyway, for each way of drawing (pacing.ts).
  let pace = pacers.webgl2;
  const timed = <B extends Backend>(backend: B, by: Pacer): B => {
    pace = by;
    backend.onCost = (ms, pixels) => by.sample(ms, pixels);
    return backend;
  };
  host.dataset.renderer = 'webgl2';
  /** A renderer that knows whether it is drawing in software. */
  const madeRenderer = (): Renderer => new Renderer(gl, readRendererInfo(gl).software);
  try {
    renderer = timed(madeRenderer(), pacers.webgl2);
  } catch (error) {
    // No viewer is made, so nothing will dispose this context. The stage that failed is taken out of the page and Try again makes a new canvas, so the
    // context has no use left: it goes back to the browser (which keeps about sixteen) instead of waiting for the collector (N010).
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    throw error;
  }
  let lost = false;
  let disposed = false;

  // ---- theme ------------------------------------------------------------------------------------------------------
  const reader: CssReader = createCssReader(host);
  const forcedQuery = win.matchMedia('(forced-colors: active)');
  const schemeQuery = win.matchMedia('(prefers-color-scheme: light)');
  const motionQuery = win.matchMedia('(prefers-reduced-motion: reduce)');
  let palette: Palette = buildPalette(reader.read, forcedQuery.matches, reader.readAlpha);
  const readSeconds = (name: string, fallback: number): number => {
    const raw = win.getComputedStyle(doc.documentElement).getPropertyValue(name).trim();
    const value = Number.parseFloat(raw);
    if (!Number.isFinite(value)) return fallback;
    return raw.endsWith('ms') ? value / 1000 : value;
  };
  const fadeSeconds = readSeconds('--dur-3', FADE_SECONDS);

  const reducedMotion = (): boolean => {
    const setting = doc.documentElement.getAttribute('data-motion');
    if (setting === 'reduce') return true;
    if (setting === 'full') return false;
    return motionQuery.matches;
  };

  /** The scene's colours as custom properties on the frame, so the legend shows exactly what is drawn. */
  const SWATCHES: [string, number][] = [
    ['--viewer-protein', SLOT.CHAIN0],
    ['--viewer-probe', SLOT.DOT],
    ['--viewer-cofactor', SLOT.CARBON_COFACTOR],
    ['--viewer-induced', SLOT.INDUCED],
    ['--viewer-box', SLOT.BOX],
    ['--viewer-pose', SLOT.CARBON_POSE],
    ['--viewer-pose-alt', SLOT.CARBON_POSE_ALT],
    ['--viewer-pose-reference', SLOT.CARBON_POSE_REFERENCE],
    ['--viewer-peptide-reference', SLOT.CARBON_PEPTIDE_REFERENCE],
    // The magnitude ramp, quiet end first: the legend draws exactly these steps.
    ...Array.from({ length: RAMP_STEPS }, (_, k): [string, number] => [`--viewer-ramp-${k}`, SLOT.RAMP0 + k]),
  ];
  const publishSwatches = (): void => {
    for (const [name, slot] of SWATCHES) {
      const c = slotColor(palette, slot);
      const part = (v: number) => Math.round(v * 1000) / 1000;
      els.swatchRoot.style.setProperty(name, `color(srgb ${part(c[0])} ${part(c[1])} ${part(c[2])})`);
    }
  };
  publishSwatches();

  // ---- scene state ------------------------------------------------------------------------------------------------
  let input: StageInput | null = null;
  let receptorText: string | null = null;
  /** What the receptor was last built coloured by (the range of the ramp), as a key: another key is another build. */
  let receptorColour = '';
  let receptorStructure: Structure | null = null;
  /** The text `receptorStructure` was read from. */
  let receptorBuiltFrom: string | null = null;
  let receptor: ReceptorBuild | null = null;
  let pocket: PartData | null = null;
  let pocketInfo = { names: [] as string[], count: 0, capped: false };
  const poses: PoseEntry[] = [];
  let boxShown: ViewerBox | null = null;
  let holdBox: { box: ViewerBox; basis: ViewerBox | null } | null = null;
  let measureMode: MeasureMode = 'distance';
  let chosen: Chosen[] = [];
  let cursor: Chosen | null = null;
  let cursorAt = -1;
  let candidates: Candidate[] | null = null;
  let pocketFocus: Vec3 | null = null;
  let selectionPart: PartData | null = null;
  let hover: Pick | null = null;
  let surface: ReturnType<typeof createDotSurface> | null = null;
  let surfaceWanted = false;
  let envelope: PartData | null = null;
  let probe: ProbeLayer | null = null;
  let probeWorker: Worker | null = null;
  // The finer surface around the pocket: who works on it, and the middle of the ball last asked for.
  let fineWorker: Worker | null = null;
  let fineCentre: Vec3 | null = null;
  let surfaceDots: Float32Array[] = [];
  // The contacts of the pose on show: where the server's pairs lie in the two files, the residue in front of the person, the label
  // that rides on its nearest contact, and the residue the pointer was last reported to be over.
  let placedContacts: PlacedContact[] = [];
  let placedFrom: { pairs: ViewerContacts['pairs']; pose: Structure; receptor: Structure } | null = null;
  let spotted: string | null = null;
  let labelled: PlacedContact | null = null;
  let hoverResidue: string | null = null;
  let contactParts: { contacts: PartData | null; spot: PartData | null } = { contacts: null, spot: null };

  const layerAlpha = new Float32Array(LAYER_COUNT).fill(1);
  layerAlpha[LAYER.SELECTION] = SELECTION_ALPHA;

  // ---- camera -----------------------------------------------------------------------------------------------------
  let viewport: Viewport = { width: Math.max(1, host.clientWidth), height: Math.max(1, host.clientHeight) };
  // Fill a high-density phone at native resolution. Limit the extra work to
  // a full HD buffer, keeping the existing 2x ceiling on larger canvases.
  const displayRatio = (width: number, height: number) => {
    const budget = Math.min(4, 4096 / Math.max(width, height), Math.sqrt((1920 * 1080) / (width * height)));
    return Math.min(win.devicePixelRatio || 1, Math.max(2, budget));
  };
  let dpr = displayRatio(viewport.width, viewport.height);
  const rig = new CameraRig({ target: [0, 0, 0], yaw: 0.55, pitch: 0.32, distance: 60 });
  let framed = false;
  let pendingFrame: { which: 'pocket' | 'protein'; resetAngles: boolean; immediate?: boolean } | null = { which: 'protein', resetAngles: true };
  // The way into the pocket: shown once for each protein, as a flight from the whole of it, a moment after it is on show.
  let arrived = false;
  let arrivalTimer = 0;
  let focusRadius = 20;
  let focusGoal = focusRadius;
  let focusSpeed = 0;
  let pocketView = false;
  const section = new Fade(0);

  const sceneBounds = (): BoundingSphere => {
    const spheres: BoundingSphere[] = [];
    if (receptor && receptor.part.radius > 0) spheres.push({ center: receptor.part.center, radius: receptor.part.radius });
    for (const p of poses) if (p.part.sphereCount > 0) spheres.push({ center: p.part.center, radius: p.part.radius });
    if (boxShown) spheres.push({ center: boxShown.center, radius: vlength(boxShown.size) / 2 });
    if (spheres.length === 0) return { center: [0, 0, 0], radius: 20 };
    return enclose(spheres);
  };

  const pocketSphere = (): BoundingSphere | null => {
    // A molecule on show is what the person looks at: the pocket is framed around it, and the box (an outline then) may reach
    // past the edge. With no molecule the box is the pocket.
    const live = poses.filter((p) => !p.leaving && p.part.sphereCount > 0);
    if (live.length > 0) {
      const sphere = enclose(live.map((p) => ({ center: p.part.center, radius: p.part.radius })));
      return { center: sphere.center, radius: sphere.radius + 8 };
    }
    if (boxShown) return { center: boxShown.center, radius: vlength(boxShown.size) / 2 + 6 };
    return null;
  };

  /** Whether the picture is drawn by a software rasteriser: a flight of the camera at a few frames a second is no flight, and is a cut. */
  const drawnInSoftware = (): boolean => renderer instanceof Renderer && renderer.soft;
  const limits = () => limitsFor(sceneBounds());

  /** Points the camera at the pocket or at the whole scene. `resetAngles` also returns it to the default angle of view. */
  const frame = (which: 'pocket' | 'protein', immediate: boolean, resetAngles = false): void => {
    const target = which === 'pocket' ? (pocketSphere() ?? sceneBounds()) : sceneBounds();
    // The eight angstrom margin is for framing. Do not keep that entire
    // thickness of foreground protein in front of a focused ligand.
    pocketView = which === 'pocket';
    const ligand = pocketView && poses.some((p) => !p.leaving && p.part.sphereCount > 0);
    focusGoal = ligand ? Math.max(4, target.radius - 7) : Math.max(8, target.radius);
    const cut = immediate || reducedMotion() || drawnInSoftware();
    if (cut) {
      focusRadius = focusGoal;
      focusSpeed = 0;
    }
    const next = frameSphere(target, viewport, resetAngles ? { yaw: DEFAULT_YAW, pitch: DEFAULT_PITCH } : { yaw: rig.goal.yaw, pitch: rig.goal.pitch });
    rig.setGoal(clampCamera(next, limits()), cut, true);
    framed = true;
    userMoved = false;
    request();
  };

  // ---- rendering loop (on demand) ---------------------------------------------------------------------------------
  let raf = 0;
  let lastTime = 0;
  let visible = true;
  let frames = 0;
  let readyAnnounced = false;
  let userMoved = false;
  let holdTimer = 0;

  function request(): void {
    if (raf || disposed || lost || !visible || doc.hidden) return;
    raf = win.requestAnimationFrame(tick);
  }

  function tick(now: number): void {
    raf = 0;
    if (disposed || lost || !renderer) return;
    const dt = Math.min(0.05, Math.max(0.001, (now - (lastTime || now - 16)) / 1000));
    lastTime = now;
    pace.beat(now);
    let moving = false;
    if (pendingFrame && viewport.width > 8 && viewport.height > 8) {
      const wanted = pendingFrame;
      pendingFrame = null;
      frame(wanted.which, wanted.immediate ?? !framed, wanted.resetAngles || !framed);
    }
    if (rig.step(dt, reducedMotion())) moving = true;
    if (focusRadius !== focusGoal) {
      [focusRadius, focusSpeed] = smoothDamp(focusRadius, focusSpeed, focusGoal, rig.omega, dt);
      if (reducedMotion() || Math.abs(focusRadius - focusGoal) < 0.005) {
        focusRadius = focusGoal;
        focusSpeed = 0;
      } else moving = true;
    }
    for (let i = poses.length - 1; i >= 0; i -= 1) {
      const entry = poses[i]!;
      if (entry.fade.step(dt, fadeSeconds)) moving = true;
      layerAlpha[entry.layer] = entry.fade.opacity;
      if (entry.leaving && entry.fade.value === 0) {
        poses.splice(i, 1);
        renderer.setPart(`pose:${entry.id}`, null);
        layerAlpha[entry.layer] = 1;
      }
    }
    // Both solid surfaces need a cut through the pocket itself.
    // Slide the depth plane with the camera. Never move or rescale atoms.
    section.to((envelope || probe) && pocketView && poses.some((p) => !p.leaving) ? 1 : 0, reducedMotion());
    if (section.step(dt, fadeSeconds)) moving = true;
    if (surface && stepSurface()) moving = true;
    drawNow(!moving && !drag && !gesture);
    if (moving && !raf) raf = win.requestAnimationFrame(tick);
  }

  /** Receptor parts nearer than this are faded out: the focus plane minus the radius of what is being looked at. */
  const slabNear = (): number => slabNearOf(rig.current.distance, focusRadius, section.opacity);
  const slabFeather = (): number => slabFeatherOf(focusRadius, section.opacity);

  /** Everything one frame needs, for a target of `width` by `height` pixels at `ratio` device pixels per CSS pixel. */
  const buildFrame = (width: number, height: number, ratio: number, pal: Palette, dragging: boolean): Frame =>
    makeFrame({ camera: rig.current, viewport, bounds: sceneBounds(), palette: pal, layerAlpha, focusRadius, section: section.opacity, width, height, ratio, box: boxShown, dragging });

  const hiddenParts = () => envelope ? ['receptor', 'pocket', 'spot', 'contacts'] : probe ? ['receptor'] : [];

  let drawnScale = 1;
  function drawNow(refined = true): void {
    if (!renderer || lost) return;
    // Some embedded browsers only expose a new density on the next draw.
    dpr = displayRatio(viewport.width, viewport.height);
    // At rest the view holds every pixel. In motion it holds as many as this GPU draws in time, and never fewer than
    // 0.6 of a CSS pixel along an edge: the picture is the same one, drawn smaller and shown at the same size.
    const scale = refined ? 1 : pace.scale(viewport.width * viewport.height * dpr * dpr, Math.max(0.3, Math.min(0.6, 0.6 / dpr)));
    if (scale !== drawnScale) host.dataset.scale = String(Math.round(100 * (drawnScale = scale)) / 100);
    const ratio = dpr * scale;
    const width = Math.max(1, Math.round(viewport.width * ratio));
    const height = Math.max(1, Math.round(viewport.height * ratio));
    if (!('surface' in renderer)) {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
    } else if (canvas.width > 1 && renderer.surface.style.visibility === 'visible') {
      // The WebGPU canvas covers this one now. Its last WebGL picture has done its work: give the buffers back.
      canvas.width = canvas.height = 1;
    }
    // A frame in motion that the GPU had no room for is asked for again in the next animation frame. A drag that stops
    // on such a frame would leave the picture one step behind its labels.
    if (renderer.draw(buildFrame(width, height, ratio, palette, drag !== null), { refined, hide: hiddenParts() }) === false) request();
    frames += 1;
    host.dataset.frame = String(frames);
    updateOverlays();
    if (!readyAnnounced) {
      readyAnnounced = true;
      host.dataset.gl = 'ready';
      hooks.onLifecycle('ready');
    }
  }

  // ---- saving an image of the view ---------------------------------------------------------------------------------
  const WHITE: RGB = [1, 1, 1];
  const BLACK: RGB = [0, 0, 0];
  const hex = (c: RGB): string => '#' + c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('');

  /** The light theme's colours, from the design tokens: what an image on white is drawn with, whatever theme the page is in. */
  let printPaletteCache: Palette | null = null;
  const printPalette = (): Palette => {
    if (!printPaletteCache) {
      const light = themeColors.light as unknown as Record<string, string>;
      printPaletteCache = buildPalette((name) => {
        const token = light[name.replace(/^--/, '')];
        return token ? (parseColor(token)?.rgb ?? null) : null;
      }, false);
    }
    return printPaletteCache;
  };
  const withBackground = (base: Palette, bg: RGB): Palette => {
    const data = Float32Array.from(base.data);
    data.set(bg, 3 * SLOT.BG);
    return { ...base, bg, data };
  };

  function drawScaleBar(ctx: CanvasRenderingContext2D, height: number, ratio: number, ink: RGB): void {
    const bar = niceScaleBar(pixelsPerAngstrom(viewport, rig.current.distance));
    const at = scaleBarBox(height, ratio, bar.px);
    const colour = hex(ink);
    ctx.strokeStyle = colour;
    ctx.fillStyle = colour;
    ctx.lineWidth = at.stroke;
    ctx.beginPath();
    ctx.moveTo(at.x, at.y);
    ctx.lineTo(at.x + at.length, at.y);
    ctx.moveTo(at.x, at.y - at.tick);
    ctx.lineTo(at.x, at.y + at.tick);
    ctx.moveTo(at.x + at.length, at.y - at.tick);
    ctx.lineTo(at.x + at.length, at.y + at.tick);
    ctx.stroke();
    ctx.font = `${at.font}px ${win.getComputedStyle(host).fontFamily || 'sans-serif'}`;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(copy('ui.viewer.scale_label', { value: formatDecimal(bar.angstrom, bar.angstrom < 1 ? 1 : 0) }), at.x, at.labelY);
  }

  /**
   * An image of the view. `theme` is the settled picture as it is shown: the WebGL canvas itself, or on WebGPU the same
   * picture drawn again off screen. The others are always drawn again off screen: `white` on white with the
   * light theme's colours; `publication` the same at twice the pixels (within what a file and a GPU should hold), without the
   * halos of a measurement, and with a scale bar in the picture; `transparent` in the page's own colours, cut out by drawing
   * it over white and over black and keeping the difference. None of them has any of the page's controls: the canvas holds
   * only the scene.
   */
  async function renderImage(variant: SnapshotVariant): Promise<Blob | null> {
    if (lost || disposed || !renderer) return null;
    const toBlob = (c: HTMLCanvasElement) => new Promise<Blob | null>((resolve) => c.toBlob((blob) => resolve(blob), 'image/png'));
    const gpu = renderer;
    const screen = variant === 'theme';
    if (screen) {
      drawNow();
      // The WebGL canvas holds the settled picture as soon as it is asked for. The WebGPU canvas is given it a moment
      // later, and not at all while the view moves: the same picture is drawn off screen there, as the other images are.
      if (!('surface' in gpu)) return toBlob(canvas);
    }
    const longest = Math.max(viewport.width, viewport.height);
    const ratio = variant === 'publication' ? publicationRatio(viewport.width, viewport.height, gpu.maxTargetSize) : Math.min(dpr, gpu.maxTargetSize / longest);
    const width = Math.max(1, Math.round(viewport.width * ratio));
    const height = Math.max(1, Math.round(viewport.height * ratio));
    const base = variant === 'transparent' || screen ? palette : printPalette();
    const hide = hiddenParts();
    if (variant === 'publication') hide.push('selection');
    const draw = async (bg: RGB) => flipRows(await gpu.renderToPixels(buildFrame(width, height, ratio, withBackground(base, bg), false), { hide }), width, height);
    const pixels = screen ? withFullAlpha(flipRows(await gpu.renderToPixels(buildFrame(width, height, ratio, base, false), { hide, backdrop: true }), width, height)) :
      variant !== 'transparent' ? withFullAlpha(await draw(WHITE)) :
      'surface' in gpu ? flipRows(await gpu.renderToPixels(buildFrame(width, height, ratio, base, false), { hide, transparent: true }), width, height) :
        matteOverWhiteAndBlack(...await Promise.all([draw(WHITE), draw(BLACK)]));
    const out = doc.createElement('canvas');
    out.width = width;
    out.height = height;
    const ctx = out.getContext('2d');
    if (!ctx) return null;
    ctx.putImageData(new ImageData(pixels, width, height), 0, 0);
    if (variant === 'publication') drawScaleBar(ctx, height, ratio, slotColor(base, SLOT.INK));
    return toBlob(out);
  }

  /**
   * The image, or null when it cannot be made (the contract of `snapshot`, and what the page turns into "could not be made in this
   * browser"). A GPU that cannot allocate the off-screen target (the one at twice the pixels, most of all) makes the renderer
   * throw: that must not escape as a rejection, which nothing awaits, with the page left saying it is preparing an image.
   */
  async function makeImage(variant: SnapshotVariant): Promise<Blob | null> {
    try {
      return await renderImage(variant);
    } catch (error) {
      console.error('[viewer] the image could not be made', error);
      return null;
    }
  }

  // ---- overlays ---------------------------------------------------------------------------------------------------
  let lastHud = '';
  function updateOverlays(): void {
    const cam = rig.current;
    const box = boxShown;
    for (const id of HANDLE_IDS) {
      const el = els.handles[id];
      if (!box || !input?.editable) {
        el.hidden = true;
        continue;
      }
      const p = toScreen(cam, viewport, handlePosition(box, id));
      const inside = p.front && p.x > -16 && p.x < viewport.width + 16 && p.y > -16 && p.y < viewport.height + 16;
      el.hidden = !inside;
      if (inside) el.style.transform = `translate3d(${r1(p.x)}px, ${r1(p.y)}px, 0)`;
    }
    const bar = niceScaleBar(pixelsPerAngstrom(viewport, cam.distance));
    els.scaleBar.style.width = `${r0(bar.px)}px`;
    els.scaleLabel.textContent = copy('ui.viewer.scale_label', { value: formatDecimal(bar.angstrom, bar.angstrom < 1 ? 1 : 0) });
    const axes = axisDirections(cam);
    for (const key of ['x', 'y', 'z'] as const) {
      const a = axes[key];
      const tip = { x: TRIAD_RADIUS + a.x * TRIAD_RADIUS, y: TRIAD_RADIUS + a.y * TRIAD_RADIUS };
      els.triad[key].line.setAttribute('x2', r1(tip.x));
      els.triad[key].line.setAttribute('y2', r1(tip.y));
      els.triad[key].label.setAttribute('x', r1(TRIAD_RADIUS + a.x * (TRIAD_RADIUS + 9)));
      els.triad[key].label.setAttribute('y', r1(TRIAD_RADIUS + a.y * (TRIAD_RADIUS + 9) + 3.5));
      els.triad[key].line.style.opacity = String(0.55 + 0.45 * (1 - Math.abs(a.depth)));
    }
    let text = '';
    if (box) {
      text = copy('ui.viewer.hud_box', { x: formatDecimal(box.size[0], 1), y: formatDecimal(box.size[1], 1), z: formatDecimal(box.size[2], 1) });
      text += `\n${copy('ui.viewer.hud_centre', { x: formatDecimal(box.center[0], 2), y: formatDecimal(box.center[1], 2), z: formatDecimal(box.center[2], 2) })}`;
    }
    const measured = measurementOf(measureMode, chosen.map((c) => c.xyz));
    if (measured) text += `${text ? '\n' : ''}${measured.kind === 'distance' ? copy('ui.viewer.hud_distance', { value: formatDecimal(measured.value, 2) }) : copy('ui.viewer.hud_angle', { value: formatDecimal(measured.value, 1) })}`;
    if (text !== lastHud) {
      lastHud = text;
      els.hud.textContent = text;
      els.hud.hidden = text === '';
    }
    // The label of the contact in front rides on the middle of its line.
    const tag = els.contact;
    if (tag && labelled) {
      const at = toScreen(cam, viewport, [(labelled.a[0] + labelled.b[0]) / 2, (labelled.a[1] + labelled.b[1]) / 2, (labelled.a[2] + labelled.b[2]) / 2]);
      const inside = at.front && at.x > 0 && at.x < viewport.width && at.y > 0 && at.y < viewport.height;
      tag.hidden = !inside;
      if (inside) {
        const x = Math.min(Math.max(8, at.x + 8), Math.max(8, viewport.width - tag.offsetWidth - 8));
        const y = Math.min(Math.max(8, at.y - 28), Math.max(8, viewport.height - tag.offsetHeight - 8));
        tag.style.transform = `translate3d(${r0(x)}px, ${r0(y)}px, 0)`;
      }
    }
    // The ring of the keyboard cursor stays on its atom while the camera moves, and so does its tooltip.
    if (cursor && !hover) syncTooltip();
  }

  // ---- building the scene from the input --------------------------------------------------------------------------
  const poseSlot = (overlay: ViewerPoseOverlay, ordinal: number): number => {
    if (overlay.tint === 'reference') return SLOT.CARBON_POSE_REFERENCE;
    if (overlay.tint === 'peptide') return SLOT.CARBON_PEPTIDE_REFERENCE;
    if (overlay.tint === 'comparison') return SLOT.CARBON_POSE_ALT;
    const key = overlay.engine ? engineKey(overlay.engine) : null;
    if (key && ENGINE_SLOT[key]) return ENGINE_SLOT[key]!;
    return ordinal === 0 ? SLOT.CARBON_POSE : SLOT.CARBON_POSE_ALT;
  };

  function allocateLayer(): number {
    const used = new Set(poses.map((p) => p.layer));
    for (let l = LAYER.POSE; l < LAYER.POSE + POSE_LAYERS; l += 1) if (!used.has(l)) return l;
    return LAYER.POSE;
  }

  /**
   * Brings the drawn poses in line with `next`. `changed` is a different set of poses or different coordinates (a new scene: the
   * camera may reframe and the picks are cleared); `rolesOnly` is the same file with other bond roles drawn on it, which is an
   * overlay being switched, not a new scene, so the camera and the person's picks stay where they are. `renamed` is a pose that
   * is called something else now (the words that name its atoms change, the atoms do not).
   */
  function reconcilePoses(next: ViewerPoseOverlay[], showRoles: boolean): { changed: boolean; rolesOnly: boolean; renamed: boolean } {
    let changed = false;
    let rolesOnly = false;
    let renamed = false;
    const animate = !reducedMotion() && (poses.length > 0 || receptor !== null);
    const wanted = new Set(next.map((p) => p.id));
    for (const entry of poses) {
      if (!wanted.has(entry.id) && !entry.leaving) {
        entry.leaving = true;
        entry.fade.to(0, !animate);
        changed = true;
      }
    }
    next.forEach((overlay, ordinal) => {
      const roles = showRoles ? (overlay.roles ?? null) : null;
      const key = rolesKey(roles);
      const colorSlot = poseSlot(overlay, ordinal);
      // A pose asked for again while it is still fading out is the same pose: it comes back, from where its fade had got to. A
      // second entry under its id would share the renderer part of the first (the parts are kept by id), and when the first fade
      // ended it would take the second's part away: the page counting a pose that is no longer drawn.
      const existing = poses.find((p) => p.id === overlay.id && !p.leaving) ?? poses.find((p) => p.id === overlay.id);
      if (existing) {
        if (existing.leaving) {
          existing.leaving = false;
          existing.fade.to(1, !animate);
          changed = true;
        }
        if (existing.label !== overlay.label || existing.engine !== overlay.engine) renamed = true;
        existing.label = overlay.label;
        existing.engine = overlay.engine;
        if (existing.text === overlay.structureText && existing.rolesKey === key && existing.colorSlot === colorSlot) return;
        // Same pose id, new coordinates or other roles: replace in place.
        const sameFile = existing.text === overlay.structureText;
        const structure = sameFile ? existing.structure : parseStructure(overlay.structureText);
        const built = buildPose(structure, overlay.id, existing.layer, colorSlot, roles, overlay.tint === 'peptide');
        existing.colorSlot = colorSlot;
        existing.structure = structure;
        existing.part = built.part;
        existing.text = overlay.structureText;
        existing.hydrogensHidden = built.hydrogensHidden;
        existing.statesOrders = built.statesOrders;
        existing.rolesKey = key;
        existing.roles = built.roles;
        existing.ligandXyz = built.ligandXyz;
        existing.induced = built.induced;
        renderer?.setPart(`pose:${overlay.id}`, built.part);
        if (sameFile) rolesOnly = true;
        else changed = true;
        return;
      }
      const structure = parseStructure(overlay.structureText);
      if (structure.count === 0) return;
      const layer = allocateLayer();
      const built = buildPose(structure, overlay.id, layer, colorSlot, roles, overlay.tint === 'peptide');
      const fade = new Fade(animate ? 0 : 1);
      fade.to(1, !animate);
      poses.push({ id: overlay.id, label: overlay.label, engine: overlay.engine, text: overlay.structureText, structure, part: built.part, layer, colorSlot, fade, leaving: false, hydrogensHidden: built.hydrogensHidden, statesOrders: built.statesOrders, rolesKey: key, roles: built.roles, ligandXyz: built.ligandXyz, induced: built.induced });
      layerAlpha[layer] = fade.opacity;
      renderer?.setPart(`pose:${overlay.id}`, built.part);
      changed = true;
    });
    return { changed, rolesOnly, renamed };
  }

  const colourKey = (by: StageInput['colorBy']): string => (by ? `${by.min}|${by.max}` : '');

  function rebuildReceptor(text: string | null): void {
    receptorText = text;
    receptorColour = colourKey(input?.colorBy);
    // The file is read again only when it is another file: a change of colour keeps the structure it already read.
    if (!receptorStructure || text !== receptorBuiltFrom) receptorStructure = text ? parseStructure(text) : null;
    receptorBuiltFrom = text;
    receptor = receptorStructure && receptorStructure.count > 0 ? buildReceptor(receptorStructure, input?.colorBy ?? null, renderer instanceof Renderer && renderer.soft) : null;
    candidates = null;                                  // the keyboard walk includes the receptor's hetero atoms
    renderer?.setPart('receptor', receptor ? receptor.part : null);
  }

  function rebuildPocket(): void {
    pocket = null;
    pocketFocus = null;
    candidates = null;
    pocketInfo = { names: [], count: 0, capped: false };
    renderer?.setPart('pocket', null);
    if (!receptorStructure || receptorStructure.count === 0) return;
    const live = poses.filter((p) => !p.leaving);
    const total = live.reduce((n, p) => n + p.ligandXyz.length / 3, 0);
    const ligand = new Float32Array(total * 3);
    let offset = 0;
    for (const p of live) {
      ligand.set(p.ligandXyz, offset);
      offset += p.ligandXyz.length;
    }
    const box = input?.box ?? null;
    if (total === 0 && !box) return;
    const selected = selectPocket(receptorStructure, { ligand, box }, POCKET_CUTOFF, STICK_RESIDUES);
    if (selected.residues.length === 0) return;
    pocket = buildPocket(receptorStructure, selected.residues);
    pocketFocus = selected.focus;
    renderer?.setPart('pocket', pocket);
    pocketInfo = { names: pocketNames(receptorStructure, selected.residues, selected.focus), count: selected.qualified, capped: selected.capped };
  }

  function tallyRoles(shown: PoseEntry[]): NonNullable<SceneInfo['roles']> {
    const total = { free: 0, frozen: 0, user: 0, cut: 0, mismatch: 0 };
    for (const p of shown) {
      if (!p.roles) continue;
      total.free += p.roles.free;
      total.frozen += p.roles.frozen;
      total.user += p.roles.user;
      total.cut += p.roles.cut;
      if (p.roles.mismatch) total.mismatch += 1;
    }
    return total;
  }

  function reportInfo(): void {
    const s = receptorStructure;
    const shown = poses.filter((p) => !p.leaving);
    const info: SceneInfo = {
      chains: receptor?.chains ?? 0,
      residues: s?.stats.residues ?? 0,
      atoms: s?.stats.atoms ?? 0,
      hydrogensHidden: s?.stats.hydrogens ?? 0,
      waters: s?.stats.waters ?? 0,
      poseCount: poses.filter((p) => !p.leaving).length,
      cofactors: receptor?.cofactors ?? [],
      pocketResidues: pocketInfo.names.slice(0, 14),
      pocketResidueCount: pocketInfo.count,
      pocketCapped: pocketInfo.capped,
      pocketCap: STICK_RESIDUES,
      hasBox: boxShown !== null,
      poseBondOrders: shown.length === 0 ? null : shown.every((p) => p.statesOrders) ? 'stated' : 'single',
      roles: shown.some((p) => p.roles) ? tallyRoles(shown) : null,
      inducedBackbone: shown.some((p) => p.induced) ? shown.reduce((sum, p) => ({ chains: sum.chains + (p.induced?.chains ?? 0), residues: sum.residues + (p.induced?.residues ?? 0) }), { chains: 0, residues: 0 }) : null,
    };
    hooks.onInfo(info);
  }

  function syncBoxFromInput(): void {
    if (drag) return;
    boxShown = holdBox ? holdBox.box : (input?.box ?? null);
    request();
  }

  function releaseHold(): void {
    holdBox = null;
    holdTimer = 0;
    syncBoxFromInput();
  }

  // ---- the surface ------------------------------------------------------------------------------------------------
  function cancelProbe() {
    probeWorker?.terminate();
    probeWorker = null;
  }

  function probeUnavailable() {
    cancelProbe();
    // A finer surface that is still on its way is no use without the whole one, and would have no room to be put on show.
    fineWorker?.terminate();
    fineWorker = null;
    fineCentre = null;
    probe = null;
    hooks.onSurface({ state: 'unavailable', fraction: 0 });
  }

  const hireWorker = () => new Worker(new URL('./probe.worker.ts', import.meta.url), { type: 'module' });

  function showProbe(layer: ProbeLayer) {
    renderer?.setProbe(layer);
    probe = layer;
    hooks.onSurface({ state: 'done', fraction: 1, spacing: layer.spacing, fine: layer.fine?.spacing });
    request();
  }

  /** Asks for the surface around the pocket on a finer grid, once the whole one is on show. Without it the whole one stays as it is. */
  function refineProbe() {
    const s = receptorStructure, whole = probe, centre = pocketFocus ?? boxShown?.center;
    if (!whole || !s || !centre || whole.spacing < FINE_ENOUGH || (fineCentre && vdistance(fineCentre, centre) < REGION_RADIUS / 2)) return;
    fineWorker?.terminate();
    let worker: Worker;
    try {
      worker = hireWorker();
    } catch {
      // No worker for the finer one: the whole surface stays as it is.
      fineWorker = null;
      fineCentre = null;
      return;
    }
    fineCentre = centre;
    fineWorker = worker;
    worker.onmessage = async ({ data }: MessageEvent<ProbeResponse>) => {
      if (worker !== fineWorker || 'fraction' in data) return;
      worker.terminate();
      if (!data.mesh) return;
      const { prepareProbe } = await import('./probe-layer');
      if (disposed || worker !== fineWorker) return;
      try {
        showProbe(prepareProbe(whole, data.mesh));
      } catch {
        // No room for the finer one: the whole surface goes back, and if even that has no room there is no surface.
        try {
          showProbe(prepareProbe(whole));
        } catch {
          probeUnavailable();
        }
      }
    };
    worker.postMessage({ xyz: s.xyz, z: s.z, region: { center: centre, radius: REGION_RADIUS } } satisfies ProbeInput);
  }

  function startProbe(xyz: Float32Array, z: Uint8Array) {
    hooks.onSurface({ state: 'working', fraction: 0 });
    try {
      const worker = hireWorker();
      probeWorker = worker;
      worker.onmessage = async ({ data }: MessageEvent<ProbeResponse>) => {
        if (disposed || worker !== probeWorker) return;
        if ('fraction' in data) {
          hooks.onSurface({ state: 'working', fraction: data.fraction });
          return;
        }
        if (!data.mesh) return probeUnavailable();
        try {
          const { prepareProbe } = await import('./probe-layer');
          if (disposed || worker !== probeWorker) return;
          showProbe(prepareProbe(data.mesh));
        } catch {
          if (!disposed && worker === probeWorker) probeUnavailable();
          return;
        }
        cancelProbe();
        candidates = null;
        cursorAt = -1;
        hover = null;
        reportHover();
        syncTooltip();
        refineProbe();
      };
      worker.onerror = worker.onmessageerror = () => {
        if (!disposed && worker === probeWorker) probeUnavailable();
      };
      worker.postMessage({ xyz, z });
    } catch {
      probeUnavailable();
    }
  }

  function startSurface(): void {
    stopSurface();
    const s = receptorStructure;
    if (!s || s.count === 0) return;
    if (input?.probe) return startProbe(s.xyz, s.z);
    if (!renderer) return;
    if (input?.envelope) {
      envelope = buildEnvelope(s);
      renderer.setPart('envelope', envelope);
      hooks.onSurface({ state: 'done', fraction: 1 });
      request();
      return;
    }
    const heavy: number[] = [];
    for (let i = 0; i < s.count; i += 1) if (s.z[i] !== 1) heavy.push(i);
    surface = createDotSurface({ xyz: s.xyz, z: s.z, emit: heavy, density: heavy.length <= DENSE_SURFACE_BUDGET ? 3 : 1 });
    surfaceDots = [];
    renderer.setDots(new Float32Array(0));
    hooks.onSurface({ state: 'working', fraction: 0 });
    request();
  }

  function stopSurface(): void {
    cancelProbe();
    fineWorker?.terminate();
    fineWorker = null;
    fineCentre = null;
    if (probe) renderer?.setProbe(null);
    probe = null;
    envelope = null;
    candidates = null;
    cursorAt = -1;
    renderer?.setPart('envelope', null);
    surface = null;
    surfaceDots = [];
    renderer?.setDots(new Float32Array(0));
    hooks.onSurface({ state: 'idle', fraction: 0 });
  }

  /** Returns true while the surface still has atoms to process. */
  function stepSurface(): boolean {
    if (!surface || !renderer) return false;
    const started = win.performance.now();
    let last = { done: false, fraction: 0 };
    do {
      const slice = surface.step(SURFACE_ATOMS_PER_STEP);
      if (slice.points.length > 0) {
        surfaceDots.push(slice.points);
        renderer.appendDots(slice.points);
      }
      last = slice;
    } while (!last.done && win.performance.now() - started < SURFACE_BUDGET_MS);
    hooks.onSurface({ state: last.done ? 'done' : 'working', fraction: last.fraction });
    if (last.done) surface = null;
    return !last.done;
  }

  // ---- picking, selecting and measuring ---------------------------------------------------------------------------
  function localPoint(e: { clientX: number; clientY: number }): [number, number] {
    const rect = canvas.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  function pickAt(px: number, py: number): Pick | null {
    const cam = rig.current;
    const ray = pixelRay(cam, viewport, px, py);
    const minRadius = 5 / pixelsPerAngstrom(viewport, cam.distance);
    // The protein is cut or tapered in front of the focus plane (the slab); what cannot be seen cannot be picked.
    const cosine = Math.max(0.2, vdot(ray.dir, basisOf(cam).forward));
    const slabbedT = Math.max(0, slabNear() - 0.5 * slabFeather()) / cosine;
    let best: { set: PickSet; index: number; t: number } | null = null;
    const sets: { set: PickSet; minT: number }[] = [];
    if (receptor && !envelope && !probe) sets.push({ set: receptor.part.picks, minT: slabbedT });
    if (pocket && !envelope) sets.push({ set: pocket.picks, minT: slabbedT });
    if (envelope) sets.push({ set: envelope.picks, minT: slabbedT });
    for (const p of poses) if (!p.leaving) sets.push({ set: p.part.picks, minT: 0 });
    for (const { set, minT } of sets) {
      const hit = pickNearest(ray, set.centers, set.radii, set.count, minRadius, minT);
      if (hit && (best === null || hit.t < best.t)) best = { set, index: hit.index, t: hit.t };
    }
    if (!best || probe?.occludes(ray, slabbedT, best.t)) return null;
    return { set: best.set, index: best.index, info: best.set.describe(best.index) };
  }

  /**
   * What a pose is called in a sentence: the label the page gave it, told apart from another pose of the same label by its engine.
   * It is read when the sentence is made, never kept with the atom: a pose that is renamed without moving keeps the part it was
   * built as, and the picks it answers must say the new name. (`PickInfo.pose` is the pose's id, an opaque key.)
   */
  const poseName = (id: string): string => {
    const engineName = (engine: string): string => {
      const key = engineKey(engine);
      return key ? engineTokens[key].name : engine;
    };
    const named = poseNames(poses.filter((p) => !p.leaving), engineName).get(id);
    if (named !== undefined) return named;
    // A pose on its way out is not in the list any more but still has its label.
    return poses.find((p) => p.id === id)?.label || id;
  };

  const describePick = (info: PickInfo): string => {
    const xyz = { x: formatDecimal(info.xyz[0], 2), y: formatDecimal(info.xyz[1], 2), z: formatDecimal(info.xyz[2], 2) };
    if (info.kind === 'residue') {
      const by = input?.colorBy;
      const where = copy('ui.viewer.pick_residue', { residue: info.residue, chain: info.chain, ...xyz });
      return by && info.value !== null && info.value !== undefined ? `${where} ${copy('ui.viewer.pick_value', { label: by.label, value: formatDecimal(info.value, 2), unit: by.unit })}` : where;
    }
    if (info.pose) return copy('ui.viewer.pick_pose_atom', { element: info.element, atom: info.atom, pose: poseName(info.pose), ...xyz });
    return copy('ui.viewer.pick_atom', { element: info.element, atom: info.atom, residue: info.residue, chain: info.chain, ...xyz });
  };

  /** An atom in a sentence: the pose's name for a ligand atom, the residue and chain for the protein's (a number alone is ambiguous across chains). */
  const describeShort = (info: PickInfo): string => {
    if (info.kind === 'residue') return `${info.residue} ${info.chain}`;
    return info.pose ? `${info.element} ${info.atom} ${poseName(info.pose)}` : `${info.element} ${info.atom} ${info.residue} ${info.chain}`;
  };

  /** The tooltip shows what the pointer is over, or else the atom the keyboard cursor stands on, at its place on screen. */
  function syncTooltip(): void {
    const tip = els.tooltip;
    const target = hover ?? cursor?.pick ?? null;
    if (!target) {
      if (!tip.hidden) tip.hidden = true;
      canvas.style.cursor = drag ? 'grabbing' : 'grab';
      return;
    }
    let px: number;
    let py: number;
    if (hover && hoverAt) [px, py] = hoverAt;
    else {
      const at = toScreen(rig.current, viewport, target.info.xyz);
      px = at.x;
      py = at.y;
    }
    const text = describePick(target.info);
    if (tip.textContent !== text) tip.textContent = text;
    tip.hidden = false;
    const x = Math.min(Math.max(8, px + 14), Math.max(8, viewport.width - tip.offsetWidth - 8));
    const y = Math.min(Math.max(8, py + 16), Math.max(8, viewport.height - tip.offsetHeight - 8));
    tip.style.transform = `translate3d(${r0(x)}px, ${r0(y)}px, 0)`;
    canvas.style.cursor = hover ? 'pointer' : drag ? 'grabbing' : 'grab';
  }

  // ---- the contacts of the pose on show ------------------------------------------------------------------------------
  /** A part of cylinders and nothing else: nothing picks it and nothing casts a shadow from it. */
  const linesPart = (cylinders: number[]): PartData => ({
    id: 'contacts',
    spheres: new Float32Array(0),
    sphereCount: 0,
    cylinders: Float32Array.from(cylinders),
    cylinderCount: cylinders.length / CYLINDER_FLOATS,
    ribbon: new Float32Array(0),
    ribbonCount: 0,
    picks: {
      centers: new Float32Array(0),
      radii: new Float32Array(0),
      count: 0,
      describe: () => {
        throw new Error('viewer: the contact lines are not pickable');
      },
    },
    center: [0, 0, 0],
    radius: 0,
  });

  /** The residue a pick belongs to, as the contacts name it; null for the pose's atoms and for the backbone. */
  const residueOf = (pick: Pick | null): string | null => {
    const info = pick?.info;
    if (!info || info.kind !== 'atom' || info.pose) return null;
    return `${info.chain && !info.blankChain ? `${info.chain}:` : ''}${info.residue.replace(' ', '')}`;
  };

  /** The residue the pointer is over or, with none, the one the keyboard cursor stands in: either puts it in front for the page. */
  function reportHover(): void {
    const key = residueOf(hover ?? cursor?.pick ?? null);
    if (key === hoverResidue) return;
    hoverResidue = key;
    hooks.onResidueHover?.(key);
  }

  /** The label on the nearest contact of the residue in front: which atoms, and how far apart the server says they are. */
  function labelContact(): void {
    const tag = els.contact;
    if (!tag) return;
    if (!labelled) {
      if (!tag.hidden) tag.hidden = true;
      return;
    }
    const pose = poses.find((p) => p.id === input?.contacts?.pose);
    const text = copy('ui.viewer.contact_label', { residue: labelled.contact.residue, atom: labelled.contact.atom, ligand: labelled.contact.ligandAtom ?? pose?.structure.names[labelled.ligandAtom] ?? labelled.contact.ligandElement, distance: formatDecimal(labelled.contact.distance, 2) });
    if (tag.textContent !== text) tag.textContent = text;
  }

  /** Puts the lines of the contacts and the residue in front into the renderer. Cheap: it runs again whenever the residue in front changes. */
  function rebuildContacts(): void {
    const wanted = input?.contacts ?? null;
    const pose = wanted ? poses.find((p) => p.id === wanted.pose && !p.leaving) : undefined;
    const s = receptorStructure;
    spotted = wanted?.spot ?? null;
    if (!wanted || !pose || !s) {
      placedContacts = [];
      placedFrom = null;
      labelled = null;
      contactParts = { contacts: null, spot: null };
    } else {
      if (!placedFrom || placedFrom.pairs !== wanted.pairs || placedFrom.pose !== pose.structure || placedFrom.receptor !== s) {
        placedContacts = placeContacts(s, pose.structure, wanted.pairs);
        placedFrom = { pairs: wanted.pairs, pose: pose.structure, receptor: s };
      }
      const cylinders: number[] = [];
      for (const pair of pairsToDraw(placedContacts, spotted)) {
        const front = pair.contact.residue === spotted;
        cylinders.push(...dashes(pair, pose.structure, s, front ? SPOT_RADIUS : CONTACT_RADIUS, front ? SLOT.INK : SLOT.INK2, pose.layer));
      }
      const at = spotted ? s.residues.findIndex((r) => keyOfResidue(r) === spotted) : -1;
      contactParts = { contacts: cylinders.length > 0 ? linesPart(cylinders) : null, spot: at >= 0 ? buildPocket(s, [at], SPOT_SCALE) : null };
      labelled = spotted ? nearestOf(placedContacts, spotted) : null;
    }
    renderer?.setPart('contacts', contactParts.contacts);
    renderer?.setPart('spot', contactParts.spot);
    labelContact();
    request();
  }

  const needed = (): number => MEASURE_ATOMS[measureMode];
  const livePoses = (): PoseEntry[] => poses.filter((p) => !p.leaving);

  /** Halos around the picked atoms, the keyboard cursor's ring, and the lines of the measurement. */
  function rebuildSelection(): void {
    selectionPart = null;
    if (chosen.length === 0 && !cursor) {
      renderer?.setPart('selection', null);
      request();
      return;
    }
    const halo = (c: Chosen, scale: number, least: number): number => Math.max(least, c.pick.set.radii[c.pick.index]! * scale);
    const spheres: number[] = [];
    const cylinders: number[] = [];
    for (const c of chosen) spheres.push(c.xyz[0], c.xyz[1], c.xyz[2], halo(c, 1.8, 0.55), SLOT.SELECT, LAYER.SELECTION);
    if (cursor) spheres.push(cursor.xyz[0], cursor.xyz[1], cursor.xyz[2], halo(cursor, 2.4, 0.78), SLOT.FOCUS, LAYER.SELECTION);
    // The arms of the measurement: one line for a distance, up to two meeting at the second pick for an angle. The lines are
    // solid (the box layer is never faded); the halos are the faded ones.
    for (let i = 1; i < chosen.length; i += 1) {
      const a = chosen[i - 1]!.xyz;
      const b = chosen[i]!.xyz;
      cylinders.push(a[0], a[1], a[2], b[0], b[1], b[2], 0.06, SLOT.SELECT, SLOT.SELECT, LAYER.BOX, 0, 0);
    }
    selectionPart = {
      id: 'selection',
      spheres: Float32Array.from(spheres),
      sphereCount: spheres.length / 6,
      cylinders: Float32Array.from(cylinders),
      cylinderCount: cylinders.length / CYLINDER_FLOATS,
      ribbon: new Float32Array(0),
      ribbonCount: 0,
      picks: {
        centers: new Float32Array(0),
        radii: new Float32Array(0),
        count: 0,
        describe: () => {
          throw new Error('viewer: the selection halos are not pickable');
        },
      },
      center: [0, 0, 0],
      radius: 0,
    };
    renderer?.setPart('selection', selectionPart);
    request();
  }

  function announceMeasure(): void {
    const last = chosen[chosen.length - 1]!;
    const result = measurementOf(measureMode, chosen.map((c) => c.xyz));
    if (result?.kind === 'distance') {
      hooks.onAnnounce(copy('ui.viewer.measured', { value: formatDecimal(result.value, 2), a: describeShort(chosen[0]!.pick.info), b: describeShort(chosen[1]!.pick.info) }));
    } else if (result?.kind === 'angle') {
      hooks.onAnnounce(copy('ui.viewer.measured_angle', { value: formatDecimal(result.value, 1), a: describeShort(chosen[0]!.pick.info), b: describeShort(chosen[1]!.pick.info), c: describeShort(chosen[2]!.pick.info) }));
    } else if (chosen.length >= needed()) {
      hooks.onAnnounce(copy('ui.viewer.measure_degenerate'));
    } else {
      const more = needed() - chosen.length;
      const next = measureMode === 'distance' ? copy('ui.viewer.measure_more_distance') : copy('ui.viewer.measure_more_angle', { count: more });
      hooks.onAnnounce(`${copy('ui.viewer.selected', { what: describePick(last.pick.info) })} ${next}`);
    }
  }

  /** Adds an atom to the measurement; a full measurement starts a new one. */
  function addChosen(entry: Chosen): void {
    if (chosen.length >= needed()) chosen = [];
    chosen.push(entry);
    rebuildSelection();
    announceMeasure();
  }

  function clearSelection(): boolean {
    const had = chosen.length > 0 || cursor !== null;
    chosen = [];
    cursor = null;
    cursorAt = -1;
    if (had) {
      rebuildSelection();
      reportHover();
      syncTooltip();
      hooks.onAnnounce(copy('ui.viewer.cleared'));
    }
    return had;
  }

  /** Clears without a sentence: the scene changed, or the kind of measurement did, and the old picks mean nothing now. */
  function clearSelectionQuietly(): void {
    if (chosen.length === 0 && !cursor) return;
    chosen = [];
    cursor = null;
    cursorAt = -1;
    rebuildSelection();
    reportHover();
    syncTooltip();
  }

  function clickAt(px: number, py: number): void {
    const hit = pickAt(px, py);
    if (!hit) {
      clearSelection();
      hooks.onResidueClick?.(null);
      return;
    }
    const residue = residueOf(hit);
    if (residue) hooks.onResidueClick?.(residue);
    addChosen({ pick: hit, xyz: hit.info.xyz });
  }

  // The keyboard walk: every atom of the shown poses, then the pocket residues' atoms nearest first, then the receptor's hetero atoms (cofactors, metals, ions)
  // nearest first: they are drawn and the pointer picks them, so the keyboard must reach them (N009).
  function heteroPicks(): HeteroPicks | undefined {
    const set = receptor?.part.picks;
    if (!set) return undefined;
    const indexes: number[] = [];
    for (let i = 0; i < set.count; i += 1) if (set.describe(i).kind === 'atom') indexes.push(i);
    return indexes.length > 0 ? { centers: set.centers, indexes } : undefined;
  }

  function candidateList(): Candidate[] {
    const target = envelope ?? pocket;
    if (!candidates) candidates = candidateOrder(livePoses().map((p) => p.part.picks.count), target?.picks.centers ?? new Float32Array(0), target?.picks.count ?? 0, pocketFocus, envelope || probe ? undefined : heteroPicks());
    return candidates;
  }

  function pickOf(c: Candidate): Pick | null {
    const live = livePoses();
    const set = c.group < live.length ? live[c.group]!.part.picks : c.group === live.length ? (envelope ?? pocket)?.picks : receptor?.part.picks;
    if (!set || c.index >= set.count) return null;
    return { set, index: c.index, info: set.describe(c.index) };
  }

  /** Brings an atom into view when it is outside, by moving the focus to it (the angles and the distance stay). */
  function ensureVisible(xyz: Vec3): void {
    const at = toScreen(rig.goal, viewport, xyz);
    const margin = 36;
    const inside = at.front && at.x >= margin && at.x <= viewport.width - margin && at.y >= margin && at.y <= viewport.height - margin;
    if (!inside) rig.setGoal(clampCamera({ ...rig.goal, target: xyz }, limits()), reducedMotion());
  }

  function moveCursor(delta: 1 | -1): void {
    const list = candidateList();
    if (list.length === 0) {
      hooks.onAnnounce(copy('ui.viewer.cursor_none'));
      return;
    }
    cursorAt = stepIndex(cursorAt, list.length, delta);
    const pick = pickOf(list[cursorAt]!);
    if (!pick) return;
    cursor = { pick, xyz: pick.info.xyz };
    rebuildSelection();
    ensureVisible(cursor.xyz);
    reportHover();
    syncTooltip();
    hooks.onAnnounce(copy('ui.viewer.cursor_at', { n: formatCount(cursorAt + 1), total: formatCount(list.length), what: describePick(pick.info) }));
  }

  function addCursor(): void {
    if (!cursor) {
      hooks.onAnnounce(copy('ui.viewer.cursor_first'));
      return;
    }
    addChosen({ pick: cursor.pick, xyz: cursor.xyz });
  }

  // ---- pointer, wheel and keyboard --------------------------------------------------------------------------------
  const pointers = new Map<number, { x: number; y: number }>();
  let gesture: null | { mode: 'orbit' | 'pan' | 'pinch'; startX: number; startY: number; moved: number; at: number; lastDistance: number } = null;
  let drag: null | { handle: BoxHandleId; begin: ViewerBox; startPx: [number, number]; pointerId: number; changed: boolean } = null;
  let hoverFrame = 0;
  let hoverAt: [number, number] | null = null;

  const onPointerDown = (e: PointerEvent): void => {
    if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
    canvas.setPointerCapture(e.pointerId);
    const [x, y] = localPoint(e);
    pointers.set(e.pointerId, { x, y });
    host.focus({ preventScroll: true });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      gesture = { mode: 'pinch', startX: x, startY: y, moved: 99, at: e.timeStamp, lastDistance: Math.hypot(a!.x - b!.x, a!.y - b!.y) };
    } else {
      const panning = e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey;
      gesture = { mode: panning ? 'pan' : 'orbit', startX: x, startY: y, moved: 0, at: e.timeStamp, lastDistance: 0 };
    }
    canvas.style.cursor = 'grabbing';
    if (els.tooltip) els.tooltip.hidden = true;
    e.preventDefault();
  };

  const onPointerMove = (e: PointerEvent): void => {
    const [x, y] = localPoint(e);
    const previous = pointers.get(e.pointerId);
    if (!previous || !gesture) {
      // Not dragging: look under the pointer (once per frame).
      hoverAt = [x, y];
      if (!hoverFrame) {
        hoverFrame = win.requestAnimationFrame(() => {
          hoverFrame = 0;
          if (!hoverAt || disposed) return;
          hover = pickAt(hoverAt[0], hoverAt[1]);
          reportHover();
          syncTooltip();
        });
      }
      return;
    }
    const dx = x - previous.x;
    const dy = y - previous.y;
    pointers.set(e.pointerId, { x, y });
    gesture.moved += Math.abs(dx) + Math.abs(dy);
    const base = rig.goal;
    userMoved = true;
    if (gesture.mode === 'pinch' && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const distance = Math.hypot(a!.x - b!.x, a!.y - b!.y);
      const factor = gesture.lastDistance > 1 ? gesture.lastDistance / Math.max(1, distance) : 1;
      gesture.lastDistance = distance;
      let next = dolly(base, factor, limits());
      next = pan(next, viewport, dx / 2, dy / 2);
      rig.setBoth(next);
    } else if (gesture.mode === 'pan') {
      rig.setBoth(pan(base, viewport, dx, dy));
    } else {
      rig.setBoth(orbit(base, -dx * ORBIT_PER_PIXEL, dy * ORBIT_PER_PIXEL));
    }
    request();
  };

  const onPointerUp = (e: PointerEvent): void => {
    const [x, y] = localPoint(e);
    pointers.delete(e.pointerId);
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    if (gesture && pointers.size === 0) {
      const quick = e.timeStamp - gesture.at < 700;
      if (gesture.mode !== 'pinch' && gesture.moved < CLICK_SLOP && quick && e.type === 'pointerup' && e.button === 0) clickAt(x, y);
      gesture = null;
      request();
    } else if (pointers.size === 1) {
      gesture = { ...(gesture ?? { mode: 'orbit', startX: 0, startY: 0, moved: 99, at: 0, lastDistance: 0 }), mode: 'orbit', moved: 99 };
    }
    canvas.style.cursor = 'grab';
  };

  const onWheel = (e: WheelEvent): void => {
    // The wheel zooms once the view has focus (a click gives it), or with Ctrl, which is also how a trackpad pinch arrives.
    // Until then it scrolls the page: a viewer inside a long page must not swallow the scroll that passes over it.
    const engaged = e.ctrlKey || e.metaKey || host.contains(doc.activeElement);
    if (!engaged) return;
    e.preventDefault();
    userMoved = true;
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1;
    const amount = e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0012);
    rig.setGoal(dolly(rig.goal, Math.exp(amount), limits()), reducedMotion());
    request();
  };

  const onDoubleClick = (e: MouseEvent): void => {
    const [x, y] = localPoint(e);
    const hit = pickAt(x, y);
    if (hit) {
      rig.setGoal(clampCamera({ ...rig.goal, target: hit.info.xyz, distance: Math.min(rig.goal.distance, Math.max(12, fitDistance(7, viewport))) }, limits()), reducedMotion());
      request();
    } else {
      frame(pocketSphere() ? 'pocket' : 'protein', false, true);
    }
  };

  const onKeyDown = (e: KeyboardEvent): void => {
    if (e.target !== host) return;
    // The atom keys: [ and ] (or , and .) step, Enter or M adds. AltGr (Ctrl and Alt together on Windows) types a bracket on
    // some keyboards, so that combination is let through; any other modifier is not ours.
    const plain = !e.metaKey && (!e.ctrlKey || e.altKey);
    if (plain) {
      let taken = true;
      if (e.key === ']' || e.key === '.') moveCursor(1);
      else if (e.key === '[' || e.key === ',') moveCursor(-1);
      else if ((e.key === 'Enter' || e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.altKey) addCursor();
      else taken = false;
      if (taken) {
        e.preventDefault();
        return;
      }
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    let handled = true;
    const goal = rig.goal;
    switch (e.key) {
      // The arrows turn the scene the way they point, as a drag in that direction does.
      case 'ArrowLeft':
        rig.setGoal(e.shiftKey ? pan(goal, viewport, -KEY_PAN, 0) : orbit(goal, KEY_ORBIT, 0), reducedMotion());
        break;
      case 'ArrowRight':
        rig.setGoal(e.shiftKey ? pan(goal, viewport, KEY_PAN, 0) : orbit(goal, -KEY_ORBIT, 0), reducedMotion());
        break;
      case 'ArrowUp':
        rig.setGoal(e.shiftKey ? pan(goal, viewport, 0, -KEY_PAN) : orbit(goal, 0, -KEY_ORBIT), reducedMotion());
        break;
      case 'ArrowDown':
        rig.setGoal(e.shiftKey ? pan(goal, viewport, 0, KEY_PAN) : orbit(goal, 0, KEY_ORBIT), reducedMotion());
        break;
      case '+':
      case '=':
        rig.setGoal(dolly(goal, 0.82, limits()), reducedMotion());
        break;
      case '-':
      case '_':
        rig.setGoal(dolly(goal, 1 / 0.82, limits()), reducedMotion());
        break;
      case 'Home':
        frame(pocketSphere() ? 'pocket' : 'protein', false, true);
        break;
      case 'f':
      case 'F':
        frame('pocket', false);
        break;
      case 'w':
      case 'W':
        frame('protein', false);
        break;
      default:
        handled = false;
    }
    if (handled) {
      if (e.key.startsWith('Arrow') || e.key === '+' || e.key === '=' || e.key === '-' || e.key === '_') userMoved = true;
      e.preventDefault();
      request();
    }
  };

  // ---- dragging the box -------------------------------------------------------------------------------------------
  const onHostPointerDown = (e: PointerEvent): void => {
    const target = e.target as Element | null;
    const el = target?.closest<HTMLElement>('[data-handle]');
    if (!el || !boxShown || e.button !== 0) return;
    const handle = el.dataset.handle as BoxHandleId;
    el.setPointerCapture(e.pointerId);
    const [x, y] = localPoint(e);
    drag = { handle, begin: { center: [...boxShown.center], size: [...boxShown.size] }, startPx: [x, y], pointerId: e.pointerId, changed: false };
    hooks.onHandleSelect(handle);
    host.dataset.dragging = 'true';
    canvas.style.cursor = 'grabbing';
    e.preventDefault();
    e.stopPropagation();
    request();
  };

  const onHostPointerMove = (e: PointerEvent): void => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const [x, y] = localPoint(e);
    const step = e.shiftKey ? 0.05 : e.altKey ? 1 : 0.25;
    const next = dragBox(drag.begin, drag.handle, rig.current, viewport, drag.startPx, [x, y], input?.cube ?? false, { step });
    drag.changed = !sameBox(next, drag.begin);
    boxShown = next;
    hooks.onBoxPreview?.(drag.changed ? next : null);
    e.preventDefault();
    request();
  };

  const endDrag = (e: PointerEvent, commit: boolean): void => {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const finished = drag;
    drag = null;
    delete host.dataset.dragging;
    canvas.style.cursor = 'grab';
    const target = e.target as Element | null;
    if (target?.hasPointerCapture?.(e.pointerId)) target.releasePointerCapture(e.pointerId);
    if (commit && finished.changed && boxShown) {
      holdBox = { box: boxShown, basis: input?.box ?? null };
      if (holdTimer) win.clearTimeout(holdTimer);
      holdTimer = win.setTimeout(releaseHold, HOLD_MS);
      hooks.onBoxCommit(boxShown);
    } else {
      boxShown = input?.box ?? null;
    }
    hooks.onBoxPreview?.(null);
    request();
  };

  const onHostPointerUp = (e: PointerEvent): void => endDrag(e, true);
  const onHostPointerCancel = (e: PointerEvent): void => endDrag(e, false);
  const onHostKeyDownCancel = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && drag) {
      drag = null;
      delete host.dataset.dragging;
      boxShown = input?.box ?? null;
      hooks.onBoxPreview?.(null);
      request();
    }
  };

  // ---- lifecycle events -------------------------------------------------------------------------------------------
  const replay = (renderer: Backend) => {
    if (receptor) renderer.setPart('receptor', receptor.part);
    if (pocket) renderer.setPart('pocket', pocket);
    for (const p of poses) renderer.setPart(`pose:${p.id}`, p.part);
    if (envelope) renderer.setPart('envelope', envelope);
    if (probe) {
      try {
        renderer.setProbe(probe);
      } catch (error) {
        // Leave the current GL scene intact if a WebGPU upgrade fails.
        // On a GL restore, the receptor must remain usable without a mesh.
        if ('surface' in renderer) throw error;
        probeUnavailable();
      }
    }
    if (selectionPart) renderer.setPart('selection', selectionPart);
    if (contactParts.contacts) renderer.setPart('contacts', contactParts.contacts);
    if (contactParts.spot) renderer.setPart('spot', contactParts.spot);
    for (const points of surfaceDots) renderer.appendDots(points);
  };
  const onContextLost = (e: Event): void => {
    e.preventDefault();
    if (renderer && 'surface' in renderer) return;
    lost = true;
    if (raf) win.cancelAnimationFrame(raf);
    raf = 0;
    renderer = null;
    delete host.dataset.gl;
    hooks.onLifecycle('lost');
  };

  const onContextRestored = (): void => {
    if (renderer && 'surface' in renderer) return;
    try {
      renderer = timed(madeRenderer(), pacers.webgl2);
    } catch {
      hooks.onLifecycle('failed');
      return;
    }
    lost = false;
    host.dataset.renderer = 'webgl2';
    replay(renderer);
    // The overlay goes at once; the canvas is redrawn as soon as it is on screen (a hidden viewer draws nothing).
    readyAnnounced = false;
    hooks.onRenderer?.(readRendererInfo(gl));
    hooks.onLifecycle('ready');
    request();
  };

  const resize = (): void => {
    const width = Math.max(1, host.clientWidth);
    const height = Math.max(1, host.clientHeight);
    if (width === viewport.width && height === viewport.height && displayRatio(width, height) === dpr) return;
    viewport = { width, height };
    request();
  };

  // Moving between displays can leave the CSS box untouched. Re-arm for
  // the new density even if the buffer was already at its budget.
  const density = () => win.matchMedia(`(resolution: ${win.devicePixelRatio || 1}dppx)`);
  let densityQuery = density();
  const changeDensity = (): void => {
    densityQuery.removeEventListener('change', changeDensity);
    densityQuery = density();
    densityQuery.addEventListener('change', changeDensity);
    resize();
  };
  densityQuery.addEventListener('change', changeDensity);
  const resizeObserver = new ResizeObserver(resize);
  resizeObserver.observe(host);
  const intersection = new IntersectionObserver((entries) => {
    visible = entries.some((entry) => entry.isIntersecting) || entries.length === 0;
    if (visible) request();
  });
  intersection.observe(host);
  const onVisibility = (): void => {
    if (!doc.hidden) request();
  };

  const refreshTheme = (): void => {
    palette = buildPalette(reader.read, forcedQuery.matches, reader.readAlpha);
    publishSwatches();
    request();
  };
  const mutationObserver = new MutationObserver(refreshTheme);
  mutationObserver.observe(doc.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-contrast', 'class'] });
  forcedQuery.addEventListener('change', refreshTheme);
  schemeQuery.addEventListener('change', refreshTheme);

  canvas.addEventListener('pointerdown', onPointerDown);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerup', onPointerUp);
  canvas.addEventListener('pointercancel', onPointerUp);
  canvas.addEventListener('wheel', onWheel, { passive: false });
  canvas.addEventListener('dblclick', onDoubleClick);
  const onContextMenu = (e: Event): void => e.preventDefault();
  const onPointerLeave = (): void => {
    hover = null;
    reportHover();
    syncTooltip();
  };
  canvas.addEventListener('contextmenu', onContextMenu);
  canvas.addEventListener('pointerleave', onPointerLeave);
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);
  host.addEventListener('keydown', onKeyDown);
  host.addEventListener('keydown', onHostKeyDownCancel);
  host.addEventListener('pointerdown', onHostPointerDown);
  host.addEventListener('pointermove', onHostPointerMove);
  host.addEventListener('pointerup', onHostPointerUp);
  host.addEventListener('pointercancel', onHostPointerCancel);
  doc.addEventListener('visibilitychange', onVisibility);
  canvas.style.cursor = 'grab';
  resize();

  // ---- the public handle ------------------------------------------------------------------------------------------
  const api: GlViewer = {
    update(next) {
      const previous = input;
      input = next;
      let sceneChanged = false;
      let reframe = previous === null;
      const newStructure = next.structureText !== receptorText;
      if (previous === null || newStructure || colourKey(next.colorBy) !== receptorColour) {
        const before = receptor ? { center: receptor.part.center, radius: receptor.part.radius } : null;
        rebuildReceptor(next.structureText);
        sceneChanged = true;
        // A different protein (or the first one) deserves a fresh view; the same protein with a new pose does not.
        if (receptor && (!before || vdistance(before.center, receptor.part.center) > Math.max(10, before.radius * 0.5))) {
          reframe = true;
          arrived = false;
        }
      }
      const reconciled = reconcilePoses(next.poses, next.showRoles);
      if (reconciled.changed) sceneChanged = true;
      let boxChanged = false;
      if (previous === null || !sameBox(previous.box, next.box)) {
        if (holdBox && (sameBox(holdBox.box, next.box) || !sameBox(holdBox.basis, next.box))) {
          holdBox = null;
          if (holdTimer) win.clearTimeout(holdTimer);
          holdTimer = 0;
        }
        boxChanged = true;
        // Editing the box must not move the camera; only a box appearing or going away is a change of scene.
        if (previous && (previous.box === null) !== (next.box === null)) sceneChanged = true;
      }
      if (sceneChanged || boxChanged) {
        syncBoxFromInput();
        rebuildPocket();
        reportInfo();
      } else if (reconciled.rolesOnly) {
        // Only the overlay changed: the atoms are where they were, so the camera, the picks and the pocket stay; the hover and the
        // keyboard walk are rebuilt from the new part (its pick set is a new object).
        candidates = null;
        hover = null;
        reportHover();
        reportInfo();
      }
      if (next.measure !== measureMode) {
        measureMode = next.measure;
        clearSelectionQuietly();
      }
      if (sceneChanged) {
        clearSelectionQuietly();
        candidates = null;
        hover = null;
        reportHover();
        // Until the person has moved the camera themselves, it keeps following what the scene now holds.
        if (!userMoved) reframe = true;
      }
      if (reframe) {
        const pocketWanted = pocketSphere() !== null;
        if (pocketWanted && !arrived && receptor && !reducedMotion() && !drawnInSoftware()) {
          // A pose and its protein are on show for the first time: the view is the whole protein, and then it goes into the pocket.
          arrived = true;
          pendingFrame = { which: 'protein', resetAngles: true, immediate: true };
          win.clearTimeout(arrivalTimer);
          arrivalTimer = win.setTimeout(() => {
            arrivalTimer = 0;
            if (disposed || userMoved) return;
            // The whole protein may not have been drawn yet (a tab in the background draws nothing, a host of no width waits): the pocket
            // takes its place, as a cut, so that it is never the pocket that is overwritten by the protein a moment later.
            if (pendingFrame) pendingFrame = { which: 'pocket', resetAngles: pendingFrame.resetAngles, immediate: true };
            else frame('pocket', false);
          }, ARRIVAL_PAUSE_MS);
        } else {
          if (pocketWanted && receptor) arrived = true;
          pendingFrame = { which: pocketWanted ? 'pocket' : 'protein', resetAngles: previous === null };
        }
      }
      // A tooltip that is showing a pose's atom says the pose's name as it is now.
      if (reconciled.renamed) syncTooltip();
      for (const id of HANDLE_IDS) els.handles[id].dataset.active = String(id === next.activeHandle);
      if (next.surface !== surfaceWanted || next.envelope !== previous?.envelope || next.probe !== previous?.probe || (newStructure && next.surface)) {
        surfaceWanted = next.surface;
        if (surfaceWanted) startSurface();
        else stopSurface();
      }
      refineProbe();
      if (next.contacts !== (previous?.contacts ?? null) || sceneChanged) rebuildContacts();
      request();
    },
    look(residue) {
      const pair = nearestOf(placedContacts, residue);
      if (!pair) return false;
      const near = pocket && !envelope ? pocket.picks : null;
      const atoms = near ? { centers: near.centers, radii: near.radii, count: near.count } : { centers: new Float32Array(0), radii: new Float32Array(0), count: 0 };
      // The person asked for this view: the camera stays on it until they ask for another, and what is looked at is the contact.
      userMoved = true;
      focusGoal = Math.max(4, contactRadius(vdistance(pair.a, pair.b)));
      if (reducedMotion()) {
        focusRadius = focusGoal;
        focusSpeed = 0;
      }
      rig.setGoal(clampCamera(contactView(rig.goal, pair.a, pair.b, viewport, atoms, limits()), limits()), reducedMotion() || drawnInSoftware(), true);
      request();
      return true;
    },
    resetView() {
      clearSelectionQuietly();
      frame(pocketSphere() ? 'pocket' : 'protein', false, true);
    },
    focus(target) {
      frame(target, false);
    },
    zoomBy(factor) {
      rig.setGoal(dolly(rig.goal, factor, limits()), reducedMotion());
      request();
    },
    snapshot(variant = 'theme') {
      return makeImage(variant);
    },
    clearSelection,
    refreshTheme,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (arrivalTimer) win.clearTimeout(arrivalTimer);
      cancelProbe();
      fineWorker?.terminate();
      if (raf) win.cancelAnimationFrame(raf);
      if (hoverFrame) win.cancelAnimationFrame(hoverFrame);
      if (holdTimer) win.clearTimeout(holdTimer);
      densityQuery.removeEventListener('change', changeDensity);
      resizeObserver.disconnect();
      intersection.disconnect();
      mutationObserver.disconnect();
      forcedQuery.removeEventListener('change', refreshTheme);
      schemeQuery.removeEventListener('change', refreshTheme);
      doc.removeEventListener('visibilitychange', onVisibility);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointercancel', onPointerUp);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('dblclick', onDoubleClick);
      canvas.removeEventListener('contextmenu', onContextMenu);
      canvas.removeEventListener('pointerleave', onPointerLeave);
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      host.removeEventListener('keydown', onKeyDown);
      host.removeEventListener('keydown', onHostKeyDownCancel);
      host.removeEventListener('pointerdown', onHostPointerDown);
      host.removeEventListener('pointermove', onHostPointerMove);
      host.removeEventListener('pointerup', onHostPointerUp);
      host.removeEventListener('pointercancel', onHostPointerCancel);
      reader.dispose();
      renderer?.dispose();
      renderer = null;
      // The GPU objects are freed above. The context itself goes back to the browser when its canvas has left the page (React
      // removes the canvas, then runs the cleanup that gets here): nobody can draw on it again, and a browser keeps only about
      // sixteen live contexts and drops the oldest past that, which a context left to the collector counts against until it
      // runs. A canvas that is still in the page (React strict mode mounts twice; a hot reload) can be given a new viewer, which
      // a context lost on purpose could not serve, so that one keeps its context. The listeners are off already: giving a
      // context back must not read as the browser losing it.
      canvas.width = 1;
      canvas.height = 1;
      if (!canvas.isConnected) gl.getExtension('WEBGL_lose_context')?.loseContext();
    },
  };
  hooks.onRenderer?.(readRendererInfo(gl));
  if (win.navigator?.gpu && !forcedQuery.matches) {
    const fallback = () => {
      if (disposed || !renderer || !('surface' in renderer)) return;
      renderer.dispose();
      renderer = null;
      onContextRestored();
      // The WebGL canvas gave its buffers back while the WebGPU one covered it. Fill it before it is seen.
      drawNow();
    };
    void import('./gpu/spectrometer').then(m => m.openBench(canvas, fallback)).then(next => {
      if (!next) return;
      if (disposed || lost || !renderer) return next.dispose();
      try { replay(next); } catch { next.dispose(); return; }
      renderer.dispose();
      renderer = timed(next, pacers.webgpu);
      canvas.after(next.surface);
      host.dataset.renderer = 'webgpu';
      hooks.onRenderer?.({ renderer: 'WebGPU', vendor: '', software: false });
      request();
    }).catch(fallback);
  }
  return api;
}

/** A sphere that contains every given sphere: centred on the box around them, as large as the farthest one needs. */
function enclose(spheres: BoundingSphere[]): BoundingSphere {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (const s of spheres) {
    minX = Math.min(minX, s.center[0] - s.radius);
    minY = Math.min(minY, s.center[1] - s.radius);
    minZ = Math.min(minZ, s.center[2] - s.radius);
    maxX = Math.max(maxX, s.center[0] + s.radius);
    maxY = Math.max(maxY, s.center[1] + s.radius);
    maxZ = Math.max(maxZ, s.center[2] + s.radius);
  }
  const center: Vec3 = [(minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2];
  let radius = 0;
  for (const s of spheres) radius = Math.max(radius, vdistance(center, s.center) + s.radius);
  return { center, radius };
}
