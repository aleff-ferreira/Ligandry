import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import {
  api,
  asAppError,
  posesQuery,
  receptorQuery,
  rescoresQuery,
  resultsQuery,
  runQuery,
  unwrap,
  type Figure as FigureDoc,
  type RescoreRecord,
} from '../../shared/api';
import { formatCount, formatDecimal } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { ScreenRoute } from '../../shared/run-state';
import { useBreadcrumb } from '../../shared/shell';
import { Banner, Button, Checkbox, ErrorPanel, Figure, Select, Skeleton, Tag } from '../../shared/ui';

export interface RescoreSearch {
  ligand?: string;
  engine?: string;
  pose?: number;
}

const CNN_MODE_OPTIONS = [
  { value: 'rescore', label: 'rescore (fast)' },
  { value: 'refinement', label: 'refinement' },
  { value: 'none', label: 'none (Vina only)' },
];

interface WaterInstance {
  id: string;
  polymer_distance_A?: number | null;
}

interface TreatmentResultRow {
  id: string;
  label: string;
  waters: string;
  selected_waters?: string[];
  status: string;
  vina_affinity?: FigureDoc;
  cnn_score?: FigureDoc;
  cnn_affinity?: FigureDoc;
  delta_vina_kcal?: number | null;
  water_contacts?: {
    water_count?: number;
    min_water_dist_A?: number | null;
    nearest_water_id?: string | null;
    clash_count?: number;
    hbond_candidate_count?: number;
  };
}

/** Keyed by the screen: the molecule and the treatments chosen for one screen do not carry over to another's (N088). */
export function PoseRescorePage({ search }: { search?: RescoreSearch }) {
  return <ScreenRoute>{(id) => <PoseRescore key={id} id={id} search={search} />}</ScreenRoute>;
}

