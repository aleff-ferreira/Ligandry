// Running a `Fix` from anywhere in the interface (API_CONTRACT 1.2, UX_SPEC 9.4 principle 5: every error has a next
// step). A fix is data: the server names the kind, the label and the target, and the browser only carries it out.
// `apply` patches a draft, which only the owning feature can do, so the caller passes `onApply`.
import { useNavigate } from '@tanstack/react-router';
import { NEW_WIZARD_STEPS } from '../../entities/plan';
import type { Fix } from '../api';
import { copy } from '../messages';
import { copyToClipboard, useToast } from '../ui';

export type FixResult = 'navigated' | 'copied' | 'applied' | 'opened' | 'downloaded' | 'unhandled';

/** The sections of the interface the server may name without a slash, beside the steps of the new-screen wizard (the message catalogue's fixes do). */
const SECTIONS: ReadonlyMap<string, string> = new Map([
  ['doctor', '/doctor'],
  ['setup', '/setup'],
  ['targets', '/targets'],
]);

/** A `link` fix whose target starts with this is a file of this server (the list of skipped entries of a molecule set), which the browser downloads. */
export const DOWNLOAD_PREFIX = '/api/';

const underApi = (to: string): boolean => to === DOWNLOAD_PREFIX.slice(0, -1) || to.startsWith(DOWNLOAD_PREFIX);

/**
 * Where a `navigate` fix goes (API_CONTRACT 1.2): an interface route (`/engines/vina`) as it is, or a bare name the interface knows, a step of
 * the new-screen wizard (`molecules`) or a section (`doctor`). The Plan's own notices name the step: TanStack Router reads a path without a leading
 * slash as relative to the page the person is on, so "Choose a protein" on the Review went to /screens/new/review/target, a route nothing defines.
 * `engines` is the Engines step of the wizard; the engines manager is the route `/engines`. Anything else is not followed (`null`): an external
 * address, a file of the API, a protocol-relative address, a name nobody knows.
 */
export function fixRoute(to: string): string | null {
  if (to.startsWith('/')) return to.startsWith('//') || underApi(to) ? null : to;
  const step = NEW_WIZARD_STEPS.find((s) => s.id === to);
  if (step) return step.href;
  return SECTIONS.get(to) ?? null;
}

/** What a `link` fix opens: a route as for `navigate`, an address in a new tab, or a file of this server to download. */
export type LinkTarget = { kind: 'route'; route: string } | { kind: 'external'; href: string } | { kind: 'download'; href: string };

/**
 * Where a `link` fix goes (API_CONTRACT 1.2). A route or a bare name goes where `fixRoute` says; an absolute http or https address is another page
 * (E_ORIGIN: "Open Ligandry at its own address") and opens in a new tab; a path under `/api/` is a file of this server and is downloaded. A script,
 * data or file address, a protocol-relative one and a name nobody knows are not followed (`null`).
 */
export function linkTarget(to: string): LinkTarget | null {
  if (to.startsWith(DOWNLOAD_PREFIX)) return { kind: 'download', href: to };
  const route = fixRoute(to);
  if (route) return { kind: 'route', route };
  try {
    const url = new URL(to);
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname) return { kind: 'external', href: url.href };
  } catch {
    // Not an address: nothing to open.
  }
  return null;
}

/** The browser's own download of a file of this server: the session cookie goes with it, and the server's Content-Disposition names the file. */
function startDownload(href: string): void {
  const link = document.createElement('a');
  link.href = href;
  link.download = '';
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function useFixRunner(onApply?: (fix: Fix) => void): (fix: Fix) => FixResult {
  const navigate = useNavigate();
  const toast = useToast();
  return (fix) => {
    switch (fix.kind) {
      case 'navigate': {
        const route = fix.to ? fixRoute(fix.to) : null;
        if (route) {
          void navigate({ to: route as never });
          return 'navigated';
        }
        return 'unhandled';
      }
      case 'link': {
        const target = fix.to ? linkTarget(fix.to) : null;
        if (!target) return 'unhandled';
        if (target.kind === 'route') {
          void navigate({ to: target.route as never });
          return 'navigated';
        }
        if (target.kind === 'external') {
          window.open(target.href, '_blank', 'noopener,noreferrer');
          return 'opened';
        }
        startDownload(target.href);
        return 'downloaded';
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
