// NEW STUDY (`/cabs/new`): one calm page in three parts. The input (a protein, a peptide, or both), the sampling (a preset, and every number behind a fold) and the
// review, which stays beside the form on a wide screen and comes up as a sheet on a narrow one. The server prices the request as it is filled in and the same
// numbers are stored with the study; starting is never optimistic: nothing is shown as started until the server has answered.
// @copy-sections: results.cabs
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { useCallback, useMemo, useState } from 'react';
import { api, asAppError, cabsCapabilitiesQuery, estimateCabsStudy, keys, receptorQuery, unwrap, type CabsStarted, type CabsStudyBody } from '../../shared/api';
import { HOSTED, formatDuration, useDebouncedValue } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { isAwaitingApproval, SentForApproval, type Submission } from '../../shared/approval';
import { useBreadcrumb, useFeature } from '../../shared/shell';
import { Button, ChoiceCardGroup, Legend, Sheet, Skeleton } from '../../shared/ui';
import { InputSection } from './InputSection';
import { InstallCard } from './InstallCard';
import { bodyKey, EMPTY_FORM, isKind, kindFlag, kindGives, kindNeeds, kindWord, KINDS, missingInput, studyBody, type CabsForm } from './model';
import { ReviewPanel } from './ReviewPanel';
import { SamplingSection } from './SamplingSection';

export interface NewSearch {
  kind?: 'flex' | 'peptide' | 'dock';
  target?: string;
  chains?: string;
}

/** The form a link opens: the kind, the target and its chains the address names. */
export function initialForm(search: NewSearch): CabsForm {
  return {
    ...EMPTY_FORM,
    kind: isKind(search.kind) ? search.kind : 'flex',
    targetId: search.target ?? '',
    chains: search.chains ? search.chains.split(',').filter(Boolean) : null,
  };
}

function inputLead(kind: CabsForm['kind']): string {
  return kind === 'flex' ? copy('results.cabs.new.input_lead_flex') : kind === 'peptide' ? copy('results.cabs.new.input_lead_peptide') : copy('results.cabs.new.input_lead_dock');
}

function SectionHead({ step, title, lead }: { step: string; title: string; lead: string }) {
  return (
    <header className="flex items-start gap-3">
      <span className="num grid size-7 shrink-0 place-items-center rounded-full border border-line-2 bg-surface-2 text-sm font-[600] text-ink" aria-hidden="true">
        {step}
      </span>
      <div className="min-w-0">
        <h2 className="font-display text-lg font-medium tracking-[-0.01em] text-ink">{title}</h2>
        <p className="text-sm text-ink-2">{lead}</p>
      </div>
    </header>
  );
}

