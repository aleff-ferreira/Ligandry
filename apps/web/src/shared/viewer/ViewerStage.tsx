// The 3D stage: the focusable region that holds the canvas and everything laid over it (box handles, scale bar, axis
// triad, the box readout, the hover tooltip, the toolbar and the key list). React renders this DOM once; the WebGL
// controller (a lazy chunk, `webgl-viewer`) fills and moves it every frame without going through React state.
//
// The canvas is a labelled image; the region around it is the keyboard target (arrow keys orbit, plus and minus zoom,
// Home resets, a question mark lists the keys, Escape leaves, UX_SPEC 9.1). Nothing a person needs lives only here:
// the numeric panel, the handle buttons and the text summary below carry every fact.
import { Camera, Keyboard, Layers, Link, Maximize2, Minimize2, Ruler } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState, type RefObject } from 'react';
import { announce as announceLive, formatPercent } from '../lib';
import { copy } from '../messages';
import { Button, IconButton, SegmentedControl, cn, useCopy } from '../ui';
import { HANDLE_IDS } from './box';
import type { BoxHandleId, GlViewer, MeasureMode, RendererInfo, SceneInfo, SnapshotVariant, StageElements, StageHooks, StageInput, StageLifecycle, SurfaceProgress, ViewerBox } from './types';

export interface ViewerStageHandle {
  resetView: () => void;
  focus: (target: 'pocket' | 'protein') => void;
  zoomBy: (factor: number) => void;
  snapshot: (variant?: SnapshotVariant) => Promise<Blob | null>;
}

export interface ViewerStageProps {
  /** What to draw. The measure tool's kind is the stage's own (its toolbar holds it) and is added here. */
  input: Omit<StageInput, 'measure'>;
  loading: boolean;
  /** The id of the paragraph that says in words what the canvas shows. */
  summaryId: string;
  swatchRoot: RefObject<HTMLElement | null>;
  onBoxCommit: (next: ViewerBox) => void;
  onBoxPreview?: (next: ViewerBox | null) => void;
  onHandleSelect: (handle: BoxHandleId) => void;
  onLifecycle: (state: StageLifecycle) => void;
  onInfo: (info: SceneInfo) => void;
  onAnnounce: (text: string) => void;
  onSurfaceToggle: () => void;
  onSurfaceResult?: (progress: SurfaceProgress) => void;
  onResidueHover?: (residue: string | null) => void;
  onResidueClick?: (residue: string | null) => void;
  /** Turns the camera to the contact of a residue; a new `nonce` asks again. */
  look?: { residue: string; nonce: number } | null;
  /** The image the person asked for, or null when it could not be made. */
  onSnapshot: (blob: Blob | null, variant: SnapshotVariant) => void;
  onRenderer?: (info: RendererInfo) => void;
}

const AXES = ['x', 'y', 'z'] as const;
const TRIAD = 64;

const HELP_ROWS: { key: string; text: () => string }[] = [
  { key: 'mouse', text: () => copy('ui.viewer.help_mouse') },
  { key: 'rotate', text: () => copy('ui.viewer.help_rotate') },
  { key: 'pan', text: () => copy('ui.viewer.help_pan') },
  { key: 'zoom', text: () => copy('ui.viewer.help_zoom') },
  { key: 'reset', text: () => copy('ui.viewer.help_reset') },
  { key: 'focus', text: () => copy('ui.viewer.help_focus') },
  { key: 'pick', text: () => copy('ui.viewer.help_pick') },
  { key: 'select', text: () => copy('ui.viewer.help_select') },
  { key: 'measure', text: () => copy('ui.viewer.help_measure') },
];

type Panel = 'help' | 'measure' | 'snapshot';

