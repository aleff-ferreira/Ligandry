// Running a `Fix` from anywhere in the interface (API_CONTRACT 1.2, UX_SPEC 9.4 principle 5: every error has a next
// step). A fix is data: the server names the kind, the label and the target, and the browser only carries it out.
// `apply` patches a draft, which only the owning feature can do, so the caller passes `onApply`.
import { useNavigate } from '@tanstack/react-router';
import { NEW_WIZARD_STEPS } from '../../entities/plan';
import type { Fix } from '../api';
import { copy } from '../messages';
import { copyToClipboard, useToast } from '../ui';

export type FixResult = 'navigated' | 'copied' | 'applied' | 'unhandled';

/** The sections of the interface the server may name without a slash, beside the steps of the new-screen wizard (the message catalogue's fixes do). */
const SECTIONS: ReadonlyMap<string, string> = new Map([
  ['doctor', '/doctor'],
  ['setup', '/setup'],
  ['targets', '/targets'],
]);

/**
 * Where a `navigate` or `link` fix goes (API_CONTRACT 1.2): an interface route (`/engines/vina`) as it is, or a bare name the interface knows, a step of
 * the new-screen wizard (`molecules`) or a section (`doctor`). The Plan's own notices name the step: TanStack Router reads a path without a leading
 * slash as relative to the page the person is on, so "Choose a protein" on the Review went to /screens/new/review/target, a route nothing defines.
 * Anything else is not followed (`null`): an external address, a protocol-relative one, a name nobody knows.
 */
export function fixRoute(to: string): string | null {
  if (to.startsWith('/')) return to.startsWith('//') ? null : to;
  const step = NEW_WIZARD_STEPS.find((s) => s.id === to);
  if (step) return step.href;
  return SECTIONS.get(to) ?? null;
}

export function useFixRunner(onApply?: (fix: Fix) => void): (fix: Fix) => FixResult {
  const navigate = useNavigate();
  const toast = useToast();
  return (fix) => {
    switch (fix.kind) {
      case 'navigate':
      case 'link': {
        const route = fix.to ? fixRoute(fix.to) : null;
        if (route) {
          void navigate({ to: route as never });
          return 'navigated';
        }
        return 'unhandled';
      }
      case 'command':
        if (fix.command) {
          const text = fix.command.text;
          // copyToClipboard never throws and never rejects. When the browser will not copy, the message carries the command itself, so it can be copied by hand:
          // a toast is for success (2.9), but a button that says nothing is worse, and a fix has no panel of its own to show it in.
          void copyToClipboard(text).then((ok) => toast(ok ? copy('ui.toast.copied') : copy('ui.toast.copy_failed', { text })));
          return 'copied';
        }
        return 'unhandled';
      case 'install':
      case 'recheck':
        void navigate({ to: (fix.component ? `/engines/${fix.component}` : '/setup/check') as never });
        return 'navigated';
      case 'retry':
        void navigate({ to: '/doctor' as never });
        return 'navigated';
      case 'apply':
        if (onApply) {
          onApply(fix);
          return 'applied';
        }
        return 'unhandled';
      default:
        return 'unhandled';
    }
  };
}
