// The studies the person has run: a card each, with what it is, what it found and how long it took against what was expected. The list follows a study that is
// still running; filters narrow it by kind and by how it ended. Nothing here asks the server again for a filter: the list is short and the filter is a view of it.
// @copy-sections: results.cabs
import { Link } from '@tanstack/react-router';
import { Plus } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { CabsKind, CabsStudy } from '../../shared/api';
import { formatAbsolute, formatCount, formatDuration, formatRelative } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { Button, buttonLinkClass, EmptyState, Legend, Select, SegmentedControl, StatusPill, Tag } from '../../shared/ui';
import { headlineWords, kindWord, presetWord, stageWord, statusView } from './model';

type KindFilter = 'all' | CabsKind;
type EndFilter = 'all' | 'live' | 'done' | 'stopped';

function endOf(study: CabsStudy): EndFilter {
  if (study.status === 'queued' || study.status === 'running') return 'live';
  return study.status === 'done' ? 'done' : 'stopped';
}

function StudyCard({ study }: { study: CabsStudy }) {
  const view = statusView(study.status);
  const words = headlineWords(study);
  const sizes = study.sizes;
  const target = study.target?.name;
  return (
    <li>
      <Link
        to="/cabs/$studyId"
        params={{ studyId: study.id }}
        className="panel group flex flex-col gap-3 p-4 no-underline transition-colors hover:bg-hover sm:flex-row sm:items-start sm:justify-between sm:gap-6"
        data-study={study.id}
        data-study-kind={study.kind}
        data-study-status={study.status}
      >
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="min-w-0 truncate text-base font-[600] text-ink">{study.name}</span>
            <StatusPill kind={view.kind} word={view.word} detail={study.status === 'running' && study.stage ? stageWord(study.stage) : undefined} />
          </div>
          <ul className="flex flex-wrap items-center gap-1.5 text-xs">
            <li>
              <Tag>{kindWord(study.kind)}</Tag>
            </li>
            {target ? (
              <li>
                <Tag>{study.chains.length > 0 ? `${target} · ${study.chains.join(', ')}` : target}</Tag>
              </li>
            ) : null}
            {study.peptide ? (
              <li>
                <Tag>
                  <span className="mono">{study.peptide.sequence.length > 14 ? `${study.peptide.sequence.slice(0, 13)}…` : study.peptide.sequence}</span>
                </Tag>
              </li>
            ) : null}
            {typeof sizes.residues === 'number' ? (
              <li>
                <Tag>{copy('results.cabs.studio.residues', { count: sizes.residues, n: formatCount(sizes.residues) })}</Tag>
              </li>
            ) : null}
            {study.preset ? (
              <li>
                <Tag>{presetWord(study.preset)}</Tag>
              </li>
            ) : null}
          </ul>
          {words.length > 0 ? <p className="text-sm text-ink-2">{words.join(' · ')}</p> : null}
          {study.error?.title && (study.status === 'failed' || study.status === 'interrupted') ? <p className="text-sm text-ink-2">{study.error.title}</p> : null}
        </div>
        <dl className="shrink-0 space-y-1 text-xs text-ink-3 sm:text-right">
          <div className="flex gap-1.5 sm:justify-end">
            <dt className="sr-only">{copy('results.cabs.studio.time_label')}</dt>
            <dd className="num text-ink-2">
              {study.total_seconds !== null && study.estimate_seconds !== null
                ? copy('results.cabs.studio.time_both', { estimate: formatDuration(study.estimate_seconds), actual: formatDuration(study.total_seconds) })
                : study.total_seconds !== null
                  ? copy('results.cabs.studio.time_actual', { actual: formatDuration(study.total_seconds) })
                  : study.estimate_seconds !== null
                    ? copy('results.cabs.studio.time_estimate', { estimate: formatDuration(study.estimate_seconds) })
                    : null}
            </dd>
          </div>
          <div>
            <dt className="sr-only">{copy('results.cabs.studio.created_label')}</dt>
            <dd title={formatAbsolute(study.created_at)}>{formatRelative(study.created_at)}</dd>
          </div>
        </dl>
      </Link>
    </li>
  );
}

export function StudiesList({ studies, total }: { studies: CabsStudy[]; total: number }) {
  const [kind, setKind] = useState<KindFilter>('all');
  const [end, setEnd] = useState<EndFilter>('all');
  const shown = useMemo(() => studies.filter((s) => (kind === 'all' || s.kind === kind) && (end === 'all' || endOf(s) === end)), [studies, kind, end]);
  const filtered = kind !== 'all' || end !== 'all';
  return (
    <section aria-labelledby="cabs-studies-title" className="space-y-3" data-cabs-studies="">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <div>
          <Legend as="p">{copy('results.cabs.studio.studies_legend')}</Legend>
          <h2 id="cabs-studies-title" className="font-display text-xl font-medium tracking-[-0.01em] text-ink">
            {copy('results.cabs.studio.studies')}
            <span className="num ml-2 text-sm font-[400] text-ink-3">{formatCount(total)}</span>
          </h2>
        </div>
        {studies.length > 0 ? (
          <div className="flex flex-wrap items-end gap-3">
            <SegmentedControl
              label={copy('results.cabs.studio.filter_kind')}
              value={kind}
              onChange={(v) => setKind(v as KindFilter)}
              size="sm"
              options={[
                { value: 'all', label: copy('results.cabs.studio.all') },
                { value: 'flex', label: copy('results.cabs.kind.flex_short') },
                { value: 'peptide', label: copy('results.cabs.kind.peptide_short') },
                { value: 'dock', label: copy('results.cabs.kind.dock_short') },
              ]}
            />
            <Select
              label={copy('results.cabs.studio.filter_end')}
              labelHidden
              value={end}
              onChange={(v) => setEnd(v as EndFilter)}
              options={[
                { value: 'all', label: copy('results.cabs.studio.end_all') },
                { value: 'live', label: copy('results.cabs.studio.end_live') },
                { value: 'done', label: copy('results.cabs.studio.end_done') },
                { value: 'stopped', label: copy('results.cabs.studio.end_stopped') },
              ]}
            />
          </div>
        ) : null}
      </div>
      {studies.length === 0 ? (
        <EmptyState
          sentence={copy('results.cabs.studio.empty')}
          action={
            <Link to="/cabs/new" search={{ kind: undefined, target: undefined, chains: undefined }} className={buttonLinkClass()} data-variant="primary">
              <Plus size={16} aria-hidden="true" />
              {copy('results.cabs.studio.new')}
            </Link>
          }
        />
      ) : shown.length === 0 ? (
        <div className="panel-well p-6 text-center text-sm text-ink-2" data-cabs-none="">
          <p>{copy('results.cabs.studio.none_match')}</p>
          {filtered ? (
            <Button
              className="mt-3"
              size="sm"
              onClick={() => {
                setKind('all');
                setEnd('all');
              }}
            >
              {copy('results.cabs.studio.clear_filters')}
            </Button>
          ) : null}
        </div>
      ) : (
        <ul className="grid gap-3">
          {shown.map((study) => (
            <StudyCard key={study.id} study={study} />
          ))}
        </ul>
      )}
    </section>
  );
}
