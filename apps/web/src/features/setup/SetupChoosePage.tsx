// SETUP.CHOOSE (UX_SPEC 3.6, route /setup/choose): "What do you want to do?". Goal cards, not component lists: the server
// resolves each card for this computer and preselects the Starter. `Customise components` opens the full checklist.
// Every size shown has two numbers, download and disk (AC-CHOOSE-04), and nothing here decides what can run: a part the
// server rates unavailable is greyed with its reason and is left out of the executable plan (AC-CHOOSE-03).
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { asAppError, componentsQuery, profilesQuery, type Profile } from '../../shared/api';
import { formatBytes, formatDurationRange } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { usePageShortcut, usePrimaryAction } from '../../shared/shell';
import {
  Measure,
  normalizeProfiles,
  toggleSelection,
  updateSelection,
  useSetupSelection,
  withId,
  withoutId,
} from '../../shared/system';
import { Button, ChoiceCardGroup, ErrorPanel, EvidenceChip, Skeleton, type ChoiceCardOption } from '../../shared/ui';
import { ChooseComponents } from './ChooseComponents';
import { SetupFrame } from './SetupFrame';
import { usePlan } from './usePlan';

const REMOTE_CARD = 'remote';

function cardSize(profile: Profile): string {
  return copy('ui.setup.choose.card_size', { download: formatBytes(profile.download_bytes), disk: formatBytes(profile.disk_bytes) });
}

