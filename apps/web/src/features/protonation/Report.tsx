import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { API_ORIGIN, api, keys, toAppError, unwrap } from '../../shared/api';
import { apiTransport } from '../../shared/plan';
import { Banner, Button, copyToClipboard } from '../../shared/ui';
import { formatDecimal } from '../../shared/lib';
import { Distribution } from './Distribution';
import { PopulationSelection } from './PopulationSelection';
import {
  apiRoot,
  charge,
  defaultIds,
  hbondCaution,
  inputClass,
  isMixedScale,
  label,
  ordered,
  parseSiteOrder,
  pathFor,
  percent,
  quercetin,
  request,
  siteName,
  stateName,
  type Analysis,
  type Basis,
  type MeasuredPkaStep,
  type Saved,
} from './model';

type CustomRow = { from: string; to: string; pka: string; sd: string };

type Choice = { index: number; pins: string[] | null; focus: string | null };
function restore(doc: Analysis): Choice {
  const fresh = { index: doc.points.indexOf(doc.ph), pins: null, focus: null };
  try {
    const previous = JSON.parse(sessionStorage.getItem('protonation:' + doc.id) ?? 'null') as Choice | null;
    if (
      !previous ||
      !Number.isInteger(previous.index) ||
      previous.index < 0 ||
      previous.index >= doc.points.length
    )
      return fresh;
    const ids = new Set(doc.states.map((s) => s.id));
    return {
      index: previous.index,
      pins: Array.isArray(previous.pins) ? previous.pins.filter((id) => ids.has(id)) : null,
      focus: previous.focus && ids.has(previous.focus) ? previous.focus : null,
    };
  } catch {
    return fresh;
  }
}
export function Report({
  doc,
  draft,
  sourceLibrary,
  onEdit,
  onCalculated,
}: {
  doc: Analysis;
  draft?: string;
  sourceLibrary?: string;
  onEdit: (mol?: string) => void;
  onCalculated?: (next: Analysis) => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState(() => restore(doc));
  const { index, pins, focus } = choice;
  const [site, setSite] = useState('');
  const [net, setNet] = useState('');
  const [all, setAll] = useState(false);
  const [compare, setCompare] = useState(false);
  const [setName, setSetName] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState<Saved | null>(null);
  const [copied, setCopied] = useState(false);
  const illustration = useRef<HTMLElement>(null);
  const stateTable = useRef<HTMLElement>(null);
  const requests = useRef(new Map<string, string>());
  const ranked = ordered(doc, index);
  const major = ranked.find((s) => s.populations[index] != null);
  const shown = doc.states.find((s) => s.id === (focus ?? major?.id)) ?? doc.states[0]!;
  const selected = pins ?? defaultIds(doc, index);
  const selectedStates = doc.states.filter((s) => selected.includes(s.id));
  const unreportedCount = selectedStates.filter((s) => s.populations[index] == null).length;
  const reportedPopulation = selectedStates.reduce((sum, s) => sum + (s.populations[index] ?? 0), 0);
  const ph = doc.points[index]!;
  const root = pathFor(doc.id);
  const netCharges = [...new Set(doc.states.map((s) => s.charge))].sort((a, b) => b - a);
  const sites = new Map(doc.states.flatMap((s) => s.changes.map((c) => [String(c.atom), siteName(c)] as const)));
  const filtered = ranked.filter(
    (s) => (!site || s.changes.some((c) => String(c.atom) === site)) && (!net || String(s.charge) === net),
  );
  if (site) filtered.sort((a, b) => a.changes.length - b.changes.length);
  const visible = all
    ? filtered
    : filtered.filter((s, i) => i < 5 || s.supplied || selected.includes(s.id) || s.id === shown.id);
  const basis = doc.method.population_basis;
  const basisId = basis?.id ?? 'model';
  const activeAnchor = basis?.conditional_ph ?? 7.5;
  const [anchorText, setAnchorText] = useState(String(activeAnchor));
  const anchor = Number(anchorText);
  const validAnchor = anchorText.trim() !== '' && Number.isFinite(anchor) && anchor >= 0 && anchor <= 14;
  const targetName = setName.trim() || [doc.name, 'pH ' + ph, ...(doc.reference ? [label('basis_short_' + basisId)] : []),
    ...(basisId !== 'model' && activeAnchor !== 7.5 ? [label('site_reference', { ph: activeAnchor })] : [])].join(' · ').slice(0, 120);
  const payload = { ph, states: selectedStates.map((s) => s.id) };
  const known = doc.reference;
  const computed = known
    ? doc.macro.find((x) => x.from_charge === known.from_charge && x.to_charge === known.to_charge)
    : undefined;
  const referenceAlternatives = known
    ? doc.states.filter((s) => s.charge === known.from_charge || s.charge === known.to_charge)
    : [];
  const missingAlternatives = referenceAlternatives.filter((s) => !selected.includes(s.id));
  const rawFirst = (basis?.raw_macro ?? doc.macro).find((m) => m.from_charge === 0 && m.to_charge === -1) ?? (basis?.raw_macro ?? doc.macro)[0];
  const mixedScale = isMixedScale(doc);
  const measuredCount = doc.macro.filter((m) => m.source === 'measurement').length;
  const modeledCount = doc.macro.filter((m) => m.source === 'model').length;
  const hasPresetReference = Boolean((known && !known.measured_steps && basisId !== 'custom') || doc.parent_smiles === quercetin);
  const basisOptions: Basis[] = hasPresetReference ? ['reference37', 'titration25', 'model', 'custom'] : ['model', 'custom'];
  const [customOpen, setCustomOpen] = useState(basisId === 'custom');
  const [customRows, setCustomRows] = useState<CustomRow[]>(() => {
    if (known?.measured_steps?.length) {
      return known.measured_steps.map((s) => ({
        from: String(s.from_charge),
        to: String(s.to_charge),
        pka: String(s.pka),
        sd: s.sd != null ? String(s.sd) : '',
      }));
    }
    if (doc.macro.length) {
      return doc.macro.map((m) => ({
        from: String(m.from_charge),
        to: String(m.to_charge),
        pka: String(Math.round(m.pka * 100) / 100),
        sd: m.sd != null ? String(m.sd) : '',
      }));
    }
    return [{ from: '0', to: '-1', pka: '', sd: '' }];
  });
  const [customConditions, setCustomConditions] = useState(
    basis?.conditions ?? (known?.conditions !== 'User-supplied measurement' ? known?.conditions ?? '' : ''),
  );
  const [customSource, setCustomSource] = useState(basis?.source ?? known?.source ?? known?.url ?? '');
  const [customSiteOrder, setCustomSiteOrder] = useState((basis?.site_order ?? known?.site_order ?? []).join(', '));
  const [customError, setCustomError] = useState('');
  const caution = hbondCaution(doc, index);
  const changeBasis = useMutation({
    mutationFn: async (next: {
      id: Basis;
      ph: number;
      measured_pkas?: MeasuredPkaStep[];
      measurement_conditions?: string;
      measurement_source?: string;
      site_order?: number[];
    }) => {
      let input: { library_id: string; ligand: string } | { structure: string; format: string };
      if (doc.source) {
        input = doc.source;
      } else {
        const res = await fetch(root + '/structures/' + doc.supplied_id + '.mol');
        if (!res.ok) throw new Error(label('edit_error'));
        input = { structure: await res.text(), format: 'mol' };
      }
      return request<Analysis>(apiRoot + '/analyses', {
        ...input, ...doc.range, name: doc.name, ph: doc.ph,
        population_basis: next.id === 'reference37' ? 'auto' : next.id,
        conditional_ph: next.ph,
        ...(next.measured_pkas?.length ? { measured_pkas: next.measured_pkas } : {}),
        ...(next.measurement_conditions ? { measurement_conditions: next.measurement_conditions } : {}),
        ...(next.measurement_source ? { measurement_source: next.measurement_source } : {}),
        ...(next.site_order?.length ? { site_order: next.site_order } : {}),
      });
    },
    onSuccess: (next) => {
      try {
        sessionStorage.setItem('protonation:' + next.id, JSON.stringify(choice));
      } catch { /* Storage may be disabled. */ }
      onCalculated?.(next);
    },
  });
  function parseCustomProfileInputs(): {
    measured_pkas: MeasuredPkaStep[];
    measurement_conditions?: string;
    measurement_source?: string;
    site_order?: number[];
  } | null {
    setCustomError('');
    const parsedSteps: MeasuredPkaStep[] = [];
    const seen = new Set<string>();
    for (const row of customRows) {
      const fq = Number(row.from);
      const tq = Number(row.to);
      const pka = Number(row.pka);
      if (
        row.from.trim() === '' ||
        row.to.trim() === '' ||
        row.pka.trim() === '' ||
        !Number.isInteger(fq) ||
        !Number.isInteger(tq) ||
        tq !== fq - 1 ||
        !Number.isFinite(pka) ||
        pka < 0 ||
        pka > 14
      ) {
        setCustomError(label('custom_invalid'));
        return null;
      }
      const key = `${fq}:${tq}`;
      if (seen.has(key)) {
        setCustomError(label('custom_invalid'));
        return null;
      }
      seen.add(key);
      let sd: number | undefined;
      if (row.sd.trim() !== '') {
        sd = Number(row.sd);
        if (!Number.isFinite(sd) || sd < 0) {
          setCustomError(label('custom_invalid'));
          return null;
        }
      }
      parsedSteps.push({ from_charge: fq, to_charge: tq, pka, ...(sd !== undefined ? { sd } : {}) });
    }
    if (!parsedSteps.length) {
      setCustomError(label('custom_invalid'));
      return null;
    }
    const siteOrder = parseSiteOrder(customSiteOrder);
    if (siteOrder === null) {
      setCustomError(label('custom_site_invalid'));
      return null;
    }
    return {
      measured_pkas: parsedSteps,
      measurement_conditions: customConditions.trim() || undefined,
      measurement_source: customSource.trim() || undefined,
      site_order: siteOrder.length ? siteOrder : undefined,
    };
  }
  function activeCustomProfileInputs(): {
    measured_pkas: MeasuredPkaStep[];
    measurement_conditions?: string;
    measurement_source?: string;
    site_order?: number[];
  } | null {
    const activeSteps = known?.measured_steps?.length
      ? known.measured_steps.map((s) => ({
          from_charge: s.from_charge,
          to_charge: s.to_charge,
          pka: s.pka,
          ...(s.sd != null ? { sd: s.sd } : {}),
        }))
      : doc.macro
          .filter((m) => m.source === 'measurement')
          .map((m) => ({
            from_charge: m.from_charge,
            to_charge: m.to_charge,
            pka: m.pka,
            ...(m.sd != null ? { sd: m.sd } : {}),
          }));
    if (!activeSteps.length) {
      return parseCustomProfileInputs();
    }
    const activeConditions = (
      basis?.conditions ??
      (known?.conditions && known.conditions !== 'User-supplied measurement' ? known.conditions : undefined) ??
      customConditions
    ).trim();
    const activeSource = (basis?.source ?? known?.source ?? known?.url ?? customSource).trim();
    const activeSiteOrder = basis?.site_order ?? known?.site_order;
    const fallbackSiteOrder = parseSiteOrder(customSiteOrder);
    const resolvedSiteOrder = activeSiteOrder?.length
      ? activeSiteOrder
      : fallbackSiteOrder?.length
        ? fallbackSiteOrder
        : undefined;
    return {
      measured_pkas: activeSteps,
      measurement_conditions: activeConditions || undefined,
      measurement_source: activeSource || undefined,
      site_order: resolvedSiteOrder,
    };
  }
  function applyCustomProfile() {
    const parsed = parseCustomProfileInputs();
    if (!parsed) return;
    changeBasis.mutate({
      id: 'custom',
      ph: validAnchor ? anchor : activeAnchor,
      ...parsed,
    });
  }
  function addStates(ids: string[]) {
    setChoice((c) => ({ ...c, pins: [...new Set([...selected, ...ids])] }));
    setSaved(null);
    setError('');
  }
  function reviewStates() {
    stateTable.current?.focus({ preventScroll: true });
    stateTable.current?.scrollIntoView?.({ block: 'start' });
  }
  useEffect(() => {
    try {
      sessionStorage.setItem('protonation:' + doc.id, JSON.stringify(choice));
    } catch {
      /* Storage may be disabled. */
    }
  }, [choice, doc.id]);
  function changePh(i: number) {
    setChoice((c) => ({ ...c, index: i }));
    setSaved(null);
    setCopied(false);
    setError('');
  }
  function pin(id: string) {
    setChoice((c) => ({
      ...c,
      pins: selected.includes(id) ? selected.filter((k) => k !== id) : [...selected, id],
    }));
    setSaved(null);
    setError('');
  }
  const act = useMutation({
    mutationFn: async (action: 'save' | 'sdf' | 'screen' | 'edit') => {
      setError('');
      if (action === 'edit') {
        const response = await fetch(root + '/structures/' + shown.id + '.mol');
        if (!response.ok) throw new Error(label('edit_error'));
        onEdit(await response.text());
        return;
      }
      if (action === 'sdf') {
        const res = await fetch(root + '/sdf', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        if (!res.ok) throw toAppError(res.status, await res.json(), API_ORIGIN);
        const url = URL.createObjectURL(await res.blob());
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = 'protonation-states-pH-' + ph + '.sdf';
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        return;
      }
      let lib = saved;
      if (!lib) {
        const fingerprint = JSON.stringify([targetName, payload]);
        let token = requests.current.get(fingerprint);
        if (!token) {
          token = crypto.randomUUID();
          requests.current.set(fingerprint, token);
        }
        lib = await request<Saved>(root + '/libraries', { ...payload, name: targetName, request_id: token });
        setSaved(lib);
        void queryClient.invalidateQueries({ queryKey: keys.libraries() });
      }
      if (action === 'screen') {
        let id: string;
        if (draft) {
          const current = unwrap(await api.GET('/api/drafts/{id}', { params: { path: { id: draft } } }));
          if (current.status === 'started' || (sourceLibrary && current.molecules?.library_id !== sourceLibrary)) {
            throw new Error(label('draft_changed'));
          }
          const updated = await apiTransport.patchDraft(draft, current.etag, {
            molecules: { ...current.molecules, library_id: lib.id, selection: null, controls: [] },
          });
          id = updated.id;
        } else {
          id = (await apiTransport.createDraft({ molecules: { library_id: lib.id } })).id;
        }
        await navigate({ to: '/screens/new/molecules', search: { draft: id } as never });
      }
    },
    onError: (e) => setError(e.message),
  });
  const locked = act.isPending || changeBasis.isPending;
  return (
    <div className="space-y-4">
      <section className="panel flex flex-wrap items-end gap-x-6 gap-y-3 p-4">
        <div className="mr-auto">
          <h2 className="text-xl font-semibold">{doc.name}</h2>
          {!known && <p className="text-sm text-ink-2">{label('basis_model')}</p>}
          <button type="button" className="text-sm text-ink-2 underline" onClick={() => onEdit()}>
            {label('change_input')}
          </button>
        </div>
        <label className="min-w-48 flex-1 space-y-1 text-sm">
          <span>{label('explore_ph')}</span>
          <input
            aria-label={label('ph_slider')}
            type="range"
            min={0}
            max={doc.points.length - 1}
            step="1"
            value={index}
            aria-valuetext={'pH ' + ph}
            disabled={locked}
            onChange={(e) => changePh(+e.target.value)}
            className="block w-full accent-current"
          />
        </label>
        <label className="text-sm">
          {label('view_ph')}
          <select
            aria-label={label('view_ph')}
            value={index}
            disabled={locked}
            className="ml-2 rounded-2 border border-line bg-surface px-3 py-2"
            onChange={(e) => changePh(+e.target.value)}
          >
            {doc.points.map((n, i) => (
              <option value={i} key={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
      </section>
      <aside aria-label={label('basis')} className="panel space-y-3 border-l-4 border-l-accent p-4 text-sm">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="font-semibold">{label('basis')}</h2>
            {known && computed ? (
              <p className="mt-1 text-base">{label('first_transition', { pka: formatDecimal(computed.pka, 2) })}</p>
            ) : (
              <p className="mt-1 text-ink-2">{label('basis_' + basisId)}</p>
            )}
          </div>
          <select
            aria-label={label('basis')}
            value={changeBasis.isPending ? changeBasis.variables.id : customOpen ? 'custom' : basisId}
            className="max-w-full rounded-2 border border-line bg-surface px-3 py-2"
            disabled={locked || !onCalculated}
            onChange={(e) => {
              const next = e.target.value as Basis;
              if (next === 'custom') {
                setCustomOpen(true);
                setCustomError('');
                return;
              }
              setCustomOpen(false);
              changeBasis.mutate({ id: next, ph: activeAnchor });
            }}
          >
            {basisOptions.map((id) => (
              <option key={id} value={id}>{label('basis_' + id)}</option>
            ))}
          </select>
        </div>
        {changeBasis.isPending && <p role="status">{label('basis_updating')}</p>}
        {changeBasis.error && <p role="alert">{changeBasis.error.message}</p>}
        {mixedScale && (
          <div data-mixed-scale-warning="">
            <Banner kind="heads_up" title={label('mixed_scale_title')}>
              {label('mixed_scale_body', {
                measured: measuredCount,
                modeled: modeledCount,
              })}
            </Banner>
          </div>
        )}
        {known && computed && (
          <p>{label('basis_note_' + basisId, { raw: formatDecimal(rawFirst?.pka ?? computed.pka, 2) })}</p>
        )}
        {!known && rawFirst && (
          <p>{label('basis_note_' + basisId, { raw: formatDecimal(rawFirst.pka, 2) })}</p>
        )}
        {basisId !== 'model' && <p>{label('positional_note')}</p>}
        {customOpen && (
          <div className="space-y-3 rounded-2 border border-line bg-surface-2 p-3" data-custom-pka-editor="">
            <div>
              <h3 className="font-semibold">{label('custom_title')}</h3>
              <p className="text-xs text-ink-2">{label('custom_help')}</p>
            </div>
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
                      disabled={locked}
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
                      disabled={locked}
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
                      disabled={locked}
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
                      disabled={locked}
                      onChange={(e) =>
                        setCustomRows((prev) => prev.map((r, i) => (i === idx ? { ...r, sd: e.target.value } : r)))
                      }
                    />
                  </label>
                  {customRows.length > 1 && (
                    <button
                      type="button"
                      className="py-1 text-xs underline"
                      disabled={locked}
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
              disabled={locked}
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
                  disabled={locked}
                  onChange={(e) => setCustomConditions(e.target.value)}
                />
              </label>
              <label className="grid gap-1 text-xs">
                {label('custom_source')}
                <input
                  className="rounded-2 border border-line bg-surface px-2 py-1"
                  value={customSource}
                  maxLength={500}
                  disabled={locked}
                  onChange={(e) => setCustomSource(e.target.value)}
                />
              </label>
              <label className="grid gap-1 text-xs">
                {label('custom_site_order')}
                <input
                  className="rounded-2 border border-line bg-surface px-2 py-1"
                  value={customSiteOrder}
                  disabled={locked}
                  onChange={(e) => setCustomSiteOrder(e.target.value)}
                />
              </label>
            </div>
            {customError && <p role="alert" className="text-xs">{customError}</p>}
            <Button
              disabledReason={locked ? label('basis_updating') : !onCalculated ? label('saving') : undefined}
              onClick={applyCustomProfile}
            >
              {label('custom_apply')}
            </Button>
          </div>
        )}
        {basisId !== 'model' && <details open={activeAnchor !== 7.5 || undefined} className="text-sm">
          <summary className="cursor-pointer text-ink-2">{label('positional_sensitivity')}</summary>
          <p className="my-2">{label('anchor_help', { ph: activeAnchor })}</p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid gap-1">{label('anchor_input')}
              <input className="w-28 rounded-2 border border-line bg-surface px-2 py-1" type="number"
                min="0" max="14" step="any" value={anchorText} aria-invalid={!validAnchor}
                disabled={locked} onChange={(e) => setAnchorText(e.target.value)}/>
            </label>
            <Button disabledReason={locked ? label('basis_updating') : !validAnchor ? label('anchor_range')
              : anchor === activeAnchor ? label('anchor_current') : undefined}
              onClick={() => {
                if (basisId === 'custom') {
                  const custom = activeCustomProfileInputs();
                  if (!custom) return;
                  changeBasis.mutate({ id: basisId, ph: anchor, ...custom });
                  return;
                }
                changeBasis.mutate({ id: basisId, ph: anchor });
              }}>{label('anchor_apply')}</Button>
          </div>
        </details>}
        {known && (
          <p className="text-ink-2">
            {known.pka}{known.sd != null ? ` ± ${known.sd}` : ''} · {known.conditions}.{' '}
            {known.url ? (
              <a className="underline" href={known.url} target="_blank" rel="noreferrer">{label('measurement')}</a>
            ) : known.source ? (
              <span>{label('measured_source_label', { source: known.source })}</span>
            ) : null}
            {(basis?.site_order ?? known.site_order)?.length ? (
              <span>{' · '}{label('site_order_label', { atoms: (basis?.site_order ?? known.site_order ?? []).join(', ') })}</span>
            ) : null}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1" aria-label={label('charge_totals')}>
          {netCharges.map((q) => {
            const values = doc.states.filter((s) => s.charge === q).map((s) => s.populations[index]);
            const total = values.some((v) => v != null) ? values.reduce<number>((sum, v) => sum + (v ?? 0), 0) : null;
            return <span key={q}>{label('charge', { q: charge(q) })} · <strong>{percent(total)}</strong></span>;
          })}
          <a className="text-xs underline" href={root + '/populations.csv?group=charge'} download>
            {label('csv_charge')}
          </a>
        </div>
        {known && computed && referenceAlternatives.length > 0 && (
          <div className="space-y-2 pt-1">
            <p>{label('reference_choices', { from: charge(known.from_charge), to: charge(known.to_charge) })}</p>
            <Button
              disabledReason={locked ? label('saving') : undefined}
              onClick={() => missingAlternatives.length ? addStates(missingAlternatives.map((s) => s.id)) : reviewStates()}
            >
              {missingAlternatives.length ? label('add_reference_states', { n: missingAlternatives.length }) : label('review_states')}
            </Button>
            <p role="status" className="text-ink-2">
              {label('reference_selected', {
                selected: referenceAlternatives.length - missingAlternatives.length,
                total: referenceAlternatives.length,
              })}
            </p>
          </div>
        )}
      </aside>
      {caution && (
        <div data-site-caution="">
          <Banner kind="heads_up" title={label('hbond_title', { site: caution.site })}>
            {label('hbond_caution', { site: caution.site, share: percent(caution.share) })}
          </Banner>
        </div>
      )}
      {(doc.rejected > 0 || doc.returned[index]! >= doc.state_cap || doc.coverage[index]! < 0.99) && (
        <p role="status" className="panel p-3 text-sm">
          {label('coverage', { n: doc.rejected, cap: doc.state_cap, coverage: percent(doc.coverage[index]!) })}
        </p>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <section
          ref={illustration}
          tabIndex={-1}
          aria-label={stateName(shown)}
          className="panel min-w-0 scroll-mt-20 space-y-3 p-4"
        >
          <p className="text-sm text-ink-2">{label(shown.id === major?.id ? 'major' : 'inspected', { ph })}</p>
          <h2 className="text-lg font-semibold">{stateName(shown)}</h2>
          <p className="text-sm">
            {label('fraction', { p: percent(shown.populations[index] ?? null), q: charge(shown.charge) })}
          </p>
          <div className={compare && !shown.supplied ? 'grid grid-cols-2 gap-2' : 'block'}>
            {compare && !shown.supplied && (
              <figure>
                <img
                  className="w-full rounded-2 bg-white"
                  src={root + '/structures/' + doc.supplied_id + '.png'}
                  alt={label('supplied_image')}
                />
                <figcaption className="text-xs text-ink-2">{label('supplied')}</figcaption>
              </figure>
            )}
            <figure>
              <img
                className="mx-auto max-h-48 w-full rounded-2 bg-white object-contain"
                src={root + '/structures/' + shown.id + '.png'}
                alt={label('image', { state: stateName(shown) })}
              />
              {compare && !shown.supplied && (
                <figcaption className="text-xs text-ink-2">{stateName(shown)}</figcaption>
              )}
            </figure>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-sm">
            {!shown.supplied && (
              <label>
                <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} />{' '}
                {label('compare')}
              </label>
            )}
            <button type="button" className="underline" onClick={() => act.mutate('edit')}>
              {label('edit_drawing')}
            </button>
            {focus && (
              <button
                type="button"
                className="underline"
                onClick={reviewStates}
              >
                {label('back_to_states')}
              </button>
            )}
          </div>
          <details className="text-sm">
            <summary className="cursor-pointer">{label('identity')}</summary>
            <code className="block break-all py-2">{shown.smiles}</code>
            <button
              className="underline"
              type="button"
              onClick={async () => {
                // The shared copy helper tries the Clipboard API and then the old route, so a page the API is closed to (plain http on a LAN name) can still copy (N103).
                if (await copyToClipboard(shown.smiles)) setCopied(true);
                else setError(label('copy_hint'));
              }}
            >
              {label(copied ? 'copied' : 'copy_smiles')}
            </button>
            {shown.changes.map((c) => (
              <p key={c.atom}>
                {siteName(c)} · H {c.before_h} → {c.after_h} · {label('charge', { q: charge(c.before_q) })} →{' '}
                {charge(c.after_q)}
              </p>
            ))}
          </details>
        </section>
        <Distribution doc={doc} index={index} focus={shown.id} onIndex={changePh} />
      </div>
      <details className="panel p-4">
        <summary className="cursor-pointer font-semibold">
          {label('sites_pka', { n: doc.site_pkas.length })}
        </summary>
        <p className="mt-3 text-sm text-ink-2">{label('conditional')}</p>
        <div className="grid items-start gap-3 md:grid-cols-2">
          {doc.site_pkas.length > 0 && (
            <a className="block text-sm" href={root + '/sites.png'} target="_blank" rel="noreferrer">
              <img
                className="max-h-80 w-full rounded-2 bg-white object-contain"
                src={root + '/sites.png'}
                alt={label('numbered_sites')}
              />
              <span className="underline">{label('full_size_sites')}</span>
            </a>
          )}
          <div>
            {doc.site_pkas.length ? (
              <table className="mt-2 w-full text-left text-sm">
                <thead>
                  <tr>
                    <th>{label('site')}</th>
                    <th>{label('transition')}</th>
                    <th>pKa</th>
                  </tr>
                </thead>
                <tbody>
                  {doc.site_pkas.map((x) => (
                    <tr key={x.atom + x.kind}>
                      <td>
                        {siteName(x)}
                        {x.site ? ' · ' + x.atom : ''}
                        {x.hbond && <span className="ml-2 text-xs text-ink-3">{label('hbond_tag')}</span>}
                      </td>
                      <td>{label(x.kind)}</td>
                      <td>{formatDecimal(x.pka, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p>{label('no_sites')}</p>
            )}
          </div>
        </div>
        <h3 className="mt-4 text-sm font-semibold">{label('macro_title')}</h3>
        <p className="text-sm text-ink-2">{label(basisId === 'model' ? 'macro_note' : 'macro_measured_note', { ph: activeAnchor })}</p>
        {doc.macro.length ? (
          <ul className="flex flex-wrap gap-x-5 text-sm">
            {doc.macro.map((m) => (
              <li key={m.from_charge}>
                {charge(m.from_charge)} → {charge(m.to_charge)} · pKa {formatDecimal(m.pka, 2)}
                {m.source && ' · ' + label(m.source === 'measurement' ? 'measured_step' : 'modeled_step')}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm">{label('no_macro')}</p>
        )}
      </details>
      <section
        ref={stateTable}
        tabIndex={-1}
        aria-label={label('choose_states')}
        className="panel scroll-mt-20 space-y-3 p-4"
      >
        <h2 className="font-semibold">{label('choose_states')}</h2>
        <p className="text-sm text-ink-2">{label('pin_hint')}</p>
        <PopulationSelection doc={doc} index={index} selected={selected} locked={locked} onAdd={addStates} />
        <div className="flex flex-wrap items-center gap-3 text-sm">
          {sites.size > 0 && (
            <label>
              {label('site')}{' '}
              <select
                aria-label={label('site')}
                className="rounded-2 border border-line bg-surface px-2 py-1"
                value={site}
                onChange={(e) => setSite(e.target.value)}
              >
                <option value="">{label('all_sites')}</option>
                {[...sites].map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            {label('net_charge')}{' '}
            <select
              aria-label={label('net_charge')}
              className="rounded-2 border border-line bg-surface px-2 py-1"
              value={net}
              onChange={(e) => setNet(e.target.value)}
            >
              <option value="">{label('all_charges')}</option>
              {netCharges.map((q) => (
                <option value={q} key={q}>
                  {charge(q)}
                </option>
              ))}
            </select>
          </label>
          {pins !== null && (
            <button
              className="underline"
              type="button"
              onClick={() => {
                setChoice((c) => ({ ...c, pins: null }));
                setSaved(null);
              }}
            >
              {label('restore')}
            </button>
          )}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-line text-ink-2">
                <th className="p-2">{label('keep')}</th>
                <th>{label('state')}</th>
                <th>{label('net_charge')}</th>
                <th>{label('population')}</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((s) => (
                <tr key={s.id} className={'border-b border-line ' + (s.id === shown.id ? 'bg-surface-2' : '')}>
                  <td className="p-2">
                    <input
                      type="checkbox"
                      aria-label={label('select_state', { state: stateName(s) })}
                      checked={selected.includes(s.id)}
                      disabled={locked}
                      onChange={() => pin(s.id)}
                    />
                  </td>
                  <td>
                    <button
                      type="button"
                      className="py-2 text-left underline"
                      onClick={() => {
                        setChoice((c) => ({ ...c, focus: s.id }));
                        setCopied(false);
                        illustration.current?.focus({ preventScroll: true });
                        illustration.current?.scrollIntoView?.({ block: 'start' });
                      }}
                    >
                      {stateName(s)}
                    </button>
                  </td>
                  <td>{charge(s.charge)}</td>
                  <td>{percent(s.populations[index] ?? null)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!visible.length && <p className="text-sm">{label('no_matches')}</p>}
        {filtered.length > 5 && (
          <button type="button" className="text-sm underline" onClick={() => setAll(!all)}>
            {label(all ? 'show_less' : 'show_all', { n: filtered.length })}
          </button>
        )}
        <details className="text-sm">
          <summary className="cursor-pointer">{label('method')}</summary>
          <div className="mt-2 space-y-2">
            <p>
              {label('method_info', {
                v: doc.method.version,
                model: doc.method.model,
                rdkit: doc.method.rdkit,
                cap: doc.state_cap,
              })}
            </p>
            <a href={root + '/populations.csv'} download>
              {label('csv')}
            </a>
            {' · '}
            <a href={root + '/populations.csv?group=charge'} download>
              {label('csv_charge')}
            </a>
            {' · '}
            <a href={root} target="_blank" rel="noreferrer">
              {label('analysis_json')}
            </a>
          </div>
        </details>
      </section>
      <section className="panel space-y-3 p-4">
        <h2 className="font-semibold">{label('use', { n: selected.length })}</h2>
        {selected.length > 0 && (
          <p className="text-sm text-ink-2" role="status">
            {label(unreportedCount ? 'selection_partial' : 'selection_population', {
              p: percent(reportedPopulation), ph, n: unreportedCount,
            })}
          </p>
        )}
        {selected.length > 0 && (
          <ul aria-label={label('selected_list')} className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-ink-2">
            {selectedStates.map((s) => (
                <li key={s.id}>
                  {stateName(s)} · {label('charge', { q: charge(s.charge) })}
                </li>
            ))}
          </ul>
        )}
        <label className="block max-w-lg text-sm">
          {label('set_name')}
          <input
            value={setName}
            placeholder={targetName}
            maxLength={120}
            disabled={locked}
            className={inputClass}
            onChange={(e) => {
              setSetName(e.target.value);
              setSaved(null);
            }}
          />
        </label>
        {draft && <p className="text-sm text-ink-2">{label('draft_notice')}</p>}
        <div className="flex flex-wrap gap-2">
          <Button
            variant="primary"
            loading={locked && act.variables === 'save'}
            disabledReason={locked ? label('saving') : !selected.length ? label('select_first') : undefined}
            onClick={() => act.mutate('save')}
          >
            {label('save')}
          </Button>
          <Button
            loading={locked && act.variables === 'screen'}
            disabledReason={locked ? label('saving') : !selected.length ? label('select_first') : undefined}
            onClick={() => act.mutate('screen')}
          >
            {label(draft ? 'use_draft' : 'new_screen')}
          </Button>
          <Button
            loading={locked && act.variables === 'sdf'}
            disabledReason={locked ? label('saving') : !selected.length ? label('select_first') : undefined}
            onClick={() => act.mutate('sdf')}
          >
            {label('sdf')}
          </Button>
        </div>
        {saved && (
          <p role="status" className="text-sm">
            {label('saved')} <a href={'/molecules/' + saved.id}>{saved.name}</a>
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm">
            {error}
          </p>
        )}
      </section>
    </div>
  );
}
