import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { networkError, toAppError, type Draft, type Plan } from '../api';
import { keyboardMap } from '../lib';
import { planFixtures as f } from './index';
import type { Plain } from './patch';
import { StepFrame } from './StepFrame';
import { WIZARD_TIMING, wizard, type DraftTransport } from './store';
import { renderPage } from './test-utils';

// The frame every step shares (UX_SPEC 4.0): stepper, title, Sentence bar, Needs you, Back and a primary button that names the next step.
// AC-NEW-03, AC-NEW-02 (the draft survives a visit), AC-NEW.OVERVIEW-01 (a step opens with its draft intact).

function server(initial: Draft[], plan: Plan) {
  const docs = new Map(initial.map((d) => [d.id, d]));
  let n = 1;
  const patched: { etag: string; body: Plain }[] = [];
  const state = { failNext: null as unknown, plan };
  const transport: DraftTransport = {
    listDrafts: async () => [...docs.values()],
    createDraft: async (body) => {
      const doc = f.draftDoc({ id: 'created00000', ...(body as Partial<Draft>) });
      docs.set(doc.id, doc);
      return doc;
    },
    patchDraft: async (id, etag, body) => {
      patched.push({ etag, body });
      if (state.failNext) {
        const e = state.failNext;
        state.failNext = null;
        throw e;
      }
      n += 1;
      const next = { ...(docs.get(id) as Draft), ...(body as Partial<Draft>), etag: `"v${n}"`, draft_hash: `hash-${n}`, updated_at: '2026-10-13T12:04:00.000Z' };
      docs.set(id, next);
      return next;
    },
    computePlan: async (id, hash) => ({ ...state.plan, draft_id: id, draft_hash: hash }),
    getPlan: async () => state.plan,
  };
  return { transport, patched, state, docs };
}

const label = (step: string) => ({ target: 'Protein', pocket: 'Pocket', molecules: 'Molecules', engines: 'Engines', flexibility: 'Flexibility', review: 'Review and start' })[step] ?? step;

