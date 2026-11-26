import { useMutation, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { api, asAppError, enginesQuery, librariesQuery, receptorQuery, receptorsQuery, unwrap } from '../../shared/api';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Banner, Button, Checkbox, ErrorPanel, SegmentedControl, Select, Tag, TextField } from '../../shared/ui';
import { computeApplicabilityMatrix, type TreatmentSpec } from './applicability';

const DEFAULT_TREATMENTS: TreatmentSpec[] = [
  { id: 'dry', label: 'Dry (no waters)', waters: 'remove', selected_waters: [] },
  { id: 'hydrated', label: 'All crystallographic waters', waters: 'keep', selected_waters: [] },
];

const REPLICATE_CHOICES = ['1', '3', '5'] as const;

export function CampaignNewPage() {
  useBreadcrumb([
    { label: copy('ui.campaigns_page.title'), href: '/campaigns' },
    { label: copy('ui.campaign_new.title') },
  ]);

  const navigate = useNavigate();
  const receptors = useQuery(receptorsQuery());
  const libraries = useQuery(librariesQuery());
  const engines = useQuery(enginesQuery());

  const [name, setName] = useState('Water & multi-seed campaign');
  const [receptorId, setReceptorId] = useState('');
  const [libraryId, setLibraryId] = useState('');
  const [replicatesStr, setReplicatesStr] = useState<'1' | '3' | '5'>('3');
  const [selectedEngines, setSelectedEngines] = useState<string[]>(['autodock-gpu', 'gnina']);
  const [includeSelectedWater, setIncludeSelectedWater] = useState(false);
  const [chosenWaters, setChosenWaters] = useState<string[]>([]);

  const activeReceptorId = receptorId || receptors.data?.[0]?.id || '';
  const activeLibraryId = libraryId || libraries.data?.[0]?.id || '';
  const recDetail = useQuery({ ...receptorQuery(activeReceptorId), enabled: Boolean(activeReceptorId) });

  const waterInstances = useMemo(() => {
    const rec = recDetail.data as
      | {
          waters?: { instances?: Array<{ id: string; polymer_distance_A?: number | null }> };
          water_instances?: Array<{ id: string; polymer_distance_A?: number | null }>;
          analysis?: { waters?: { instances?: Array<{ id: string; polymer_distance_A?: number | null }> } };
        }
      | undefined;
    const raw =
      [rec?.waters?.instances, rec?.water_instances, rec?.analysis?.waters?.instances].find(
        (a) => Array.isArray(a) && a.length > 0,
      ) ?? [];
    return raw.slice(0, 24);
  }, [recDetail.data]);

  const treatments = useMemo<TreatmentSpec[]>(() => {
    const base = [...DEFAULT_TREATMENTS];
    if (includeSelectedWater && chosenWaters.length > 0) {
      base.push({
        id: 'selected_waters',
        label: `Selected (${chosenWaters.join(', ')})`,
        waters: 'selected',
        selected_waters: chosenWaters,
      });
    }
    return base;
  }, [includeSelectedWater, chosenWaters]);

  const applicability = useMemo(
    () => computeApplicabilityMatrix(treatments, selectedEngines),
    [treatments, selectedEngines],
  );
  const activeCount = applicability.filter((c) => c.active).length;
  const collapsedCount = applicability.length - activeCount;
  const replicatesNum = Number(replicatesStr) as 1 | 3 | 5;

  const launchMutation = useMutation({
    mutationFn: async () =>
      unwrap(
        await api.POST('/api/campaigns', {
          body: {
            name: name.trim() || 'Campaign matrix',
            base_receptor_id: activeReceptorId,
            library_id: activeLibraryId,
            treatments,
            engines: selectedEngines,
            replicates: replicatesNum,
            seed_base: 42,
            controls_first: false,
            launch: true,
          },
        }),
      ),
    onSuccess: (doc) => {
      void navigate({ to: '/campaigns/$id', params: { id: doc.id } });
    },
  });

  const receptorOptions = (receptors.data ?? []).map((r) => ({ value: r.id, label: r.name }));
  const libraryOptions = (libraries.data ?? []).map((l) => ({ value: l.id, label: `${l.name} (${formatCount(l.total)})` }));
  const engineList = (engines.data ?? []).map((e) => e.id);
  const displayEngines = engineList.length > 0 ? engineList : ['autodock-gpu', 'gnina', 'boltz2', 'dynamicbind'];

  const toggleEngine = (eid: string, checked: boolean) => {
    setSelectedEngines((prev) => (checked ? Array.from(new Set([...prev, eid])) : prev.filter((x) => x !== eid)));
  };

  const toggleWater = (wid: string, checked: boolean) => {
    setChosenWaters((prev) => (checked ? Array.from(new Set([...prev, wid])) : prev.filter((x) => x !== wid)));
  };

  const disabledReason = !activeReceptorId
    ? 'Select a base target receptor.'
    : !activeLibraryId
      ? 'Select a molecule set.'
      : selectedEngines.length === 0
        ? 'Select at least one engine.'
        : undefined;

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6" data-campaign-new="">
      <span className="sr-only">NEW CAMPAIGN MATRIX</span>
      <h1 className="page-title">{copy('ui.campaign_new.title')}</h1>

      <section className="panel space-y-4 p-5">
        <TextField label={copy('ui.campaign_new.name')} value={name} onChange={(e) => setName(e.currentTarget.value)} />

        <div className="grid gap-4 sm:grid-cols-2">
          <Select label={copy('ui.campaign_new.receptor')} value={activeReceptorId} onChange={setReceptorId} options={receptorOptions} />
          <Select label={copy('ui.campaign_new.library')} value={activeLibraryId} onChange={setLibraryId} options={libraryOptions} />
        </div>

        <SegmentedControl
          label={copy('ui.campaign_new.replicates')}
          value={replicatesStr}
          onChange={(v) => setReplicatesStr(v as '1' | '3' | '5')}
          options={REPLICATE_CHOICES.map((r) => ({ value: r, label: `${r}x` }))}
        />

        <div className="space-y-2">
          <h2 className="text-sm font-[600] text-ink">{copy('ui.campaign_new.engines')}</h2>
          <div className="flex flex-wrap gap-3">
            {displayEngines.map((eid) => (
              <Checkbox
                key={eid}
                label={eid}
                checked={selectedEngines.includes(eid)}
                onChange={(checked) => toggleEngine(eid, checked)}
              />
            ))}
          </div>
        </div>

        <div className="space-y-2">
          <h2 className="text-sm font-[600] text-ink">{copy('ui.campaign_new.treatments')}</h2>
          <div className="flex flex-wrap gap-2">
            {DEFAULT_TREATMENTS.map((t) => (
              <Tag key={t.id} tone="strong">{t.label}</Tag>
            ))}
          </div>
          {waterInstances.length > 0 ? (
            <div className="space-y-2 rounded-2 border border-line bg-surface-2 p-3">
              <Checkbox
                label="Add selected crystallographic waters treatment"
                checked={includeSelectedWater}
                onChange={setIncludeSelectedWater}
              />
              {includeSelectedWater ? (
                <div className="flex flex-wrap gap-2 pt-1">
                  {waterInstances.map((w) => (
                    <Checkbox
                      key={w.id}
                      label={w.id}
                      checked={chosenWaters.includes(w.id)}
                      onChange={(checked) => toggleWater(w.id, checked)}
                    />
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      </section>

      <section className="panel space-y-3 p-5" data-applicability-matrix="">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-[600] text-ink">{copy('ui.campaign_new.applicability_title')}</h2>
          <span className="num text-xs text-ink-2">
            {`${formatCount(activeCount)} active · ${formatCount(collapsedCount)} collapsed · ${formatCount(activeCount * replicatesNum)} total runs`}
          </span>
        </div>
        <Banner kind="info" title={copy('ui.campaign_new.applicability_note')} />
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-line text-left text-ink-3">
                <th className="py-1.5 pr-3">Treatment</th>
                <th className="py-1.5 pr-3">Engine</th>
                <th className="py-1.5 pr-3">Execution</th>
                <th className="py-1.5">Rationale</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {applicability.map((cell) => (
                <tr key={cell.cellId} data-applicability-cell={cell.cellId}>
                  <td className="py-1.5 pr-3 font-[500] text-ink">{cell.treatmentLabel}</td>
                  <td className="py-1.5 pr-3 mono text-ink">{cell.engineId}</td>
                  <td className="py-1.5 pr-3">
                    <Tag tone={cell.active ? 'strong' : 'neutral'}>
                      {cell.active ? `${formatCount(replicatesNum)} seeds` : `Collapsed -> ${cell.deduplicatedTo}`}
                    </Tag>
                  </td>
                  <td className="py-1.5 text-ink-2">{cell.rationale}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {launchMutation.error ? <ErrorPanel error={asAppError(launchMutation.error)} /> : null}

      <div className="flex items-center justify-end gap-3">
        <Button
          variant="primary"
          loading={launchMutation.isPending}
          disabledReason={disabledReason}
          onClick={() => launchMutation.mutate()}
        >
          {copy('ui.campaign_new.launch')}
        </Button>
      </div>
    </div>
  );
}
