// Policy (UX_SPEC 2.8): a Policy is named, saved in Settings, Policies, and pre-answers one class of Decision. The three classes
// it may answer are over-limit molecules, files prepared elsewhere and an engine that cannot honour a flexibility request.
// It never answers a rigid-body, cofactor, alignment-server, box or non-standard-residue Decision; there is no default
// policy and no silent one: a Policy that answered a Decision is printed wherever the Sentence is (`over-limit molecules:
// skipped and listed (your policy 'Triage')`).
import type { Decision, Policy as PolicyDoc } from '../api';
import { copy, copyCode } from '../messages';
import { Button, Tag, cn } from '../ui';
import { SoftLink } from './SoftLink';

export type PolicyClass = PolicyDoc['class'];

/** The classes a Policy may answer, and the answers each accepts: the contract's own enumeration (API_CONTRACT 7.9). */
export const POLICY_ANSWERS: Record<PolicyClass, readonly string[]> = {
  over_limit: ['skip_and_list', 'fail_visibly', 'pause_and_ask'],
  supplied_pdbqt: ['re_prepare_when_structure_else_ask'],
  engine_cannot_honour: ['run_with_change', 'skip_for_engine'],
};
export const POLICY_CLASSES = Object.keys(POLICY_ANSWERS) as PolicyClass[];

export const policyClassLabel = (klass: string): string => copyCode('ui', 'settings.policies.class', klass, undefined, klass);
export const policyAnswerLabel = (klass: string, answer: string): string => copyCode('plan', `policy.answer.${klass}`, answer, undefined, answer);

/** The Decision kinds a Policy class answers: the over-limit class also covers the sampled-audit remainder. */
const CLASS_OF_KIND: Partial<Record<Decision['kind'], PolicyClass>> = {
  over_limit: 'over_limit',
  over_limit_remainder: 'over_limit',
  supplied_pdbqt: 'supplied_pdbqt',
  engine_cannot_honour: 'engine_cannot_honour',
};

/** The line for a Decision a Policy answered: `{class}: {answer} (your policy ‘{name}’)`. */
export function policyAppliedText(applied: { decision_id: string; policy_name: string; option: string }, decisions: readonly Decision[]): string {
  const decision = decisions.find((d) => d.id === applied.decision_id);
  const klass = decision ? CLASS_OF_KIND[decision.kind] : undefined;
  const option = decision?.options.find((o) => o.id === applied.option);
  return copy('ui.run_banner.policy', { decision: klass ? policyClassLabel(klass) : (decision?.question ?? applied.decision_id), answer: option?.label ?? applied.option, policy: applied.policy_name });
}

export interface PolicyProps {
  policy: PolicyDoc;
  onEdit?: (policy: PolicyDoc) => void;
  onDelete?: (policy: PolicyDoc) => void;
  className?: string;
}

/** One saved Policy: its name, the class it answers, the answer it gives, and where it was used. */
export function Policy({ policy, onEdit, onDelete, className }: PolicyProps) {
  const used = policy.used_by ?? [];
  return (
    <li className={cn('space-y-2 rounded-2 border border-line-2 bg-surface-1 p-4', className)} data-policy={policy.id}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h3 className="text-md font-[600] text-ink">{policy.name}</h3>
          <p className="flex flex-wrap items-center gap-2 text-sm text-ink-2">
            <Tag>{policyClassLabel(policy.class)}</Tag>
            <span className="text-ink">{policyAnswerLabel(policy.class, policy.answer)}</span>
          </p>
          {policy.description ? <p className="text-sm text-ink-2">{policy.description}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onEdit ? (
            <Button size="sm" onClick={() => onEdit(policy)} aria-label={copy('plan.policy.edit_named', { name: policy.name })}>
              {copy('plan.policy.edit')}
            </Button>
          ) : null}
          {onDelete ? (
            <Button size="sm" variant="danger" onClick={() => onDelete(policy)} aria-label={copy('plan.policy.delete_named', { name: policy.name })}>
              {copy('plan.policy.delete')}
            </Button>
          ) : null}
        </div>
      </div>
      <p className="text-sm text-ink-3">
        {copy('ui.settings.policies.used', { count: used.length })}
        {used.length > 0 ? (
          <>
            {': '}
            {used.map((u, i) => (
              <span key={u.run_id}>
                {i > 0 ? ', ' : null}
                <SoftLink href={`/screens/${u.run_id}`}>{u.name}</SoftLink>
              </span>
            ))}
          </>
        ) : null}
      </p>
    </li>
  );
}
