// SETUP.CHECK (UX_SPEC 3.6, route /setup/check): "Let's see what this computer can do". The server runs preflight P01 to
// P17 and this screen shows each row as a shape and a word, the state note the catalogue holds for it, and the buttons
// that name what they do. System packages are a copy-paste block with a check button (L10, no sudo, ever). Nothing is
// written until the person presses something that changes: an existing installation is only read (S01, AC-CHECK-03).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useCallback, useMemo, useState } from 'react';
import { api, asAppError, componentsQuery, keys, profilesQuery, systemQuery, unwrap, type Schemas } from '../../shared/api';
import { formatBytes, formatRate } from '../../shared/lib';
import { copy, copyCode } from '../../shared/messages';
import { useFixRunner, usePageShortcut, usePrimaryAction } from '../../shared/shell';
import {
  applySelectionPatch,
  CHECK_KIND,
  checkWord,
  installText,
  Measure,
  normalizePreflight,
  normalizeProfiles,
  type PreflightCheck,
  PreflightRow,
  type SelectionPatch,
  StateCard,
  supportReport,
  SupportReportDialog,
  type SystemFix,
  SystemStepCard,
  updateSelection,
  useSetupSelection,
  withId,
} from '../../shared/system';
import { Button, ErrorPanel, StatusPill, copyToClipboard, useToast, type StateKind } from '../../shared/ui';
import { FolderDialog } from './FolderDialog';
import { SetupFrame } from './SetupFrame';
import { StateDetails, s08Selection } from './StateDetails';

const GROUPS = ['computer', 'gpu', 'disk', 'network', 'tools', 'permissions'] as const;
const RANK: Record<PreflightCheck['status'], number> = { blocked: 5, fix: 4, note: 3, pending: 2, ok: 1, skipped: 0 };
/** The states that belong to the folder and the existing installation; the cards at the top say them once. */
const PAGE_LEVEL = new Set(['S01', 'S34', 'S39']);

/** The buttons each state offers on this screen, in order; the field names are the catalogue's (`install.S06.recheck`). */
const STATE_BUTTONS: Record<string, string[]> = {
  S04: ['copy_diagnostics'],
  S05: ['continue'],
  S06: ['recheck', 'continue'],
  S07: ['recheck', 'continue'],
  S09: ['recheck', 'continue', 'copy_report'],
  S10: ['recheck', 'skip_gpu'],
  S11: ['install_build', 'other_engine'],
  S17: ['folder'],
  S18: ['folder'],
  S46: ['folder'],
  S19: ['set_proxy', 'choose_bundle', 'try_again'],
  S20: ['open_network'],
  S37: ['continue'],
};

/** The rows a group shows: the ones that need a look, or the first one when everything passed; all of them on request. */
function visibleRows(items: PreflightCheck[], all: boolean): PreflightCheck[] {
  if (all) return items;
  const attention = items.filter((c) => c.status !== 'ok');
  return attention.length > 0 ? attention : items.slice(0, 1);
}

function worstOf(checks: PreflightCheck[]): PreflightCheck['status'] {
  return checks.reduce<PreflightCheck['status']>((w, c) => (RANK[c.status] > RANK[w] ? c.status : w), 'skipped');
}

interface VerifyResult {
  id: string;
  title: string;
  word: string;
  kind: StateKind;
}

function verifyResults(components: Schemas['ComponentDoc'][]): VerifyResult[] {
  return components
    .filter((c) => c.installed)
    .map((c) => {
      const state = c.state ?? 'installed';
      const broken = state === 'installed_not_working';
      const repair = state === 'needs_repair' || state === 'needs_rebuild';
      return {
        id: c.id,
        title: c.title ?? c.name,
        word: installText('S01', broken ? 'result_cannot_start' : repair ? 'result_repair' : 'result_ok') ?? state,
        kind: broken ? 'failure' : repair ? 'heads_up' : 'ok',
      };
    });
}

