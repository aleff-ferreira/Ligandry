import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { API_ORIGIN, librariesQuery } from '../../shared/api';
import { Button } from '../../shared/ui';
import { apiRoot, inputClass, label, quercetin, request, type Analysis, type Input } from './model';

type Mode = 'smiles' | 'draw' | 'file' | 'saved';
type Props = { library?: string; initial?: Analysis; editMol?: string; onCalculated: (doc: Analysis) => void };

function Sketcher({ initial, onChange }: { initial?: string; onChange: (s: string) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    function receive(event: MessageEvent) {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return;
      if (event.data?.kind === 'ligandry-sketch-ready') {
        setReady(true);
        if (initial)
          frame.current?.contentWindow?.postMessage(
            { kind: 'ligandry-sketch-load', mol: initial },
            window.location.origin,
          );
      }
      if (event.data?.kind === 'ligandry-sketch' && typeof event.data.smiles === 'string')
        onChange(event.data.smiles);
    }
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [initial, onChange]);
  return (
    <div className="space-y-1">
      <iframe
        ref={frame}
        src="/sketcher/index.html"
        title={label('sketch_title')}
        className="block h-80 w-full rounded-2 border border-line bg-white"
      />
      {!ready && <p role="status">{label('sketch_loading')}</p>}
    </div>
  );
}

