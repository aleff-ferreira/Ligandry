// The plan, in full, before anything is downloaded (UX_SPEC 3.6 Review, principle I-2): every part with its steps, sizes
// and times as ranges with an evidence chip, the four hard facts of a GPU-bound build, the sites contacted with their
// purpose on click, what will not be touched (always shown), the two optional boxes and the free space afterwards.
import { useState } from 'react';
import { formatBytes, formatDurationRange } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { Button, Checkbox, EvidenceChip, Tag } from '../../shared/ui';
import {
  fillNodes,
  type InstallPlan,
  type InstallPlanComponent,
  Measure,
  type SetupSelection,
} from '../../shared/system';

export interface ReviewPlanProps {
  plan: InstallPlan;
  options: SetupSelection['options'];
  onOptions: (next: Partial<SetupSelection['options']>) => void;
  /** The app-menu box is hidden on WSL (3.6). */
  wsl: boolean;
  /** Display names for part ids. */
  titles?: Record<string, string>;
}

function StepsList({ part }: { part: InstallPlanComponent }) {
  return (
    <ol className="space-y-1.5 border-t border-line pt-2 text-sm" data-steps={part.id}>
      {part.steps
        .filter((s) => s.applies)
        .map((s) => (
          <li key={s.index} className="space-y-0.5" data-step={s.index}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span>
                <span className="num text-ink-3">{s.index + 1}</span> <span className="font-[500] text-ink">{s.title}</span> <span className="text-ink-2">{s.why}</span>
              </span>
              <span className="num flex flex-wrap items-center gap-2 text-xs text-ink-3">
                {s.download_bytes !== null ? <span>{formatBytes(s.download_bytes)}</span> : null}
                {s.seconds ? <span>{formatDurationRange(s.seconds)}</span> : null}
                <EvidenceChip evidence={s.evidence} />
                {s.indeterminate ? <Tag>{copy('ui.progress.no_percentage')}</Tag> : null}
              </span>
            </div>
            {s.command ? <code className="mono block break-all text-xs text-ink-3">{s.command.join(' ')}</code> : null}
          </li>
        ))}
    </ol>
  );
}

