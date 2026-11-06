// The common frame of the six Setup screens (UX_SPEC 3.6): outside the shell (no rail), a five-step header (Check,
// Choose, Review, Install, Test), the margin note in Guided layout, and a footer with the equivalent command and Save
// plan as components.lock. Back always works until Install starts; each page brings its own Back.
import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { copy, copyCode } from '../../shared/messages';
import { useUiStore } from '../../shared/shell';
import { CommandPreview, WRAP_LABELS } from '../../shared/system';
import { Stepper } from '../../shared/ui';

export type SetupStepId = 'check' | 'choose' | 'review' | 'install' | 'test' | 'done';

const STEP_ORDER: readonly SetupStepId[] = ['check', 'choose', 'review', 'install', 'test'];

export interface SetupFrameProps {
  step: SetupStepId;
  /** The screen id of A.4 (`SETUP.CHECK`), kept for assistive technology and the route map test. */
  screen: string;
  title: string;
  children: ReactNode;
  /** The equivalent terminal command, from the plan the server computed. */
  command?: string | null;
  onSaveLock?: () => void;
  lockBusy?: boolean;
  lockSaved?: boolean;
  lockDisabledReason?: string;
}

export function SetupFrame({ step, screen, title, children, command, onSaveLock, lockBusy, lockSaved, lockDisabledReason }: SetupFrameProps) {
  const layout = useUiStore((s) => s.appearance.layout);
  const marginOpen = useUiStore((s) => s.marginOpen);
  const currentIdx = STEP_ORDER.indexOf(step);
  const allDone = step === 'done';
  const steps = STEP_ORDER.map((id, idx) => ({
    id,
    label: copyCode('ui', 'setup.step', id),
    href: `/setup/${id}`,
    status: (allDone || idx < currentIdx ? 'done' : idx === currentIdx ? 'current' : 'todo') as 'done' | 'current' | 'todo',
  }));
  const showMargin = layout === 'guided' && marginOpen;

  return (
    <main id="main" className="panel-scroll h-full w-full bg-canvas" data-setup-step={step}>
      <div className={`content-gutter mx-auto w-full py-8 ${showMargin ? 'max-w-[calc(var(--layout-wizard-column)+var(--layout-margin-rail)+var(--s-7)+2*var(--gutter))] lg:grid lg:grid-cols-[minmax(0,1fr)_var(--layout-margin-rail)] lg:gap-8' : 'max-w-[calc(var(--layout-wizard-column)+2*var(--gutter))]'}`}>
        <div className={`min-w-0 space-y-6 ${WRAP_LABELS}`}>
          <header className="flex flex-wrap items-center justify-between gap-4 border-b border-line pb-4">
            <div className="flex items-center gap-3">
              <span className="text-lg font-[600] text-ink">{copy('ui.app.name')}</span>
              <span className="sr-only">{screen}</span>
            </div>
            <Link to="/" className="text-sm text-ink-2 no-underline hover:underline">
              {copy('ui.action.go_home')}
            </Link>
          </header>
          <Stepper label={copy('ui.setup.stepper_label')} steps={steps} current={allDone ? '' : step} />
          <section aria-labelledby="setup-step-title" className="space-y-6">
            <h1 id="setup-step-title" className="text-2xl font-[600] text-ink">
              {title}
            </h1>
            {children}
          </section>
          {command ? <CommandPreview command={command} onSaveLock={onSaveLock} lockBusy={lockBusy} lockSaved={lockSaved} lockDisabledReason={lockDisabledReason} className="border-t border-line pt-4" /> : null}
        </div>
        {showMargin ? (
          <aside aria-label={copy('ui.margin.label')} className="mt-6 space-y-2 self-start rounded-2 border border-line-2 bg-surface-1 p-4 lg:mt-0" data-margin="">
            <h2 className="text-sm font-[600] text-ink">{copy('ui.margin.about')}</h2>
            <p className="text-sm text-ink-2">{copyCode('ui', 'setup.about', step)}</p>
          </aside>
        ) : null}
      </div>
    </main>
  );
}
