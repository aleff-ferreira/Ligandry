// F330: the AutoDock4Zn NA-TZ retype on the planning side (API_CONTRACT 5.9a). The Plan documents are the real ones of the SC-74020 control on the real 1HOV AutoDock4Zn maps
// (natzFixture.ts: the notices with their apply fixes, `plan.na_tz`, the blocker), in four states of the draft's answer. A person reviews the atoms, applies the notice's own fix,
// sees what the Plan made of it and takes it back; everything the page does with the draft goes through the real store.
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Draft, Fix, Plan } from '../api';
import { collectChanges } from './changes';
import { naTzPlan, planFixtures as f, unexplainedDisabledControls } from './index';
import { NaTzPanel } from './NaTzPanel';
import { NaTzReview } from './NaTzReview';
import { RETYPE_UNDO, hasRetypeAnswer, retypeState, retypeText } from './natz';
import { applyMergePatch, type Plain } from './patch';
import { wizard, type DraftTransport } from './store';
import { newQueryClient, renderPage } from './test-utils';

const RULE_FIX = 'Retype 2 tertiary-amine and sulfonamide nitrogens in 1 molecules to N';
const ONE_FIX = 'Retype atom 25, atom 28 of sc74020_init to N';

const fixesOf = (plan: Plan, code = 'ADG-NA-TZ'): Fix[] => plan.notices.find((n) => n.code === code)?.fixes ?? [];
const draftWith = (molecules: Record<string, unknown> = {}): Draft => {
  const base = f.draftDoc();
  return { ...base, molecules: { ...base.molecules, ...molecules } } as Draft;
};

