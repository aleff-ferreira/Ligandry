// Step 3 of a new study, always in view beside the form: what the study is, what it would take (the server's own estimate of the request as it stands, asked
// again a moment after each change) and the one button that starts it, or, on the hosted workstation, sends it for the operator's approval.
// @copy-sections: results.cabs
import { Check, Circle } from 'lucide-react';
import type { AppError, CabsCapabilities, JobEstimateDoc } from '../../shared/api';
import { EstimateCard } from '../../shared/estimate';
import { HOSTED, formatCount } from '../../shared/lib';
import { useShellSlots } from '../../shared/shell';
import { copy } from '../../shared/messages';
import { Button, ErrorPanel, Legend, Skeleton } from '../../shared/ui';
import { kindWord, missingInput, presetWord, readSequence, type CabsForm } from './model';

export interface ReviewState {
  data: JobEstimateDoc | undefined;
  /** Asked for and not answered yet. */
  loading: boolean;
  error: AppError | null;
}

export interface ReviewPanelProps {
  form: CabsForm;
  estimate: ReviewState;
  capabilities: CabsCapabilities | undefined;
  targetName: string | null;
  residues: number | null;
  onSubmit: () => void;
  submitting: boolean;
  submitError: AppError | null;
  /** Rendered in a sheet: the panel drops its own frame. */
  bare?: boolean;
}

function Row({ done, label, value }: { done: boolean; label: string; value: string }) {
  return (
    <li className="flex items-start gap-2.5 text-sm" data-review-row={done ? 'done' : 'open'}>
      <span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border border-line-2 text-ink" aria-hidden="true">
        {done ? <Check size={11} strokeWidth={3} /> : <Circle size={5} className="text-ink-3" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="legend block">{label}</span>
        <span className={done ? 'block break-words text-ink' : 'block text-ink-3'}>{value}</span>
      </span>
    </li>
  );
}

export function ReviewPanel({ form, estimate, capabilities, targetName, residues, onSubmit, submitting, submitError, bare = false }: ReviewPanelProps) {
  const missing = missingInput(form);
  const peptide = readSequence(form.sequence);
  const inputWords =
    form.kind === 'peptide'
      ? peptide.sequence
        ? copy('results.cabs.review.peptide_value', { sequence: peptide.sequence.length > 18 ? `${peptide.sequence.slice(0, 17)}…` : peptide.sequence, count: peptide.sequence.length, n: formatCount(peptide.sequence.length) })
        : copy('results.cabs.review.pending_peptide')
      : form.targetId && targetName
        ? `${targetName}${residues ? ` · ${copy('results.cabs.studio.residues', { count: residues, n: formatCount(residues) })}` : ''}${form.kind === 'dock' && peptide.sequence ? ` + ${peptide.sequence.length > 12 ? `${peptide.sequence.slice(0, 11)}…` : peptide.sequence}` : ''}`
        : copy('results.cabs.review.pending_target');
  const ready = capabilities?.ready === true;
  const reason = !ready
    ? (capabilities?.reason?.title ?? copy('results.cabs.studio.not_ready'))
    : missing === 'target'
      ? copy('results.cabs.review.need_target')
      : missing === 'sequence'
        ? copy('results.cabs.review.need_sequence')
        : missing === 'peptide_problem'
          ? copy('results.cabs.review.need_peptide_fix')
          : undefined;
  const session = useShellSlots((s) => s.hosted);
  const approval = HOSTED && session?.operator !== true && session?.approval !== false;
  const submitLabel = approval ? copy('results.cabs.new.submit_hosted') : copy('results.cabs.new.start');
  return (
    <section aria-labelledby="cabs-review-title" className={bare ? 'space-y-4' : 'panel space-y-4 p-4'} data-cabs-review="">
      <div className="space-y-1">
        <Legend as="p">{copy('results.cabs.review.legend')}</Legend>
        <h2 id="cabs-review-title" className="font-display text-lg font-medium tracking-[-0.01em] text-ink">
          {copy('results.cabs.review.title')}
        </h2>
      </div>
      <ul className="space-y-3">
        <Row done label={copy('results.cabs.review.study')} value={`${kindWord(form.kind)} · ${presetWord(form.preset)}`} />
        <Row done={missing !== 'target' && missing !== 'sequence' && missing !== 'peptide_problem'} label={copy('results.cabs.review.input')} value={inputWords} />
      </ul>

      {missing ? (
        <div className="panel-well p-4 text-sm text-ink-2" data-cabs-estimate-wait="">
          {missing === 'target' ? copy('results.cabs.review.wait_target') : missing === 'sequence' ? copy('results.cabs.review.wait_sequence') : copy('results.cabs.review.wait_fix')}
        </div>
      ) : estimate.error ? (
        <ErrorPanel error={estimate.error} />
      ) : estimate.data ? (
        <div className={estimate.loading ? 'opacity-60 transition-opacity' : 'transition-opacity'} aria-busy={estimate.loading || undefined} data-cabs-estimate="">
          <EstimateCard estimate={estimate.data} variant="compact" heading={copy('results.cabs.review.estimate_heading')} />
        </div>
      ) : (
        <Skeleton lines={5} label={copy('results.cabs.review.estimating')} />
      )}

      {submitError ? <ErrorPanel error={submitError} /> : null}
      <Button variant="primary" className="w-full" loading={submitting} disabledReason={reason} onClick={onSubmit} data-cabs-submit="">
        {submitLabel}
      </Button>
      {approval ? <p className="text-xs text-ink-3">{copy('results.cabs.review.hosted_note')}</p> : null}
    </section>
  );
}
