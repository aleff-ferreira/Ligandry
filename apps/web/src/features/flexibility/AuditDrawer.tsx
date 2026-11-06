// The per-molecule drawer of 5.6 (owner W7): a sheet addressed by `?ligand=` (so a link, Back and a reload all work) that
// shows the audit of one molecule, five tabs. The content is `FlexAuditPanel` of shared/chem, which the MOLECULE screen of a
// finished run shows in place too; this file only reads the audit (202 means the server is auditing it on demand) and turns
// the panel's requests into edits of the draft. A molecule that is not in this screen is a 404, never another molecule (6.4).
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { AppError, asAppError, keys, type Draft } from '../../shared/api';
import { FlexAuditPanel, type AuditChange, type AuditTab, type FlexAudit, type QualityBands } from '../../shared/chem';
import { copy } from '../../shared/messages';
import type { DraftChange } from '../../shared/plan';
import { Banner, Button, ErrorPanel, Sheet, Skeleton } from '../../shared/ui';
import { fetchAudit, postWhatIf } from './api';
import { freezeBond, setOption, unfreezeBond } from './draftChanges';
import type { SelectedEngine } from './model';
import { forLigand, understoodKey } from './understood';

type Mode = 'flexible' | 'custom' | 'rigid';

export interface AuditDrawerProps {
  planId: string;
  ligand: string | null;
  onClose: () => void;
  engines: readonly SelectedEngine[];
  bands: QualityBands | null;
  mode: Mode;
  draft: Draft | null;
  patch: (change: DraftChange) => void;
  canFreezeBond: boolean;
  expert: boolean;
  /** The Decision a blocking flag points at: the page scrolls to it. */
  onDecide: (decisionId: string) => void;
  onOpenAssistant: (ligand: string, engine: string) => void;
  onOpenRules: () => void;
  onGninaPdbqt: () => void;
  /** Flags read by the person, as `ligand|CODE:engine`. */
  understood: ReadonlySet<string>;
  onUnderstand: (key: string) => void;
  /** The screen exists (FX-11, U13): the audit is shown, no change is offered. */
  readOnly?: boolean;
}

export const auditKey = (planId: string, ligand: string) => [...keys.planLigandAudit(planId, ligand), 'drawer'] as const;

export function AuditDrawer({ planId, ligand, onClose, engines, bands, mode, draft, patch, canFreezeBond, expert, onDecide, onOpenAssistant, onOpenRules, onGninaPdbqt, understood, onUnderstand, readOnly = false }: AuditDrawerProps) {
  const [tab, setTab] = useState<AuditTab>('bonds');
  const [notice, setNotice] = useState<string | null>(null);
  const open = ligand !== null;
  const query = useQuery({
    queryKey: auditKey(planId, ligand ?? ''),
    queryFn: ({ signal }) => fetchAudit(planId, ligand as string, signal),
    enabled: open,
    retry: false,
    // After an edit the plan is new and the audit is read again: the same molecule's last audit stays until the new one arrives.
    placeholderData: (previous, previousQuery) => (previousQuery?.queryKey[4] === ligand ? previous : undefined),
  });
  const audit: FlexAudit | undefined = query.data;
  const limitInfo = useMemo(() => Object.fromEntries(engines.flatMap((e) => (e.limits ? [[e.id, { source: e.limits.source, checked_at: e.limits.checked_at, engine_version: e.limits.engine_version }]] : []))), [engines]);
  const selectedIds = useMemo(() => engines.map((e) => e.id), [engines]);

  const onChange = (change: AuditChange) => {
    if (!audit) return;
    setNotice(null);
    switch (change.kind) {
      case 'freeze_bond':
        return patch((d) => freezeBond(d, mode, audit, change.bond));
      case 'unfreeze_bond': {
        const next = unfreezeBond(draft, audit, change.bond);
        if (next) return patch(next);
        return setNotice(copy('flex.bonds.frozen_by_set_rule'));
      }
      case 'freeze_like':
        return undefined;
      case 'option':
        if (change.option === 'ring_opening') {
          onClose();
          return onOpenRules();
        }
        return patch(setOption(mode, change.option, change.value));
    }
  };

  const error = query.error ? asAppError(query.error) : null;
  const notFound = error instanceof AppError && error.status === 404;

  return (
    <Sheet open={open} onOpenChange={(o) => (o ? undefined : onClose())} title={ligand ? copy('flex.drawer.title', { name: ligand }) : copy('flex.audit.tabs')}>
      <div data-audit-drawer={ligand ?? ''}>
        {query.isPending && open ? <Skeleton lines={6} label={copy('flex.drawer.loading', { name: ligand ?? '' })} /> : null}
        {notFound ? (
          <Banner kind="info" title={copy('flex.drawer.not_found')}>
            <Button size="sm" onClick={onClose}>
              {copy('ui.action.close')}
            </Button>
          </Banner>
        ) : error ? (
          <ErrorPanel
            error={error}
            actions={
              <Button size="sm" onClick={() => void query.refetch()}>
                {copy('ui.action.try_again')}
              </Button>
            }
          />
        ) : null}
        {audit && ligand ? (
          <div className="space-y-4">
            {query.isFetching ? <p className="text-sm text-ink-2" role="status">{copy('flex.drawer.updating')}</p> : null}
            {notice ? <Banner kind="info" title={notice} onDismiss={() => setNotice(null)} /> : null}
            <FlexAuditPanel
              audit={audit}
              tab={tab}
              onTabChange={setTab}
              engines={selectedIds}
              bands={bands}
              limitInfo={limitInfo}
              canFreezeBond={canFreezeBond}
              expert={expert}
              readOnly={readOnly}
              onChange={onChange}
              whatIf={(body) => postWhatIf(planId, ligand, body)}
              onOpenAssistant={(engine) => onOpenAssistant(ligand, engine)}
              onUsePdbqtForGnina={engines.some((e) => e.id === 'gnina') ? onGninaPdbqt : undefined}
              onDecide={(id) => {
                onClose();
                onDecide(id);
              }}
              understood={forLigand(understood, ligand)}
              onUnderstand={(key) => onUnderstand(understoodKey(ligand, key))}
            />
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}
