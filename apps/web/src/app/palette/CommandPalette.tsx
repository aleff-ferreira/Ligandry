// The command palette (UX_SPEC 2.6) on cmdk: Do, Show, Why, Find. An accelerator only: every action also exists in the
// visible interface. The empty query lists the context-sensitive actions; no match prints the query and the nearest verbs.
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Command } from 'cmdk';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, enginesQuery, installCurrentQuery, runsQuery, receptorsQuery, librariesQuery } from '../../shared/api';
import { copy, glossary } from '../../shared/messages';
import { useFeature, useShellSlots, useUiStore } from '../../shared/shell';
import { Kbd, copyToClipboard, useReturnFocusOnClose, useToast } from '../../shared/ui';
import { useAppearanceWriter } from '../providers';

interface Entry {
  id: string;
  group: 'do' | 'show' | 'why' | 'find';
  label: string;
  hint?: string;
  keys?: string;
  run: () => void;
  keywords?: string[];
}

/** "Why is Start blocked?" (2.6): focus the first open Decision of the page; when this page shows none, open the review step (of the draft the
 *  wizard holds, else the newest), where the Decisions are listed. The plan module loads on demand: the shell does not carry it. */
async function showWhyStartIsBlocked(navigate: ReturnType<typeof useNavigate>): Promise<void> {
  const { focusFirstDecision, wizard } = await import('../../shared/plan');
  if (focusFirstDecision()) return;
  const draft = wizard.getState().draftId;
  await navigate({ to: '/screens/new/review', search: (draft ? { draft } : {}) as never });
}

