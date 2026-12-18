// A STUDY (`/cabs/$studyId`): one page for the whole life of a study. While it runs, the stages and the time left; when it ends well, the result in seven tabs; when it
// does not, what happened and the way to start again. A model of a flexibility study can become a target of its own from here, and the person is taken to it.
// @copy-sections: results.cabs
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { Download, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { api, AppError, asAppError, cabsCapabilitiesQuery, cabsFileUrl, cabsResultQuery, cabsStudyQuery, keys, unwrap, type CabsResult, type CabsStudyDocument } from '../../shared/api';
import { formatAbsolute, formatBytes, formatCount, formatDuration, formatRelative } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useBreadcrumb } from '../../shared/shell';
import { Button, buttonLinkClass, Dialog, ErrorPanel, Legend, Skeleton, StatusPill, Tabs, Tag, useToast } from '../../shared/ui';
import { contactPairs, kindWord, presetWord, statusView } from './model';
import { ContactsTab, EnsembleTab, FilesTab, FlexibilityTab, InterfaceTab, LandscapeTab, OverviewTab, ProvenanceTab, type TabsContext } from './ResultTabs';
import { RunningView } from './RunningView';
import type { ColourMode } from './StudyViewer';

const TABS = ['overview', 'flexibility', 'ensemble', 'contacts', 'interface', 'landscape', 'files', 'provenance'] as const;
type TabId = (typeof TABS)[number];

