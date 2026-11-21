// The live cost line (UX_SPEC 2.8 "Plan loop", 8.8 "number tick-up", L8): what the choices made so far will cost, taken from the Plan the
// server computes after every edit. While the server is recomputing the last numbers stay, dimmed, with the word `Updating`: a number
// from the Plan before the edit is never shown as if it were the Plan after it. Numbers glide to their new value and are washed once;
// under reduced motion they step. An estimate keeps its evidence chip: it is never presented as a measurement.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Range } from '../../entities/units';
import { formatBytes, formatCount, useChangeFlash, useTween } from '../lib';
import { copy } from '../messages';
import { PreviewStrip, cn, type PreviewItem } from '../ui';
import { useWizard } from './hooks';
import { durationText } from './PriceTag';

function TimeValue({ range }: { range: Range }) {
  const low = useTween(range.low);
  const high = useTween(range.high);
  const flash = useChangeFlash(`${Math.round(range.low)}-${Math.round(range.high)}`);
  return (
    <span key={flash.key} className={cn('num', flash.className)}>
      {copy('plan.price.about')} {durationText({ low, high })}
    </span>
  );
}

function BytesValue({ bytes }: { bytes: number }) {
  const shown = useTween(bytes);
  const flash = useChangeFlash(bytes);
  return (
    <span key={flash.key} className={cn('num', flash.className)}>
      {formatBytes(shown)}
    </span>
  );
}

export function LivePreview({ className }: { className?: string }) {
  const { draft, planApi } = useWizard();
  const { plan, phase } = planApi;
  const estimates = plan?.estimates;
  const timeKey = estimates?.seconds ? `${Math.round(estimates.seconds.low)}-${Math.round(estimates.seconds.high)}` : '';

  // The polite announcement of a new estimate: once the Plan is current and the number moved, and not on every keystroke.
  const [announcement, setAnnouncement] = useState('');
  const last = useRef(timeKey);
  useEffect(() => {
    if (phase !== 'ready' || !estimates?.seconds || timeKey === last.current) return;
    // The first estimate of a visit is not news: it is read as the page is read. Only a change after it is announced.
    if (last.current === '') {
      last.current = timeKey;
      return;
    }
    const timer = window.setTimeout(() => {
      last.current = timeKey;
      if (estimates.seconds) setAnnouncement(copy('plan.settings.preview_announce', { time: durationText(estimates.seconds) }));
    }, 600);
    return () => window.clearTimeout(timer);
  }, [phase, timeKey, estimates?.seconds]);

  const items = useMemo<PreviewItem[]>(() => {
    if (!plan || !estimates) return [];
    const out: PreviewItem[] = [];
    if (estimates.seconds) out.push({ key: 'time', legend: copy('plan.settings.preview_time'), value: <TimeValue range={estimates.seconds} /> });
    if (estimates.vram_bytes != null) out.push({ key: 'vram', legend: copy('plan.settings.preview_vram'), value: <BytesValue bytes={estimates.vram_bytes} /> });
    if (typeof estimates.disk_bytes === 'number') out.push({ key: 'disk', legend: copy('plan.settings.preview_disk'), value: <BytesValue bytes={estimates.disk_bytes} />, secondary: true });
    if (plan.molecules) out.push({ key: 'molecules', legend: copy('plan.settings.preview_molecules'), value: <span className="num">{formatCount(plan.molecules.selected)}</span>, secondary: true });
    return out;
    // The values re-render themselves; the list changes with the plan.
  }, [plan, estimates]);

  let message: string | null = null;
  if (!draft) message = copy('plan.settings.preview_none');
  else if (!plan) message = phase === 'failed' ? copy('plan.settings.preview_failed') : copy('plan.frame.plan_computing');
  else if (items.length === 0 || !estimates?.seconds) message = items.length === 0 ? copy('plan.settings.preview_none') : null;

  return (
    <PreviewStrip
      label={copy('plan.settings.preview_label')}
      items={items}
      updating={phase === 'updating'}
      updatingText={copy('plan.settings.preview_updating')}
      message={message}
      evidence={estimates?.evidence ?? null}
      announcement={announcement}
      className={className}
    />
  );
}
