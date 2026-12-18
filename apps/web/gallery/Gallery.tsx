// The gallery page (UX_SPEC 8.13, 13.5). Every component, every state, both themes, both densities. The theme,
// density, motion and provenance switches are in the URL, so one Playwright call renders exactly one cell:
//   /__gallery?entry=Figure&state=zero&theme=light&density=compact&motion=reduce
// The gallery is a development and CI surface: it is not part of the production bundle (2.3, vite.config.ts).
import { useEffect, useMemo, useState } from 'react';
import { ToastProvider, TooltipProvider, cn } from '../src/shared/ui';
import { actions } from './entries/actions';
import { cabs } from './entries/cabs';
import { charts } from './entries/charts';
import { chem } from './entries/chem';
import { data } from './entries/data';
import { feedback } from './entries/feedback';
import { identity } from './entries/identity';
import { inputs } from './entries/inputs';
import { overlays } from './entries/overlays';
import { plan } from './entries/plan';
import { system } from './entries/system';
import { viewer } from './entries/viewer';
import { DENSITIES, THEMES, type Density, type GalleryEntry, type Theme } from './registry';

export const ENTRIES: GalleryEntry[] = [...actions, ...inputs, ...feedback, ...overlays, ...data, ...system, ...chem, ...plan, ...identity, ...charts, ...viewer, ...cabs];

const GROUPS: GalleryEntry['group'][] = ['Actions', 'Inputs', 'Guidance', 'Feedback', 'Overlays', 'Navigation', 'Data', 'Setup and system', 'Identity'];

interface View {
  theme: Theme;
  density: Density;
  reduceMotion: boolean;
  entry: string | null;
  state: string | null;
}

function readView(): View {
  const p = new URLSearchParams(window.location.search);
  const theme = p.get('theme');
  const density = p.get('density');
  return {
    theme: (THEMES as readonly string[]).includes(theme ?? '') ? (theme as Theme) : 'dark',
    density: (DENSITIES as readonly string[]).includes(density ?? '') ? (density as Density) : 'comfortable',
    reduceMotion: p.get('motion') === 'reduce',
    entry: p.get('entry'),
    state: p.get('state'),
  };
}

function writeView(view: View) {
  const p = new URLSearchParams();
  p.set('theme', view.theme);
  p.set('density', view.density);
  if (view.reduceMotion) p.set('motion', 'reduce');
  if (view.entry) p.set('entry', view.entry);
  if (view.state) p.set('state', view.state);
  window.history.replaceState(null, '', `${window.location.pathname}?${p.toString()}`);
}

function Cell({ entry, state }: { entry: GalleryEntry; state: GalleryEntry['states'][number] }) {
  return (
    <div
      className="flex min-h-24 flex-col gap-2 rounded-2 border border-line bg-surface-1 p-4"
      data-gallery-cell={`${entry.id}/${state.name}`}
      data-entry={entry.id}
      data-state={state.name}
    >
      <span className="mono text-xs text-ink-3">{state.name}</span>
      <div className="flex min-w-0 flex-wrap items-start gap-3">{state.node}</div>
    </div>
  );
}

function Entry({ entry, filterState }: { entry: GalleryEntry; filterState: string | null }) {
  const states = filterState ? entry.states.filter((s) => s.name === filterState) : entry.states;
  return (
    <section aria-labelledby={`entry-${entry.id}`} className="space-y-3" data-gallery-entry={entry.id}>
      <header className="space-y-1 border-b border-line-2 pb-2">
        <h3 id={`entry-${entry.id}`} className="text-lg font-[600] text-ink">
          {entry.id} <span className="text-sm font-[400] text-ink-3">{entry.group} - {entry.owner}</span>
        </h3>
        <p className="text-sm text-ink-2">{entry.notes}</p>
      </header>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {states.map((state) => (
          <Cell key={state.name} entry={entry} state={state} />
        ))}
      </div>
    </section>
  );
}

/** What the specs read instead of importing this module: the entries the page really renders (13.5). */
export interface GalleryManifestEntry {
  id: string;
  group: string;
  owner: string;
  states: string[];
}