function Header({ study, actions }: { study: CabsStudyDocument; actions: React.ReactNode }) {
  const view = statusView(study.status);
  const target = study.target?.name;
  return (
    <header className="space-y-3" data-cabs-header={study.status}>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 space-y-2">
          <Legend as="p">{kindWord(study.kind)}</Legend>
          <h1 className="page-title break-words">{study.name}</h1>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <StatusPill kind={view.kind} word={view.word} />
            {target ? <Tag>{study.chains.length > 0 ? `${target} · ${study.chains.join(', ')}` : target}</Tag> : null}
            {study.peptide ? (
              <Tag>
                <span className="mono">{study.peptide.sequence.length > 24 ? `${study.peptide.sequence.slice(0, 23)}…` : study.peptide.sequence}</span>
              </Tag>
            ) : null}
            {typeof study.sizes.residues === 'number' ? <Tag>{copy('results.cabs.studio.residues', { count: study.sizes.residues, n: formatCount(study.sizes.residues) })}</Tag> : null}
            {study.preset ? <Tag>{presetWord(study.preset)}</Tag> : null}
          </div>
          <p className="text-sm text-ink-3" title={formatAbsolute(study.created_at)}>
            {study.finished_at && study.total_seconds !== null
              ? copy('results.cabs.study.finished', { when: formatRelative(study.finished_at), time: formatDuration(study.total_seconds) })
              : copy('results.cabs.study.started', { when: formatRelative(study.created_at) })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2" data-cabs-actions="">
          {actions}
        </div>
      </div>
    </header>
  );
}

export function CabsStudyPage() {
  const { studyId = '' } = useParams({ strict: false }) as { studyId?: string };
  const search = useSearch({ strict: false }) as { tab?: string };
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const study = useQuery({ ...cabsStudyQuery(studyId), refetchInterval: (q) => (q.state.data && statusView(q.state.data.status).live ? 1500 : false) });
  const doc = study.data;
  const live = doc ? statusView(doc.status).live : false;
  const result = useQuery({ ...cabsResultQuery(studyId), enabled: doc?.status === 'done' });
  const capabilities = useQuery(cabsCapabilitiesQuery());
  const [shown, setShown] = useState(1);
  const [overlay, setOverlay] = useState<number[]>([]);
  const [colour, setColour] = useState<ColourMode>('rmsf');
  const [confirming, setConfirming] = useState(false);
  useBreadcrumb([{ label: copy('results.cabs.title'), href: '/cabs' }, { label: doc?.name ?? studyId }]);

  const refresh = () => void queryClient.invalidateQueries({ queryKey: keys.cabs() });
  const cancel = useMutation({
    mutationFn: async () => unwrap(await api.POST('/api/cabs/studies/{study_id}/cancel', { params: { path: { study_id: studyId } } })),
    onSuccess: () => {
      toast(copy('results.cabs.study.stopping'));
      refresh();
    },
  });
  const remove = useMutation({
    mutationFn: async () => unwrap(await api.DELETE('/api/cabs/studies/{study_id}', { params: { path: { study_id: studyId } } })),
    onSuccess: (done) => {
      toast(copy('results.cabs.study.deleted', { size: formatBytes(done.freed_bytes) }));
      refresh();
      void navigate({ to: '/cabs' });
    },
    onError: () => setConfirming(false),
  });
  const [targeting, setTargeting] = useState<number | null>(null);
  const makeTarget = useMutation({
    mutationFn: async (n: number) => {
      setTargeting(n);
      return unwrap(await api.POST('/api/cabs/studies/{study_id}/models/{n}/target', { params: { path: { study_id: studyId, n } } }));
    },
    onSuccess: (target) => {
      void queryClient.invalidateQueries({ queryKey: keys.receptors() });
      toast(copy('results.cabs.study.target_made', { name: target.name }));
      void navigate({ to: '/targets/$id', params: { id: target.id } });
    },
    onSettled: () => setTargeting(null),
  });

  const frame = (children: React.ReactNode) => (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] space-y-6 py-6" data-cabs-study={studyId}>
      <span className="sr-only">CABS</span>
      {children}
    </div>
  );

  if (study.isPending) return frame(<Skeleton lines={6} label={copy('ui.state.loading')} />);
  if (study.error || !doc) {
    return frame(
      <ErrorPanel
        error={asAppError(study.error)}
        actions={
          <>
            <Button size="sm" onClick={() => void study.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
            <Link to="/cabs" className="text-sm">
              {copy('results.cabs.study.back')}
            </Link>
          </>
        }
      />,
    );
  }

  const done = doc.status === 'done';
  const res: CabsResult | undefined = result.data;
  const tab = (TABS as readonly string[]).includes(search.tab ?? '') ? (search.tab as TabId) : 'overview';
  const goTo = (value: string) => void navigate({ to: '/cabs/$studyId', params: { studyId }, search: { tab: value === 'overview' ? undefined : value }, replace: true });
  const asTarget = (n: number) => makeTarget.mutate(n);

  const actions = (
    <>
      {live ? (
        <Button variant="danger" loading={cancel.isPending} onClick={() => cancel.mutate()} data-cabs-cancel="">
          {copy('results.cabs.study.stop')}
        </Button>
      ) : null}
      {done ? (
        <a href={cabsFileUrl(doc.id, 'ensemble.pdb', true)} download className={buttonLinkClass('secondary')} data-variant="secondary" data-cabs-ensemble="">
          <Download size={16} aria-hidden="true" />
          {copy('results.cabs.study.download_ensemble')}
        </a>
      ) : null}
      {done && doc.kind === 'flex' ? (
        <Button variant="primary" loading={targeting !== null} onClick={() => asTarget(shown || 1)} data-cabs-use-target="">
          {copy('results.cabs.study.use_target', { n: shown || 1 })}
        </Button>
      ) : null}
      {!live ? (
        <Button variant="danger" icon={<Trash2 size={16} />} onClick={() => setConfirming(true)} data-cabs-delete="">
          {copy('results.cabs.study.delete')}
        </Button>
      ) : null}
    </>
  );

  const failure = doc.error
    ? new AppError({ code: doc.error.code ?? 'E_CABS_FAILED', status: 0, title: doc.error.title ?? copy('results.cabs.study.failed'), cause: doc.error.cause ?? undefined, effect: copy('results.cabs.study.failed_effect') })
    : null;

  let body: React.ReactNode;
  if (live) body = <RunningView study={doc} />;
  else if (!done) {
    body = (
      <div className="space-y-4" data-cabs-ended={doc.status}>
        {failure ? <ErrorPanel error={failure} /> : <p className="text-sm text-ink-2">{copy('results.cabs.study.ended_quietly')}</p>}
        <div className="flex flex-wrap gap-2">
          <Link to="/cabs/new" search={{ kind: doc.kind, target: doc.target?.id, chains: doc.chains.length > 0 ? doc.chains.join(',') : undefined }} className={buttonLinkClass()} data-variant="primary">
            {copy('results.cabs.study.again')}
          </Link>
        </div>
        {doc.estimate ? null : null}
      </div>
    );
  } else if (result.isPending) body = <Skeleton lines={8} label={copy('ui.state.loading')} />;
  else if (result.error || !res) {
    body = (
      <ErrorPanel
        error={asAppError(result.error)}
        actions={
          <Button size="sm" onClick={() => void result.refetch()}>
            {copy('ui.action.try_again')}
          </Button>
        }
      />
    );
  } else {
    const ctx: TabsContext = { study: doc, result: res, shown, setShown, overlay, setOverlay, colour, setColour, goTo, useAsTarget: asTarget, targeting };
    const hasProfile = res.residues.some((r) => r.rmsf_A !== null);
    const tabs = [
      { value: 'overview', label: copy('results.cabs.tab.overview'), content: <OverviewTab ctx={ctx} /> },
      ...(hasProfile ? [{ value: 'flexibility', label: copy('results.cabs.tab.flexibility'), content: <FlexibilityTab ctx={ctx} /> }] : []),
      { value: 'ensemble', label: copy('results.cabs.tab.ensemble'), content: <EnsembleTab ctx={ctx} /> },
      ...(contactPairs(res).length > 0 ? [{ value: 'contacts', label: copy('results.cabs.tab.contacts'), content: <ContactsTab ctx={ctx} /> }] : []),
      ...(res.docking ? [{ value: 'interface', label: copy('results.cabs.tab.interface'), content: <InterfaceTab ctx={ctx} /> }] : []),
      // The landscape is an extra the worker may not have been able to draw (no saved trajectory): then there is no tab and no error.
      ...(res.landscape ? [{ value: 'landscape', label: copy('results.cabs.tab.landscape'), content: <LandscapeTab ctx={ctx} /> }] : []),
      { value: 'files', label: copy('results.cabs.tab.files'), content: <FilesTab ctx={ctx} /> },
      { value: 'provenance', label: copy('results.cabs.tab.provenance'), content: <ProvenanceTab ctx={ctx} citation={capabilities.data?.citation} alsoCite={capabilities.data?.also_cite} /> },
    ];
    body = <Tabs label={copy('results.cabs.tab.label')} value={tabs.some((t) => t.value === tab) ? tab : 'overview'} onChange={goTo} tabs={tabs} />;
  }

  return frame(
    <>
      <Header study={doc} actions={actions} />
      {remove.error ? <ErrorPanel error={asAppError(remove.error)} /> : null}
      {makeTarget.error ? <ErrorPanel error={asAppError(makeTarget.error)} /> : null}
      {cancel.error ? <ErrorPanel error={asAppError(cancel.error)} /> : null}
      {body}
      <Dialog
        open={confirming}
        onOpenChange={(open) => {
          if (!remove.isPending) setConfirming(open);
        }}
        title={copy('results.cabs.study.delete_title', { name: doc.name })}
        description={copy('results.cabs.study.delete_body')}
        actions={
          <>
            <Button onClick={() => setConfirming(false)}>{copy('ui.action.cancel')}</Button>
            <Button variant="danger" loading={remove.isPending} onClick={() => remove.mutate()}>
              {copy('results.cabs.study.delete_confirm')}
            </Button>
          </>
        }
      />
    </>,
  );
}
