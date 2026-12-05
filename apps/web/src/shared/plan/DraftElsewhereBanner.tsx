// What the wizard says when the address names a draft that cannot be edited here (UX_SPEC 2.8): the draft started a screen (it is kept read-only beside the screen) or it is
// not there. Without it the step showed an empty setup as if the screen had never been set up, and the first edit made a different draft while the address still named
// the old one (Back from a screen's page lands here). The banner goes when the first edit makes the draft that the work goes into.
import { copy } from '../messages';
import { Banner, Button } from '../ui';
import { useDraftElsewhere } from './hooks';
import { SoftLink } from './SoftLink';

export function DraftElsewhereBanner() {
  const elsewhere = useDraftElsewhere();
  if (!elsewhere) return null;
  const started = elsewhere.kind === 'started';
  return (
    <Banner
      kind="heads_up"
      live="status"
      title={started ? copy('plan.draft.started.title') : copy('plan.draft.missing.title')}
      actions={
        <SoftLink href={started && elsewhere.runId ? `/screens/${elsewhere.runId}` : '/screens'} className="no-underline">
          <Button size="sm">{started && elsewhere.runId ? copy('plan.draft.started.open') : copy('plan.draft.missing.list')}</Button>
        </SoftLink>
      }
    >
      <span data-draft-elsewhere={elsewhere.kind}>{started ? copy('plan.draft.started.body') : copy('plan.draft.missing.body')}</span>
    </Banner>
  );
}
