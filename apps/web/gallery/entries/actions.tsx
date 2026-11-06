// Actions (UX_SPEC 8.13, owner W2): Button, IconButton, SplitButton, Link, CopyField.
// Every disabled control prints its reason beside it (2.8 Why-not): there are no dead buttons in the gallery either.
import { Play, Settings2 } from 'lucide-react';
import { Button, CopyField, IconButton, Link, SplitButton } from '../../src/shared/ui';
import fixtures from '../fixtures.json';
import { copy } from '../../src/shared/messages';
import type { GalleryEntry } from '../registry';

export const actions: GalleryEntry[] = [
  {
    id: 'Button',
    group: 'Actions',
    owner: 'W2',
    notes: 'Primary at most once per screen; danger names the consequence; a disabled button prints its reason.',
    states: [
      { name: 'primary', node: <Button variant="primary">{copy('ui.action.continue')}</Button> },
      { name: 'secondary', node: <Button>{copy('ui.action.details')}</Button> },
      { name: 'ghost', node: <Button variant="ghost">{copy('ui.action.cancel')}</Button> },
      { name: 'danger', node: <Button variant="danger">{copy('ui.settings.advanced.quit_confirm')}</Button> },
      { name: 'with-icon', node: <Button icon={<Play size={16} />}>{copy('ui.examples.run')}</Button> },
      { name: 'small', node: <Button size="sm">{copy('ui.action.copy')}</Button> },
      { name: 'loading', node: <Button variant="primary" loading>{copy('ui.action.save')}</Button> },
      {
        name: 'disabled-with-reason',
        node: (
          <Button variant="primary" disabledReason={copy('ui.state.gated')} disabledFix={{ label: copy('ui.action.see_why'), href: '/doctor' }}>
            {copy('ui.examples.run')}
          </Button>
        ),
      },
    ],
  },
  {
    id: 'IconButton',
    group: 'Actions',
    owner: 'W2',
    notes: 'Always has an accessible name and a tooltip repeating it.',
    states: [
      { name: 'default', node: <IconButton label={copy('ui.action.open')}><Settings2 size={18} /></IconButton> },
      { name: 'ghost', node: <IconButton variant="ghost" label={copy('ui.action.open')}><Settings2 size={18} /></IconButton> },
      { name: 'small', node: <IconButton size="sm" label={copy('ui.action.open')}><Settings2 size={16} /></IconButton> },
      { name: 'disabled-with-reason', node: <IconButton label={copy('ui.action.open')} disabledReason={copy('ui.state.gated')}><Settings2 size={18} /></IconButton> },
    ],
  },
  {
    id: 'SplitButton',
    group: 'Actions',
    owner: 'W2',
    notes: 'A primary action with related actions under the chevron; each names its consequence.',
    states: [
      {
        name: 'default',
        node: (
          <SplitButton
            menuLabel={copy('ui.action.more')}
            options={[
              { id: 'all', label: copy('ui.action.show_all'), onSelect: () => undefined },
              { id: 'gated', label: copy('ui.action.open'), onSelect: () => undefined, disabledReason: copy('ui.state.gated') },
            ]}
          >
            {copy('ui.action.save')}
          </SplitButton>
        ),
      },
    ],
  },
  {
    id: 'Link',
    group: 'Actions',
    owner: 'W2',
    notes: 'Ink with an underline (8.2 rule 4): blue belongs to AutoDock-GPU.',
    states: [{ name: 'default', node: <Link href="/doctor">{copy('ui.action.open_doctor')}</Link> }],
  },
  {
    id: 'CopyField',
    group: 'Actions',
    owner: 'W2',
    notes: 'A read-only value with a Copy button; identifiers are mono and never grouped (8.11).',
    states: [
      { name: 'path', node: <CopyField what={copy('ui.settings.storage.install_folder')} value="~/.ligandry" /> },
      { name: 'long', node: <CopyField what={copy('ui.screens.col.record')} value={fixtures.record_hash} /> },
    ],
  },
];
