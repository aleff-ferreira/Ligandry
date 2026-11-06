// Overlays and navigation (UX_SPEC 8.13): Dialog (confirmations only, the primary button names the consequence),
// Sheet, Popover, HoverCard, Tooltip, Breadcrumb, Stepper, Tabs, Kbd and CodeBlock. Radix manages focus; Esc closes
// everything except a Decision card; a tooltip never carries information alone.
import { useState } from 'react';
import { copy } from '../../src/shared/messages';
import { Breadcrumb, Button, CodeBlock, Dialog, HoverCard, Kbd, Popover, Sheet, Stepper, Tabs, Tooltip } from '../../src/shared/ui';
import type { GalleryEntry } from '../registry';

function DialogDemo({ dismissable }: { dismissable: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>{copy('ui.settings.advanced.quit')}</Button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        dismissable={dismissable}
        title={copy('ui.settings.advanced.quit_question')}
        description={copy('ui.settings.advanced.quit_body')}
        actions={
          <>
            <Button onClick={() => setOpen(false)}>{copy('ui.action.cancel')}</Button>
            <Button variant="danger" onClick={() => setOpen(false)}>
              {copy('ui.settings.advanced.quit_confirm')}
            </Button>
          </>
        }
      />
    </>
  );
}

function SheetDemo() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>{copy('ui.action.details')}</Button>
      <Sheet open={open} onOpenChange={setOpen} title={copy('ui.molsets.audit')}>
        <p className="text-ink-2">{copy('ui.molsets.audit_pending')}</p>
      </Sheet>
    </>
  );
}

function TabsDemo() {
  const [value, setValue] = useState('one');
  return (
    <Tabs
      label={copy('ui.settings.sections')}
      value={value}
      onChange={setValue}
      tabs={[
        { value: 'one', label: copy('ui.molsets.preview'), content: <p className="text-ink-2">{copy('ui.molsets.preview')}</p> },
        { value: 'two', label: copy('ui.molsets.controls'), content: <p className="text-ink-2">{copy('ui.molsets.no_controls')}</p> },
        { value: 'gated', label: copy('ui.molsets.audit'), content: null, disabledReason: copy('ui.state.gated') },
      ]}
    />
  );
}

export const overlays: GalleryEntry[] = [
  {
    id: 'Dialog',
    group: 'Overlays',
    owner: 'W2',
    notes: 'Confirmations only; the primary button names the consequence. A Decision card is never dismissable (2.8).',
    states: [
      { name: 'dismissable', node: <DialogDemo dismissable /> },
      { name: 'not-dismissable', node: <DialogDemo dismissable={false} /> },
    ],
  },
  { id: 'Sheet', group: 'Overlays', owner: 'W2', notes: 'A drawer from the right (the molecule drawer, the log drawer).', states: [{ name: 'default', node: <SheetDemo /> }] },
  {
    id: 'Popover',
    group: 'Overlays',
    owner: 'W2',
    notes: 'Opens on click or focus, dismisses with Esc, never hides the control that opened it (9.1 1.4.13).',
    states: [
      {
        name: 'default',
        node: (
          <Popover label={copy('ui.statusstrip.api')} trigger={<Button>{copy('ui.action.details')}</Button>}>
            <p>{copy('ui.statusstrip.polling', { seconds: 5 })}</p>
          </Popover>
        ),
      },
    ],
  },
  {
    id: 'HoverCard',
    group: 'Overlays',
    owner: 'W2',
    notes: 'The glossary surface: opens on hover and on focus, stays open while hovered.',
    states: [
      {
        name: 'default',
        node: (
          <HoverCard trigger={<button type="button" className="underline decoration-dotted">{copy('ui.glossary.pocket.name')}</button>}>
            <p>{copy('ui.glossary.pocket.definition')}</p>
          </HoverCard>
        ),
      },
    ],
  },
  {
    id: 'Tooltip',
    group: 'Overlays',
    owner: 'W2',
    notes: 'Repeats what is already visible or in the accessible name; never the only carrier of information.',
    states: [{ name: 'default', node: <Tooltip text={copy('ui.action.copy')}><Button>{copy('ui.action.copy')}</Button></Tooltip> }],
  },
  {
    id: 'Breadcrumb',
    group: 'Navigation',
    owner: 'W1',
    notes: 'The object name plus its state (Draft, Running, Finished, Example); the last crumb carries aria-current.',
    states: [
      { name: 'one', node: <Breadcrumb crumbs={[{ label: copy('ui.home.title') }]} /> },
      {
        name: 'with-state',
        node: <Breadcrumb crumbs={[{ label: copy('ui.screens.title'), href: '/screens' }, { label: 'Example: TR vs 6 molecules', state: copy('ui.breadcrumb.state.running') }]} />,
      },
      {
        name: 'long',
        node: (
          <Breadcrumb
            crumbs={[
              { label: copy('ui.screens.title'), href: '/screens' },
              { label: 'A molecule set with a very long name that has to truncate somewhere', href: '/screens/abc' },
              { label: copy('ui.molsets.title'), state: copy('ui.breadcrumb.state.draft') },
            ]}
          />
        ),
      },
    ],
  },
  {
    id: 'Stepper',
    group: 'Navigation',
    owner: 'W1',
    notes: 'Steps are links and the current one carries aria-current="step"; Back always works until Install starts (3.6).',
    states: [
      {
        name: 'setup',
        node: (
          <Stepper
            label={copy('ui.settings.sections')}
            current="choose"
            steps={[
              { id: 'check', label: copy('ui.settings.section.computer'), href: '/setup/check', status: 'done' },
              { id: 'choose', label: copy('ui.action.open'), href: '/setup/choose', status: 'current' },
              { id: 'review', label: copy('ui.action.details'), href: '/setup/review', status: 'todo' },
              { id: 'install', label: copy('ui.home.bridge.install'), href: '/setup/install', status: 'todo' },
              { id: 'test', label: copy('ui.action.try_again'), href: '/setup/test', status: 'todo' },
            ]}
          />
        ),
      },
    ],
  },
  {
    id: 'Tabs',
    group: 'Navigation',
    owner: 'W1',
    notes: 'A disabled tab shows its reason; the panel keeps its own focus order.',
    states: [{ name: 'default', node: <TabsDemo /> }],
  },
  {
    id: 'Kbd',
    group: 'Navigation',
    owner: 'W1',
    notes: 'The keys as the shortcut sheet and the palette print them (2.7).',
    states: [
      { name: 'chord', node: <Kbd keys="ctrl+k" /> },
      { name: 'sequence', node: <Kbd keys="g h" /> },
      { name: 'single', node: <Kbd keys="/" /> },
      { name: 'arrows', node: <Kbd keys="alt+arrowleft" /> },
    ],
  },
  {
    id: 'CodeBlock',
    group: 'Setup and system',
    owner: 'W3',
    notes: 'The copy button copies the command only: the $ prompt is drawn and is not selectable. Ligandry never runs sudo (L10).',
    states: [
      { name: 'one-line', node: <CodeBlock lines={['ligandry open']} /> },
      { name: 'many-lines', node: <CodeBlock lines={['ligandry install --profile starter', 'ligandry open']} /> },
      { name: 'needs-root', node: <CodeBlock needsRoot lines=
        {['apt-get install -y build-essential git']} /> },
      { name: 'no-prompt', node: <CodeBlock prompt={false} lines={['AutoDock-GPU --lsmet ad --nrun 10']} /> },
    ],
  },
];