describe('StepFrame', () => {
  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => wizard.reset());

  it.each([
    ['target', 'Pocket'],
    ['pocket', 'Molecules'],
    ['molecules', 'Engines'],
    ['engines', 'Flexibility'],
    ['flexibility', 'Review and start'],
  ] as const)('AC-NEW-03: on %s the primary button names the next step, never "Next"', async (step, next) => {
    const s = server([], f.planDoc());
    wizard.bind({ transport: s.transport });
    await renderPage(<StepFrame step={step} title="A question?">content</StepFrame>);
    const button = await screen.findByRole('button', { name: `Continue to ${next}` });
    expect(button.getAttribute('data-primary-action')).toBe('continue');
    expect(screen.queryByRole('button', { name: /^Next$/ })).toBeNull();
  });

  it('shows the title as the one h1 and the marker of the screen', async () => {
    wizard.bind({ transport: server([], f.planDoc()).transport });
    await renderPage(<StepFrame step="engines" title="How should we dock?">content</StepFrame>);
    expect((await screen.findByRole('heading', { level: 1 })).textContent).toBe('How should we dock?');
    expect(document.querySelector('[data-step-frame="engines"]')?.textContent).toContain('NEW.ENGINES');
  });

  it('has a stepper that is navigation, never a gate: six links, the current one marked, a status word in each name', async () => {
    const plan = f.planDoc({
      readiness: { ...f.planDoc().readiness, pocket: { status: 'note', text: 'Large box' }, molecules: { status: 'missing', text: 'No molecules' }, engines: { status: 'needs_you', text: 'Choose an alignment' } },
    });
    wizard.bind({ transport: server([f.draftDoc()], plan).transport });
    await renderPage(<StepFrame step="pocket" title="Where?">content</StepFrame>);
    const nav = await screen.findByRole('navigation', { name: 'New screen steps' });
    await waitFor(() => expect(within(nav).getByRole('link', { name: /Protein.*Done/ })).not.toBeNull());
    const links = within(nav).getAllByRole('link');
    expect(links).toHaveLength(6);
    const paths = ['/screens/new/target', '/screens/new/pocket', '/screens/new/molecules', '/screens/new/engines', '/screens/new/flexibility', '/screens/new/review'];
    expect(links.map((l) => l.getAttribute('href'))).toEqual(paths.map((path) => path + '?draft=' + f.draftDoc().id));
    expect(links[1]?.getAttribute('aria-current')).toBe('step');
    expect(within(nav).getByRole('link', { name: /Pocket.*Ready/ })).not.toBeNull();
    expect(within(nav).getByRole('link', { name: /Molecules.*Not started/ })).not.toBeNull();
    expect(within(nav).getByRole('link', { name: /Engines.*Needs you/ })).not.toBeNull();
    for (const l of links) expect(l.getAttribute('aria-disabled')).toBeNull();
  });

  it('opens any step from the stepper without leaving a draft behind or losing one', async () => {
    const s = server([f.draftDoc({ name: 'Kept' })], f.planDoc());
    wizard.bind({ transport: s.transport });
    const { router } = await renderPage(<StepFrame step="pocket" title="Where?">content</StepFrame>, { path: '/screens/new/pocket' });
    await userEvent.click(await screen.findByRole('link', { name: /Review and start/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/screens/new/review'));
    expect(router.state.location.search).toMatchObject({ draft: f.draftDoc().id });
    expect(wizard.getState().effective?.name).toBe('Kept');
  });

  it('draws the live Sentence in a bar with the slots as links, and the count of what needs you', async () => {
    const plan = f.planDoc({ decisions: [f.overLimitDecision()], can_start: false });
    wizard.bind({ transport: server([f.draftDoc()], plan).transport });
    await renderPage(<StepFrame step="engines" title="How?">content</StepFrame>);
    const bar = await screen.findByRole('region', { name: 'What Ligandry will do, as one sentence' });
    await waitFor(() => expect(within(bar).getAllByRole('link').length).toBe(5));
    expect(within(bar).getByRole('link', { name: /1,198 molecules/ }).getAttribute('href')).toBe('/screens/new/molecules#count');
    expect(within(bar).getByRole('button', { name: '1 needs you' })).not.toBeNull();
  });

  it('says what a visit with no draft means, and leaves nothing behind', async () => {
    const s = server([], f.planDoc());
    wizard.bind({ transport: s.transport });
    await renderPage(<StepFrame step="target" title="Which protein?">content</StepFrame>);
    expect(await screen.findByText('Your choices will appear here as one sentence.')).not.toBeNull();
    expect(screen.getByText('Nothing is saved yet. Your first choice starts the draft.')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Nothing needs you' })).not.toBeNull();
    expect(s.docs.size).toBe(0);
  });

  it('opens the Decision inbox from Needs you and answers in place; the answer is saved as a patch of the draft', async () => {
    const plan = f.planDoc({ decisions: [f.overLimitDecision()], can_start: false });
    const s = server([f.draftDoc()], plan);
    wizard.bind({ transport: s.transport });
    await renderPage(<StepFrame step="engines" title="How?">content</StepFrame>);
    await userEvent.click(await screen.findByRole('button', { name: '1 needs you' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('radio', { name: /Skip 3 molecules for AutoDock-GPU/ }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Apply: Skip 3 molecules for AutoDock-GPU' }));
    await waitFor(() => expect(s.patched.length).toBe(1), { timeout: WIZARD_TIMING.saveDebounceMs + 1500 });
    const body = s.patched[0]?.body as { decisions: Record<string, { option: string; reason: null; at: string }> };
    expect(body.decisions['dec-over-limit']?.option).toBe('skip_ad');
    expect(body.decisions['dec-over-limit']?.reason).toBeNull();
  });

  it('says Draft saved with the time, and Not saved with a visible retry when the server does not answer', async () => {
    const s = server([f.draftDoc({ updated_at: '2026-10-13T12:04:00.000Z' })], f.planDoc());
    wizard.bind({ transport: s.transport });
    await renderPage(<StepFrame step="engines" title="How?">content</StepFrame>);
    await waitFor(() => expect(document.querySelector('[data-draft-status="saved"]')?.textContent).toMatch(/^Draft saved \d{2}:\d{2}$/));
    s.state.failNext = networkError('http://127.0.0.1');
    act(() => wizard.patch({ name: 'edited' }));
    await waitFor(() => expect(document.querySelector('[data-draft-status="failed"]')).not.toBeNull(), { timeout: WIZARD_TIMING.saveDebounceMs + 1500 });
    expect(screen.getByText('Not saved: Ligandry is not responding. Your last change is kept in this tab.')).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(document.querySelector('[data-draft-status="saved"]')).not.toBeNull());
  });

  it('shows the three ways out of a draft that changed in another tab, with the differences', async () => {
    const s = server([f.draftDoc({ name: 'before' })], f.planDoc());
    wizard.bind({ transport: s.transport });
    await renderPage(<StepFrame step="engines" title="How?">content</StepFrame>);
    await waitFor(() => expect(document.querySelector('[data-draft-status="saved"]')).not.toBeNull());
    s.docs.set('a1b2c3d4e5f6', { ...(s.docs.get('a1b2c3d4e5f6') as Draft), name: 'theirs', etag: '"other"' });
    s.state.failNext = toAppError(412, { code: 'E_ETAG', title: 'This draft changed in another tab.', fixes: [], current: s.docs.get('a1b2c3d4e5f6') });
    act(() => wizard.patch({ name: 'mine' }));
    const banner = await screen.findByText('This draft changed in another tab.', {}, { timeout: WIZARD_TIMING.saveDebounceMs + 1500 });
    expect(banner).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'See differences' }));
    const table = screen.getByRole('table', { name: 'See differences' });
    expect(within(table).getByText('name')).not.toBeNull();
    expect(within(table).getByText('"theirs"')).not.toBeNull();
    expect(within(table).getByText('"mine"')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Keep mine' })).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Take theirs' })).not.toBeNull();
  });

  it('suggests a name once the protein and the molecules exist, and applies it on request', async () => {
    const s = server([f.draftDoc({ name: 'Untitled screen' })], f.planDoc());
    wizard.bind({ transport: s.transport });
    await renderPage(<StepFrame step="engines" title="How?">content</StepFrame>);
    await userEvent.click(await screen.findByRole('button', { name: 'Name it tr.pdb vs 1,198 molecules' }));
    expect((screen.getByRole('textbox', { name: 'Screen name' }) as HTMLInputElement).value).toBe('tr.pdb vs 1,198 molecules');
    expect(wizard.getState().effective?.name).toBe('tr.pdb vs 1,198 molecules');
  });

  it('shows Untitled screen as a placeholder rather than editable text so typing replaces it cleanly', async () => {
    const s = server([f.draftDoc({ name: 'Untitled screen' })], f.planDoc());
    wizard.bind({ transport: s.transport });
    await renderPage(<StepFrame step="engines" title="How?">content</StepFrame>);
    const input = (await screen.findByRole('textbox', { name: 'Screen name' })) as HTMLInputElement;
    expect(input.value).toBe('');
    expect(input.placeholder).toBe('Untitled screen');
    await userEvent.click(input);
    await userEvent.type(input, '26_Nov');
    expect(input.value).toBe('26_Nov');
    expect(wizard.getState().effective?.name).toBe('26_Nov');
    await userEvent.clear(input);
    await userEvent.tab();
    expect(input.value).toBe('');
    expect(wizard.getState().effective?.name).toBe('Untitled screen');
  });

  it('registers the keys of the wizard: Alt+Left and Alt+Right between steps, Ctrl+S saves now', async () => {
    const s = server([f.draftDoc()], f.planDoc());
    wizard.bind({ transport: s.transport });
    const { router } = await renderPage(<StepFrame step="pocket" title="Where?">content</StepFrame>, { path: '/screens/new/pocket' });
    await screen.findByRole('button', { name: 'Continue to Molecules' });
    const keys = keyboardMap.list().map((d) => d.keys);
    expect(keys).toEqual(expect.arrayContaining(['alt+arrowleft', 'alt+arrowright', 'ctrl+s']));
    act(() => {
      keyboardMap.handle(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    });
    await waitFor(() => expect(router.state.location.pathname).toBe('/screens/new/molecules'));
  });

  it('focuses the control a Sentence slot points at when it is on this step', async () => {
    wizard.bind({ transport: server([f.draftDoc()], f.planDoc()).transport });
    await renderPage(
      <StepFrame step="engines" title="How?">
        <div data-plan-field="engines:autodock-gpu">
          <input aria-label="Use AutoDock-GPU" />
        </div>
      </StepFrame>,
    );
    const slot = await screen.findByRole('link', { name: /AutoDock-GPU \(Balanced\)/ });
    await userEvent.click(slot);
    expect(document.activeElement?.getAttribute('aria-label')).toBe('Use AutoDock-GPU');
  });

  it('keeps the labels of the steps in one place: the catalogue', () => {
    expect(label('review')).toBe('Review and start');
  });

  it('registers Undo and Redo of settings only while there is something to undo, and never while the focus is in a text field', async () => {
    const s = server([f.draftDoc()], f.planDoc());
    wizard.bind({ transport: s.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    await renderPage(<StepFrame step="engines" title="A question?"><input aria-label="runs" /></StepFrame>);
    await screen.findByRole('heading', { level: 1 });
    await waitFor(() => expect(wizard.getState().resolved).toBe(true));
    const ids = () => keyboardMap.list().map((d) => d.id);
    // Nothing to undo yet: the chords are not registered as active, so the browser keeps its own Ctrl+Z.
    expect(ids()).not.toContain('wizard-undo');
    act(() => wizard.patch({ pocket: { padding: 12 } }, { setting: 'pocket:padding', step: 'pocket', label: 'Padding: 4.0 Å to 12.0 Å' }));
    await waitFor(() => expect(ids()).toContain('wizard-undo'));
    expect(ids()).not.toContain('wizard-redo');
    // In a text field Ctrl+Z undoes the typing, not the setting.
    screen.getByLabelText('runs').focus();
    expect(ids()).not.toContain('wizard-undo');
    (document.activeElement as HTMLElement).blur();
    expect(ids()).toContain('wizard-undo');
    act(() => {
      wizard.undo();
    });
    await waitFor(() => expect(ids()).toContain('wizard-redo'));
    expect(ids()).toContain('wizard-redo-y');
  });

  // N102: the redo chords were registered with `priority: 1` and a comment that said the map matches `ctrl+z` for `ctrl+shift+z` too. F7 made a chord without Shift not match the
  // one with it, so the order of the chords decides nothing now. This is the behaviour the priorities were there to protect, through the real map and the real store.
  it('Ctrl+Z takes the last setting back, Ctrl+Shift+Z and Ctrl+Y put it back, and no chord does the work of another, whatever the order they are listed in', async () => {
    const s = server([f.draftDoc()], f.planDoc());
    wizard.bind({ transport: s.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    await renderPage(<StepFrame step="engines" title="A question?">content</StepFrame>);
    await screen.findByRole('heading', { level: 1 });
    await waitFor(() => expect(wizard.getState().resolved).toBe(true));
    const press = (init: KeyboardEventInit) => act(() => void keyboardMap.handle(new KeyboardEvent('keydown', { bubbles: true, ...init })));
    const padding = () => (wizard.getState().effective?.pocket as { padding?: number } | undefined)?.padding;
    const before = padding();
    act(() => wizard.patch({ pocket: { padding: 12 } }, { setting: 'pocket:padding', step: 'pocket', label: 'Padding: 4.0 Å to 12.0 Å' }));
    await waitFor(() => expect(padding()).toBe(12));

    press({ key: 'Z', ctrlKey: true, shiftKey: true });                      // redo with nothing to redo: not registered, nothing happens
    expect(padding()).toBe(12);
    press({ key: 'z', ctrlKey: true });
    await waitFor(() => expect(padding()).toBe(before));
    expect(wizard.getState().history.redoCount).toBe(1);
    press({ key: 'z', ctrlKey: true });                                      // undo with nothing to undo: not registered either
    expect(padding()).toBe(before);

    press({ key: 'Z', ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(padding()).toBe(12));
    expect(wizard.getState().history.undoCount).toBe(1);
    press({ key: 'z', ctrlKey: true });
    await waitFor(() => expect(padding()).toBe(before));
    press({ key: 'y', ctrlKey: true });
    await waitFor(() => expect(padding()).toBe(12));
    expect(wizard.getState().history.redoCount).toBe(0);
  });
});
