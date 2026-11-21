// MOLECULE (UX_SPEC 6.4, route /screens/$id/results/$ligand): per-molecule scores, tabbed Pose & 3D ViewerShell,
// honest Energy breakdown (AC-MOLECULE-02), distance-only Contacts (AC-MOLECULE-04), and read-only FlexAuditPanel (FX-11).
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useEffect, useMemo, useState } from 'react';
import { asAppError, fetchText, poseMetaQuery, posesQuery, resultQuery, runQuery } from '../../shared/api';
import { FlexAuditPanel, type FlexAudit } from '../../shared/chem';
import { formatCount, formatDecimal } from '../../shared/lib';
import { copy, copyCode } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Banner, Button, EngineChip, ErrorPanel, Figure, RigidStamp, Skeleton, Tabs, Tag, type FigureProps } from '../../shared/ui';
import { ViewerShell } from '../../shared/viewer';
import { poseRolesForViewer } from './poseRoles';
import { ValidityPanel } from './ValidityPanel';

type FigureLike = FigureProps['figure'];

interface AuditBondRow {
  a: number;
  b: number;
  atoms: string;
  state: string;
  reason: string;
  moves_heavy_atoms?: number | null;
}

interface NormalizedPose {
  pose_id: string;
  rank: number;
  engine: string;
  score: FigureLike;
  rmsd_to_best: FigureLike;
  cluster_size?: number | null;
  url?: string;
}

/**
 * The pose as the viewer reads it. An SDF is passed as it is, bond block and all: the server builds its bond orders from the
 * molecule's own template (UX_SPEC 6.5), and the viewer draws them. Only the first record is kept; PDB and PDBQT poses are
 * passed through (their bonds are then drawn from distances, as single, and the viewer says so).
 */
function poseForViewer(text: string): string {
  if (text.includes('ATOM  ') || text.includes('HETATM')) return text;
  return text.split('$$$$')[0] ?? text;
}

