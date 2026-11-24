// Navigation inside the application when there is a router, and an ordinary page load when there is not (the gallery, the
// component tests). One place, so a link of the journey never reloads the page just because it was drawn outside the router.
import { useRouter } from '@tanstack/react-router';
import { useCallback } from 'react';
import { wizard } from './store';

const isWizardPath = (path: string) => path === '/screens/new' || path.startsWith('/screens/new/');

export function useGo(): (href: string, hash?: string) => void {
  const router = useRouter({ warn: false });
  return useCallback(
    (href, hash) => {
      const from = router?.state.location.pathname ?? window.location.pathname;
      const draftId = isWizardPath(from) && isWizardPath(href) && !href.includes('?')
        ? wizard.getState().draftId
        : null;
      const search = draftId ? { draft: draftId } : undefined;
      if (router) {
        void router.navigate({ to: href as never, search: search as never, hash });
      } else {
        const query = draftId ? `?draft=${encodeURIComponent(draftId)}` : '';
        window.location.assign(`${href}${query}${hash ? `#${encodeURIComponent(hash)}` : ''}`);
      }
    },
    [router],
  );
}