export function Gallery() {
  const [view, setView] = useState<View>(() => readView());

  useEffect(() => {
    const manifest: GalleryManifestEntry[] = ENTRIES.map((e) => ({ id: e.id, group: e.group, owner: e.owner, states: e.states.map((s) => s.name) }));
    (window as unknown as { __ligandryGallery?: GalleryManifestEntry[] }).__ligandryGallery = manifest;
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', view.theme);
    root.setAttribute('data-density', view.density);
    if (view.reduceMotion) root.setAttribute('data-motion', 'reduce');
    else root.removeAttribute('data-motion');
    writeView(view);
  }, [view]);

  const entries = useMemo(() => (view.entry ? ENTRIES.filter((e) => e.id === view.entry) : ENTRIES), [view.entry]);
  const cells = entries.reduce((n, e) => n + (view.state ? e.states.filter((s) => s.name === view.state).length : e.states.length), 0);

  return (
    <TooltipProvider>
      <ToastProvider>
        <div className="min-h-full bg-canvas text-ink">
          <header className="sticky top-0 z-[var(--z-sticky)] flex flex-wrap items-center gap-3 border-b border-line bg-surface-1 px-[var(--gutter)] py-2">
            <h1 className="text-md font-[600]">Ligandry gallery</h1>
            <span className="num text-xs text-ink-3">
              {entries.length} components, {cells} cells
            </span>
            <span className="ml-auto flex flex-wrap items-center gap-2 text-sm">
              {THEMES.map((t) => (
                <button
                  key={t}
                  type="button"
                  aria-pressed={view.theme === t}
                  className={cn('h-8 rounded-2 border px-3', view.theme === t ? 'border-ink bg-surface-3 text-ink' : 'border-line-2 text-ink-2')}
                  onClick={() => setView({ ...view, theme: t })}
                >
                  {t}
                </button>
              ))}
              {DENSITIES.map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={view.density === d}
                  className={cn('h-8 rounded-2 border px-3', view.density === d ? 'border-ink bg-surface-3 text-ink' : 'border-line-2 text-ink-2')}
                  onClick={() => setView({ ...view, density: d })}
                >
                  {d}
                </button>
              ))}
              <button
                type="button"
                aria-pressed={view.reduceMotion}
                className={cn('h-8 rounded-2 border px-3', view.reduceMotion ? 'border-ink bg-surface-3 text-ink' : 'border-line-2 text-ink-2')}
                onClick={() => setView({ ...view, reduceMotion: !view.reduceMotion })}
              >
                reduced motion
              </button>
              {view.entry || view.state ? (
                <button type="button" className="h-8 rounded-2 border border-line-2 px-3 text-ink-2" onClick={() => setView({ ...view, entry: null, state: null })}>
                  show all
                </button>
              ) : null}
            </span>
          </header>
          <div className="flex gap-6 px-[var(--gutter)] py-6">
            <nav aria-label="Components" className="hidden w-56 shrink-0 lg:block">
              <ul className="space-y-3 text-sm">
                {GROUPS.map((group) => {
                  const inGroup = ENTRIES.filter((e) => e.group === group);
                  if (inGroup.length === 0) return null;
                  return (
                    <li key={group}>
                      <span className="text-xs font-[500] uppercase tracking-[0.02em] text-ink-3">{group}</span>
                      <ul className="mt-1 space-y-0.5">
                        {inGroup.map((e) => (
                          <li key={e.id}>
                            <button
                              type="button"
                              className={cn('flex min-h-6 w-full items-center text-left no-underline', view.entry === e.id ? 'font-[500] text-ink' : 'text-ink-2 hover:text-ink')}
                              onClick={() => setView({ ...view, entry: e.id, state: null })}
                            >
                              {e.id}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </li>
                  );
                })}
              </ul>
            </nav>
            <main className="min-w-0 flex-1 space-y-10">
              {entries.map((entry) => (
                <Entry key={entry.id} entry={entry} filterState={view.state} />
              ))}
            </main>
          </div>
        </div>
      </ToastProvider>
    </TooltipProvider>
  );
}
