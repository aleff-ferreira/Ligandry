// The smaller panels of NEW.FLEX (UX_SPEC 5.5, 4.5): the sampled-audit text with its no-preselection radio, the fixed `Not
// sampled` panel, and the short Chemistry panel. None of them holds a number or a rule of its own: the counts come from the
// Plan and the words from the catalogue.
import { copy, copyCode } from '../../shared/messages';
import type { Plan } from '../../shared/api';
import { WhyNot, planField } from '../../shared/plan';
import { ChoiceCardGroup, cn } from '../../shared/ui';
import { formatCount } from '../../shared/lib';
import type { SelectedEngine } from './model';

// The two answers the run carries out. A third, "pause the screen and ask me", was taken away: no run waits for a Decision (F257).
type Policy = 'skip_and_list' | 'fail_visibly';
const POLICIES: readonly { value: Policy; title: string; id: 'skip' | 'fail' }[] = [
  { value: 'skip_and_list', title: 'skip', id: 'skip' },
  { value: 'fail_visibly', title: 'fail', id: 'fail' },
];

export interface SampledAuditProps {
  plan: Plan;
  engines: readonly SelectedEngine[];
  /** The person's answer, or the plan's; null while nothing is chosen: no option is preselected (MD9, L5). */
  value: Policy | null;
  onChange: (value: Policy) => void;
  /** Why the choice cannot be changed now, in words. */
  disabledReason?: string;
}

/** `We checked a stratified sample of 500 of 16,212 molecules (seed 7). The rest are checked as they are prepared.` and the radio of 4.6. */
export function SampledAudit({ plan, engines, value, onChange, disabledReason }: SampledAuditProps) {
  const audit = plan.flexibility.audit;
  const limited = engines.find((e) => e.limits?.max_torsions !== null && e.limits?.max_torsions !== undefined);
  return (
    <section className="space-y-3 panel p-5" data-sampled-audit="" {...planField('flexibility', 'sampled')}>
      <h2 className="text-md font-[600] text-ink">{copy('flex.sampled.title')}</h2>
      <p className="text-ink" data-sampled-text="">
        {copy('plan.sampled.body', { audited: formatCount(audit.audited), of: formatCount(audit.of), seed: audit.seed ?? '' })}
      </p>
      <ChoiceCardGroup
        legend={copy('plan.over_limit_policy.question', { engine: limited?.name ?? '', limit: limited?.limits?.max_torsions ?? '' })}
        value={value}
        onChange={(v) => (disabledReason ? undefined : onChange(v as Policy))}
        options={POLICIES.map((p) => ({
          value: p.value,
          title: copyCode('plan', 'over_limit_policy', p.id),
          consequence: copyCode('flex', 'sampled', p.value),
          disabledReason,
        }))}
      />
      {value === null ? <WhyNot id="sampled-why" reason={copy('flex.sampled.required')} /> : <p className="text-sm text-ink-2">{copy('flex.sampled.saved')}</p>}
    </section>
  );
}

/** The panel that is fixed, never dismissable and never collapsed to nothing (5.5, FX-15). */
export function NotSampled() {
  return (
    <section className="space-y-2 rounded-3 border-2 border-line-2 bg-surface-1 p-5" data-not-sampled="" aria-labelledby="flex-not-sampled-title">
      <h2 id="flex-not-sampled-title" className="text-md font-[600] text-ink">
        {copy('flex.not_sampled.title')}
      </h2>
      <p className="text-ink">{copy('flex.not_sampled.body')}</p>
    </section>
  );
}

/** The short Chemistry panel of 4.5. The charge model is not shown: neither the Plan nor the options carry one (see INTEGRATION_NOTES). */
export function ChemistryPanel({ plan, className }: { plan: Plan; className?: string }) {
  const notice = (code: string) => plan.notices.find((n) => n.code === code);
  const protonation = notice('X-LIG-PROTONATION');
  const atomtype = notice('X-LIG-ATOMTYPE');
  const neutral = plan.molecules?.drawn_neutral ?? 0;
  return (
    <section className={cn('space-y-4 panel p-5', className)} data-chemistry="" {...planField('flexibility', 'chemistry')}>
      <h2 className="text-md font-[600] text-ink">{copy('flex.chem.title')}</h2>
      <dl className="space-y-4">
        <div data-chem-row="shape">
          <dt className="text-sm font-[600] text-ink">{copy('flex.chem.shape.title')}</dt>
          <dd className="text-sm text-ink-2">{copy('flex.chem.shape.text')}</dd>
        </div>
        <div data-chem-row="charge">
          <dt className="text-sm font-[600] text-ink">{copy('flex.chem.charge.title')}</dt>
          <dd className="space-y-1 text-sm text-ink-2">
            <p>{plan.molecules?.protonation_note || copy('flex.chem.charge.text')}</p>
            {protonation ? <p className="text-ink">{protonation.title}</p> : neutral > 0 ? <p className="text-ink">{copy('flex.chem.drawn_neutral', { count: neutral })}</p> : null}
            <a href={plan.draft_id ? '/protonation?draft=' + encodeURIComponent(plan.draft_id) : '/protonation'}>{copy('flex.chem.charge.ph')}</a>
          </dd>
        </div>
        <div data-chem-row="atomtype">
          <dt className="text-sm font-[600] text-ink">{copy('flex.chem.atomtype.title')}</dt>
          <dd className="text-sm text-ink-2">{atomtype ? atomtype.title : copy('flex.chem.atomtype.text')}</dd>
        </div>
      </dl>
    </section>
  );
}