export function SetupChoosePage() {
  const navigate = useNavigate();
  const selection = useSetupSelection();
  const profiles = useQuery({ ...profilesQuery(), select: normalizeProfiles });
  const components = useQuery(componentsQuery());
  const plan = usePlan(selection, profiles.isSuccess);
  const [custom, setCustom] = useState(false);
  const [offer, setOffer] = useState<{ parent: string; children: string[] } | null>(null);

  // The server preselects the Starter on the first visit (GET /api/profiles); the choice is then the person's.
  useEffect(() => {
    if (selection.profile !== null || !profiles.data) return;
    const first = profiles.data.profiles.find((p) => p.preselected && p.available) ?? profiles.data.profiles.find((p) => p.available);
    if (first) updateSelection({ profile: first.id });
  }, [profiles.data, selection.profile]);

  const error = profiles.error ?? components.error;
  const planData = plan.data ?? null;
  const total = planData?.totals;
  const empty = planData !== null && planData.components.every((c) => c.status !== 'planned' && c.status !== 'installed');
  const blocked = Boolean(plan.error) || empty;
  const disabledReason = empty ? copy('ui.setup.choose.empty_reason') : plan.error ? copy('ui.setup.choose.plan_error') : undefined;

  const goReview = useCallback(() => void navigate({ to: '/setup/review' }), [navigate]);
  const goBack = useCallback(() => void navigate({ to: '/setup/check' }), [navigate]);
  usePrimaryAction(blocked || profiles.isPending ? null : goReview);
  const nextKey = useMemo(() => (blocked ? null : { id: 'setup-next', keys: 'alt+arrowright', description: 'ui.keys.next', scope: 'ui.keys.scope.wizard', handler: goReview, allowInTextField: true }), [blocked, goReview]);
  const backKey = useMemo(() => ({ id: 'setup-prev', keys: 'alt+arrowleft', description: 'ui.keys.prev', scope: 'ui.keys.scope.wizard', handler: goBack, allowInTextField: true }), [goBack]);
  usePageShortcut(nextKey);
  usePageShortcut(backKey);

  const options: ChoiceCardOption[] = [
    ...(profiles.data?.profiles ?? []).map((p) => ({
      value: p.id,
      title: p.title,
      recommended: p.preselected,
      disabledReason: p.available ? undefined : (p.reason ?? copy('ui.status.not_available')),
      mark: p.verified ? undefined : <EvidenceChip evidence="unverified" />,
      consequence: (
        <span className="block space-y-1">
          <span className="block">{p.body}</span>
          <span className="num block text-xs text-ink-3" data-card-size={p.id}>
            {cardSize(p)}
            {p.seconds ? `, ${copy('ui.setup.choose.card_time', { time: formatDurationRange(p.seconds) })}` : ''}
          </span>
          {p.added_because.map((a) => (
            <span key={a.id} className="block text-xs text-ink-3" data-added-because={a.id}>
              {a.because}
            </span>
          ))}
        </span>
      ),
    })),
    { value: REMOTE_CARD, title: copy('ui.setup.choose.remote_title'), consequence: copy('ui.setup.choose.remote_body'), disabledReason: copy('ui.setup.choose.remote_reason') },
  ];

  const onCard = (id: string) => {
    if (id === REMOTE_CARD) return;
    setOffer(null);
    updateSelection({ profile: id, with: [], defer: [] });
  };

  const onToggle = (id: string, on: boolean) => {
    if (!on && planData) {
      // The parts only this one needed are kept until the person decides (AC-CHOOSE-02): the offer comes with the untick.
      const children = planData.components
        .filter((c) => c.status === 'planned' && c.id !== id && c.included_because.length > 0 && c.included_because.every((b) => b === id) && !selection.with.includes(c.id))
        .map((c) => c.id);
      if (children.length > 0) {
        updateSelection((s) => ({ ...toggleSelection(s, id, false), with: children.reduce((list, child) => withId(list, child), withoutId(s.with, id)) }));
        setOffer({ parent: id, children });
        return;
      }
    }
    setOffer(null);
    updateSelection((s) => toggleSelection(s, id, on));
  };

  const onOffer = (alsoRemove: boolean) => {
    if (offer && alsoRemove) {
      updateSelection((s) => ({
        with: offer.children.reduce((list, child) => withoutId(list, child), s.with),
        without: offer.children.reduce((list, child) => withId(list, child), s.without),
      }));
    }
    setOffer(null);
  };

  return (
    <SetupFrame step="choose" screen="SETUP.CHOOSE" title={copy('ui.setup.choose.title')} command={planData?.equivalent_command ?? null}>
      {profiles.isPending || components.isPending ? (
        <Skeleton lines={5} label={copy('ui.state.loading')} />
      ) : error || !profiles.data ? (
        <ErrorPanel
          error={asAppError(error)}
          alert
          actions={
            <>
              <Button variant="primary" size="sm" onClick={() => void profiles.refetch()}>
                {copy('ui.action.try_again')}
              </Button>
              <Button size="sm" onClick={() => void navigate({ to: '/doctor' })}>
                {copy('ui.action.open_doctor')}
              </Button>
            </>
          }
        />
      ) : (
        <>
          <ChoiceCardGroup legend={copy('ui.setup.choose.goal_legend')} value={selection.profile} onChange={onCard} options={options} recommendedLabel={copy('ui.setup.choose.recommended')} />

          <section className="space-y-3">
            <Button variant="ghost" size="sm" aria-expanded={custom} aria-controls="choose-custom" onClick={() => setCustom((v) => !v)}>
              {custom ? copy('ui.setup.choose.customise_hide') : copy('ui.setup.choose.customise')}
            </Button>
            {custom ? (
              <div id="choose-custom">
                <ChooseComponents components={components.data ?? []} plan={planData} explicit={selection.with} onToggle={onToggle} offer={offer} onOffer={onOffer} />
              </div>
            ) : null}
          </section>

          {total ? (
            <p className="flex flex-wrap items-baseline gap-x-2 text-sm text-ink-2" data-totals="">
              <Measure kind="download" text={copy('ui.setup.choose.download', { size: formatBytes(total.download_bytes) })} basis={`plan:${planData?.plan_hash ?? ''}:download_bytes`} evidence={total.evidence} />
              <Measure kind="disk" text={copy('ui.setup.choose.disk', { size: formatBytes(total.disk_bytes) })} basis={`plan:${planData?.plan_hash ?? ''}:disk_bytes`} evidence={total.evidence} />
            </p>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <Button onClick={goBack}>{copy('ui.action.back')}</Button>
            <Button variant="primary" onClick={goReview} disabledReason={disabledReason}>
              {copy('ui.setup.choose.continue')}
            </Button>
          </div>
        </>
      )}
    </SetupFrame>
  );
}
