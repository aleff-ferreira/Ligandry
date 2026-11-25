import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowRight, Download, Eraser, Focus, Maximize2, Minimize2, Minus, Plus, Redo2, Undo2, Waypoints, ZoomIn, ZoomOut } from 'lucide-react';
import { charge, label, quercetin } from './model';
import { chooseTool, editorUrl, editorVersion, emptyDrawing, fitDrawing, observeDrawing, type Ketcher, type Tool } from './sketch';
import './sketch.css';

type Phase = 'loading' | 'empty' | 'reading' | 'ready' | 'invalid' | 'failed';
type Props = { initial?: string; onMol?: (mol: string) => void; onUse?: (mol: string) => void };
const starters = [['Methylamine', 'CN'], ['Acetic acid', 'CC(=O)O'], ['Quercetin', quercetin]] as const;
const bondTools = ['single', 'double', 'triple'] as const;
const atomTools = ['C', 'N', 'O', 'S'] as const;

function BondSymbol({ kind }: { kind: typeof bondTools[number] }) {
  const positions = kind === 'single' ? [12] : kind === 'double' ? [9, 15] : [7, 12, 17];
  return <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20">
    <g transform="rotate(-32 12 12)" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
      {positions.map((y) => <path key={y} d={`M3 ${y}h18`} />)}
    </g>
  </svg>;
}

