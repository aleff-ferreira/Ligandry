// The offline state of UX_SPEC 2.9: features that need the internet are disabled with a reason and an alternative;
// at shell level the person is told once, with the time since the connection was last seen. "Work offline" is a
// declaration, not a measurement: while it is on the probe never runs and the banner says so (Settings, Privacy).
import { useQuery } from '@tanstack/react-query';
import { networkQuery } from '../../shared/api';
import { formatClock } from '../../shared/lib';
import { copy } from '../../shared/messages';

export function OfflineBanner({ enabled }: { enabled: boolean }) {
  const { data } = useQuery({ ...networkQuery(), enabled });
  if (!data) return null;
  const declared = data.work_offline === true;
  if (!declared && data.online !== false) return null;
  if (declared && import.meta.env.VITE_LIGANDRY_HOSTED === '1') {
    return (
      <output className="block border-b border-line bg-surface-2 px-[var(--gutter)] py-1 text-sm text-ink-2" data-state="offline">
        {copy('ui.hosted.offline')}
      </output>
    );
  }
  return (
    <output className="block border-b border-line bg-surface-2 px-[var(--gutter)] py-1 text-sm text-ink-2" data-state="offline">
      {declared ? copy('ui.state.offline_switch') : copy('ui.state.offline', { since: data.checked_at ? formatClock(data.checked_at) : '' })}
    </output>
  );
}