/** The estimate of the request as it stands, asked a moment after the last change and shown beside the previous answer until the new one comes. */
function useEstimate(body: CabsStudyBody | null) {
  const key = body ? bodyKey(body) : '';
  const settled = useDebouncedValue(key, 450);
  const query = useQuery({
    queryKey: keys.cabsEstimate(settled),
    queryFn: ({ signal }) => estimateCabsStudy(JSON.parse(settled) as CabsStudyBody, signal),
    enabled: settled !== '' && key !== '',
    retry: false,
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
  return {
    data: key === '' ? undefined : query.data,
    loading: key !== settled || query.isFetching,
    error: key === '' || key !== settled ? null : query.error ? asAppError(query.error) : null,
  };
}

export function CabsNewPage() {
  useBreadcrumb([{ label: copy('results.cabs.title'), href: '/cabs' }, { label: copy('results.cabs.new.title') }]);
  const search = useSearch({ strict: false }) as NewSearch;
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const capabilities = useQuery(cabsCapabilitiesQuery());
  const caps = capabilities.data;
  const [form, setForm] = useState<CabsForm>(() => initialForm(search));
  const [site, setSite] = useState<string[]>([]);
  const [sheet, setSheet] = useState(false);
  const [held, setHeld] = useState<Submission | null>(null);
  const patch = useCallback((change: Partial<CabsForm>) => setForm((f) => ({ ...f, ...change })), []);
  const onSite = useCallback((next: string[]) => setSite((prev) => (prev.join(' ') === next.join(' ') ? prev : next)), []);
  const flex = useFeature('cabs_flex');
  const peptide = useFeature('cabs_peptide');
  const dock = useFeature('cabs_dock');
  const open: Record<string, boolean> = { flex: flex.enabled, peptide: peptide.enabled, dock: dock.enabled };

  const target = useQuery({ ...receptorQuery(form.targetId), enabled: form.kind !== 'peptide' && form.targetId !== '' });
  const body = useMemo(() => (caps?.ready && missingInput(form) === null ? studyBody(form, site) : null), [caps?.ready, form, site]);
  const estimate = useEstimate(body);

  const start = useMutation({
    mutationFn: async (request: CabsStudyBody): Promise<unknown> => unwrap(await api.POST('/api/cabs/studies', { body: request })),
    onSuccess: (data) => {
      void queryClient.invalidateQueries({ queryKey: keys.cabs() });
      // A request the operator has to approve first is answered 202 with the submission in place of the study: nothing has started.
      if (HOSTED && isAwaitingApproval(data)) {
        setHeld(data.submission);
        setSheet(false);
        return;
      }
      void navigate({ to: '/cabs/$studyId', params: { studyId: (data as CabsStarted).study_id } });
    },
  });
  const submit = () => {
    if (body) start.mutate(body);
  };

  // What the server refused, by field: from the estimate while the form is being filled in, from the start when it was pressed.
  const refused = start.error ? asAppError(start.error) : estimate.error;
  const fieldErrors = useMemo(() => Object.fromEntries((refused?.fields ?? []).map((f) => [f.path, refused?.title ?? f.message])), [refused]);

  const residues = useMemo(() => {
    const proteins = (target.data?.chains ?? []).filter((c) => c.kind === 'protein');
    const chosen = form.chains ? proteins.filter((c) => form.chains?.includes(c.id)) : proteins;
    return chosen.reduce((sum, c) => sum + c.residues, 0) || null;
  }, [target.data, form.chains]);

  const review = (bare: boolean) => (
    <ReviewPanel
      form={form}
      estimate={estimate}
      capabilities={caps}
      targetName={target.data?.name ?? null}
      residues={residues}
      onSubmit={submit}
      submitting={start.isPending}
      submitError={start.error ? asAppError(start.error) : null}
      bare={bare}
    />
  );

  if (held) {
    return (
      <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] py-6" data-cabs-new="" data-cabs-held="">
        <span className="sr-only">CABS</span>
        <SentForApproval submission={held} onShowSubmissions={() => void navigate({ to: '/submissions' })} onBack={() => setHeld(null)} backLabel={copy('results.cabs.new.another')} />
      </div>
    );
  }

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-content-max)] py-6" data-cabs-new="">
      <span className="sr-only">CABS</span>
      <header className="mb-6 max-w-[62ch] space-y-1">
        <h1 className="page-title">{copy('results.cabs.new.title')}</h1>
        <p className="text-sm text-ink-2">{copy('results.cabs.new.subtitle')}</p>
      </header>

      {capabilities.isPending ? (
        <Skeleton lines={6} label={copy('ui.state.loading')} />
      ) : caps && !caps.ready ? (
        <div className="space-y-4">
          <InstallCard capabilities={caps} />
          <Link to="/cabs" className="text-sm">
            {copy('results.cabs.new.back_to_studio')}
          </Link>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_23rem]">
          <div className="min-w-0 space-y-6 pb-24 lg:pb-0">
            <ChoiceCardGroup
              legend={copy('results.cabs.new.kind')}
              value={form.kind}
              onChange={(kind) => patch({ kind: kind as CabsForm['kind'], site: '', chains: kind === form.kind ? form.chains : null })}
              options={KINDS.map((kind) => ({
                value: kind,
                title: kindWord(kind),
                consequence: (
                  <>
                    <span className="block">{kindGives(kind)}</span>
                    <span className="mt-1 block text-ink-3">{kindNeeds(kind)}</span>
                  </>
                ),
                disabledReason: open[kind] ? undefined : kindFlag(kind) === 'cabs_flex' ? flex.reason : kindFlag(kind) === 'cabs_peptide' ? peptide.reason : dock.reason,
              }))}
            />

            <section className="panel space-y-5 p-5" aria-label={copy('results.cabs.new.input')} data-cabs-section="input">
              <SectionHead step="1" title={copy('results.cabs.new.input')} lead={inputLead(form.kind)} />
              <InputSection form={form} patch={patch} capabilities={caps} fieldErrors={fieldErrors} onSite={onSite} />
            </section>

            <section className="panel space-y-5 p-5" aria-label={copy('results.cabs.new.sampling')} data-cabs-section="sampling">
              <SectionHead step="2" title={copy('results.cabs.new.sampling')} lead={copy('results.cabs.new.sampling_lead')} />
              <SamplingSection form={form} patch={patch} fieldErrors={fieldErrors} />
            </section>
          </div>

          <aside className="hidden lg:block" aria-label={copy('results.cabs.review.title')}>
            <div className="sticky top-4">{review(false)}</div>
          </aside>

          <Sheet open={sheet} onOpenChange={setSheet} title={copy('results.cabs.review.title')} side="bottom">
            {review(true)}
          </Sheet>
        </div>
      )}

      {/* On a narrow screen the review is one tap away at the foot of the page, and opens as a sheet. */}
      {caps?.ready ? (
        <div className="sticky bottom-0 z-[var(--z-sticky)] -mx-[var(--gutter)] mt-6 border-t border-line bg-surface-1 px-[var(--gutter)] py-2.5 lg:hidden" data-cabs-bar="">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <Legend as="p">{copy('results.cabs.review.legend')}</Legend>
              <p className="num truncate text-sm text-ink">{estimate.data ? copy('results.cabs.review.bar', { time: formatDuration(estimate.data.seconds.typical) }) : copy('results.cabs.review.bar_none')}</p>
            </div>
            <Button variant="primary" onClick={() => setSheet(true)} data-cabs-open-review="">
              {copy('results.cabs.review.open')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