export function InputPanel({ library, initial, editMol, onCalculated }: Props) {
  const [mode, setMode] = useState<Mode>(editMol ? 'draw' : initial ? 'smiles' : library ? 'saved' : 'smiles');
  const [name, setName] = useState(initial?.name ?? '');
  const [smiles, setSmiles] = useState(initial?.parent_smiles ?? '');
  const [drawing, setDrawing] = useState('');
  const [file, setFile] = useState<{ name: string; mol: string } | null>(null);
  const [ph, setPh] = useState(String(initial?.ph ?? 7.4));
  const [low, setLow] = useState(String(initial?.range.lower ?? 0));
  const [high, setHigh] = useState(String(initial?.range.upper ?? 14));
  const [step, setStep] = useState(String(initial?.range.step ?? 0.5));
  const [selectedSet, setSelectedSet] = useState(library ?? '');
  const [filter, setFilter] = useState('');
  const [parent, setParent] = useState('');
  const [problem, setProblem] = useState('');
  const availability = useQuery({
    queryKey: ['protonation-runtime'],
    queryFn: () => request<{ available: boolean }>(apiRoot + '/status'),
    staleTime: 0,
  });
  const sets = useQuery({ ...librariesQuery(), enabled: mode === 'saved' });
  const candidates = useQuery({
    queryKey: ['protonation-parents', selectedSet, filter],
    enabled: mode === 'saved' && !!selectedSet,
    queryFn: ({ signal }) =>
      request<{ rows: { name: string }[]; total: number }>(
        API_ORIGIN +
          '/api/libraries/' +
          encodeURIComponent(selectedSet) +
          '?sort=seq&limit=100&q=' +
          encodeURIComponent(filter),
        undefined,
        signal,
      ),
  });
  const rows = candidates.data?.rows ?? [];
  const choice = rows.some((r) => r.name === parent) ? parent : rows.length === 1 ? rows[0]!.name : '';
  const calc = useMutation({
    mutationFn: (input: Input) => request<Analysis>(apiRoot + '/analyses', input),
    onSuccess: onCalculated,
  });
  const busy = calc.isPending;
  const structure = mode === 'draw' ? drawing : mode === 'file' ? (file?.mol ?? '') : smiles;
  const haveStructure = mode === 'saved' ? !!choice : !!structure.trim();
  const rangeValid =
    ph.trim() !== '' &&
    low.trim() !== '' &&
    high.trim() !== '' &&
    +low >= 0 &&
    +high <= 14 &&
    +low < +high &&
    +ph >= +low &&
    +ph <= +high;

  function run() {
    setProblem('');
    calc.mutate({
      name: name.trim() || (mode === 'file' ? file!.name.replace(/\.[^.]+$/, '') : label('ligand')),
      ph: +ph,
      lower: +low,
      upper: +high,
      step: +step,
      ...(mode === 'saved'
        ? { library_id: selectedSet, ligand: choice }
        : { structure, format: mode === 'file' ? 'mol' : 'smiles' }),
    });
  }
  function example() {
    setMode('smiles');
    setName('Quercetin');
    setSmiles(quercetin);
    setPh('7.5');
    setLow('0');
    setHigh('14');
    setStep('0.5');
    setProblem('');
    calc.reset();
  }
  return (
    <form
      className="panel space-y-5 p-5"
      onSubmit={(event) => {
        event.preventDefault();
        if (haveStructure && rangeValid && availability.data?.available && !busy) run();
      }}
    >
      <fieldset disabled={busy} className="space-y-4">
        <legend className="mb-2 text-base font-semibold">{label('structure')}</legend>
        <div className="flex flex-wrap items-center gap-2">
          {(['smiles', 'draw', 'file', 'saved'] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={mode === v}
              onClick={() => {
                setMode(v);
                setProblem('');
                calc.reset();
              }}
              className={
                'rounded-2 border px-3 py-2 text-sm ' +
                (mode === v ? 'border-ink bg-ink text-canvas' : 'border-line bg-surface text-ink')
              }
            >
              {label('mode_' + v)}
            </button>
          ))}
        </div>
        {mode === 'smiles' && (
          <label className="block space-y-1 text-sm">
            <span>{label('smiles_label')}</span>
            <textarea
              value={smiles}
              onChange={(e) => setSmiles(e.target.value)}
              rows={2}
              spellCheck={false}
              className={inputClass + ' font-mono'}
              placeholder="CC(=O)O"
            />
          </label>
        )}
        {mode === 'draw' && <Sketcher initial={editMol} onChange={setDrawing} />}
        {mode === 'file' && (
          <label className="block space-y-2 text-sm">
            <span>{label('file_label')}</span>
            <input
              type="file"
              accept=".mol,.sdf,.sd"
              className={inputClass}
              onChange={async (e) => {
                const f = e.target.files?.[0];
                setFile(null);
                setProblem('');
                if (!f) return;
                if (f.size > 250000) {
                  setProblem(label('file_size'));
                  return;
                }
                try {
                  setFile({ name: f.name, mol: await f.text() });
                } catch {
                  setProblem(label('file_error'));
                }
              }}
            />
          </label>
        )}
        {mode === 'saved' && (
          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-sm">
              {label('set')}
              <select
                className={inputClass}
                value={selectedSet}
                onChange={(e) => {
                  setSelectedSet(e.target.value);
                  setFilter('');
                  setParent('');
                }}
              >
                <option value="">{label('select_set')}</option>
                {(sets.data ?? []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
            {selectedSet && (
              <label className="text-sm">
                {label('molecule')}
                <select className={inputClass} value={choice} onChange={(e) => setParent(e.target.value)}>
                  <option value="">{label('choose_molecule')}</option>
                  {rows.map((r) => (
                    <option key={r.name} value={r.name}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {selectedSet && (filter || (candidates.data?.total ?? 0) > 100) ? (
              <label className="text-sm">
                {label('find')}
                <input className={inputClass} value={filter} onChange={(e) => setFilter(e.target.value)} />
              </label>
            ) : null}
            {(sets.error || candidates.error) && <p role="alert">{(sets.error || candidates.error)?.message}</p>}
          </div>
        )}
        {mode !== 'saved' && (
          <label className="block max-w-md space-y-1 text-sm">
            <span>{label('name_optional')}</span>
            <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className={inputClass} />
          </label>
        )}
        <div className="flex flex-wrap items-end gap-4">
          <label className="block w-36 space-y-1 text-sm">
            <span>{label('assay_ph')}</span>
            <input
              type="number"
              aria-label={label('assay_ph')}
              step="any"
              min="0"
              max="14"
              value={ph}
              onChange={(e) => setPh(e.target.value)}
              className={inputClass}
            />
          </label>
          <button type="button" className="mb-2 text-sm text-ink underline" onClick={example}>
            {label('example')}
          </button>
        </div>
        <details className="text-sm">
          <summary className="cursor-pointer text-ink-2">{label('advanced')}</summary>
          <div className="mt-3 grid max-w-lg grid-cols-3 gap-3">
            <label>
              {label('from')}
              <input
                type="number"
                step="any"
                min="0"
                max="14"
                className={inputClass}
                value={low}
                onChange={(e) => setLow(e.target.value)}
              />
            </label>
            <label>
              {label('to')}
              <input
                type="number"
                step="any"
                min="0"
                max="14"
                className={inputClass}
                value={high}
                onChange={(e) => setHigh(e.target.value)}
              />
            </label>
            <label>
              {label('interval')}
              <select value={step} className={inputClass} onChange={(e) => setStep(e.target.value)}>
                {['0.25', '0.5', '1'].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
          </div>
        </details>
      </fieldset>
      {!rangeValid && (
        <p role="alert" className="text-sm">
          {label('invalid_range')}
        </p>
      )}
      {availability.data?.available === false && (
        <div className="space-y-1 text-sm">
          <p>{label('needs_install')}</p>
          <a href="/engines/ligand-protonation" target="_blank" rel="noreferrer">
            {label('install')}
          </a>
          {' · '}
          <button type="button" onClick={() => void availability.refetch()} className="underline">
            {label('recheck')}
          </button>
        </div>
      )}
      {(problem || calc.error || availability.error) && (
        <p role="alert" className="text-sm">
          {problem || calc.error?.message || availability.error?.message}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          variant="primary"
          type="submit"
          loading={busy}
          disabledReason={
            !haveStructure
              ? label('needs_structure')
              : !rangeValid
                ? label('invalid_range')
                : !availability.data?.available
                  ? label('needs_install')
                  : undefined
          }
        >
          {label(busy ? 'calculating' : 'calculate')}
        </Button>
        {busy && (
          <span role="status" className="text-sm text-ink-2">
            {label('working')}
          </span>
        )}
      </div>
    </form>
  );
}