function PoseRescore({ id, search }: { id: string; search?: RescoreSearch }) {
  const run = useQuery(runQuery(id));
  const results = useQuery(resultsQuery(id, {}));
  const history = useQuery(rescoresQuery(id, search?.ligand));

  const ligandOptions = useMemo(() => {
    const rows = (results.data as { rows?: Array<{ ligand?: string }> } | undefined)?.rows ?? [];
    return rows
      .map((r) => r.ligand)
      .filter((x): x is string => Boolean(x))
      .map((x) => ({ value: x, label: x }));
  }, [results.data]);

  const [ligand, setLigand] = useState(search?.ligand ?? '');
  const activeLigand = ligand || ligandOptions[0]?.value || '';

  const poses = useQuery({ ...posesQuery(id, activeLigand), enabled: Boolean(activeLigand) });
  const engineOptions = useMemo(() => {
    const engs = Object.keys((poses.data as { engines?: Record<string, unknown> } | undefined)?.engines ?? {});
    return (engs.length > 0 ? engs : ['autodock-gpu', 'gnina']).map((e) => ({ value: e, label: e }));
  }, [poses.data]);

  const [sourceEngine, setSourceEngine] = useState(search?.engine ?? '');
  const activeSourceEngine = sourceEngine || engineOptions[0]?.value || 'autodock-gpu';
  const [poseRank, setPoseRank] = useState<string>(String(search?.pose ?? 1));
  // The pose is the engine's own number for it (the number in the pose's id, as the molecule page's poses say), not a rank. The engine's poses are offered by
  // their numbers, the one the page was linked to is always among them, and with no list the first three are (N048).
  const poseOptions = useMemo(() => {
    const group = (poses.data as { engines?: Record<string, { poses?: Array<{ index?: number }> }> } | undefined)?.engines?.[activeSourceEngine];
    const numbers = new Set<number>((group?.poses ?? []).map((pose) => pose.index).filter((n): n is number => Number.isInteger(n) && (n as number) >= 1));
    if (numbers.size === 0) [1, 2, 3].forEach((n) => numbers.add(n));
    const chosen = Number(poseRank);
    if (Number.isInteger(chosen) && chosen >= 1) numbers.add(chosen);
    return [...numbers].sort((a, b) => a - b).map((n) => ({ value: String(n), label: copy('ui.rescore_page.pose_option', { n }) }));
  }, [poses.data, activeSourceEngine, poseRank]);
  const [cnnMode, setCnnMode] = useState('rescore');
  const [minimize, setMinimize] = useState(false);

  const [incDry, setIncDry] = useState(true);
  const [incKeepAll, setIncKeepAll] = useState(true);
  const [selectedWaters, setSelectedWaters] = useState<string[]>([]);

  const recId = ((run.data?.config as { receptor_id?: string; target_id?: string } | undefined)?.receptor_id ??
    (run.data?.config as { target_id?: string } | undefined)?.target_id) || '';
  const recDetail = useQuery({ ...receptorQuery(recId), enabled: Boolean(recId) });

  const waterInstances = useMemo<WaterInstance[]>(() => {
    const rec = recDetail.data as
      | {
          waters?: { instances?: WaterInstance[] };
          water_instances?: WaterInstance[];
          analysis?: { waters?: { instances?: WaterInstance[] } };
        }
      | undefined;
    const raw =
      [rec?.waters?.instances, rec?.water_instances, rec?.analysis?.waters?.instances].find(
        (a) => Array.isArray(a) && a.length > 0,
      ) ?? [];
    return raw.slice(0, 24);
  }, [recDetail.data]);

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy('ui.rescore_page.title') },
  ]);

  const rescoreMutation = useMutation({
    mutationFn: async () => {
      const treatments: Array<{ id: string; label: string; waters: 'remove' | 'keep' | 'selected'; selected_waters: string[] }> = [];
      if (incDry) {
        treatments.push({ id: 'dry', label: copy('ui.rescore_page.water_dry'), waters: 'remove', selected_waters: [] });
      }
      if (incKeepAll) {
        treatments.push({ id: 'hydrated', label: copy('ui.rescore_page.water_keep_all'), waters: 'keep', selected_waters: [] });
      }
      if (selectedWaters.length > 0) {
        treatments.push({
          id: 'selected',
          label: `Selected (${selectedWaters.join(', ')})`,
          waters: 'selected',
          selected_waters: selectedWaters,
        });
      }
      return unwrap(
        await api.POST('/api/runs/{id}/rescore', {
          params: { path: { id } },
          body: {
            ligand: activeLigand,
            pose_rank: Math.max(1, Number(poseRank) || 1),
            source_engine: activeSourceEngine,
            rescore_engine: 'gnina',
            cnn_scoring: cnnMode,
            minimize,
            treatments,
          },
        }),
      );
    },
    onSuccess: () => {
      void history.refetch();
    },
  });

  const latestRecord = (rescoreMutation.data as RescoreRecord | undefined) ?? history.data?.rows?.[0] ?? null;
  const hasTreatments = incDry || incKeepAll || selectedWaters.length > 0;
  const disabledReason = !activeLigand
    ? 'Select a ligand.'
    : !hasTreatments
      ? 'Select at least one receptor water treatment.'
      : undefined;

  const toggleWater = (wid: string, checked: boolean) => {
    setSelectedWaters((prev) => (checked ? Array.from(new Set([...prev, wid])) : prev.filter((x) => x !== wid)));
  };

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-rescore-page={id}>
      <span className="sr-only">SAVED POSE RESCORE</span>

      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="page-title">{copy('ui.rescore_page.heading')}</h1>
          <p className="mt-1 max-w-[72ch] text-sm text-ink-2">{copy('ui.rescore_page.subtitle')}</p>
        </div>
        {activeLigand ? (
          <Link to="/screens/$id/results/$ligand" params={{ id, ligand: activeLigand }} className="no-underline">
            <Button size="sm">{copy('ui.action.back')}</Button>
          </Link>
        ) : null}
      </div>

      <Banner kind="info" title={copy('ui.rescore_page.unsupported_note')} />

      <section className="panel space-y-4 p-5">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Select label={copy('ui.rescore_page.ligand_label')} value={activeLigand} onChange={setLigand} options={ligandOptions} />
          <Select label={copy('ui.rescore_page.source_engine_label')} value={activeSourceEngine} onChange={setSourceEngine} options={engineOptions} />
          <Select
            label={copy('ui.rescore_page.pose_rank_label')}
            value={poseRank}
            onChange={setPoseRank}
            options={poseOptions}
          />
          <Select label={copy('ui.rescore_page.cnn_mode_label')} value={cnnMode} onChange={setCnnMode} options={CNN_MODE_OPTIONS} />
        </div>

        <Checkbox label={copy('ui.rescore_page.minimize_label')} checked={minimize} onChange={setMinimize} />

        <div className="space-y-2 pt-1">
          <h2 className="text-sm font-[600] text-ink">{copy('ui.rescore_page.treatments_label')}</h2>
          <div className="flex flex-wrap gap-4">
            <Checkbox label={copy('ui.rescore_page.water_dry')} checked={incDry} onChange={setIncDry} />
            <Checkbox label={copy('ui.rescore_page.water_keep_all')} checked={incKeepAll} onChange={setIncKeepAll} />
          </div>
          {waterInstances.length > 0 ? (
            <div className="space-y-2 rounded-2 border border-line bg-surface-2 p-3">
              <p className="text-xs text-ink-2">{copy('ui.rescore_page.water_selected_hint')}</p>
              <div className="flex flex-wrap gap-3">
                {waterInstances.map((w) => (
                  <Checkbox
                    key={w.id}
                    label={typeof w.polymer_distance_A === 'number' ? `${w.id} (${formatDecimal(w.polymer_distance_A, 1)} Å)` : w.id}
                    checked={selectedWaters.includes(w.id)}
                    onChange={(checked) => toggleWater(w.id, checked)}
                  />
                ))}
              </div>
            </div>
          ) : null}
        </div>

        {rescoreMutation.error ? <ErrorPanel error={asAppError(rescoreMutation.error)} /> : null}

        <div className="flex justify-end">
          <Button
            variant="primary"
            loading={rescoreMutation.isPending}
            disabledReason={disabledReason}
            onClick={() => rescoreMutation.mutate()}
          >
            {copy('ui.rescore_page.run_btn')}
          </Button>
        </div>
      </section>

      {history.isPending ? (
        <Skeleton lines={3} label={copy('ui.state.loading')} />
      ) : latestRecord ? (
        <section className="panel space-y-4 p-5" data-rescore-results={latestRecord.rescore_id}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-[600] text-ink">
                {`${latestRecord.ligand} (${latestRecord.source_engine} pose #${formatCount(latestRecord.pose_rank)})`}
              </h2>
              <Tag tone="strong">{latestRecord.fixed_geometry ? 'Fixed geometry (--score_only)' : 'Local minimized (--minimize)'}</Tag>
            </div>
            <span className="mono text-xs text-ink-3">{latestRecord.rescore_id}</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-line text-left text-xs text-ink-3">
                  <th className="py-2 pr-3">{copy('ui.rescore_page.col_treatment')}</th>
                  <th className="py-2 pr-3 text-right">{copy('ui.rescore_page.col_vina')}</th>
                  <th className="py-2 pr-3 text-right">{copy('ui.rescore_page.col_delta_vina')}</th>
                  <th className="py-2 pr-3 text-right">{copy('ui.rescore_page.col_cnn_score')}</th>
                  <th className="py-2 pr-3 text-right">{copy('ui.rescore_page.col_cnn_affinity')}</th>
                  <th className="py-2">{copy('ui.rescore_page.col_water_contacts')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {(latestRecord.treatments as unknown as TreatmentResultRow[]).map((t) => {
                  const wc = t.water_contacts;
                  const clashCount = wc?.clash_count ?? 0;
                  const hbCount = wc?.hbond_candidate_count ?? 0;
                  return (
                    <tr key={t.id} data-rescore-treatment={t.id}>
                      <td className="py-2 pr-3 font-[500] text-ink">{t.label}</td>
                      <td className="py-2 pr-3 text-right">
                        {t.vina_affinity ? (
                          <Figure figure={t.vina_affinity} basis={`rescore:${latestRecord.rescore_id}:${t.id}:vina`} kind="energy" />
                        ) : '—'}
                      </td>
                      <td className="num py-2 pr-3 text-right text-ink-2">
                        {typeof t.delta_vina_kcal === 'number' ? formatDecimal(t.delta_vina_kcal, 2) : '—'}
                      </td>
                      <td className="py-2 pr-3 text-right">
                        {t.cnn_score ? (
                          <Figure figure={t.cnn_score} basis={`rescore:${latestRecord.rescore_id}:${t.id}:cnn_score`} decimals={3} />
                        ) : '—'}
                      </td>
                      <td className="py-2 pr-3 text-right">
                        {t.cnn_affinity ? (
                          <Figure figure={t.cnn_affinity} basis={`rescore:${latestRecord.rescore_id}:${t.id}:cnn_affinity`} decimals={2} />
                        ) : '—'}
                      </td>
                      <td className="py-2 text-xs">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {typeof wc?.min_water_dist_A === 'number' ? (
                            <span className="num text-ink-2">
                              {`${wc.nearest_water_id ?? 'HOH'} ${formatDecimal(wc.min_water_dist_A, 2)} Å`}
                            </span>
                          ) : (
                            <span className="text-ink-3">{`${formatCount(wc?.water_count ?? 0)} waters`}</span>
                          )}
                          {clashCount > 0 ? (
                            <Tag tone="strong">{copy('ui.rescore_page.water_clash_badge', { count: formatCount(clashCount) })}</Tag>
                          ) : null}
                          {hbCount > 0 ? (
                            <Tag>{copy('ui.rescore_page.water_hbond_badge', { count: formatCount(hbCount) })}</Tag>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