export function CommandPalette({ open, onOpenChange, scope }: { open: boolean; onOpenChange: (open: boolean) => void; scope: 'all' | 'why' }) {
  const navigate = useNavigate();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  // The palette is a dialog the person opened on purpose: focus moves to its search box when it opens (9.1 2.4.3),
  // without the autoFocus attribute (which would also fire for a page that merely rendered it).
  useEffect(() => {
    if (open) inputRef.current?.focus();
  }, [open]);
  // ... and goes back to where it was when the palette closes (cmdk's dialog has no `onCloseAutoFocus` for it): the keyboard user keeps their place.
  useReturnFocusOnClose(open);
  const ui = useUiStore();
  const hosted = useShellSlots((s) => s.hosted);
  const writeAppearance = useAppearanceWriter();
  const samples = useFeature('samples');
  const installApi = useFeature('install_api');
  const engines = useQuery({ ...enginesQuery(), enabled: open });
  const install = useQuery({ ...installCurrentQuery(), enabled: open });
  const runs = useQuery({ ...runsQuery(), enabled: open });
  const receptors = useQuery({ ...receptorsQuery(), enabled: open });
  const libraries = useQuery({ ...librariesQuery(), enabled: open });

  const entries = useMemo<Entry[]>(() => {
    const go = (to: string) => () => void navigate({ to: to as never });
    const list: Entry[] = [
      { id: 'new', group: 'do', label: copy('ui.palette.do.new_screen'), hint: copy('ui.palette.do.new_screen_hint'), keys: 'n', run: go('/screens/new') },
      { id: 'last', group: 'do', label: copy('ui.palette.do.open_last'), hint: copy('ui.palette.do.open_last_hint'), run: () => {
        const last = runs.data?.[0];
        void navigate(last ? { to: '/screens/$id', params: { id: last.id } } : { to: '/screens' });
      } },
      { id: 'add-protein', group: 'do', label: copy('ui.palette.do.add_protein'), hint: copy('ui.palette.do.add_protein_hint'), run: go('/targets') },
      { id: 'protonation', group: 'do', label: copy('ui.rail.protonation'), hint: copy('ui.protonation.hint'), run: go('/protonation') },
      { id: 'add-molecules', group: 'do', label: copy('ui.palette.do.add_molecules'), hint: copy('ui.palette.do.add_molecules_hint'), run: go('/molecules') },
      { id: 'example', group: 'do', label: copy('ui.palette.do.run_example'), hint: samples.enabled ? copy('ui.palette.do.run_example_hint') : copy('ui.state.gated'), run: go('/examples') },
      { id: 'doctor', group: 'do', label: copy('ui.palette.do.check_everything'), hint: copy('ui.palette.do.check_everything_hint'), keys: 'g d', run: go('/doctor') },
      { id: 'cabs', group: 'do', label: copy('ui.palette.do.cabs'), hint: copy('ui.palette.do.cabs_hint'), run: go('/cabs') },
      { id: 'cabs-new', group: 'do', label: copy('ui.palette.do.cabs_new'), hint: copy('ui.palette.do.cabs_new_hint'), run: go('/cabs/new') },
      ...(hosted ? [{ id: 'submissions', group: 'do' as const, label: copy('ui.palette.do.submissions'), hint: copy('ui.palette.do.submissions_hint'), run: go('/submissions') }] : []),
      ...(hosted?.operator ? [{ id: 'operator', group: 'do' as const, label: copy('ui.palette.do.operator'), hint: copy('ui.palette.do.operator_hint'), run: go('/operator') }] : []),
      { id: 'quit', group: 'do', label: copy('ui.palette.do.quit'), hint: copy('ui.palette.do.quit_hint'), run: go('/settings/advanced') },
      { id: 'provenance', group: 'show', label: ui.showProvenance ? copy('ui.palette.show.provenance_off') : copy('ui.palette.show.provenance'), hint: copy('ui.palette.show.provenance_hint'), run: () => ui.setShowProvenance(!ui.showProvenance) },
      { id: 'expert', group: 'show', label: ui.expertControls ? copy('ui.palette.show.expert_off') : copy('ui.palette.show.expert'), hint: copy('ui.palette.show.expert_hint'), run: () => ui.setExpertControls(!ui.expertControls) },
      {
        id: 'theme',
        group: 'show',
        label: ui.appearance.theme === 'light' ? copy('ui.palette.show.theme_dark') : copy('ui.palette.show.theme_light'),
        hint: copy('ui.palette.show.theme_hint'),
        run: () => writeAppearance({ theme: ui.appearance.theme === 'light' ? 'dark' : 'light' }),
      },
      {
        id: 'layout',
        group: 'show',
        label: ui.appearance.layout === 'workbench' ? copy('ui.palette.show.guided') : copy('ui.palette.show.workbench'),
        hint: copy('ui.palette.show.layout_hint'),
        run: () => writeAppearance({ layout: ui.appearance.layout === 'workbench' ? 'guided' : 'workbench' }),
      },
      {
        id: 'copy-link',
        group: 'show',
        label: copy('ui.palette.show.copy_link'),
        hint: import.meta.env.VITE_LIGANDRY_HOSTED === '1' ? copy('ui.hosted.link') : copy('ui.palette.show.copy_link_hint'),
        // copyToClipboard never throws and never rejects; when the browser will not copy, the message carries the link so that it can be copied by hand (N103).
        run: () => {
          const link = window.location.href;
          void copyToClipboard(link).then((ok) => toast(ok ? copy('ui.toast.copied') : copy('ui.toast.copy_failed', { text: link })));
        },
      },
      { id: 'why-start', group: 'why', label: copy('ui.palette.why.start_blocked'), hint: copy('ui.palette.why.start_blocked_hint'), run: () => void showWhyStartIsBlocked(navigate) },
    ];
    if (install.data?.install && install.data.install.status === 'interrupted') {
      list.push({ id: 'resume-setup', group: 'do', label: copy('ui.palette.do.resume_setup'), hint: copy('ui.palette.do.resume_setup_hint'), run: go('/setup') });
    }
    for (const e of engines.data ?? []) {
      if (!e.installed) list.push({ id: `install-${e.id}`, group: 'do', label: copy('ui.palette.do.install', { engine: e.name }), hint: installApi.enabled ? copy('ui.palette.do.install_hint', { engine: e.name }) : copy('ui.state.gated'), run: go(`/engines/${e.id}`) });
      list.push({ id: `cmd-${e.id}`, group: 'show', label: copy('ui.palette.show.command', { engine: e.name }), hint: copy('ui.palette.show.command_hint'), run: go(`/engines/${e.id}`) });
      list.push({ id: `why-${e.id}`, group: 'why', label: copy('ui.palette.why.engine', { engine: e.name }), hint: copy('ui.palette.why.engine_hint', { engine: e.name }), run: go(`/doctor?row=${e.id}`) });
    }
    for (const term of glossary()) list.push({ id: `term-${term.id}`, group: 'why', label: copy('ui.palette.why.explain', { term: term.name }), hint: term.definition, run: () => toast(term.definition), keywords: [term.definition] });
    for (const r of runs.data ?? []) list.push({ id: `run-${r.id}`, group: 'find', label: r.name, hint: copy('ui.palette.find.screen'), run: () => void navigate({ to: '/screens/$id', params: { id: r.id } }) });
    for (const t of receptors.data ?? []) list.push({ id: `target-${t.id}`, group: 'find', label: t.name, hint: copy('ui.palette.find.target'), run: () => void navigate({ to: '/targets/$id', params: { id: t.id } }) });
    for (const l of libraries.data ?? []) list.push({ id: `lib-${l.id}`, group: 'find', label: l.name, hint: copy('ui.palette.find.molecule_set'), run: () => void navigate({ to: '/molecules/$id', params: { id: l.id } }) });
    return scope === 'why' ? list.filter((e) => e.group === 'why') : list;
  }, [engines.data, install.data, runs.data, receptors.data, libraries.data, navigate, samples.enabled, installApi.enabled, ui, writeAppearance, toast, scope, hosted]);

  const groups: { key: Entry['group']; title: string }[] = [
    { key: 'do', title: copy('ui.palette.group.do') },
    { key: 'show', title: copy('ui.palette.group.show') },
    { key: 'why', title: copy('ui.palette.group.why') },
    { key: 'find', title: copy('ui.palette.group.find') },
  ];
  const verbs = [copy('ui.palette.do.new_screen'), copy('ui.palette.do.check_everything'), copy('ui.palette.show.copy_link')];

  return (
    <Command.Dialog
      open={open}
      onOpenChange={(o) => {
        onOpenChange(o);
        if (!o) setQuery('');
      }}
      label={copy('ui.palette.title')}
      contentClassName="glass fixed left-1/2 top-[12vh] z-[var(--z-palette)] w-[min(40rem,calc(100vw-2*var(--gutter)))] -translate-x-1/2 overflow-hidden rounded-3 border border-line-2 shadow-modal"
      overlayClassName="fixed inset-0 z-[var(--z-palette)] bg-scrim"
    >
      <Command.Input value={query} onValueChange={setQuery} placeholder={copy('ui.palette.placeholder')} className="h-12 w-full border-b border-line bg-transparent px-4 text-md outline-none placeholder:text-ink-3" ref={inputRef} />
      <Command.List className="panel-scroll max-h-[60vh] p-2">
        <Command.Empty className="px-3 py-6 text-center text-sm text-ink-2">
          <p>{copy('ui.palette.empty', { query })}</p>
          <p className="mt-1 text-ink-3">{copy('ui.palette.nearest', { verbs: verbs.join(', ') })}</p>
        </Command.Empty>
        {groups.map((g) => {
          const items = entries.filter((e) => e.group === g.key);
          if (!items.length) return null;
          return (
            <Command.Group key={g.key} heading={g.title} className="[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:font-mono [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:tracking-[var(--tracking-legend)] [&_[cmdk-group-heading]]:text-ink-3">
              {items.map((e) => (
                <Command.Item
                  key={e.id}
                  value={`${e.label} ${(e.keywords ?? []).join(' ')}`}
                  onSelect={() => {
                    onOpenChange(false);
                    setQuery('');
                    e.run();
                  }}
                  className="flex cursor-default items-center gap-3 rounded-2 px-3 py-2 text-sm data-[selected=true]:bg-surface-3"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-ink">{e.label}</span>
                    {e.hint ? <span className="block truncate text-xs text-ink-3">{e.hint}</span> : null}
                  </span>
                  {e.keys ? <Kbd keys={e.keys} /> : null}
                </Command.Item>
              ))}
            </Command.Group>
          );
        })}
      </Command.List>
    </Command.Dialog>
  );
}

export { api as paletteApi };