describe('NaTzReview: the atoms, the answer and the way back', () => {
  it('shows nothing for a Plan without na_tz (no TZ in the maps, or no atom typed NA)', () => {
    const { container } = render(<NaTzReview plan={f.planDoc()} draft={f.draftDoc()} onFix={vi.fn()} onUndo={vi.fn()} />);
    expect(container.innerHTML).toBe('');
  });

  it('with no answer: the heads-up and its fixes, every atom with what it is and whether the rule would retype it, and no undo', () => {
    const onFix = vi.fn();
    const plan = naTzPlan('open');
    const { container } = render(<NaTzReview plan={plan} draft={draftWith()} onFix={onFix} onUndo={vi.fn()} />);
    const region = screen.getByRole('region', { name: 'Atoms typed NA: 2 in 1' });
    const panel = container.querySelector('[data-na-tz]') as HTMLElement;
    // The panel is a labelled section; its state is a word, not a colour.
    expect(screen.getByRole('heading', { name: 'Nitrogen atoms the zinc grid pulls onto its TZ atom' })).toBeTruthy();
    expect(panel.getAttribute('aria-labelledby')).toBe(screen.getByRole('heading', { name: /Nitrogen atoms/ }).id);
    expect(within(panel).getByText('Nothing is retyped')).toBeTruthy();
    // The server's own words for the notice, and the molecule it is about, by name.
    expect(within(panel).getByText(/1 of 1 molecules checked has a nitrogen typed NA/)).toBeTruthy();
    expect(within(panel).getByText(/about -3\.9 kcal\/mol per atom at its best/)).toBeTruthy();
    expect(container.querySelector('[data-notice-ligands]')?.textContent).toBe('Molecules: sc74020_init');
    // The atoms, by kind, with their neighbours and the rule's verdict.
    expect(region.querySelector('[data-na-molecule="sc74020_init"]')).not.toBeNull();
    const sulfonamide = region.querySelector('[data-na-atom="25"]') as HTMLElement;
    const amine = region.querySelector('[data-na-atom="28"]') as HTMLElement;
    expect(sulfonamide.getAttribute('data-na-kind')).toBe('sulfonamide');
    expect(sulfonamide.textContent).toContain('sulfonamide nitrogen, atom 25');
    expect(sulfonamide.textContent).toContain('bonded to S22, C26, C34');
    expect(sulfonamide.textContent).toContain('Rarely binds zinc: the recommended rule retypes it');
    expect(sulfonamide.textContent).toContain('Typed NA');
    expect(amine.getAttribute('data-na-kind')).toBe('tertiary_amine');
    expect(amine.textContent).toContain('tertiary amine nitrogen, atom 28');
    // The notice's own fixes are the way to answer; there is nothing to take back yet.
    fireEvent.click(screen.getByRole('button', { name: RULE_FIX }));
    expect(onFix).toHaveBeenCalledWith(fixesOf(plan)[0]);
    expect(onFix.mock.calls[0]?.[0].patch).toEqual([{ op: 'add', path: '/molecules/retype_rule', value: 'recommended' }]);
    fireEvent.click(screen.getByRole('button', { name: ONE_FIX }));
    expect(onFix.mock.calls[1]?.[0].patch).toEqual([{ op: 'add', path: '/molecules/retype', value: { sc74020_init: [25, 28] } }]);
    expect(screen.queryByRole('button', { name: 'Put the NA types back' })).toBeNull();
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('with the rule applied: what the Plan retyped, the answer in words, the sealed list, each atom marked, and the way back', () => {
    const onUndo = vi.fn();
    const { container } = render(<NaTzReview plan={naTzPlan('rule')} draft={draftWith({ retype_rule: 'recommended' })} onFix={vi.fn()} onUndo={onUndo} />);
    const panel = container.querySelector('[data-na-tz]') as HTMLElement;
    expect(within(panel).getByText('2 atoms are retyped to N')).toBeTruthy();
    expect(within(panel).getByText(/2 nitrogen atoms in 1 molecules are retyped from NA to N \(your choice\)/)).toBeTruthy();
    expect(within(panel).getByText(/Your answer is the recommended rule: the tertiary-amine and sulfonamide nitrogens of every molecule/)).toBeTruthy();
    expect(within(panel).getByText('The list of retyped atoms is sealed with the plan (SHA-256 beginning 1113f142ac6f) and named in the Methods text.')).toBeTruthy();
    expect(panel.querySelectorAll('[data-na-atom]')).toHaveLength(2);
    expect(Array.from(panel.querySelectorAll('[data-na-atom]')).every((a) => a.textContent?.includes('Retyped to N'))).toBe(true);
    // Nothing is left open: no heads-up to answer.
    expect(panel.querySelector('[data-notice="ADG-NA-TZ"]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Put the NA types back' }));
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('with one atom chosen: the heads-up stays for the other, and the answer says whose atoms it names', () => {
    const { container } = render(<NaTzReview plan={naTzPlan('one')} draft={draftWith({ retype: { sc74020_init: [25] } })} onFix={vi.fn()} onUndo={vi.fn()} />);
    const panel = container.querySelector('[data-na-tz]') as HTMLElement;
    expect(within(panel).getByText('1 atom is retyped to N')).toBeTruthy();
    expect(within(panel).getByText('Your answer names atoms of 1 molecule.')).toBeTruthy();
    expect(panel.querySelector('[data-notice="ADG-NA-TZ"]')).not.toBeNull();
    expect(panel.querySelector('[data-na-atom="25"]')?.textContent).toContain('Retyped to N');
    expect(panel.querySelector('[data-na-atom="28"]')?.textContent).toContain('Typed NA');
    expect(screen.getByRole('button', { name: 'Put the NA types back' })).toBeTruthy();
  });

  it('an answer that names an atom the files do not have: the plan resolves nothing, the answer can still be taken back', () => {
    const { container } = render(<NaTzReview plan={naTzPlan('stale')} draft={draftWith({ retype: { sc74020_init: [99] } })} onFix={vi.fn()} onUndo={vi.fn()} />);
    const panel = container.querySelector('[data-na-tz]') as HTMLElement;
    // Not a word of "retyped": the Plan resolved no atom, and says why in the problem it raises (the blocker is the Problems list's).
    expect(within(panel).getByText('Your answer is saved, not applied yet')).toBeTruthy();
    expect(within(panel).getByText(/The plan does not apply your answer yet\. If a problem above names an atom the file does not have/)).toBeTruthy();
    expect(panel.querySelector('[data-na-atom="25"]')?.textContent).toContain('Typed NA');
    expect(screen.getByRole('button', { name: 'Put the NA types back' })).toBeTruthy();
  });

  it('says when the list is cut: the server names the first fifty molecules only', () => {
    const plan = naTzPlan('open');
    plan.na_tz = { ...plan.na_tz!, with_na: 73, truncated: true };
    const { container } = render(<NaTzReview plan={plan} draft={draftWith()} onFix={vi.fn()} onUndo={vi.fn()} />);
    expect(container.textContent).toContain('The list shows the first 1 of 73 molecules that have atoms typed NA.');
  });
});

describe('the answer in words and the edit that takes it back', () => {
  it('reads the state from the draft and from what the Plan resolved', () => {
    expect(retypeState(naTzPlan('open'), draftWith())).toEqual({ atoms: 0, molecules: 0, rule: null, chosen: 0, answered: false });
    expect(retypeState(naTzPlan('rule'), draftWith({ retype_rule: 'recommended' }))).toEqual({ atoms: 2, molecules: 1, rule: 'recommended', chosen: 0, answered: true });
    expect(retypeState(naTzPlan('one'), draftWith({ retype: { sc74020_init: [25] } }))).toMatchObject({ atoms: 1, molecules: 1, rule: null, chosen: 1, answered: true });
    // The draft's answer before the Plan has caught up with it.
    expect(retypeState(naTzPlan('open'), draftWith({ retype_rule: 'recommended' }))).toMatchObject({ atoms: 0, rule: 'recommended', answered: true });
    expect(retypeText(retypeState(naTzPlan('open'), draftWith({ retype_rule: 'recommended' })))).toBe('Your answer is saved, not applied yet');
    expect(retypeText(retypeState(naTzPlan('rule'), draftWith({ retype_rule: 'recommended' })))).toBe('2 atoms are retyped to N');
    expect(retypeText(retypeState(null, null))).toBe('Nothing is retyped');
  });

  it('the undo is a merge patch that deletes the rule and the atoms, and nothing else', () => {
    expect(RETYPE_UNDO).toEqual({ molecules: { retype: null, retype_rule: null } });
    const answered = draftWith({ retype_rule: 'recommended', retype: { sc74020_init: [25, 28] } });
    expect(hasRetypeAnswer(answered)).toBe(true);
    const after = applyMergePatch(answered, RETYPE_UNDO);
    expect(hasRetypeAnswer(after)).toBe(false);
    expect(after.molecules).toEqual(f.draftDoc().molecules);
    expect(hasRetypeAnswer(f.draftDoc())).toBe(false);
  });

  it('is a setting of the tray: listed with what it is now, reset by taking the answer back', () => {
    const sources = { draft: draftWith({ retype_rule: 'recommended' }), plan: naTzPlan('rule'), engines: [], schemas: {} };
    const retype = collectChanges(sources).find((c) => c.id === 'molecules:retype');
    expect(retype).toMatchObject({ step: 'engines', label: 'Nitrogen atoms retyped from NA to N', from: 'Nothing is retyped', to: '2 atoms are retyped to N', field: 'natz' });
    expect(retype?.reset).toEqual(RETYPE_UNDO);
    expect(collectChanges({ ...sources, draft: draftWith(), plan: naTzPlan('open') }).find((c) => c.id === 'molecules:retype')).toBeUndefined();
  });
});

describe('NaTzPanel on the real store: apply the notice\'s fix, take it back, Ctrl+Z', () => {
  /** A server that keeps the draft, merges patches as a server does, and computes the Plan the real backend computed for the answer the draft holds. */
  function server() {
    let doc = f.draftDoc();
    let n = 1;
    const patched: Plain[] = [];
    const planOf = (d: Draft): Plan => {
      const m = d.molecules as { retype?: Record<string, number[]>; retype_rule?: string | null };
      const state = m.retype_rule === 'recommended' ? 'rule' : Object.keys(m.retype ?? {}).length > 0 ? 'one' : 'open';
      return naTzPlan(state, { draft_id: d.id, draft_hash: d.draft_hash });
    };
    const transport: DraftTransport = {
      listDrafts: async () => [doc],
      createDraft: async () => doc,
      patchDraft: async (_id, _etag, body) => {
        patched.push(body);
        n += 1;
        doc = { ...applyMergePatch(doc, body), etag: `"v${n}"`, draft_hash: `hash-${n}` } as Draft;
        return doc;
      },
      computePlan: async () => planOf(doc),
      getPlan: async () => planOf(doc),
    };
    return { transport, patched, current: () => doc };
  }
  const molecules = (d: Draft) => d.molecules as { retype?: unknown; retype_rule?: unknown };

  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => wizard.reset());

  it('applies the rule as a recorded edit, shows what the Plan made of it, takes it back from the panel, and Ctrl+Z puts it back', async () => {
    const s = server();
    wizard.bind({ transport: s.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    await act(async () => {
      await wizard.resolveActive({ force: true });
    });
    const { container } = await renderPage(<NaTzPanel />, { client: newQueryClient() });
    const panel = () => container.querySelector('[data-na-tz]') as HTMLElement;
    await waitFor(() => expect(panel()).not.toBeNull());
    expect(within(panel()).getByText('Nothing is retyped')).toBeTruthy();

    // The notice's own fix: the rule. It is an edit of the draft that names `molecules.retype_rule`, and a recorded one.
    fireEvent.click(within(panel()).getByRole('button', { name: RULE_FIX }));
    await waitFor(() => expect(molecules(s.current()).retype_rule).toBe('recommended'));
    expect(wizard.getState().history.undoEntry?.label).toBe(RULE_FIX);
    await waitFor(() => expect(within(panel()).getByText('2 atoms are retyped to N')).toBeTruthy());
    expect(within(panel()).getByText(/Your answer is the recommended rule/)).toBeTruthy();

    // Take it back from the panel: the rule and the atoms are deleted from the draft, the Plan lists the atoms as typed NA again and offers the fixes anew.
    fireEvent.click(within(panel()).getByRole('button', { name: 'Put the NA types back' }));
    await waitFor(() => expect(molecules(s.current()).retype_rule).toBeUndefined());
    expect(s.patched.at(-1)).toEqual({ molecules: { retype: null, retype_rule: null } });
    await waitFor(() => expect(within(panel()).getByText('Nothing is retyped')).toBeTruthy());
    expect(within(panel()).getByRole('button', { name: RULE_FIX })).toBeTruthy();
    expect(within(panel()).queryByRole('button', { name: 'Put the NA types back' })).toBeNull();
    expect(wizard.getState().history.undoEntry?.label).toBe('Nitrogen atoms retyped from NA to N: 2 atoms are retyped to N to Nothing is retyped');

    // Ctrl+Z takes the take-back back: the rule is on again. Once more takes the fix back.
    await act(async () => void wizard.undo());
    await waitFor(() => expect(molecules(s.current()).retype_rule).toBe('recommended'));
    await act(async () => void wizard.undo());
    await waitFor(() => expect(molecules(s.current()).retype_rule).toBeUndefined());
    expect(wizard.getState().history.undoEntry).toBeNull();
  });

  it('a fix for one molecule is an edit of the draft that names its atoms, and Ctrl+Z restores the draft that had no answer', async () => {
    const s = server();
    wizard.bind({ transport: s.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    await act(async () => {
      await wizard.resolveActive({ force: true });
    });
    const { container } = await renderPage(<NaTzPanel />, { client: newQueryClient() });
    await waitFor(() => expect(container.querySelector('[data-na-tz]')).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: ONE_FIX }));
    await waitFor(() => expect(molecules(s.current()).retype).toEqual({ sc74020_init: [25, 28] }));
    expect(wizard.getState().history.undoEntry).toMatchObject({ label: ONE_FIX, step: 'molecules' });
    await act(async () => void wizard.undo());
    await waitFor(() => expect(molecules(s.current()).retype).toBeUndefined());
  });
});
