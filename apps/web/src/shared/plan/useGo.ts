// Navigation inside the application when there is a router, and an ordinary page load when there is not (the gallery, the
// component tests). One place, so a link of the journey never reloads the page just because it was drawn outside the router.
import { useRouter } from '@tanstack/react-router';
import { useCallback } from 'react';

export function useGo(): (href: string, hash?: string) => void {
  const router = useRouter({ warn: false }) as unknown as { navigate: (options: { to: never; hash?: string }) => unknown } | undefined;
  return useCallback(
    (href, hash) => {
      if (router) void router.navigate({ to: href as never, hash });
      else window.location.assign(hash ? `${href}#${encodeURIComponent(hash)}` : href);
    },
    [router],
  );
}
