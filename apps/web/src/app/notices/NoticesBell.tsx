// The notices centre (UX_SPEC 7.3): the bell collects what needs attention and outlives a page. Items come from
// GET /api/home/attention, the whole list of notices that are not snoozed (Home lists three and counts the rest, so the
// bell does not read Home's: its number and its list must be the same); each has a code, text and a fix; blocking items
// have no snooze; a snoozed item hides until its date; everything resolves itself when the underlying check passes (the
// list is server-computed, and the bell asks for it again whenever the status strip's count of notices changes).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { api, asAppError, attentionQuery, keys, statusQuery, unwrap } from '../../shared/api';
import { copy } from '../../shared/messages';
import { useFixRunner } from '../../shared/shell';
import { Banner, Button, IconButton, Popover, StatusPill, Tag } from '../../shared/ui';

export function NoticesBell({ enabled }: { enabled: boolean }) {
  const { data } = useQuery({ ...attentionQuery(), enabled });
  const status = useQuery({ ...statusQuery(false), enabled });          // the strip polls this; the bell only listens
  const queryClient = useQueryClient();
  const runFix = useFixRunner();
  const snooze = useMutation({
    mutationFn: async (id: string) => unwrap(await api.POST('/api/home/attention/{id}/snooze', { params: { path: { id } }, body: { days: 7 } })),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.home() }),
  });
  // A notice appears or resolves on the server: the strip's count moves, and the list is asked for again.
  const counted = status.data?.attention;
  const lastCount = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (counted === undefined) return;
    if (lastCount.current !== undefined && lastCount.current !== counted) void queryClient.invalidateQueries({ queryKey: keys.home() });
    lastCount.current = counted;
  }, [counted, queryClient]);
  const items = (data?.items ?? []).filter((a) => !a.snoozed_until || Date.parse(a.snoozed_until) <= Date.now());
  const count = items.length;
  const failure = snooze.isError ? asAppError(snooze.error) : null;
  return (
    <Popover
      label={copy('ui.notices.title')}
      // The whole list can be long: the popover keeps to the room the window has and scrolls inside it. Radix sets the
      // available-height property on the content while it is open; the fallback is the cap itself, for anywhere it is not set.
      className="max-h-[min(32rem,var(--radix-popover-content-available-height,32rem))] overflow-y-auto"
      trigger={
        <IconButton label={count ? copy('ui.topbar.notices_count', { count }) : copy('ui.topbar.notices')} variant="ghost" className="relative">
          <Bell size={18} />
          {count ? <span className="absolute -right-0.5 -top-0.5 min-w-4 rounded-pill bg-ink px-1 text-center text-[10px] font-[600] leading-4 text-canvas">{count}</span> : null}
        </IconButton>
      }
    >
      <h2 className="mb-2 text-md font-[600]">{copy('ui.notices.title')}</h2>
      {items.length === 0 ? (
        <p className="text-ink-2">{copy('ui.notices.empty')}</p>
      ) : (
        <ul className="space-y-3">
          {items.map((n) => (
            <li key={n.id} className="space-y-1 border-b border-line pb-3 last:border-0" data-notice={n.code}>
              <div className="flex items-center gap-2">
                <StatusPill kind={n.blocking ? 'blocker' : 'heads_up'} size={16} />
                <Tag>
                  <span className="mono">{n.code}</span>
                </Tag>
              </div>
              <p className="text-ink">{n.text}</p>
              <p className="text-xs text-ink-3">{copy('ui.notices.resolves')}</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="primary" onClick={() => runFix(n.fix)}>
                  {n.fix.label}
                </Button>
                {n.blocking ? (
                  <span className="self-center text-xs text-ink-3">{copy('ui.notices.blocking')}</span>
                ) : (
                  <Button size="sm" variant="ghost" onClick={() => snooze.mutate(n.id)} loading={snooze.isPending && snooze.variables === n.id}>
                    {copy('ui.action.snooze')}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {failure ? (
        <Banner className="mt-3" kind="failure" live="alert" title={copy('ui.notices.snooze_failed')} onDismiss={() => snooze.reset()}>
          {[failure.title, failure.cause_text].filter(Boolean).join(' ')}
        </Banner>
      ) : null}
    </Popover>
  );
}
