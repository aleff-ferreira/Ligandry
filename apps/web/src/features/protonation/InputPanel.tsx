import { useState } from 'react';
import { Code2, FileUp, Library, Pencil } from 'lucide-react';
import { StructureEditor } from './StructureEditor';
import { useMutation, useQuery } from '@tanstack/react-query';
import { API_ORIGIN, librariesQuery } from '../../shared/api';
import { Button } from '../../shared/ui';
import { apiRoot, inputClass, label, parseSiteOrder, quercetin, request, type Analysis, type Input, type MeasuredPkaStep } from './model';

type CustomRow = { from: string; to: string; pka: string; sd: string };

type Mode = 'smiles' | 'draw' | 'file' | 'saved';
type Props = { library?: string; initial?: Analysis; editMol?: string; onCalculated: (doc: Analysis) => void };

const icons = { smiles: Code2, draw: Pencil, file: FileUp, saved: Library };

export function InputPanel({ library, initial, editMol, onCalculated }: Props) {
  const [mode, setMode] = useState<Mode>(editMol ? 'draw' : initial ? 'smiles' : library ? 'saved' : 'smiles');
  const [name, setName] = useState(initial?.name ?? '');
  const [smiles, setSmiles] = useState(initial?.parent_smiles ?? '');
  const [drawing, setDrawing] = useState('');
  const [sketch, setSketch] = useState<{ initial?: string; revision: number } | null>(
    editMol ? { initial: editMol, revision: 0 } : null,
  );
  const [file, setFile] = useState<{ name: string; mol: string } | null>(null);
  const [ph, setPh] = useState(String(initial?.ph ?? 7.4));
  const [low, setLow] = useState(String(initial?.range.lower ?? 0));
  const [high, setHigh] = useState(String(initial?.range.upper ?? 14));
  const [step, setStep] = useState(String(initial?.range.step ?? 0.5));
  const [selectedSet, setSelectedSet] = useState(library ?? '');
  const [filter, setFilter] = useState('');
  const [parent, setParent] = useState('');
  const [problem, setProblem] = useState('');
  const initialBasis = initial?.method.population_basis;
  const [customEnabled, setCustomEnabled] = useState(initialBasis?.id === 'custom');
  const [customRows, setCustomRows] = useState<CustomRow[]>(() =>
    initial?.reference?.measured_steps?.length
      ? initial.reference.measured_steps.map((s) => ({
          from: String(s.from_charge),
          to: String(s.to_charge),
          pka: String(s.pka),
          sd: s.sd != null ? String(s.sd) : '',
        }))
      : [{ from: '0', to: '-1', pka: '', sd: '' }],
  );
  const [customConditions, setCustomConditions] = useState(
    initialBasis?.conditions ?? (initial?.reference?.conditions !== 'User-supplied measurement' ? initial?.reference?.conditions ?? '' : ''),
  );
  const [customSource, setCustomSource] = useState(initialBasis?.source ?? initial?.reference?.source ?? initial?.reference?.url ?? '');
  const [customSiteOrder, setCustomSiteOrder] = useState((initialBasis?.site_order ?? initial?.reference?.site_order ?? []).join(', '));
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
    let customPayload: Partial<Input> = {};
    if (customEnabled) {
      const parsedSteps: MeasuredPkaStep[] = [];
      const seen = new Set<string>();
      for (const row of customRows) {
        const fq = Number(row.from);
        const tq = Number(row.to);
        const pkaVal = Number(row.pka);
        if (
          row.from.trim() === '' ||
          row.to.trim() === '' ||
          row.pka.trim() === '' ||
          !Number.isInteger(fq) ||
          !Number.isInteger(tq) ||
          tq !== fq - 1 ||
          !Number.isFinite(pkaVal) ||
          pkaVal < 0 ||
          pkaVal > 14 ||
          seen.has(`${fq}:${tq}`)
        ) {
          setProblem(label('custom_invalid'));
          return;
        }
        seen.add(`${fq}:${tq}`);
        let sd: number | undefined;
        if (row.sd.trim() !== '') {
          sd = Number(row.sd);
          if (!Number.isFinite(sd) || sd < 0) {
            setProblem(label('custom_invalid'));
            return;
          }
        }
        parsedSteps.push({ from_charge: fq, to_charge: tq, pka: pkaVal, ...(sd !== undefined ? { sd } : {}) });
      }
      const siteOrder = parseSiteOrder(customSiteOrder);
      if (siteOrder === null) {
        setProblem(label('custom_site_invalid'));
        return;
      }
      customPayload = {
        population_basis: 'custom',
        measured_pkas: parsedSteps,
        ...(customConditions.trim() ? { measurement_conditions: customConditions.trim() } : {}),
        ...(customSource.trim() ? { measurement_source: customSource.trim() } : {}),
        ...(siteOrder.length ? { site_order: siteOrder } : {}),
      };
    }
    calc.mutate({
      name: name.trim() || (mode === 'file' ? file!.name.replace(/\.[^.]+$/, '') : label('ligand')),
      ph: +ph,
      lower: +low,
      upper: +high,
      step: +step,
      ...customPayload,
      ...(mode === 'saved'
        ? { library_id: selectedSet, ligand: choice }
        : { structure, format: mode === 'file' || mode === 'draw' ? 'mol' : 'smiles' }),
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
        <div className="pr-methods" role="group" aria-label={label('mode_group')}>
          {(['smiles', 'draw', 'file', 'saved'] as const).map((v) => {
            const Icon = icons[v];
            return (
              <button key={v} type="button" aria-pressed={mode === v} onClick={() => {
                if (v === 'draw' && !sketch) {
                  setSketch({ initial: mode === 'file' ? file?.mol : mode === 'smiles' ? smiles.trim() || undefined : undefined, revision: 0 });
                }
                setMode(v);
                setProblem('');
                calc.reset();
              }}><Icon size={16} aria-hidden="true" />{label('mode_' + v)}</button>
            );
          })}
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
        {sketch && (
          <div hidden={mode !== 'draw'} ref={(element) => { if (element) element.inert = busy; }}>
            <StructureEditor key={sketch.revision} initial={sketch.initial} onMol={setDrawing} />
          </div>
        )}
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
        {((mode === 'smiles' && smiles.trim()) || (mode === 'file' && file)) && (
          <button type="button" className="text-sm text-ink underline" onClick={() => {
            setDrawing('');
            setSketch({ initial: mode === 'file' ? file!.mol : smiles, revision: (sketch?.revision ?? 0) + 1 });
            setMode('draw');
            setProblem('');
            calc.reset();
          }}>{label(drawing ? 'sketch_replace' : 'sketch_open')}</button>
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
        <details className="text-sm" open={customEnabled || undefined}>
          <summary className="cursor-pointer text-ink-2">{label('custom_title')}</summary>
          <div className="mt-3 space-y-3 rounded-2 border border-line bg-surface-2 p-3">
            <label className="inline-flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={customEnabled}
                onChange={(e) => {
                  setCustomEnabled(e.target.checked);
                  setProblem('');
                }}
              />
              <span>{label('basis_custom')}</span>
            </label>
            <p className="text-xs text-ink-2">{label('custom_help')}</p>
            {customEnabled && (
              <div className="space-y-3">
                <div className="space-y-2">
                  {customRows.map((row, idx) => (
                    <div key={idx} className="flex flex-wrap items-end gap-2">
                      <label className="grid gap-1 text-xs">
                        {label('custom_from')}
                        <input
                          type="number"
                          step="1"
                          className="w-20 rounded-2 border border-line bg-surface px-2 py-1"
                          value={row.from}
                          onChange={(e) => {
                            const val = e.target.value;
                            const num = Number(val);
                            setCustomRows((prev) =>
                              prev.map((r, i) =>
                                i === idx
                                  ? { ...r, from: val, to: Number.isInteger(num) && val.trim() !== '' ? String(num - 1) : r.to }
                                  : r,
                              ),
                            );
                          }}
                        />
                      </label>
                      <label className="grid gap-1 text-xs">
                        {label('custom_to')}
                        <input
                          type="number"
                          step="1"
                          className="w-20 rounded-2 border border-line bg-surface px-2 py-1"
                          value={row.to}
                          onChange={(e) =>
                            setCustomRows((prev) => prev.map((r, i) => (i === idx ? { ...r, to: e.target.value } : r)))
                          }
                        />
                      </label>
                      <label className="grid gap-1 text-xs">
                        {label('custom_pka')}
                        <input
                          type="number"
                          min="0"
                          max="14"
                          step="any"
                          className="w-24 rounded-2 border border-line bg-surface px-2 py-1"
                          value={row.pka}
                          onChange={(e) =>
                            setCustomRows((prev) => prev.map((r, i) => (i === idx ? { ...r, pka: e.target.value } : r)))
                          }
                        />
                      </label>
                      <label className="grid gap-1 text-xs">
                        {label('custom_sd')}
                        <input
                          type="number"
                          min="0"
                          max="5"
                          step="any"
                          className="w-20 rounded-2 border border-line bg-surface px-2 py-1"
                          value={row.sd}
                          onChange={(e) =>
                            setCustomRows((prev) => prev.map((r, i) => (i === idx ? { ...r, sd: e.target.value } : r)))
                          }
                        />
                      </label>
                      {customRows.length > 1 && (
                        <button
                          type="button"
                          className="py-1 text-xs underline"
                          onClick={() => setCustomRows((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          {label('custom_remove')}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
                <button
                  type="button"
                  className="text-xs underline"
                  onClick={() => {
                    const last = customRows[customRows.length - 1];
                    const nextFrom = last && Number.isInteger(Number(last.to)) ? Number(last.to) : 0;
                    setCustomRows((prev) => [...prev, { from: String(nextFrom), to: String(nextFrom - 1), pka: '', sd: '' }]);
                  }}
                >
                  {label('custom_add')}
                </button>
                <div className="grid gap-2 sm:grid-cols-3">
                  <label className="grid gap-1 text-xs">
                    {label('custom_conditions')}
                    <input
                      className="rounded-2 border border-line bg-surface px-2 py-1"
                      value={customConditions}
                      maxLength={300}
                      onChange={(e) => setCustomConditions(e.target.value)}
                    />
                  </label>
                  <label className="grid gap-1 text-xs">
                    {label('custom_source')}
                    <input
                      className="rounded-2 border border-line bg-surface px-2 py-1"
                      value={customSource}
                      maxLength={500}
                      onChange={(e) => setCustomSource(e.target.value)}
                    />
                  </label>
                  <label className="grid gap-1 text-xs">
                    {label('custom_site_order')}
                    <input
                      className="rounded-2 border border-line bg-surface px-2 py-1"
                      value={customSiteOrder}
                      onChange={(e) => setCustomSiteOrder(e.target.value)}
                    />
                  </label>
                </div>
              </div>
            )}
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