export function SetupCheckPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const runFix = useFixRunner();
  const toast = useToast();
  const selection = useSetupSelection();
  const system = useQuery(systemQuery());
  const profiles = useQuery({ ...profilesQuery(), select: normalizeProfiles });
  const components = useQuery(componentsQuery());
  const [showDetails, setShowDetails] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const [report, setReport] = useState<string | null>(null);
  const [stillMissing, setStillMissing] = useState<string[]>([]);
  const [verified, setVerified] = useState<VerifyResult[] | null>(null);

  const preflightKey = keys.preflight(`${selection.prefix ?? ''}|${selection.with.join(',')}`);
  const preflight = useQuery({
    queryKey: preflightKey,
    queryFn: async () =>
      normalizePreflight(
        unwrap(
          await api.GET('/api/preflight', {
            params: { query: { ...(selection.prefix ? { prefix: selection.prefix } : {}), ...(selection.with.length > 0 ? { for: selection.with.join(',') } : {}) } },
          }),
        ),
      ),
    staleTime: 0,
  });
  const doc = preflight.data ?? null;

  const recheck = useMutation({
    mutationFn: async (ids: string[]) =>
      normalizePreflight(unwrap(await api.POST('/api/preflight/recheck', { body: { check_ids: ids, ...(selection.with.length > 0 ? { for: selection.with } : {}) } }))),
    onSuccess: (next) => {
      queryClient.setQueryData(preflightKey, next);
      setStillMissing(next.system_step ? next.system_step.lines.map((l) => l.package) : []);
    },
  });

  const verify = useMutation({
    mutationFn: async () => unwrap(await api.GET('/api/components', { params: { query: { refresh: 1 } } })),
    onSuccess: (components) => setVerified(verifyResults(components)),
  });

  // The System step names parts by id (`autodock-gpu`); the person reads the part's name (`AutoDock-GPU`).
  const titles = useMemo(() => Object.fromEntries((components.data ?? []).map((c) => [c.id, c.title ?? c.id])), [components.data]);
  const hasWorkingSubset = (profiles.data?.profiles ?? []).some((p) => p.available);
  const blockedWithoutWay = doc?.worst === 'blocked' && !hasWorkingSubset && profiles.isSuccess;
  const folder = selection.prefix ?? doc?.prefix?.path ?? system.data?.prefix?.path ?? '';
  const existing = system.data?.prefix?.exists && system.data.prefix.state !== 'absent' ? system.data.prefix : null;

  const goChoose = useCallback(() => void navigate({ to: '/setup/choose' }), [navigate]);
  const continueNow = blockedWithoutWay || preflight.isPending ? null : goChoose;
  usePrimaryAction(continueNow);
  const nextShortcut = useMemo(
    () => (continueNow ? { id: 'setup-next', keys: 'alt+arrowright', description: 'ui.keys.next', scope: 'ui.keys.scope.wizard', handler: continueNow, allowInTextField: true } : null),
    [continueNow],
  );
  usePageShortcut(nextShortcut);

  const reportText = () => supportReport({ system: system.data, checks: doc?.checks });

  const act = (check: PreflightCheck, field: string) => {
    switch (field) {
      case 'recheck':
      case 'try_again':
        recheck.mutate([check.id]);
        return;
      case 'continue':
      case 'skip_gpu':
        // The choice is recorded and the parts this row blocks are left out of the plan; the server sees it in `without`.
        updateSelection((s) => ({
          without: check.blocks.reduce((list, id) => withId(list, id), s.without),
          acknowledged: check.state_id ? withId(s.acknowledged, check.state_id) : s.acknowledged,
        }));
        goChoose();
        return;
      case 'use_older': {
        const fix = olderFix(check);
        if (fix?.patch) updateSelection((current) => applySelectionPatch(current, fix.patch as SelectionPatch[]));
        goChoose();
        return;
      }
      case 'install_build':
      case 'other_engine':
        goChoose();
        return;
      case 'copy_diagnostics':
      case 'copy_report':
        setReport(reportText());
        return;
      case 'set_proxy':
      case 'open_network':
        void navigate({ to: '/settings/$section', params: { section: 'network' } });
        return;
      case 'folder':
        setFolderOpen(true);
        return;
    }
  };

  const olderFix = (check: PreflightCheck) => (check.state_id === 'S10' ? check.fixes.find((f) => f.id === 'use_older') : undefined);

  const stateActions = (check: PreflightCheck) => {
    const fields = check.state_id ? [...(STATE_BUTTONS[check.state_id] ?? [])] : undefined;
    if (!fields || fields.length === 0) return undefined;
    // "Use the older build" is offered only when the server named that fix (the manifest has the step, 3.7 S10).
    if (olderFix(check)) fields.splice(1, 0, 'use_older');
    return (
      <>
        {fields.map((field) => {
          const label = field === 'folder' ? copy('ui.setup.check.folder_change') : installText(check.state_id, field);
          if (!label) return null;
          if (field === 'choose_bundle') return <Button key={field} size="sm" disabledReason={copy('ui.state.gated')}>{label}</Button>;
          return (
            <Button key={field} size="sm" loading={recheck.isPending && (field === 'recheck' || field === 'try_again')} onClick={() => act(check, field)} data-state-action={field}>
              {label}
            </Button>
          );
        })}
      </>
    );
  };

  const onFix = (fix: SystemFix, check: PreflightCheck) => {
    if (fix.kind === 'recheck') recheck.mutate(fix.check_ids && fix.check_ids.length > 0 ? fix.check_ids : [check.id]);
    else runFix(fix);
  };

  const checks = doc?.checks ?? [];
  const grouped = [...GROUPS, ...Array.from(new Set(checks.map((c) => c.group))).filter((g) => !(GROUPS as readonly string[]).includes(g))]
    .map((group) => ({ group, items: checks.filter((c) => c.group === group) }))
    .filter((g) => g.items.length > 0);
  const speed = doc?.network_speed ?? null;
  const verdictKind: StateKind = doc ? CHECK_KIND[doc.worst] : 'waiting';

  return (
    <SetupFrame step="check" screen="SETUP.CHECK" title={copy('ui.setup.check.title')}>
      {existing || system.data?.prefix?.holds_data ? (
        <div className="space-y-2" data-existing-install="">
          {existing ? (
            <StateCard
              stateId="S01"
              kind="info"
              params={{ prefix: existing.path, n: existing.components, size: existing.size_bytes === null ? '' : formatBytes(existing.size_bytes) }}
              fallbackBody={copy('ui.setup.check.existing_fallback', { prefix: existing.path, n: existing.components })}
              headingLevel={2}
              actions={
                <>
                  <Button size="sm" onClick={() => verify.mutate()} loading={verify.isPending}>
                    {installText('S01', 'verify')}
                  </Button>
                  <Button size="sm" onClick={() => setFolderOpen(true)}>
                    {installText('S01', 'choose_folder')}
                  </Button>
                </>
              }
            >
              {verified ? (
                <ul className="space-y-1 text-sm" aria-label={installText('S01', 'verify')?.toString()}>
                  {verified.map((r) => (
                    <li key={r.id} className="flex flex-wrap items-center gap-2" data-verify={r.id}>
                      <StatusPill kind={r.kind} word={r.word} />
                      <span className="text-ink">{r.title}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </StateCard>
          ) : null}
          {system.data?.prefix?.state === 'restored' ? <StateCard stateId="S34" kind="info" headingLevel={3} /> : null}
          {system.data?.prefix?.holds_data ? <StateCard stateId="S39" kind="info" headingLevel={3} /> : null}
        </div>
      ) : null}

      <div className="flex flex-wrap items-end justify-between gap-3 rounded-2 border border-line-2 bg-surface-1 px-4 py-3" data-install-folder="">
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-[500] text-ink">{copy('ui.setup.check.folder_label')}</p>
          <p className="mono break-all text-sm text-ink" data-folder="">{folder}</p>
          <p className="text-sm text-ink-2">{copy('ui.setup.check.folder_help')}</p>
        </div>
        <Button size="sm" onClick={() => setFolderOpen(true)}>
          {copy('ui.setup.check.folder_change')}
        </Button>
      </div>

      {doc && doc.system_step ? (
        <SystemStepCard
          step={doc.system_step}
          onRecheck={() => recheck.mutate(doc.system_step?.check_ids ?? [])}
          rechecking={recheck.isPending}
          stillMissing={stillMissing}
          titles={titles}
          onLeaveOut={(component) => {
            updateSelection((s) => ({ without: withId(s.without, component) }));
            recheck.mutate(doc.system_step?.check_ids ?? []);
          }}
        />
      ) : null}

      {preflight.isPending ? (
        <div className="space-y-3" aria-busy="true" data-checking="">
          <p className="text-sm text-ink-2" role="status">
            {copy('ui.setup.check.running')}
          </p>
          {GROUPS.map((group) => (
            <section key={group} className="rounded-2 border border-line-2 bg-surface-1" data-check-group={group}>
              <ul>
                <PreflightRow variant="line" check={{ id: group, group, status: 'pending', title: copyCode('ui', 'setup.check.row', group), detail: '' }} />
              </ul>
            </section>
          ))}
        </div>
      ) : preflight.error || !doc ? (
        <ErrorPanel
          error={asAppError(preflight.error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void preflight.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : (
        <>
          <div className="space-y-3">
            {grouped.map(({ group, items }) => {
              const status = worstOf(items);
              return (
                <section key={group} aria-labelledby={`check-group-${group}`} className="rounded-2 border border-line-2 bg-surface-1" data-check-group={group} data-status={status}>
                  <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
                    <h2 id={`check-group-${group}`} className="text-sm font-[600] text-ink">
                      {copyCode('ui', 'setup.check.row', group, undefined, group)}
                    </h2>
                    {items.length > 1 ? <StatusPill kind={CHECK_KIND[status]} word={checkWord(status)} /> : null}
                  </div>
                  <ul>
                    {visibleRows(items, showDetails).map((check) => {
                      const hidden = check.state_id && PAGE_LEVEL.has(check.state_id);
                      const shown = { ...check, state_id: hidden ? null : check.state_id, fixes: check.fixes.filter((f) => !olderFix(check) || f.id !== 'use_older') };
                      return (
                        <PreflightRow
                          key={check.id}
                          variant="line"
                          check={shown}
                          showDetails={showDetails}
                          onFix={(fix) => onFix(fix, check)}
                          busy={recheck.isPending}
                          stderr={system.data?.nvidia?.stderr ?? null}
                          stateActions={stateActions(check)}
                          stateChildren={
                            <StateDetails
                              check={check}
                              wsl={system.data?.wsl === true || system.data?.wsl_kind === 'wsl2'}
                              gpus={system.data?.gpus ?? []}
                              selection={selection}
                              onChoice={(choice) => updateSelection(s08Selection(choice))}
                            />
                          }
                        />
                      );
                    })}
                    {!showDetails && items.length > visibleRows(items, false).length ? (
                      <li className="border-t border-line px-4 py-2 text-xs text-ink-3" data-more-ok="">
                        {copy('ui.setup.check.more_ok', { count: items.length - visibleRows(items, false).length })}
                      </li>
                    ) : null}
                  </ul>
                </section>
              );
            })}
          </div>

          {speed && speed.bytes_per_s !== null ? (
            <p className="text-sm text-ink-2" data-speed="">
              {copy('ui.setup.check.speed')}{' '}
              <Measure kind="speed" text={formatRate(speed.bytes_per_s)} basis={`probe:${speed.host ?? 'network'}`} evidence={speed.evidence} />
            </p>
          ) : (
            <p className="text-sm text-ink-2" role="status" data-probe-failed="">
              {copy('ui.setup.check.probe_failed')}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" variant="ghost" pressed={showDetails} onClick={() => setShowDetails((v) => !v)}>
              {showDetails ? copy('ui.setup.check.hide_details') : copy('ui.setup.check.show_details')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                // Never throws, never rejects (N103): the person hears that it was copied, or, when the browser will not copy, is given the text to select.
                void copyToClipboard(JSON.stringify(doc.checks, null, 2)).then((ok) => {
                  setCopyFailed(!ok);
                  if (ok) toast(copy('ui.toast.copied'));
                });
              }}
            >
              {copy('ui.setup.check.copy_json')}
            </Button>
          </div>
          {copyFailed ? (
            <div className="space-y-1" role="status" data-copy-failed="">
              <p className="text-sm text-ink-2">{copy('ui.error.copy_failed')}</p>
              <textarea
                readOnly
                rows={6}
                aria-label={copy('ui.error.details_label')}
                className="control mono h-auto w-full resize-y py-2 text-xs"
                value={JSON.stringify(doc.checks, null, 2)}
                onFocus={(event) => event.currentTarget.select()}
              />
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <h2 className="flex items-center gap-2 text-md font-[600] text-ink" aria-live="polite" data-verdict={doc.worst}>
              <StatusPill kind={verdictKind} word={checkWord(doc.worst)} />
              <span>{doc.title}</span>
            </h2>
            <div className="flex flex-wrap items-center gap-3">
              <Button onClick={() => recheck.mutate(checks.map((c) => c.id))} loading={recheck.isPending}>
                {copy('ui.setup.check.recheck')}
              </Button>
              <Button variant="primary" onClick={goChoose} disabledReason={blockedWithoutWay ? copy('ui.setup.check.blocked_reason') : undefined}>
                {copy('ui.setup.check.continue')}
              </Button>
            </div>
          </div>
        </>
      )}

      <FolderDialog
        key={folder}
        open={folderOpen}
        onOpenChange={setFolderOpen}
        current={folder}
        onUse={(path) => {
          updateSelection({ prefix: path });
          setFolderOpen(false);
        }}
      />
      <SupportReportDialog open={report !== null} onOpenChange={(open) => !open && setReport(null)} text={report ?? ''} />
    </SetupFrame>
  );
}
