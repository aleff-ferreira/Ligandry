// One notice of a Plan (UX_SPEC 4.8): its severity as shape plus word, the title, why and what it affects, the engine's own
// words when it quotes one, the evidence chip and the fixes as buttons. The same row serves the Decision inbox, the Review's
// Needs-you and Heads-up lists and the engine cards, so a notice looks the same wherever it is raised.
// @copy-sections: plan.notice   (the four words of this row; the run and molecule pages show notices without loading the Plan)
import type { Fix, Notice } from '../api';
import { formatCount } from '../lib';
import { copy } from '../messages';
import { Button, EvidenceChip, StatusPill, cn } from '../ui';

/** The notice as the server sends it: `count` (molecules it groups) and `ligands` (the first names, at most fifty) are not in the generated schema yet. */
type NoticeWithMolecules = Notice & { count?: number | null; ligands?: string[] | null };

/** How many molecule names a notice prints; the rest is a count. */
const NAMES_SHOWN = 5;

export interface NoticeRowProps {
  notice: Notice;
  onFix?: (fix: Fix) => void;
  /** A heads-up may be acknowledged with a visible `I understand`; a flag that attaches to a molecule is hidden for this session only (I13). */
  onAcknowledge?: (notice: Notice) => void;
  /** How many notices of the same cause this row stands for (Heads-ups are grouped by cause, 4.6). */
  count?: number;
  className?: string;
}

export function NoticeRow({ notice, onFix, onAcknowledge, count = 1, className }: NoticeRowProps) {
  // The molecules it is about, by name: a person answers a notice about molecules by seeing which ones (F330).
  const named = (notice as NoticeWithMolecules).ligands ?? [];
  const molecules = Math.max((notice as NoticeWithMolecules).count ?? 0, named.length);
  const names = named.slice(0, NAMES_SHOWN).join(', ');
  return (
    <li className={cn('space-y-1 rounded-2 border border-line-2 bg-surface-1 px-4 py-3', className)} data-notice={notice.code} data-severity={notice.severity}>
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill kind={notice.severity} />
        <span className="font-[500] text-ink">{notice.title}</span>
        {count > 1 ? <span className="num rounded-1 border border-line-2 px-1.5 text-xs text-ink-2">{copy('plan.notice.count', { count, n: formatCount(count) })}</span> : null}
        {notice.evidence ? <EvidenceChip evidence={notice.evidence} /> : null}
      </div>
      {notice.cause ? <p className="text-sm text-ink-2">{notice.cause}</p> : null}
      {notice.effect ? <p className="text-sm text-ink-2">{notice.effect}</p> : null}
      {named.length > 0 ? (
        <p className="text-xs text-ink-3" data-notice-ligands="">
          {molecules > NAMES_SHOWN ? copy('plan.notice.molecules_more', { names, more: formatCount(molecules - NAMES_SHOWN) }) : copy('plan.notice.molecules', { names })}
        </p>
      ) : null}
      {notice.raw ? (
        <blockquote className="mono rounded-1 border-l-2 border-line-2 bg-inset p-2 text-xs text-ink-2">
          <span className="block text-ink-3">{copy('ui.error.engine_quote')}</span>
          {notice.raw}
        </blockquote>
      ) : null}
      {(onFix && notice.fixes.length > 0) || onAcknowledge ? (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          {onFix
            ? notice.fixes.map((fix) => (
                <Button key={fix.id} size="sm" onClick={() => onFix(fix)}>
                  {fix.label}
                </Button>
              ))
            : null}
          {onAcknowledge ? (
            <Button size="sm" variant="ghost" onClick={() => onAcknowledge(notice)}>
              {copy('plan.notice.understand')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}
