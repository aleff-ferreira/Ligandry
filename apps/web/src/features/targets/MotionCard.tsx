// The "Motion" card of a target: how much each residue moved in the latest flexibility study of this protein (the word Flexibility is taken: it is the audit of a molecule's
// torsions), with how the residues of the selected pocket compare with the rest of the protein, and the way to run a study. Where CABS-flex is not available the card says so
// and points to the page that explains why. A target that was made from a model of a study says where it came from.
// @copy-sections: results.motion
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Waves } from 'lucide-react';
import { useMemo } from 'react';
import { cabsResultQuery, cabsStudiesQuery, type ReceptorDoc } from '../../shared/api';
import { Sparkline } from '../../shared/charts';
import { formatDecimal } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useFeature } from '../../shared/shell';
import { Button, Kpi, Legend, Skeleton } from '../../shared/ui';
import { labelsInBox, motionOf } from './motion';

export interface MotionCardProps {
  target: ReceptorDoc;
  /** The target's own file, which the 3D view draws: the residues of the selected pocket are read from it. */
  structureText: string | null;
  box: { center: readonly number[]; size: readonly number[] } | null;
}

export function MotionCard({ target, structureText, box }: MotionCardProps) {
  const flag = useFeature('cabs_flex');
  const studies = useQuery({ ...cabsStudiesQuery({ target_id: target.id }), enabled: flag.enabled });
  const all = studies.data?.studies ?? [];
  const latest = all.find((s) => s.kind === 'flex' && s.status === 'done');
  const running = all.some((s) => s.kind === 'flex' && (s.status === 'running' || s.status === 'queued'));
  const result = useQuery({ ...cabsResultQuery(latest?.id ?? ''), enabled: latest !== undefined });
  const pocketLabels = useMemo(() => (structureText && box ? labelsInBox(structureText, box) : null), [structureText, box]);
  const motion = useMemo(() => (result.data ? motionOf(result.data, pocketLabels) : null), [result.data, pocketLabels]);
  const source = (target as { source?: { kind?: string; study_id?: string | null; model?: number | null } }).source;
  const run = (
    <Link to="/cabs/new" search={{ kind: 'flex', target: target.id, chains: undefined }} className="no-underline" data-motion-run="">
      <Button variant={latest ? 'secondary' : 'primary'} size="sm" icon={<Waves size={14} />}>
        {latest ? copy('results.motion.again') : copy('results.motion.run')}
      </Button>
    </Link>
  );
  return (
    <section className="space-y-4 panel p-5" aria-labelledby="motion-title" data-motion-card="">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <Legend as="p">{copy('results.motion.legend')}</Legend>
          <h2 id="motion-title" className="text-base font-[600] text-ink">
            {copy('results.motion.title')}
          </h2>
          <p className="max-w-[60ch] text-sm text-ink-2">{copy('results.motion.lead')}</p>
        </div>
        {flag.loaded && flag.enabled ? run : null}
      </div>

      {source?.kind === 'cabs' && source.study_id ? (
        <p className="rounded-2 border border-line bg-surface-2 px-3 py-2 text-sm text-ink-2" data-motion-source="">
          {source.model ? copy('results.motion.from_model', { n: source.model }) : copy('results.motion.from_study')}{' '}
          <Link to="/cabs/$studyId" params={{ studyId: source.study_id }}>
            {source.study_id.slice(0, 6)}
          </Link>
        </p>
      ) : null}

      {flag.loaded && !flag.enabled ? (
        <div className="space-y-2" data-motion-state="unavailable">
          <p className="text-sm text-ink-2">{copy('results.motion.unavailable')}</p>
          <Link to="/cabs" className="text-sm">
            {copy('results.motion.why')}
          </Link>
        </div>
      ) : studies.isPending || (latest && result.isPending) ? (
        <Skeleton lines={3} label={copy('ui.state.loading')} />
      ) : !latest || !motion ? (
        <p className="text-sm text-ink-2" data-motion-state={running ? 'running' : 'none'}>
          {running ? copy('results.motion.running') : copy('results.motion.none')}
        </p>
      ) : (
        <div className="space-y-4" data-motion-state="done">
          <div className="panel-well p-3">
            <Sparkline values={motion.values} label={copy('results.motion.sparkline')} unit="Å" capacity={Math.max(2, motion.values.length)} width={560} height={56} className="h-14 w-full" />
          </div>
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <li>
              <Kpi legend={copy('results.motion.median')} value={formatDecimal(motion.median, 2)} unit="Å" />
            </li>
            <li>
              <Kpi legend={copy('results.motion.max')} value={formatDecimal(motion.max, 2)} unit="Å" />
            </li>
            {motion.pocket ? (
              <li>
                <Kpi legend={copy('results.motion.pocket')} value={formatDecimal(motion.pocket.median, 2)} unit="Å" />
              </li>
            ) : null}
          </ul>
          <p className="text-sm text-ink-2" data-motion-pocket={motion.pocket ? 'yes' : 'no'}>
            {motion.pocket ? copy('results.motion.pocket_note', { count: motion.pocket.count, n: String(motion.pocket.count), all: formatDecimal(motion.median, 2) }) : copy('results.motion.pocket_none')}
          </p>
          <Link to="/cabs/$studyId" params={{ studyId: latest.id }} className="text-sm">
            {copy('results.motion.open')}
          </Link>
        </div>
      )}
    </section>
  );
}
