// MOLECULE (UX_SPEC 6.4, route /screens/$id/results/$ligand): per-molecule scores, saved poses, and complete
// flexibility audit with every bond's state and reason. Owner: W7, milestone M2.
import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { asAppError, posesQuery, resultQuery, runQuery } from '../../shared/api';
import { formatCount } from '../../shared/lib';
import { copy, copyCode } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Button, EngineChip, ErrorPanel, Figure, RigidStamp, Skeleton, Tag, type FigureProps } from '../../shared/ui';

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
}

export function MoleculePage() {
  const { id = 'run-finished', ligand = 'benznidazole' } = useParams({ strict: false }) as { id?: string; ligand?: string };
  const run = useQuery(runQuery(id));
  const mol = useQuery(resultQuery(id, ligand));
  const poses = useQuery(posesQuery(id, ligand));

  useBreadcrumb([
    { label: copy('ui.screens.title'), href: '/screens' },
    { label: run.data?.name ?? id, href: `/screens/${id}` },
    { label: copy('ui.results_page.title'), href: `/screens/${id}/results` },
    { label: ligand },
  ]);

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
    audit?: {
      ligand: string;
      bonds?: AuditBondRow[];
      flags?: Array<{ code: string; text: string }>;
    };
  };
  const audit = data.audit;
  const bonds: AuditBondRow[] = audit?.bonds ?? [];
  const scoreMap: Record<string, FigureLike> =
    data.scores ??
    Object.fromEntries(Object.entries(data.engines ?? {}).map(([engId, cell]) => [engId, cell.score]));

  const rawPoses = poses.data as (typeof poses.data & { poses?: NormalizedPose[] }) | undefined;
  const poseList: NormalizedPose[] =
    rawPoses?.poses ??
    Object.entries(rawPoses?.engines ?? {}).flatMap(([engId, grp]) =>
      (grp.poses ?? []).map((p) => ({
        pose_id: p.pose_id,
        rank: p.index,
        engine: engId,
        score: Object.values(p.scores ?? {})[0] ?? { state: 'missing' as const, basis: `pose:${p.pose_id}` },
        rmsd_to_best: p.rmsd_to_best_A,
        cluster_size: p.cluster?.size ?? null,
      })),
    );

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-molecule-detail={data.ligand}>
      <span className="sr-only">MOLECULE</span>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-[600] text-ink">{data.ligand}</h1>
          {data.control ? <Tag tone="strong">{copy('ui.results_page.control', { kind: data.control })}</Tag> : null}
          {data.stamp === 'rigid_body' || data.flex?.mode === 'rigid' ? <RigidStamp /> : null}
        </div>
        <Link to="/screens/$id/results" params={{ id }} className="no-underline">
          <Button size="sm">{copy('ui.molecule_page.back')}</Button>
        </Link>
      </div>

      <section className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-5">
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

      <section className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-5">
        <h2 className="text-base font-[600] text-ink">{copy('ui.molecule_page.poses')}</h2>
        {poseList.length === 0 ? (
          <p className="text-sm text-ink-2">{copy('ui.state.no_data')}</p>
        ) : (
          <div className="panel-scroll">
            <table className="w-full border-collapse text-sm">
              <caption className="sr-only">{copy('ui.molecule_page.poses')}</caption>
              <thead>
                <tr className="border-b border-line-2 text-left text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">
                  <th scope="col" className="py-2 pr-3">{copy('ui.molecule_page.col.pose_rank')}</th>
                  <th scope="col" className="py-2 pr-3">{copy('ui.molecule_page.col.pose_engine')}</th>
                  <th scope="col" className="py-2 pr-3 text-right">{copy('ui.molecule_page.col.pose_score')}</th>
                  <th scope="col" className="py-2 pr-3 text-right">{copy('ui.molecule_page.col.pose_rmsd')}</th>
                  <th scope="col" className="py-2 text-right">{copy('ui.molecule_page.col.pose_cluster')}</th>
                </tr>
              </thead>
              <tbody>
                {poseList.map((p: NormalizedPose) => (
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
                    <td className="num py-2 text-right text-ink-2">
                      {typeof p.cluster_size === 'number' ? formatCount(p.cluster_size) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {audit ? (
        <section className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-5" data-flex-audit={audit.ligand}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-[600] text-ink">{copy('ui.molecule_page.audit')}</h2>
            <span className="text-sm text-ink-2">{data.flex?.label}</span>
          </div>

          {(audit.flags ?? []).length > 0 ? (
            <ul className="space-y-1 text-sm text-ink-2">
              {(audit.flags ?? []).map((f: { code: string; text: string }) => (
                <li key={f.code} className="flex flex-wrap items-center gap-2">
                  <Tag>
                    <span className="mono">{f.code}</span>
                  </Tag>
                  <span>{f.text}</span>
                </li>
              ))}
            </ul>
          ) : null}

          {bonds.length > 0 ? (
            <div className="panel-scroll">
              <table className="w-full border-collapse text-sm">
                <caption className="sr-only">{copy('ui.molecule_page.bonds', { count: formatCount(bonds.length) })}</caption>
                <thead>
                  <tr className="border-b border-line-2 text-left text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">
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
        </section>
      ) : null}
    </div>
  );
}