export function MoleculePage() {
  const { id = 'run-finished', ligand = 'benznidazole' } = useParams({ strict: false }) as { id?: string; ligand?: string };
  const [activeTab, setActiveTab] = useState('pose');
  // The pose on show is part of the page's address (`?pose=`), so a link copied from the viewer opens the same pose.
  const [selectedPoseId, setSelectedPoseId] = useState<string | null>(() => new URLSearchParams(window.location.search).get('pose'));
  const selectPose = (poseId: string) => {
    setSelectedPoseId(poseId);
    const params = new URLSearchParams(window.location.search);
    params.set('pose', poseId);
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params.toString()}${window.location.hash}`);
  };
  const [receptorText, setReceptorText] = useState<string | null>(null);
  const [poseText, setPoseText] = useState<string | null>(null);
  const [structureLoading, setStructureLoading] = useState(false);

  const run = useQuery(runQuery(id));
  const mol = useQuery(resultQuery(id, ligand));
  const poses = useQuery(posesQuery(id, ligand));

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy('ui.results_page.title'), href: `/screens/${id}/results` },
    { label: ligand },
  ]);

  const rawPoses = poses.data as (typeof poses.data & { poses?: NormalizedPose[]; receptor_url?: string }) | undefined;
  const poseList: NormalizedPose[] = useMemo(
    () =>
      rawPoses?.poses ??
      Object.entries(rawPoses?.engines ?? {}).flatMap(([engId, grp]) =>
        (grp.poses ?? []).map((p) => ({
          pose_id: p.pose_id,
          rank: p.index,
          engine: engId,
          score: Object.values(p.scores ?? {})[0] ?? { state: 'missing' as const, basis: `pose:${p.pose_id}` },
          rmsd_to_best: p.rmsd_to_best_A,
          cluster_size: p.cluster?.size ?? null,
          url: `/api/runs/${encodeURIComponent(id)}/poses/${encodeURIComponent(p.pose_id)}`,
        })),
      ),
    [rawPoses, id],
  );

  const effectivePose = useMemo(
    () => poseList.find((p) => p.pose_id === selectedPoseId) ?? poseList[0] ?? null,
    [poseList, selectedPoseId],
  );

  // Which of the molecule's bonds the audit left free, held or cut, placed on this pose's atoms by the server (never copied by index).
  const poseUrl = effectivePose ? (effectivePose.url ?? `/api/runs/${encodeURIComponent(id)}/poses/${encodeURIComponent(effectivePose.pose_id)}`) : '';
  const poseMeta = useQuery({ ...poseMetaQuery(id, effectivePose?.pose_id ?? '', poseUrl), enabled: Boolean(effectivePose), retry: false });
  const { roles: rolesInput, movedBonds } = poseRolesForViewer(poseMeta.isPending, poseMeta.data?.bond_roles ?? null);

  useEffect(() => {
    const recUrl = rawPoses?.receptor_url ?? `/api/runs/${encodeURIComponent(id)}/receptor`;
    const fileUrl = effectivePose ? poseUrl : null;
    let active = true;
    setStructureLoading(true);
    void Promise.all([
      fetchText(recUrl).catch(() => null),
      fileUrl ? fetchText(fileUrl).catch(() => null) : Promise.resolve(null),
    ])
      .then(([rec, pose]) => {
        if (!active) return;
        setReceptorText(rec);
        setPoseText(pose ? poseForViewer(pose) : null);
      })
      .finally(() => {
        if (active) setStructureLoading(false);
      });
    return () => {
      active = false;
    };
  }, [id, rawPoses?.receptor_url, effectivePose, poseUrl]);

  const combinedPdbText = useMemo(() => {
    if (!receptorText && !poseText) return null;
    return [receptorText, poseText].filter(Boolean).join('\n');
  }, [receptorText, poseText]);

  if (mol.isPending) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] py-6">
        <span className="sr-only">MOLECULE</span>
        <Skeleton lines={6} label={copy('ui.state.loading')} />
      </div>
    );
  }

  if (mol.error || !mol.data) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] py-6">
        <span className="sr-only">MOLECULE</span>
        <ErrorPanel
          error={asAppError(mol.error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void mol.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      </div>
    );
  }

  const data = mol.data as typeof mol.data & {
    stamp?: string | null;
    invalid?: 'ENGINE_DISAGREES' | 'FROZEN_MOVED' | 'POSE_OUTSIDE_BOX' | null;
    scores?: Record<string, FigureLike>;
    explain?: Record<string, FigureProps['provenance']>;
    energy_terms?: Array<{ term: string; value: FigureLike }>;
    contacts?: Array<{ residue: string; atoms: string; distance_A: number }>;
    audit?: FlexAudit & {
      bonds?: AuditBondRow[];
      flags?: Array<{ code: string; text: string }>;
    };
  };
  const audit = data.audit;
  const hasFullAudit = Boolean(audit && 'counts' in audit && audit.counts && 'drawing' in audit && audit.drawing);
  const bonds: AuditBondRow[] = (audit?.bonds as AuditBondRow[] | undefined) ?? [];
  const scoreMap: Record<string, FigureLike> =
    data.scores ??
    Object.fromEntries(Object.entries(data.engines ?? {}).map(([engId, cell]) => [engId, cell.score]));

  const poseTabContent = (
    <div className="space-y-4">
      {effectivePose || combinedPdbText ? (
        <ViewerShell
          structureText={receptorText ?? combinedPdbText}
          poses={
            receptorText && poseText && effectivePose
              ? [{ id: effectivePose.pose_id, label: effectivePose.pose_id, structureText: poseText, engine: effectivePose.engine, roles: rolesInput }]
              : undefined
          }
          loading={structureLoading}
          movedBonds={movedBonds}
        />
      ) : (
        <Banner kind="info" title={copy('results.molecule.pose_unavailable')} />
      )}
      <section className="space-y-3 panel p-5">
        <h2 className="text-base font-[600] text-ink">{copy('ui.molecule_page.poses')}</h2>
        {poseList.length === 0 ? (
          <p className="text-sm text-ink-2">{copy('results.molecule.pose_unavailable')}</p>
        ) : (
          <div className="panel-scroll">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">{copy('ui.molecule_page.poses')}</caption>
              <thead>
                <tr className="border-b border-line-2 text-left legend">
                  <th scope="col" className="py-2 pr-3">{copy('ui.molecule_page.col.pose_rank')}</th>
                  <th scope="col" className="py-2 pr-3">{copy('ui.molecule_page.col.pose_engine')}</th>
                  <th scope="col" className="py-2 pr-3 text-right">{copy('ui.molecule_page.col.pose_score')}</th>
                  <th scope="col" className="py-2 pr-3 text-right">{copy('ui.molecule_page.col.pose_rmsd')}</th>
                  <th scope="col" className="py-2 pr-3 text-right">{copy('ui.molecule_page.col.pose_cluster')}</th>
                  <th scope="col" className="py-2 text-right">{copy('results.molecule.pose_select')}</th>
                </tr>
              </thead>
              <tbody>
                {poseList.map((p: NormalizedPose) => {
                  const isCurrent = effectivePose?.pose_id === p.pose_id;
                  return (
                    <tr key={p.pose_id} className="border-b border-line last:border-0" data-pose={p.pose_id}>
                      <th scope="row" className="num py-2 pr-3 text-left font-[500]">
                        {formatCount(p.rank)}
                      </th>
                      <td className="py-2 pr-3">
                        <EngineChip engine={p.engine} full />
                      </td>
                      <td className="py-2 pr-3 text-right">
                        <Figure figure={p.score} basis={p.score.basis ?? `pose:${p.pose_id}`} />
                      </td>
                      <td className="py-2 pr-3 text-right">
                        <Figure figure={p.rmsd_to_best} basis={p.rmsd_to_best.basis ?? `rmsd:${p.pose_id}`} kind="distance" />
                      </td>
                      <td className="num py-2 pr-3 text-right text-ink-2">
                        {typeof p.cluster_size === 'number' ? formatCount(p.cluster_size) : null}
                      </td>
                      <td className="py-2 text-right">
                        <Button size="sm" variant={isCurrent ? 'primary' : 'secondary'} onClick={() => selectPose(p.pose_id)}>
                          {copy('results.molecule.pose_select')}
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );

  const energyTabContent =
    data.energy_terms && data.energy_terms.length > 0 ? (
      <section className="panel p-5">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-line-2 text-left legend">
              <th scope="col" className="py-2 pr-3">{copy('results.molecule.col_term')}</th>
              <th scope="col" className="py-2 text-right">{copy('results.molecule.col_value')}</th>
            </tr>
          </thead>
          <tbody>
            {data.energy_terms.map((item) => (
              <tr key={item.term} className="border-b border-line last:border-0">
                <th scope="row" className="py-2 pr-3 text-left font-[500] text-ink">{item.term}</th>
                <td className="py-2 text-right">
                  <Figure figure={item.value} basis={item.value.basis ?? `energy:${item.term}`} kind="energy" />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    ) : (
      <Banner kind="info" title={copy('results.molecule.energy_unavailable', { reason: copy('results.reason.no_breakdown') })} />
    );

  const contactsTabContent = (
    <div className="space-y-3">
      <Banner kind="info" title={copy('results.molecule.contacts_honesty')} />
      {data.contacts && data.contacts.length > 0 ? (
        <section className="panel p-5">
          <table className="w-full border-collapse text-sm">
            <thead>
              <tr className="border-b border-line-2 text-left legend">
                <th scope="col" className="py-2 pr-3">{copy('results.molecule.col_residue')}</th>
                <th scope="col" className="py-2 pr-3">{copy('results.molecule.col_atom')}</th>
                <th scope="col" className="py-2 text-right">{copy('results.molecule.col_distance')}</th>
              </tr>
            </thead>
            <tbody>
              {data.contacts.map((c, idx) => (
                <tr key={`${c.residue}-${idx}`} className="border-b border-line last:border-0">
                  <th scope="row" className="mono py-2 pr-3 text-left font-[500] text-ink">{c.residue}</th>
                  <td className="mono py-2 pr-3 text-ink-2">{c.atoms}</td>
                  <td className="num py-2 text-right text-ink-2">{formatDecimal(c.distance_A, 2)} Å</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ) : (
        <p className="panel p-5 text-sm text-ink-2">
          {copy('results.molecule.contacts_unavailable')}
        </p>
      )}
    </div>
  );

  const flexTabContent = audit ? (
    <section className="space-y-3 panel p-5" data-flex-audit={audit.ligand}>
      {hasFullAudit ? (
        <FlexAuditPanel audit={audit} readOnly />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-[600] text-ink">{copy('ui.molecule_page.audit')}</h2>
            <span className="text-sm text-ink-2">{data.flex?.label}</span>
          </div>
          {bonds.length > 0 ? (
            <div className="panel-scroll">
              <table className="w-full border-collapse text-sm">
                <caption className="sr-only">{copy('ui.molecule_page.bonds', { count: formatCount(bonds.length) })}</caption>
                <thead>
                  <tr className="border-b border-line-2 text-left legend">
                    <th scope="col" className="py-2 pr-3">{copy('ui.molecule_page.col.atoms')}</th>
                    <th scope="col" className="py-2 pr-3">{copy('ui.molecule_page.col.state')}</th>
                    <th scope="col" className="py-2 pr-3">{copy('ui.molecule_page.col.reason')}</th>
                    <th scope="col" className="py-2 text-right">{copy('ui.molecule_page.col.moves')}</th>
                  </tr>
                </thead>
                <tbody>
                  {bonds.map((b: AuditBondRow) => (
                    <tr key={`${b.a}-${b.b}`} className="border-b border-line last:border-0">
                      <th scope="row" className="mono py-2 pr-3 text-left font-[500]">
                        {b.atoms}
                      </th>
                      <td className="py-2 pr-3">
                        <Tag tone={b.state === 'free' ? 'strong' : 'neutral'}>{b.state}</Tag>
                      </td>
                      <td className="py-2 pr-3 text-ink-2">
                        {copyCode('flex', `reason.${b.reason}`, 'title', undefined, b.reason)}
                      </td>
                      <td className="num py-2 text-right text-ink-2">
                        {typeof b.moves_heavy_atoms === 'number' ? formatCount(b.moves_heavy_atoms) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </>
      )}
    </section>
  ) : (
    <p className="text-sm text-ink-2">{copy('ui.state.no_data')}</p>
  );

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-molecule-detail={data.ligand}>
      <span className="sr-only">MOLECULE</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="page-title">{data.ligand}</h1>
          {data.control ? <Tag tone="strong">{copy('ui.results_page.control', { kind: data.control })}</Tag> : null}
          {data.stamp === 'rigid_body' || data.flex?.mode === 'rigid' ? <RigidStamp /> : null}
        </div>
        <Link to="/screens/$id/results" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.molecule_page.back')}</Button>
        </Link>
      </div>

      <section className="space-y-3 panel p-5">
        <h2 className="text-base font-[600] text-ink">{copy('ui.molecule_page.scores')}</h2>
        <dl className="grid gap-4 sm:grid-cols-3">
          {Object.entries(scoreMap).map(([colId, fig]) => (
            <div key={colId} className="space-y-1 rounded-2 border border-line p-3">
              <dt className="mono text-xs text-ink-3">{colId}</dt>
              <dd>
                <Figure
                  figure={fig}
                  basis={fig.basis ?? `score:${colId}:${data.ligand}`}
                  provenance={data.explain?.[colId]}
                  invalid={data.invalid ?? null}
                />
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <Tabs
        label={copy('ui.molecule_page.title')}
        value={activeTab}
        onChange={setActiveTab}
        tabs={[
          { value: 'pose', label: copy('results.molecule.tab_pose'), content: poseTabContent },
          { value: 'checks', label: copy('results.validity.tab'), content: <ValidityPanel id={id} ligand={ligand} selectedPoseId={effectivePose?.pose_id} /> },
          { value: 'energy', label: copy('results.molecule.tab_energy'), content: energyTabContent },
          { value: 'contacts', label: copy('results.molecule.tab_contacts'), content: contactsTabContent },
          { value: 'flex', label: copy('results.molecule.tab_flex'), content: flexTabContent },
        ]}
      />
    </div>
  );
}