export function StructureEditor({ initial, onMol, onUse }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const api = useRef<Ketcher>();
  const latestMol = useRef(initial ?? '');
  const refresh = useRef<() => void>();
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>('loading');
  const [drawing, setDrawing] = useState(emptyDrawing);
  const [error, setError] = useState('');
  const [history, setHistory] = useState({ undo: 0, redo: 0 });
  const [allTools, setAllTools] = useState(false);
  const [tool, setTool] = useState<Tool | null>('single');
  const [zoom, setZoom] = useState(1);
  const [expanded, setExpanded] = useState(false);
  const lastTool = useRef<Tool>('single');
  const full = useRef(false);
  const fitFrame = useRef(0);
  const fitView = useCallback(() => {
    const current = api.current;
    if (!current || !current.editor.struct().atoms.size) return;
    cancelAnimationFrame(fitFrame.current);
    current.editor.centerViewportAccordingToStruct();
    fitFrame.current = requestAnimationFrame(() => {
      if (api.current === current) setZoom(fitDrawing(current, frame.current));
    });
  }, []);

  useEffect(() => {
    let bound: Ketcher | undefined;
    let watch: ReturnType<typeof observeDrawing> | undefined;
    let editorDoc: Document | undefined;
    let reposition = 0;
    let resize: ResizeObserver | undefined;
    let active = true;
    const iframe = frame.current;
    const opener = document.activeElement;
    const scrollPane = iframe?.closest('.panel-scroll') ?? document.scrollingElement;
    const originalTop = scrollPane?.scrollTop;
    let userMoved = false;
    const moved = () => { userMoved = true; };
    const gestures = ['pointerdown', 'wheel', 'touchstart', 'keydown'] as const;
    for (const event of gestures) window.addEventListener(event, moved, { capture: true, passive: true });
    function restorePosition() {
      if (!active || userMoved || !iframe || document.activeElement !== iframe) return;
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
      if (scrollPane && originalTop !== undefined) scrollPane.scrollTop = originalTop;
    }
    function nativeTool(event: Event) {
      // Ring templates and keyboard shortcuts change the native tool.
      const target = event.target as Element | null;
      if (event.type === 'keydown' || target?.closest?.('[data-testid="bottom-toolbar"] button')) setTool(null);
    }
    onMol?.('');
    const fail = (reason: unknown) => {
      if (!active) return;
      onMol?.('');
      setPhase('invalid');
      setError(label(reason instanceof Error && reason.message === 'reaction' ? 'sketch_reaction' : 'sketch_invalid'));
    };
    const timeout = window.setTimeout(() => {
      if (!bound) setPhase('failed');
    }, 30000);
    function connect() {
      const win = iframe?.contentWindow as (Window & { ketcher?: Ketcher }) | null;
      if (bound || !win?.ketcher) return;
      bound = win.ketcher;
      api.current = bound;
      editorDoc = win.document;
      editorDoc.addEventListener('click', nativeTool, true);
      editorDoc.addEventListener('keydown', nativeTool, true);
      window.clearTimeout(timeout);
      win.document.documentElement.dataset.ligandryTools = full.current ? 'all' : 'essentials';
      if (!full.current) chooseTool(bound, lastTool.current);
      if (!latestMol.current) bound.editor.zoom(1.3);
      setZoom(bound.editor.zoom());
      // Fit the viewport after the embedded editor measures its new bounds.
      // Moving atoms to the middle would change the exported coordinates and undo stack.
      resize = new ResizeObserver(([entry]) => {
        if (!entry?.contentRect.width || !entry.contentRect.height) return;
        cancelAnimationFrame(reposition);
        reposition = requestAnimationFrame(() => {
          if (!bound || !active || !bound.editor.struct().atoms.size) return;
          fitView();
        });
      });
      if (iframe) resize.observe(iframe);
      watch = observeDrawing(bound, () => {
        setPhase('reading');
        onMol?.('');
      }, (current) => {
        latestMol.current = current.mol;
        setDrawing(current);
        setHistory(bound!.editor.historySize());
        setZoom(bound!.editor.zoom());
        setError('');
        setPhase(current.atoms ? 'ready' : 'empty');
        onMol?.(current.fragments === 1 ? current.mol : '');
      }, fail);
      refresh.current = watch.refresh;
      if (latestMol.current) {
        void bound.setMolecule(latestMol.current).then(() => {
          if (active && bound) { fitView(); watch?.refresh(); restorePosition(); }
        }, fail);
      } else {
        watch.refresh();
      }
      requestAnimationFrame(restorePosition);
    }
    function ready(event: MessageEvent) {
      if (event.origin === window.location.origin && event.source === iframe?.contentWindow && event.data?.eventType === 'init') connect();
    }
    window.addEventListener('message', ready);
    connect();
    return () => {
      active = false;
      window.clearTimeout(timeout);
      window.removeEventListener('message', ready);
      for (const event of gestures) window.removeEventListener(event, moved, true);
      editorDoc?.removeEventListener('click', nativeTool, true);
      editorDoc?.removeEventListener('keydown', nativeTool, true);
      resize?.disconnect();
      cancelAnimationFrame(reposition);
      cancelAnimationFrame(fitFrame.current);
      watch?.stop();
      refresh.current = undefined;
      api.current = undefined;
    };
  }, [attempt, onMol, fitView]);

  function select(value: Tool) {
    if (!api.current) return;
    chooseTool(api.current, value);
    lastTool.current = value;
    setTool(value);
  }
  function layout(value: boolean) {
    setAllTools(value);
    full.current = value;
    const doc = frame.current?.contentDocument;
    if (doc) doc.documentElement.dataset.ligandryTools = value ? 'all' : 'essentials';
    if (!value) select(lastTool.current);
    if (api.current) setZoom(api.current.editor.zoom());
  }
  function changeZoom(factor: number) {
    const editor = api.current?.editor;
    if (!editor) return;
    setZoom(editor.zoom(Math.max(0.2, Math.min(4, editor.zoom() * factor))));
  }
  async function insert(smiles: string) {
    const current = api.current;
    if (!current || phase !== 'empty') return;
    setPhase('reading');
    try {
      await current.setMolecule(smiles);
      if (api.current === current) {
        fitView();
        refresh.current?.();
      }
    } catch {
      if (api.current !== current) return;
      setPhase('invalid');
      setError(label('sketch_invalid'));
      onMol?.('');
    }
  }
  function download() {
    if (phase !== 'ready' || !drawing.mol) return;
    const url = URL.createObjectURL(new Blob([drawing.mol], { type: 'chemical/x-mdl-molfile' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'ligandry-structure.mol';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const available = phase !== 'loading' && phase !== 'failed';
  const hasDrawing = phase === 'ready' && drawing.atoms > 0;
  const names = (v: Tool) => label('sketch_tool_' + v);
  function toolButton(v: Tool, symbol: React.ReactNode) {
    return <button key={v} type="button" aria-label={names(v)} title={names(v)} aria-pressed={v === tool}
      className="sk-tool" data-element={atomTools.some((a) => a === v) ? v : undefined}
      disabled={!available} onClick={() => select(v)}>{symbol}</button>;
  }
  return (
    <section className="sk-editor" data-expanded={expanded || undefined} aria-label={label('sketch_heading')}>
      <header className="sk-head">
        <div className="sk-heading"><span className="sk-mark"><Waypoints size={21} aria-hidden="true" /></span>
          <h2>{label('sketch_heading')}</h2></div>
        <div className="sk-view">
          <div className="sk-switch" role="group" aria-label={label('sketch_layout')}>
            {[false, true].map((value) => <button key={String(value)} type="button" aria-pressed={allTools === value}
              onClick={() => layout(value)}>{label(value ? 'sketch_all' : 'sketch_basic')}</button>)}
          </div>
          <button type="button" className="sk-icon" aria-label={label(expanded ? 'sketch_collapse' : 'sketch_expand')}
            title={label(expanded ? 'sketch_collapse' : 'sketch_expand')} aria-pressed={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </button>
        </div>
      </header>
      {!allTools && <div className="sk-palette" role="group" aria-label={label('sketch_palette')}>
        <div className="sk-group"><span>{label('sketch_bonds')}</span>
          {bondTools.map((v) => toolButton(v, <BondSymbol kind={v} />))}</div>
        <div className="sk-group"><span>{label('sketch_atoms')}</span>
          {atomTools.map((v) => toolButton(v, <b>{v}</b>))}</div>
        <div className="sk-group"><span>{label('sketch_charge')}</span>
          {toolButton('positive', <Plus size={17} />)}{toolButton('negative', <Minus size={17} />)}</div>
        <div className="sk-actions">
          {toolButton('erase', <Eraser size={17} />)}
          <button type="button" className="sk-icon" aria-label={label('sketch_undo')} title={label('sketch_undo')}
            disabled={!available || !history.undo} onClick={() => api.current?.editor.undo()}><Undo2 size={17} /></button>
          <button type="button" className="sk-icon" aria-label={label('sketch_redo')} title={label('sketch_redo')}
            disabled={!available || !history.redo} onClick={() => api.current?.editor.redo()}><Redo2 size={17} /></button>
          <button type="button" className="sk-icon" aria-label={label('sketch_zoom_out')} title={label('sketch_zoom_out')}
            disabled={!available || zoom <= 0.2} onClick={() => changeZoom(1 / 1.25)}><ZoomOut size={17} /></button>
          <span className="sk-zoom">{Math.round(zoom * 100)}%</span>
          <button type="button" className="sk-icon" aria-label={label('sketch_zoom_in')} title={label('sketch_zoom_in')}
            disabled={!available || zoom >= 4} onClick={() => changeZoom(1.25)}><ZoomIn size={17} /></button>
          <button type="button" className="sk-icon" aria-label={label('sketch_fit')} title={label('sketch_fit')}
            disabled={!hasDrawing} onClick={fitView}><Focus size={17} /></button>
        </div>
      </div>}
      <div className="sk-surface">
        <iframe ref={frame} key={attempt} src={editorUrl} title={label('sketch_title')} />
        {(phase === 'loading' || phase === 'failed') && <div className="sk-cover" role="status">
          <strong>{label(phase === 'failed' ? 'sketch_failed' : 'sketch_loading')}</strong>
          {phase === 'failed' && <button type="button" className="sk-retry" onClick={() => {
            setPhase('loading'); setAttempt((n) => n + 1);
          }}>{label('sketch_retry')}</button>}
        </div>}
        {phase === 'empty' && !allTools && <div className="sk-empty" aria-hidden="true">
          <strong>{label('sketch_blank')}</strong><span>{label('sketch_hint_' + (
            !tool ? 'template' : bondTools.some((b) => b === tool) ? 'bond' : atomTools.some((a) => a === tool) ? 'atom' : 'existing'
          ))}</span>
        </div>}
      </div>
      <div className="sk-inspector">
        {phase === 'empty' ? <div className="sk-starters"><span>{label('sketch_starter')}</span>
          {starters.map(([name, smiles]) => <button key={name} type="button" onClick={() => void insert(smiles)}>{name}</button>)}
        </div> : phase === 'invalid' ? <p role="alert">{error}</p>
          : hasDrawing ? <dl className="sk-facts">
            {[[label('sketch_atoms'), drawing.atoms], [label('sketch_bonds'), drawing.bonds],
              [label('sketch_net'), charge(drawing.charge)]].map(([name, value]) =>
              <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}
          </dl> : <span role="status">{phase === 'reading' ? label('sketch_reading') : ''}</span>}
        <span className="sk-engine">Ketcher {editorVersion}</span>
      </div>
      {hasDrawing && <div className="sk-export">
        {drawing.smiles && <div className="sk-notation"><span>SMILES</span><code>{drawing.smiles}</code></div>}
        <button type="button" className="sk-save" onClick={download}><Download size={15} />{label('sketch_download')}</button>
        {onUse && drawing.fragments === 1 && <button type="button" className="sk-use" onClick={() => onUse(drawing.mol)}>
          {label('sketch_use')}<ArrowRight size={15} /></button>}
      </div>}
      {hasDrawing && drawing.fragments > 1 && <p role="alert" className="sk-warning">{label('sketch_fragments')}</p>}
    </section>
  );
}
