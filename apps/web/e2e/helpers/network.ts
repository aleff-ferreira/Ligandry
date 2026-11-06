// The offline guarantee (UX_SPEC 9.3, L10, HT13): the interface asks for nothing outside this computer. The watcher
// aborts every request that is not localhost and records it, so a spec can assert that none was even attempted.
import type { Page, Request } from '@playwright/test';

export interface RequestWatch {
  /** Every non-localhost request the page tried to make (each was aborted before it left the machine). */
  readonly attempts: string[];
  stop: () => Promise<void>;
}

const LOCAL = /^(https?:)?\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/;

export async function noThirdPartyRequests(page: Page): Promise<RequestWatch> {
  const attempts: string[] = [];
  const handler = async (route: { request: () => Request; abort: (code?: string) => Promise<void>; continue: () => Promise<void> }) => {
    const url = route.request().url();
    if (url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('about:') || LOCAL.test(url)) {
      await route.continue();
      return;
    }
    attempts.push(url);
    await route.abort('blockedbyclient');
  };
  await page.route('**/*', handler);
  return {
    get attempts() {
      return attempts;
    },
    stop: () => page.unroute('**/*', handler),
  };
}
