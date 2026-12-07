// F163: what a wizard step says when its address names a draft that started a screen, or that is not there. The wizard store is the real one; its server is a stub.
import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Draft, Plan } from '../api';
import { DraftElsewhereBanner } from './DraftElsewhereBanner';
import { planFixtures as f } from './index';
import { wizard, type DraftTransport } from './store';
import { newQueryClient, renderPage } from './test-utils';

const transport = (named: Draft | null): DraftTransport => ({
  listDrafts: async () => [],
  getDraft: async () => named,
  createDraft: async () => f.draftDoc(),
  patchDraft: async () => f.draftDoc(),
  computePlan: async () => f.planDoc() as Plan,
  getPlan: async () => f.planDoc(),
});

async function open(search: string, named: Draft | null) {
  window.history.replaceState(null, '', `/screens/new/review${search}`);
  wizard.bind({ transport: transport(named), timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
  await act(async () => {
    await wizard.resolveActive({ force: true });
  });
  return renderPage(<DraftElsewhereBanner />, { client: newQueryClient() });
}

describe('DraftElsewhereBanner', () => {
  beforeEach(() => wizard.reset());
  afterEach(() => {
    wizard.reset();
    window.history.replaceState(null, '', '/');
  });

  it('says the draft started a screen and links to that screen', async () => {
    const { container } = await open('?draft=started00001', f.draftDoc({ id: 'started00001', status: 'started', run_id: 'e52c8e5ebe95', name: 'F8 Lu SAR panel' }));
    expect(screen.getByText('The draft of this link already started a screen')).toBeTruthy();
    expect(screen.getByText(/Its setup is sealed with that screen, so it cannot be changed here\. What you set on this page goes into a new draft\./)).toBeTruthy();
    expect(container.querySelector('[data-draft-elsewhere="started"]')).not.toBeNull();
    const openLink = screen.getByRole('button', { name: 'Open the screen' });
    expect(openLink.closest('a')?.getAttribute('href')).toBe('/screens/e52c8e5ebe95');
    expect(container.querySelector('[role="status"]')).not.toBeNull();
  });

  it('says the draft is not here and points at the Screens list', async () => {
    const { container } = await open('?draft=gone00000001', null);
    expect(screen.getByText('The draft of this link is not here')).toBeTruthy();
    expect(container.querySelector('[data-draft-elsewhere="missing"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Open the Screens list' }).closest('a')?.getAttribute('href')).toBe('/screens');
  });

  it('says nothing when the address names no draft, or one that can be edited', async () => {
    const { container } = await open('', null);
    expect(container.querySelector('[data-banner]')).toBeNull();
  });
});
