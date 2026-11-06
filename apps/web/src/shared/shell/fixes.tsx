// Running a `Fix` from anywhere in the interface (API_CONTRACT 1.2, UX_SPEC 9.4 principle 5: every error has a next
// step). A fix is data: the server names the kind, the label and the target, and the browser only carries it out.
// `apply` patches a draft, which only the owning feature can do, so the caller passes `onApply`.
import { useNavigate } from '@tanstack/react-router';
import type { Fix } from '../api';
import { copy } from '../messages';
import { useToast } from '../ui';

export type FixResult = 'navigated' | 'copied' | 'applied' | 'unhandled';

export function useFixRunner(onApply?: (fix: Fix) => void): (fix: Fix) => FixResult {
  const navigate = useNavigate();
  const toast = useToast();
  return (fix) => {
    switch (fix.kind) {
      case 'navigate':
      case 'link':
        if (fix.to) {
          void navigate({ to: fix.to as never });
          return 'navigated';
        }
        return 'unhandled';
      case 'command':
        if (fix.command) {
          void navigator.clipboard.writeText(fix.command.text).then(() => toast(copy('ui.toast.copied')));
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