function PartRow({ part, titles }: { part: InstallPlanComponent; titles: Record<string, string> }) {
  const [open, setOpen] = useState(false);
  const steps = part.steps.filter((s) => s.applies);
  const listId = `plan-steps-${part.id}`;
  return (
    <li className="space-y-2 rounded-2 border border-line-2 bg-surface-1 px-4 py-3" data-plan-component={part.id} data-status={part.status}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <p className="font-[500] text-ink">
            <span className="num text-ink-3">{part.index + 1}</span> {part.title}
          </p>
          <p className="text-sm text-ink-2">{part.why}</p>
        </div>
        <div className="num flex flex-wrap items-center gap-3 text-sm text-ink-2">
          <Measure kind="download" text={formatBytes(part.download_bytes)} basis={`plan:${part.id}:download_bytes`} evidence={part.evidence} what={copy('ui.setup.review.size_what', { part: part.title })} />
          <span>{copy('ui.setup.review.steps', { count: steps.length })}</span>
          {part.status === 'installed' ? <Tag>{copy('ui.setup.review.installed')}</Tag> : null}
          {part.status === 'deferred' ? <Tag>{copy('ui.setup.review.deferred')}</Tag> : null}
        </div>
      </div>
      {part.included_because.length > 0 ? <p className="text-xs text-ink-3">{copy('ui.setup.review.included_because', { because: part.included_because.map((id) => titles[id] ?? id).join(', ') })}</p> : null}
      {part.hardware_bound ? (
        <div className="space-y-1 rounded-2 border border-line-2 bg-surface-2 px-3 py-2 text-sm" data-hardware-bound="">
          <p className="font-[500] text-ink">{copy('ui.setup.review.hardware_title', { targets: part.hardware_bound.targets })}</p>
          <ul className="list-inside list-disc space-y-0.5 text-ink-2">
            {part.hardware_bound.facts.map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {steps.length > 0 ? (
        <div className="space-y-2">
          <Button size="sm" variant="ghost" aria-expanded={open} aria-controls={listId} onClick={() => setOpen((v) => !v)}>
            {open ? copy('ui.setup.review.hide_steps') : copy('ui.setup.review.show_steps')}
          </Button>
          {open ? (
            <div id={listId}>
              <StepsList part={part} />
            </div>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function ReviewPlan({ plan, options, onOptions, wsl, titles = {} }: ReviewPlanProps) {
  const [whyEach, setWhyEach] = useState(false);
  const totals = plan.totals;
  const mount = plan.disk.by_mount.find((m) => m.path === plan.prefix) ?? plan.disk.by_mount[0];
  const freeAfter = mount ? Math.max(0, mount.free_bytes - mount.required_bytes) : null;
  const download = <Measure kind="download" text={formatBytes(totals.download_bytes)} basis={`plan:${plan.plan_hash}:download_bytes`} evidence={totals.evidence} />;
  const disk = <Measure kind="disk" text={formatBytes(totals.disk_bytes)} basis={`plan:${plan.plan_hash}:disk_bytes`} />;
  const peak = <Measure kind="peak" text={formatBytes(totals.peak_bytes)} basis={`plan:${plan.plan_hash}:peak_bytes`} />;
  const time = totals.seconds ? <Measure kind="time" text={formatDurationRange(totals.seconds)} basis={`plan:${plan.plan_hash}:seconds`} evidence={totals.evidence} /> : null;

  return (
    <div className="space-y-5" data-review-plan="">
      <p className="flex flex-wrap items-baseline gap-x-1 text-md text-ink" data-summary="">
        {fillNodes(time ? copy('ui.setup.review.summary') : copy('ui.setup.review.summary_no_time'), { download, disk, peak, time })}
      </p>

      <ol className="space-y-3">
        {plan.components.map((part) => (
          <PartRow key={part.id} part={part} titles={titles} />
        ))}
      </ol>

      {plan.excluded.length > 0 ? (
        <section className="space-y-1 rounded-2 border border-dashed border-line-2 px-4 py-3" aria-label={copy('ui.setup.review.excluded')} data-excluded="">
          <h2 className="text-sm font-[600] text-ink">{copy('ui.setup.review.excluded')}</h2>
          <ul className="space-y-1 text-sm text-ink-2">
            {plan.excluded.map((e) => (
              <li key={e.id} data-excluded-part={e.id}>
                <span className="font-[500] text-ink">{titles[e.id] ?? e.id}</span> – {e.reason}
                {e.remote_possible ? <span> {copy('ui.setup.choose.remote_later')}.</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="space-y-2" aria-label={copy('ui.setup.review.sites')} data-sites="">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h2 className="text-sm font-[600] text-ink">{copy('ui.setup.review.sites')}</h2>
          <p className="text-sm text-ink-2">{plan.sites_offline || plan.hosts.length === 0 ? copy('ui.setup.review.sites_none') : plan.hosts.map((h) => h.host).join(', ')}</p>
          {plan.hosts.length > 0 ? (
            <Button size="sm" variant="ghost" aria-expanded={whyEach} onClick={() => setWhyEach((v) => !v)}>
              {copy('ui.setup.review.sites_why')}
            </Button>
          ) : null}
        </div>
        {whyEach ? (
          <ul className="space-y-1 text-sm text-ink-2">
            {plan.hosts.map((h) => (
              <li key={h.host}>
                <span className="mono text-ink">{h.host}</span> – {h.purpose}
              </li>
            ))}
          </ul>
        ) : null}
      </section>

      <section className="space-y-1" aria-label={copy('ui.setup.review.will_not_touch')} data-will-not-touch="">
        <h2 className="text-sm font-[600] text-ink">{copy('ui.setup.review.will_not_touch')}</h2>
        <ul className="list-inside list-disc space-y-0.5 text-sm text-ink-2">
          {plan.will_not_touch.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>

      <div className="space-y-2">
        <Checkbox label={copy('ui.setup.review.opt_link')} checked={options.link_command} onChange={(on) => onOptions({ link_command: on })} />
        {wsl ? null : <Checkbox label={copy('ui.setup.review.opt_menu')} checked={options.app_menu} onChange={(on) => onOptions({ app_menu: on })} />}
      </div>

      {freeAfter !== null ? (
        <p className="text-sm text-ink-2" data-free-after="">
          {fillNodes(copy('ui.setup.review.free_after'), { free: <Measure kind="free" text={formatBytes(freeAfter)} basis={`plan:${plan.plan_hash}:disk`} /> })}
        </p>
      ) : null}
    </div>
  );
}
