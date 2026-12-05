// The NA-TZ review (NaTzReview) wired to the wizard: the draft and the Plan from the store, the notice's own fixes applied as recorded settings edits (Ctrl+Z takes them
// back), and the undo of the whole answer. It draws nothing until the Plan has `na_tz`, so a step mounts it unconditionally.
import { copy } from '../messages';
import { useFixRunner } from '../shell';
import { settingMeta } from './changes';
import { useDecisionActions, useWizard } from './hooks';
import { NaTzReview } from './NaTzReview';
import { RETYPE_UNDO, retypeState, retypeText } from './natz';

export function NaTzPanel({ className }: { className?: string }) {
  const { draft, patch, planApi } = useWizard();
  const { applyFix } = useDecisionActions();
  const runFix = useFixRunner(applyFix);
  const undo = () =>
    patch(
      RETYPE_UNDO,
      settingMeta({ step: 'engines', id: 'molecules:retype', label: copy('plan.na_tz.setting'), from: retypeText(retypeState(planApi.plan, draft)), to: copy('plan.na_tz.state_none'), reset: true }),
    );
  return <NaTzReview plan={planApi.plan} draft={draft} onFix={(fix) => void runFix(fix)} onUndo={undo} className={className} />;
}