const SNAPSHOT_ITEMS: { variant: SnapshotVariant; title: () => string; note: () => string }[] = [
  { variant: 'theme', title: () => copy('ui.viewer.snapshot_theme'), note: () => copy('ui.viewer.snapshot_theme_note') },
  { variant: 'transparent', title: () => copy('ui.viewer.snapshot_transparent'), note: () => copy('ui.viewer.snapshot_transparent_note') },
  { variant: 'white', title: () => copy('ui.viewer.snapshot_white'), note: () => copy('ui.viewer.snapshot_white_note') },
  { variant: 'publication', title: () => copy('ui.viewer.snapshot_publication'), note: () => copy('ui.viewer.snapshot_publication_note') },
];

/** Waits for the browser to paint twice, so a message set just before a long synchronous task is on screen when the task starts. */
const afterPaint = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

export const ViewerStage = forwardRef<ViewerStageHandle, ViewerStageProps>(function ViewerStage(props, ref) {
  const { input, loading, summaryId, swatchRoot } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const handleRefs = useRef<Partial<Record<BoxHandleId, HTMLSpanElement | null>>>({});
  const triadRefs = useRef<Partial<Record<(typeof AXES)[number], { line: SVGLineElement | null; label: SVGTextElement | null }>>>({});
  const scaleBarRef = useRef<HTMLSpanElement>(null);
  const scaleLabelRef = useRef<HTMLSpanElement>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const contactRef = useRef<HTMLDivElement>(null);
  const triggerRefs = useRef<Partial<Record<Panel, HTMLButtonElement | null>>>({});
  const viewerRef = useRef<GlViewer | null>(null);
  const [measure, setMeasure] = useState<MeasureMode>('distance');
  const stageInput = useMemo<StageInput>(() => ({ ...input, measure }), [input, measure]);
  const inputRef = useRef(stageInput);
  inputRef.current = stageInput;
  const latest = useRef(props);
  latest.current = props;

  const [lifecycle, setLifecycle] = useState<StageLifecycle>('loading');
  const [surface, setSurface] = useState<SurfaceProgress>({ state: 'idle', fraction: 0 });
  const [panel, setPanel] = useState<Panel | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [saving, setSaving] = useState(false);
  const panelId = useId();
  const keysId = useId();
  const { copyText } = useCopy();
  // The Fullscreen API is absent on some browsers (a phone's Safari for one): then there is no button, not a dead one.
  const canFullscreen = typeof document !== 'undefined' && Boolean(document.fullscreenEnabled);

  const hooks = useMemo<StageHooks>(
    () => ({
      onBoxCommit: (next) => latest.current.onBoxCommit(next),
      onBoxPreview: (next) => latest.current.onBoxPreview?.(next),
      onHandleSelect: (handle) => latest.current.onHandleSelect(handle),
      onLifecycle: (state) => {
        setLifecycle(state);
        latest.current.onLifecycle(state);
      },
      onInfo: (info) => latest.current.onInfo(info),
      onSurface: (progress) => {
        setSurface(progress);
        if (progress.state !== 'working') latest.current.onSurfaceResult?.(progress);
      },
      onAnnounce: (text) => latest.current.onAnnounce(text),
      onRenderer: (info) => latest.current.onRenderer?.(info),
      onResidueHover: (residue) => latest.current.onResidueHover?.(residue),
      onResidueClick: (residue) => latest.current.onResidueClick?.(residue),
    }),
    [],
  );

  // One viewer per mount. The renderer is a separate chunk: the first paint (and every page that only mentions the
  // viewer) never pays for it.
  useEffect(() => {
    const host = hostRef.current;
    const canvas = canvasRef.current;
    const root = swatchRoot.current ?? host;
    const bar = scaleBarRef.current;
    const label = scaleLabelRef.current;
    const hud = hudRef.current;
    const tooltip = tooltipRef.current;
    if (!host || !canvas || !root || !bar || !label || !hud || !tooltip) return;
    let cancelled = false;
    let viewer: GlViewer | null = null;
    const handles = Object.fromEntries(HANDLE_IDS.map((id) => [id, handleRefs.current[id]])) as Record<BoxHandleId, HTMLElement>;
    const triad = Object.fromEntries(AXES.map((axis) => [axis, { line: triadRefs.current[axis]?.line, label: triadRefs.current[axis]?.label }])) as StageElements['triad'];
    const elements: StageElements = { host, swatchRoot: root, canvas, handles, scaleBar: bar, scaleLabel: label, triad, hud, tooltip, contact: contactRef.current ?? undefined };
    import('./webgl-viewer')
      .then(({ createGlViewer }) => {
        if (cancelled) return;
        try {
          viewer = createGlViewer({ elements, hooks });
        } catch (error) {
          console.error('[viewer] the 3D view could not be started', error);
          hooks.onLifecycle('failed');
          return;
        }
        viewerRef.current = viewer;
        viewer.update(inputRef.current);
        // A turn to a contact asked for before the view was up is made as soon as it is.
        if (lookRef.current) viewer.look(lookRef.current.residue);
      })
      .catch((error) => {
        // The renderer's chunk did not load, or the first update threw: the person is told the view could not start, and the
        // cause is in the console for whoever looks (it used to be swallowed).
        console.error('[viewer] the 3D view could not be started', error);
        hooks.onLifecycle('failed');
      });
    return () => {
      cancelled = true;
      viewerRef.current = null;
      viewer?.dispose();
    };
  }, [hooks, swatchRoot]);

  useEffect(() => {
    viewerRef.current?.update(stageInput);
  }, [stageInput]);

  // The page asks the camera to go to a contact: each request once, as it arrives. One that was made before this view was mounted
  // was made to another view (the page keeps its last request): it is not made again to this one.
  const staleLook = useRef(props.look ?? null);
  const lookRef = useRef<typeof props.look | null>(null);
  useEffect(() => {
    if (!props.look || props.look === staleLook.current) return;
    lookRef.current = props.look;
    viewerRef.current?.look(props.look.residue);
  }, [props.look]);

  // Full screen: the whole frame (canvas, legend and words), so what is saved or shown is what is read. Leaving is the
  // browser's own Escape; the state follows the document, never the other way round.
  useEffect(() => {
    const frame = swatchRoot.current;
    const doc = frame?.ownerDocument;
    if (!frame || !doc) return;
    const sync = () => setFullscreen(doc.fullscreenElement === frame);
    doc.addEventListener('fullscreenchange', sync);
    return () => {
      doc.removeEventListener('fullscreenchange', sync);
      if (doc.fullscreenElement === frame) void doc.exitFullscreen?.();
    };
  }, [swatchRoot]);
  const toggleFullscreen = () => {
    const frame = swatchRoot.current;
    if (!frame) return;
    if (frame.ownerDocument.fullscreenElement === frame) void frame.ownerDocument.exitFullscreen();
    else void frame.requestFullscreen().catch(() => undefined);
  };

  const saveImage = async (variant: SnapshotVariant) => {
    setPanel(null);
    setSaving(true);
    await afterPaint();
    let blob: Blob | null = null;
    try {
      blob = (await viewerRef.current?.snapshot(variant)) ?? null;
    } catch (error) {
      // The controller answers null when it cannot make the image; a rejection from anything else is the same answer. The page
      // says so (onSnapshot) instead of leaving the status hanging and the rejection to nobody.
      console.error('[viewer] the image could not be made', error);
    } finally {
      setSaving(false);
    }
    props.onSnapshot(blob, variant);
  };

  const copyLink = async () => {
    const ok = await copyText(window.location.href);
    announceLive(ok ? copy('ui.viewer.link_copied') : copy('ui.viewer.link_failed'));
  };

  useImperativeHandle(
    ref,
    () => ({
      resetView: () => viewerRef.current?.resetView(),
      focus: (target) => viewerRef.current?.focus(target),
      zoomBy: (factor) => viewerRef.current?.zoomBy(factor),
      snapshot: async (variant) => {
        try {
          return (await viewerRef.current?.snapshot(variant)) ?? null;
        } catch (error) {
          console.error('[viewer] the image could not be made', error);
          return null;
        }
      },
    }),
    [],
  );

  // The key list and Escape belong to the region: a named region the keyboard can enter, which Esc leaves (UX_SPEC 9.1).
  // Escape does one thing at a time, innermost first: close the open panel (and give focus back to its button), else clear
  // the picked atoms, else leave the view.
  const panelRef = useRef<Panel | null>(null);
  panelRef.current = panel;
  const onRegionKey = useCallback((event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      const open = panelRef.current;
      if (open) {
        setPanel(null);
        triggerRefs.current[open]?.focus();
      } else if (!viewerRef.current?.clearSelection()) (hostRef.current?.ownerDocument.activeElement as HTMLElement | null)?.blur();
      return;
    }
    if (event.target === hostRef.current && event.key === '?') {
      event.preventDefault();
      setPanel((open) => (open === 'help' ? null : 'help'));
    }
  }, []);
  useEffect(() => {
    const host = hostRef.current;
    host?.addEventListener('keydown', onRegionKey);
    return () => host?.removeEventListener('keydown', onRegionKey);
  }, [onRegionKey]);

  // A click anywhere else in the view closes the open panel.
  useEffect(() => {
    if (!panel) return;
    const host = hostRef.current;
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('[data-viewer-panel], [data-viewer-toolbar]')) return;
      setPanel(null);
    };
    host?.addEventListener('pointerdown', onDown);
    return () => host?.removeEventListener('pointerdown', onDown);
  }, [panel]);

  const toggle = (which: Panel) => setPanel((open) => (open === which ? null : which));
  const percent = formatPercent(surface.fraction);
  const hasBox = input.box !== null && input.editable;
  const measureHelp = measure === 'distance' ? copy('ui.viewer.measure_help_distance') : copy('ui.viewer.measure_help_angle');

  return (
    <div
      ref={hostRef}
      role="region"
      aria-label={copy('ui.viewer.canvas_label')}
      aria-describedby={`${summaryId} ${keysId}`}
      tabIndex={0}
      data-viewer-stage=""
      data-lifecycle={lifecycle}
      data-measure={measure}
      className="reticle @container isolate aspect-[4/3] max-h-[min(34rem,70vh)] min-h-[16rem] w-full select-none overflow-hidden bg-inset outline-offset-[-2px] before:z-10 after:z-10 sm:aspect-[16/10] [:fullscreen_&]:aspect-auto [:fullscreen_&]:max-h-none [:fullscreen_&]:min-h-0 [:fullscreen_&]:flex-1"
    >
      <canvas ref={canvasRef} role="img" aria-label={copy('ui.viewer.label')} className="absolute inset-0 block h-full w-full touch-none" />

      <span id={keysId} className="sr-only">
        {copy('ui.viewer.canvas_help')}
      </span>

      {/* Decorative overlays: everything here is also said in words elsewhere (the numeric panel, the summary below). */}
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        <div ref={hudRef} hidden className="readout absolute left-6 top-6 max-w-[calc(100%-6.5rem)] whitespace-pre @sm:max-w-[60%] rounded-1 border border-line bg-glass px-2 py-1 text-xs leading-5 text-ink-2" data-viewer-hud="" />
        <div className="absolute bottom-3 left-3 flex flex-col items-start gap-1 rounded-1 bg-glass px-1.5 py-1 font-mono text-xs tabular-nums text-ink-2">
          <span ref={scaleLabelRef} />
          <span ref={scaleBarRef} className="block h-[5px] border-x border-b border-ink-2" style={{ width: 64 }} data-viewer-scale="" />
        </div>
        <svg className="absolute bottom-6 right-6 text-ink-2" width={TRIAD} height={TRIAD} viewBox="-14 -14 72 72" fill="none">
          {AXES.map((axis) => (
            <g key={axis}>
              <line ref={(el) => void (triadRefs.current[axis] = { line: el, label: triadRefs.current[axis]?.label ?? null })} x1="22" y1="22" x2="22" y2="22" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              <text ref={(el) => void (triadRefs.current[axis] = { line: triadRefs.current[axis]?.line ?? null, label: el })} x="22" y="22" textAnchor="middle" fill="currentColor" className="font-mono" fontSize="9">
                {axis.toUpperCase()}
              </text>
            </g>
          ))}
        </svg>
        <div ref={tooltipRef} hidden className="absolute left-0 top-0 w-max max-w-[min(26rem,90%)] rounded-1 border border-line-2 bg-glass px-2 py-1 font-mono text-xs tabular-nums text-ink shadow-pop" data-viewer-tooltip="" />
        <div ref={contactRef} hidden className="absolute left-0 top-0 w-max max-w-[min(26rem,90%)] rounded-1 border border-line-2 bg-glass px-2 py-1 font-mono text-xs tabular-nums text-ink shadow-pop" data-viewer-contact="" />
        {HANDLE_IDS.map((id) => (
          <span
            key={id}
            ref={(el) => void (handleRefs.current[id] = el)}
            hidden
            data-handle={id}
            data-active="false"
            className="group pointer-events-auto absolute left-0 top-0 -ml-3 -mt-3 flex size-6 cursor-grab touch-none items-center justify-center active:cursor-grabbing"
          >
            <span
              className={cn(
                'block border-2 border-canvas bg-ink shadow-pop transition-[width,height,background-color] duration-[var(--dur-1)] group-hover:bg-focus group-data-[active=true]:bg-focus',
                id === 'centre' ? 'size-3.5 rotate-45 rounded-1 group-hover:size-4 group-data-[active=true]:size-4' : 'size-3 rounded-pill group-hover:size-4 group-data-[active=true]:size-4',
              )}
            />
          </span>
        ))}
      </div>

      <div className="absolute right-3 top-3 grid grid-cols-2 items-center justify-items-end gap-1 @sm:flex @sm:flex-row" data-viewer-toolbar="">
        {surface.state === 'working' ? (
          <span role="status" className="col-span-2 mr-1 rounded-1 border border-line bg-glass px-2 py-1 font-mono text-xs tabular-nums text-ink-2">
            {copy('ui.viewer.surface_working', { percent })}
          </span>
        ) : null}
        {saving ? (
          <span role="status" className="col-span-2 mr-1 rounded-1 border border-line bg-glass px-2 py-1 text-xs text-ink-2">
            {copy('ui.viewer.snapshot_working')}
          </span>
        ) : null}
        <IconButton label={copy('ui.viewer.surface_toggle')} size="sm" variant="secondary" pressed={input.surface} onClick={props.onSurfaceToggle}>
          <Layers size={14} />
        </IconButton>
        <IconButton
          ref={(el) => void (triggerRefs.current.measure = el)}
          label={copy('ui.viewer.measure')}
          size="sm"
          variant="secondary"
          pressed={panel === 'measure'}
          aria-expanded={panel === 'measure'}
          aria-controls={panel === 'measure' ? panelId : undefined}
          onClick={() => toggle('measure')}
        >
          <Ruler size={14} />
        </IconButton>
        <IconButton
          ref={(el) => void (triggerRefs.current.snapshot = el)}
          label={copy('ui.viewer.snapshot')}
          size="sm"
          variant="secondary"
          disabledReason={input.probe && surface.state === 'working' ? copy('ui.viewer.surface_working', { percent }) : undefined}
          pressed={panel === 'snapshot'}
          aria-expanded={panel === 'snapshot'}
          aria-controls={panel === 'snapshot' ? panelId : undefined}
          onClick={() => toggle('snapshot')}
        >
          <Camera size={14} />
        </IconButton>
        <IconButton label={copy('ui.viewer.copy_link')} size="sm" variant="secondary" onClick={() => void copyLink()}>
          <Link size={14} />
        </IconButton>
        {canFullscreen ? (
          <IconButton label={copy('ui.viewer.fullscreen')} size="sm" variant="secondary" pressed={fullscreen} onClick={toggleFullscreen}>
            {fullscreen ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
          </IconButton>
        ) : null}
        <IconButton
          ref={(el) => void (triggerRefs.current.help = el)}
          label={copy('ui.viewer.help_open')}
          size="sm"
          variant="secondary"
          pressed={panel === 'help'}
          aria-expanded={panel === 'help'}
          aria-controls={panel === 'help' ? panelId : undefined}
          onClick={() => toggle('help')}
        >
          <Keyboard size={14} />
        </IconButton>
      </div>

      {panel === 'help' ? (
        <div id={panelId} role="group" aria-label={copy('ui.viewer.help_title')} className="absolute right-3 top-14 z-10 max-h-[calc(100%-4.5rem)] w-[min(24rem,calc(100%-1.5rem))] space-y-1 overflow-y-auto rounded-2 border border-line-2 bg-glass p-3 text-xs text-ink-2 shadow-pop" data-viewer-panel="" data-viewer-help="">
          <p className="font-[600] text-ink">{copy('ui.viewer.help_title')}</p>
          <ul className="space-y-1">
            {HELP_ROWS.map((row) => (
              <li key={row.key}>{row.text()}</li>
            ))}
            {hasBox ? <li>{copy('ui.viewer.help_drag')}</li> : null}
            <li>{copy('ui.viewer.help_leave')}</li>
          </ul>
        </div>
      ) : null}

      {panel === 'measure' ? (
        <div id={panelId} role="group" aria-label={copy('ui.viewer.measure')} className="absolute right-3 top-14 z-10 max-h-[calc(100%-4.5rem)] w-[min(24rem,calc(100%-1.5rem))] space-y-2 overflow-y-auto rounded-2 border border-line-2 bg-glass p-3 text-xs text-ink-2 shadow-pop" data-viewer-panel="" data-viewer-measure-panel="">
          <SegmentedControl
            label={copy('ui.viewer.measure')}
            size="sm"
            value={measure}
            onChange={(value) => setMeasure(value as MeasureMode)}
            options={[
              { value: 'distance', label: copy('ui.viewer.measure_distance') },
              { value: 'angle', label: copy('ui.viewer.measure_angle') },
            ]}
          />
          <p>{measureHelp}</p>
          <Button size="sm" onClick={() => viewerRef.current?.clearSelection()}>
            {copy('ui.viewer.measure_clear')}
          </Button>
        </div>
      ) : null}

      {panel === 'snapshot' ? (
        <div id={panelId} role="group" aria-label={copy('ui.viewer.snapshot_menu')} className="absolute right-3 top-14 z-10 max-h-[calc(100%-4.5rem)] w-[min(22rem,calc(100%-1.5rem))] space-y-1 overflow-y-auto rounded-2 border border-line-2 bg-glass p-2 text-xs text-ink-2 shadow-pop" data-viewer-panel="" data-viewer-snapshot-panel="">
          {SNAPSHOT_ITEMS.map((item) => (
            <button
              key={item.variant}
              type="button"
              className="flex w-full flex-col items-start gap-0.5 rounded-2 border border-transparent px-2 py-1.5 text-left hover:bg-hover focus-visible:border-line-input active:bg-press"
              data-snapshot={item.variant}
              onClick={() => void saveImage(item.variant)}
            >
              <span className="text-sm font-[500] text-ink">{item.title()}</span>
              <span>{item.note()}</span>
            </button>
          ))}
        </div>
      ) : null}

      {loading ? (
        <div role="status" className="absolute inset-x-0 bottom-0 border-t border-line bg-glass px-3 py-1.5 text-xs text-ink-2">
          {copy('ui.viewer.loading_over')}
        </div>
      ) : null}

      {lifecycle === 'lost' ? (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-inset p-4 text-center text-sm text-ink-2" data-viewer-fallback="" role="status">
          <p>{copy('ui.viewer.no_webgl2')}</p>
          <p className="text-xs text-ink-3">{copy('ui.viewer.restoring')}</p>
        </div>
      ) : null}
    </div>
  );
});

