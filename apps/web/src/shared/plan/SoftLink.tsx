// A link that opens its page inside the application (no reload, the draft in memory stays) and that is still an ordinary
// anchor for the browser: it has a real href, opens in a new tab on a modified click, and works without script.
import type { AnchorHTMLAttributes, MouseEvent } from 'react';
import { useGo } from './useGo';

export function SoftLink({ href, onClick, children, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const go = useGo();
  const handle = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (rest.target && rest.target !== '_self') return;
    if (/^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith('#')) return;
    event.preventDefault();
    const [path, hash] = href.split('#');
    go(path ?? href, hash);
  };
  return (
    <a href={href} onClick={handle} {...rest}>
      {children}
    </a>
  );
}
