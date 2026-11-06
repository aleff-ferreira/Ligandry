// The checklist behind "Customise components" (UX_SPEC 3.6 Choose): grouped Core, Engines, Preparation, Runtime,
// Backends, Extras. Each row has a checkbox, a plain name, one sentence of purpose, two sizes (download and disk), what
// it works with on this computer, what it needs and what needs it, and the time at the measured speed. Ticking a part
// ticks what it cannot start without and says why; unticking it offers to remove them too. What is ticked comes from
// the plan the server computed (L11), never from a rule in this file.
import { formatBytes, formatDurationRange, formatMegabytes } from '../../shared/lib';
import { copy, copyCode } from '../../shared/messages';
import type { ComponentDoc, InstallPlan } from '../../shared/api';
import { Button, Checkbox, EvidenceChip, StatusPill } from '../../shared/ui';

const GROUPS: ComponentDoc['group'][] = ['core', 'engine', 'prep', 'runtime', 'backend', 'extra'];

export interface ChooseComponentsProps {
  components: ComponentDoc[];
  plan: InstallPlan | null;
  /** The parts the person added explicitly, so a part another one pulled in is told apart from one they ticked. */
  explicit: readonly string[];
  onToggle: (id: string, on: boolean) => void;
  /** After unticking a part: the parts only it needed, kept until the person says otherwise. */
  offer: { parent: string; children: string[] } | null;
  onOffer: (alsoRemove: boolean) => void;
}

/** The server's own reason a part was added: the dependency record of the part that needs it (`GNINA cannot start without it`). */
function whyPulledIn(components: ComponentDoc[], id: string, parents: string[]): string | null {
  for (const parent of components.filter((p) => parents.includes(p.id))) {
    const dependency = (parent.dependencies ?? []).find((d) => d && typeof d === 'object' && d.id === id && d.applies);
    if (dependency?.because) return dependency.because;
  }
  return null;
}

function sizeParts(c: ComponentDoc): { download: string; disk: string } {
  if (c.sizes) return { download: formatBytes(c.sizes.download_bytes), disk: formatBytes(c.sizes.disk_bytes) };
  return { download: formatMegabytes(c.size_mb), disk: copy('ui.setup.choose.size_unknown') };
}

export function ChooseComponents({ components, plan, explicit, onToggle, offer, onOffer }: ChooseComponentsProps) {
  const titles = Object.fromEntries(components.map((c) => [c.id, c.title ?? c.name]));
  const planned = new Map((plan?.components ?? []).map((c) => [c.id, c]));
  const name = (id: string) => titles[id] ?? id;

  return (
    <div className="space-y-5" data-choose-components="">
      {GROUPS.map((group) => {
        const rows = components.filter((c) => c.group === group);
        if (rows.length === 0) return null;
        return (
          <section key={group} aria-labelledby={`choose-group-${group}`} className="space-y-2">
            <h3 id={`choose-group-${group}`} className="text-sm font-[600] text-ink">
              {copyCode('ui', 'setup.choose.group', group)}
            </h3>
            <ul className="space-y-2">
              {rows.map((c) => {
                const inPlan = planned.get(c.id);
                const installed = c.installed || inPlan?.status === 'installed';
                const checked = installed || inPlan?.status === 'planned';
                const rating = c.rating?.status ?? (c.status === 'unavailable' ? 'unavailable' : c.status === 'caveats' ? 'caveats' : 'ok');
                const unavailable = rating === 'unavailable';
                const because = (inPlan?.included_because ?? []).filter((id) => id !== c.id);
                const pulledIn = checked && !installed && because.length > 0 && !explicit.includes(c.id);
                const sizes = sizeParts(c);
                const needs = (c.dependencies ?? []).filter((d) => d.applies);
                const needed = c.dependants ?? [];
                const time = c.time?.seconds ?? inPlan?.seconds ?? null;
                const reason = [...(c.requirements_status?.missing ?? []).map((m) => m.what), ...(c.rating?.notes ?? []), ...(unavailable ? (c.reasons ?? []) : [])][0] ?? c.reasons?.[0];
                const disabledReason = installed
                  ? copy('ui.setup.choose.installed_reason')
                  : unavailable
                    ? reason || copy('ui.status.not_available')
                    : pulledIn
                      ? copy('ui.setup.choose.needed_reason', { parent: name(because[0] ?? '') })
                      : undefined;
                return (
                  <li key={c.id} className="space-y-1 rounded-2 border border-line-2 bg-surface-1 px-4 py-3" data-component={c.id} data-checked={checked ? 'true' : 'false'} data-rating={rating}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <Checkbox
                        className="min-w-0 flex-1"
                        label={<span className="font-[500] text-ink">{name(c.id)}</span>}
                        help={
                          <span className="block space-y-0.5">
                            <span className="block">{c.why ?? c.description}</span>
                            <span className="num block text-xs text-ink-3" data-sizes="">
                              {copy('ui.setup.choose.row_sizes', { download: sizes.download, disk: sizes.disk })}
                            </span>
                          </span>
                        }
                        checked={checked}
                        disabledReason={disabledReason}
                        onChange={(on) => onToggle(c.id, on)}
                      />
                      <StatusPill
                        kind={unavailable ? 'blocker' : rating === 'caveats' ? 'info' : 'ok'}
                        word={unavailable ? copy('ui.setup.choose.cannot_run') : rating === 'caveats' ? copy('ui.setup.choose.works_note') : copy('ui.setup.choose.works_here')}
                      />
                    </div>
                    <div className="space-y-0.5 pl-7 text-xs text-ink-3">
                      {pulledIn ? <p data-added-because="">{copy('ui.setup.choose.added_because', { because: whyPulledIn(components, c.id, because) ?? because.map(name).join(', ') })}</p> : null}
                      {unavailable && c.remote_possible ? <p>{copy('ui.setup.choose.remote_later')}</p> : null}
                      {needs.length > 0 ? <p>{copy('ui.setup.choose.needs', { list: needs.map((d) => name(d.id)).join(', ') })}</p> : null}
                      {needed.length > 0 ? <p>{copy('ui.setup.choose.needed_by', { list: needed.map(name).join(', ') })}</p> : null}
                      <p className="flex flex-wrap items-center gap-1">
                        {time ? copy('ui.setup.choose.time', { time: formatDurationRange(time) }) : copy('ui.setup.choose.time', { time: copy('engines.card.speed_none') })}
                        {c.time?.evidence ? <EvidenceChip evidence={c.time.evidence} /> : null}
                      </p>
                    </div>
                    {offer && offer.parent === c.id ? (
                      <div className="ml-7 mt-2 space-y-2 rounded-2 border border-line-2 bg-surface-2 px-3 py-2" role="group" aria-label={copy('ui.setup.choose.offer_label')} data-offer={c.id}>
                        <p className="text-sm text-ink">{offer.children.length === 1 ? copyCode('ui', 'setup.choose.also_remove', offer.children[0] ?? '', { component: name(offer.children[0] ?? '') }, copy('ui.setup.choose.also_remove_other', { component: name(offer.children[0] ?? '') })) : copy('ui.setup.choose.also_remove_many', { list: offer.children.map(name).join(', ') })}</p>
                        <div className="flex flex-wrap gap-2">
                          <Button size="sm" onClick={() => onOffer(true)}>{copy('ui.setup.choose.also_remove_yes')}</Button>
                          <Button size="sm" onClick={() => onOffer(false)}>{copy('ui.setup.choose.also_remove_no')}</Button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
