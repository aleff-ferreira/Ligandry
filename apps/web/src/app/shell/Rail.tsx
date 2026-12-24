// The rail (UX_SPEC 2.2): Home, Screens, Targets, Molecules, Engines, Doctor, Settings (bottom). Icon and label in
// Guided; icon with the accessible name when collapsed (`[`). The current item carries aria-current and a 2 px bar.
import { Link, useRouterState } from '@tanstack/react-router';
import { Activity, Atom, Boxes, Cpu, FlaskConical, Home, Inbox, Layers, PanelLeftClose, PanelLeftOpen, Plus, Settings, ShieldCheck, Stethoscope, Waves } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import { useGlide } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { useShellSlots, useUiStore } from '../../shared/shell';
import { IconButton, cn } from '../../shared/ui';

const ITEMS = [
  { to: '/', label: () => copy('ui.rail.home'), icon: Home, exact: true },
  { to: '/screens', label: () => copy('ui.rail.screens'), icon: Activity, exact: false },
  { to: '/campaigns', label: () => copy('ui.rail.campaigns'), icon: Layers, exact: false },
  { to: '/targets', label: () => copy('ui.rail.targets'), icon: Boxes, exact: false },
  { to: '/molecules', label: () => copy('ui.rail.molecules'), icon: FlaskConical, exact: false },
  { to: '/protonation', label: () => copy('ui.rail.protonation'), icon: Atom, exact: false },
  { to: '/cabs', label: () => copy('ui.rail.cabs'), icon: Waves, exact: false },
  { to: '/engines', label: () => copy('ui.rail.engines'), icon: Cpu, exact: false },
  { to: '/doctor', label: () => copy('ui.rail.doctor'), icon: Stethoscope, exact: false },
] as const;

/** The two entries the hosted workstation adds: the person's submissions, and for an operator the console. The hosted feature fills the slot once the gateway has said who is signed in. */
const HOSTED_ITEMS = [
  { to: '/submissions', label: () => copy('ui.rail.submissions'), icon: Inbox, exact: false, operatorOnly: false },
  { to: '/operator', label: () => copy('ui.rail.operator'), icon: ShieldCheck, exact: false, operatorOnly: true },
] as const;

export function Rail() {
  const hosted = useShellSlots((s) => s.hosted);
  const collapsed = useUiStore((s) => s.railCollapsed);
  const toggle = useUiStore((s) => s.toggleRail);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const rail = useRef<HTMLElement>(null);
  const here = useGlide('rail');
  // A deep link can open beyond either edge of the narrow, horizontal rail.
  // Watch dimensions, not scroll events. A manual swipe stays where the
  // person left it until a route change, rotation or real layout change.
  const hostedItems = hosted?.operator;
  useLayoutEffect(() => {
    const bar = rail.current;
    const node = bar?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!node || !bar) return;
    const reveal = () => node.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const sizes = new ResizeObserver(reveal);
    sizes.observe(bar);
    sizes.observe(node);
    return () => sizes.disconnect();
  }, [pathname, hostedItems]);
  const inWizard = pathname === '/screens/new' || pathname.startsWith('/screens/new/');
  const isCurrent = (to: string, exact: boolean) => {
    if (exact) return pathname === to;
    if (to === '/screens') return !inWizard && (pathname === to || pathname.startsWith(`${to}/`));
    return pathname === to || pathname.startsWith(`${to}/`);
  };
  const newLabel = copy('ui.rail.new_screen');
  const item = (to: string, label: string, Icon: typeof Home, current: boolean, badge = 0) => (
    <Link
      key={to}
      to={to as never}
      aria-current={current ? 'page' : undefined}
      aria-label={collapsed ? label : undefined}
      title={collapsed ? label : undefined}
      className={cn(
        'relative isolate flex h-10 items-center gap-3 rounded-2 px-3 text-sm font-[500] no-underline text-ink-2 transition-colors duration-[var(--dur-1)] hover:bg-hover hover:text-ink',
        current && 'text-ink',
        collapsed && 'justify-center px-0',
      )}
    >
      {current ? (
        <span ref={here} data-here="" className="absolute inset-0 -z-10 rounded-2 bg-surface-2" aria-hidden="true">
          <span className="spectrum-v absolute bottom-1.5 left-0 top-1.5 max-md:bottom-0 max-md:left-2 max-md:right-2 max-md:top-auto max-md:h-0.5 max-md:w-auto max-md:[background-image:var(--spectrum)]" />
        </span>
      ) : null}
      <Icon size={18} aria-hidden="true" />
      {!collapsed ? <span>{label}</span> : null}
      {badge > 0 ? (
        <span className={cn('num grid h-5 min-w-5 place-items-center rounded-pill border border-line-2 bg-surface-3 px-1 text-xs font-[600] text-ink', collapsed ? 'absolute right-1 top-1 h-4 min-w-4 text-[10px]' : 'ml-auto')} data-rail-badge={badge}>
          <span aria-hidden="true">{badge}</span>
          <span className="sr-only">{copy('ui.rail.waiting', { count: badge })}</span>
        </span>
      ) : null}
    </Link>
  );
  return (
    <nav ref={rail} data-glide="" aria-label={copy('ui.rail.label')} className={cn('app-rail flex min-h-0 scroll-p-2 flex-col gap-1 overflow-y-auto border-r border-line bg-surface-1 p-2', collapsed ? 'w-[var(--layout-rail-collapsed)]' : 'w-[var(--layout-rail)]', 'max-md:w-full max-md:flex-row max-md:overflow-x-auto max-md:overflow-y-hidden max-md:whitespace-nowrap max-md:border-r-0 max-md:border-t')}>
      <Link
        to="/screens/new"
        aria-current={inWizard ? 'page' : undefined}
        aria-label={collapsed ? newLabel : undefined}
        title={collapsed ? newLabel : undefined}
        className={cn(
          'mb-1 flex h-9 shrink-0 items-center gap-2.5 rounded-2 border border-ink bg-ink px-3 text-sm font-[500] text-canvas no-underline hover:opacity-90 active:opacity-80 max-md:mb-0',
          collapsed && 'justify-center px-0',
        )}
      >
        <Plus size={16} aria-hidden="true" />
        {!collapsed ? <span>{newLabel}</span> : null}
      </Link>
      <ul className="flex flex-col gap-1 max-md:flex-row">
        {ITEMS.map((i) => (
          <li key={i.to}>{item(i.to, i.label(), i.icon, isCurrent(i.to, i.exact))}</li>
        ))}
        {hosted
          ? HOSTED_ITEMS.filter((i) => !i.operatorOnly || hosted.operator).map((i) => (
              <li key={i.to}>{item(i.to, i.label(), i.icon, isCurrent(i.to, i.exact), i.operatorOnly ? hosted.pending : 0)}</li>
            ))
          : null}
      </ul>
      <div className="mt-auto flex flex-col gap-1 max-md:ml-auto max-md:mt-0 max-md:flex-row">
        {item('/settings/appearance', copy('ui.rail.settings'), Settings, pathname.startsWith('/settings'))}
        <IconButton label={collapsed ? copy('ui.rail.expand') : copy('ui.rail.collapse')} variant="ghost" onClick={toggle} className="max-md:hidden">
          {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
        </IconButton>
      </div>
    </nav>
  );
}
