// The global keyboard map of UX_SPEC 2.7 and the `?` shortcut sheet. Single keys stay inactive in text fields and can
// be switched off in Settings (WCAG 2.1.4); every shortcut is also reachable in the visible interface.
import { useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';
import { keyboardMap, type ShortcutDefinition } from '../shared/lib';
import { copy, copyCode } from '../shared/messages';
import { useShellSlots, useUiStore } from '../shared/shell';
import { Dialog, Kbd } from '../shared/ui';

interface GlobalHandlers {
  openPalette: () => void;
  openSheet: () => void;
}

export function useGlobalShortcuts({ openPalette, openSheet }: GlobalHandlers): void {
  const navigate = useNavigate();
  const layout = useUiStore((s) => s.appearance.layout);
  const singleKeys = useUiStore((s) => s.appearance.single_key_shortcuts);
  const toggleRail = useUiStore((s) => s.toggleRail);
  const toggleMargin = useUiStore((s) => s.toggleMargin);
  const toggleInspector = useUiStore((s) => s.toggleInspector);

  useEffect(() => {
    keyboardMap.setSingleKeysEnabled(() => useUiStore.getState().appearance.single_key_shortcuts);
  }, [singleKeys]);

  useEffect(() => {
    const defs: ShortcutDefinition[] = [
      { id: 'palette', keys: 'ctrl+k', description: 'ui.keys.palette', scope: 'ui.keys.scope.everywhere', handler: openPalette, allowInTextField: true, priority: 10 },
      { id: 'sheet', keys: '?', description: 'ui.keys.sheet', scope: 'ui.keys.scope.outside_text', handler: openSheet },
      { id: 'go-home', keys: 'g h', description: 'ui.keys.go_home', scope: 'ui.keys.scope.outside_text', handler: () => void navigate({ to: '/' }) },
      { id: 'go-screens', keys: 'g s', description: 'ui.keys.go_screens', scope: 'ui.keys.scope.outside_text', handler: () => void navigate({ to: '/screens' }) },
      { id: 'go-engines', keys: 'g e', description: 'ui.keys.go_engines', scope: 'ui.keys.scope.outside_text', handler: () => void navigate({ to: '/engines' }) },
      { id: 'go-doctor', keys: 'g d', description: 'ui.keys.go_doctor', scope: 'ui.keys.scope.outside_text', handler: () => void navigate({ to: '/doctor' }) },
      { id: 'rail', keys: '[', description: 'ui.keys.rail', scope: 'ui.keys.scope.outside_text', handler: toggleRail },
      { id: 'inspector', keys: ']', description: 'ui.keys.inspector', scope: 'ui.keys.scope.workbench', handler: toggleInspector, when: () => useUiStore.getState().appearance.layout === 'workbench' },
      { id: 'margin', keys: 'm', description: 'ui.keys.margin', scope: 'ui.keys.scope.guided', handler: toggleMargin, when: () => useUiStore.getState().appearance.layout === 'guided' },
      {
        id: 'search',
        keys: '/',
        description: 'ui.keys.search',
        scope: 'ui.keys.scope.lists',
        handler: () => useShellSlots.getState().searchFocus?.(),
        when: () => useShellSlots.getState().searchFocus !== null,
      },
      {
        id: 'primary',
        keys: 'ctrl+enter',
        description: 'ui.keys.primary',
        scope: 'ui.keys.scope.wizard',
        handler: () => useShellSlots.getState().primaryAction?.(),
        when: () => useShellSlots.getState().primaryAction !== null,
        allowInTextField: true,
      },
      { id: 'new-screen', keys: 'n', description: 'ui.keys.new_screen', scope: 'ui.keys.scope.outside_text', handler: () => void navigate({ to: '/screens/new' }) },
    ];
    const offs = defs.map((d) => keyboardMap.register(d));
    const stop = keyboardMap.start(window);
    return () => {
      offs.forEach((off) => off());
      stop();
    };
  }, [navigate, openPalette, openSheet, toggleRail, toggleMargin, toggleInspector, layout]);
}

/** The `?` sheet: the keys valid right now (2.7), read from the map so page shortcuts appear too. */
export function ShortcutSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const singleKeys = useUiStore((s) => s.appearance.single_key_shortcuts);
  const defs: ShortcutDefinition[] = open ? keyboardMap.list() : [];
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={copy('ui.keys.title')} actions={null}>
      {!singleKeys ? <p className="mb-3 text-sm text-ink-2">{copy('ui.keys.off')}</p> : null}
      <p className="mb-3 text-sm text-ink-3">{copy('ui.keys.in_text')}</p>
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2 text-sm">
        {defs.map((d) => (
          <div key={d.id} className="contents">
            <dt>
              <Kbd keys={d.keys} />
            </dt>
            <dd>
              {copyCode('ui', d.description.replace(/^ui\./, '').replace(/\.[^.]+$/, ''), d.description.split('.').pop() ?? '', undefined, d.description)}
              {d.scope ? <span className="ml-2 text-xs text-ink-3">{copyCode('ui', d.scope.replace(/^ui\./, '').replace(/\.[^.]+$/, ''), d.scope.split('.').pop() ?? '', undefined, d.scope)}</span> : null}
            </dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}
