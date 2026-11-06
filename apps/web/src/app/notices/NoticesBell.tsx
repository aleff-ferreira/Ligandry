// The notices centre (UX_SPEC 7.3): the bell collects what needs attention and outlives a page. Items come from the
// attention list of GET /api/home; each has a code, text and a fix; blocking items have no snooze; a snoozed item
// hides until its date; everything resolves itself when the underlying check passes (the list is server-computed).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell } from 'lucide-react';
import { api, homeQuery, keys } from '../../shared/api';
import { formatAbsolute } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useFixRunner } from '../../shared/shell';
import { Button, IconButton, Popover, StatusPill, Tag } from '../../shared/ui';

export function NoticesBell({ enabled }: { enabled: boolean }) {
  const { data } = useQuery({ ...homeQuery(), enabled });
  const queryClient = useQueryClient();
  const runFix = useFixRunner();
  const snooze = useMutation({
    mutationFn: (id: string) => api.POST('/api/home/attention/{id}/snooze', { params: { path: { id } }, body: { days: 7 } }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: keys.home() }),
  });
  const items = (data?.attention ?? []).filter((a) => !a.snoozed_until || Date.parse(a.snoozed_until) < Date.now());
  const count = items.length + (data?.attention_more ?? 0);
  return (
    <Popover
      label={copy('ui.notices.title')}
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
                  <Button size="sm" variant="ghost" onClick={() => snooze.mutate(n.id)} title={n.snoozed_until ? copy('ui.notices.snoozed', { until: formatAbsolute(n.snoozed_until) }) : undefined}>
                    {copy('ui.action.snooze')}
                  </Button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </Popover>
  );
}
