import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { unexplainedDisabledControls } from './a11y';
import { DecisionCard } from './DecisionCard';
import type { Decision } from './decisionTypes';
import { DecisionInbox, INBOX_EXPANDED, focusFirstDecision } from './DecisionInbox';
import { planFixtures as f } from './index';
import { renderPage } from './test-utils';

// The Decision card and the inbox (UX_SPEC 2.8, L5): golden copy, no preselection, a button that names the consequence.

const recommended = (id: string) => f.overLimitDecision({ options: f.overLimitDecision().options.map((o) => ({ ...o, recommended: o.id === id })) });

describe('DecisionCard', () => {
  it('is a fieldset whose legend is the question, with the options as radios and nothing chosen', () => {
    render(<DecisionCard decision={f.overLimitDecision()} onAnswer={vi.fn()} />);
    const group = screen.getByRole('group', { name: /3 molecules exceed AutoDock-GPU/ });
    expect(group.tagName).toBe('FIELDSET');
    const radios = within(group).getAllByRole('radio');
    expect(radios).toHaveLength(3);
    for (const radio of radios) expect((radio as HTMLInputElement).checked).toBe(false);
  });

  it('never preselects the recommended option, marks it Recommended and offers Use this', async () => {
    render(<DecisionCard decision={recommended('skip_ad')} onAnswer={vi.fn()} />);
    const radios = screen.getAllByRole('radio') as HTMLInputElement[];
    expect(radios.some((r) => r.checked)).toBe(false);
    expect(screen.getByText('Recommended')).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Use this: Skip 3 molecules for AutoDock-GPU/ }));
    expect((screen.getByRole('radio', { name: /Skip 3 molecules for AutoDock-GPU/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('keeps Apply my choice disabled, with its reason as text, until an option is chosen', () => {
    render(<DecisionCard decision={f.overLimitDecision()} onAnswer={vi.fn()} />);
    const apply = screen.getByRole('button', { name: 'Apply my choice' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(screen.getByText('Choose one of the options first.')).not.toBeNull();
    expect(apply.getAttribute('aria-describedby')).toBeTruthy();
  });

  it('names the consequence on the button once an option is chosen, and answers with that option', async () => {
    const onAnswer = vi.fn();
    const decision = f.overLimitDecision();
    render(<DecisionCard decision={decision} onAnswer={onAnswer} />);
    await userEvent.click(screen.getByRole('radio', { name: /Skip 3 molecules for AutoDock-GPU/ }));
    const apply = screen.getByRole('button', { name: 'Apply: Skip 3 molecules for AutoDock-GPU' });
    await userEvent.click(apply);
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer.mock.calls[0]?.[0].id).toBe('dec-over-limit');
    expect(onAnswer.mock.calls[0]?.[1].id).toBe('skip_ad');
  });

  it('says how many molecules and which engines a Decision concerns', () => {
    render(<DecisionCard decision={f.overLimitDecision()} onAnswer={vi.fn()} engineName={() => 'AutoDock-GPU'} />);
    expect(screen.getByText(/Affects 3 molecules · AutoDock-GPU · peptide-a, peptide-b, peptide-c/)).not.toBeNull();
  });

  it('says "the whole screen", not "0 molecules", for a Decision about the protein or an engine (the server names no molecule for it)', () => {
    const decision = { ...f.overLimitDecision(), kind: 'hetero_group', affects: { ligands: 0, engines: ['autodock-gpu', 'gnina'], ligand_names: null } } as unknown as Decision;
    render(<DecisionCard decision={decision} onAnswer={vi.fn()} engineName={(id) => (id === 'gnina' ? 'GNINA' : 'AutoDock-GPU')} />);
    expect(screen.getByText('Affects the whole screen · AutoDock-GPU and GNINA')).not.toBeNull();
    expect(screen.queryByText(/Affects 0 molecules/)).toBeNull();
  });

  it('counts one molecule as one molecule', () => {
    const decision = { ...f.overLimitDecision(), affects: { ligands: 1, engines: [], ligand_names: ['peptide-a'] } } as unknown as Decision;
    render(<DecisionCard decision={decision} onAnswer={vi.fn()} />);
    expect(screen.getByText('Affects 1 molecule · peptide-a')).not.toBeNull();
  });

  it('does not answer a choice that needs a written acknowledgement: it leads to where the acknowledgement is given', async () => {
    const onAnswer = vi.fn();
    const onAcknowledge = vi.fn();
    const base = f.overLimitDecision();
    const decision = { ...base, options: base.options.map((o, i) => (i === 0 ? { ...o, needs_ack: true, label: 'Dock as supplied' } : o)) };
    render(<DecisionCard decision={decision} onAnswer={onAnswer} onAcknowledge={onAcknowledge} />);
    await userEvent.click(screen.getByRole('radio', { name: /Dock as supplied/ }));
    expect(screen.queryByRole('button', { name: /^Apply:/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Acknowledge: Dock as supplied' }));
    expect(onAnswer).not.toHaveBeenCalled();
    expect(onAcknowledge).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/needs your written acknowledgement/)).not.toBeNull();
  });

  it('stays visible once answered, as a chip with who answered and when, and can be changed', async () => {
    const answered = f.overLimitDecision({ answered_by: { option: 'skip_ad', at: '2026-10-13T12:04:00.000Z', policy: null, reason: null } });
    render(<DecisionCard decision={answered} onAnswer={vi.fn()} />);
    expect(screen.getByText('Decided')).not.toBeNull();
    expect(screen.getByText('Skip 3 molecules for AutoDock-GPU')).not.toBeNull();
    expect(screen.getByText('your choice')).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Change my answer' }));
    expect((screen.getByRole('radio', { name: /Skip 3 molecules for AutoDock-GPU/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('names the Policy that answered it', () => {
    const answered = f.overLimitDecision({ answered_by: { option: 'skip_ad', at: '2026-10-13T12:04:00.000Z', policy: 'Triage', reason: null } });
    render(<DecisionCard decision={answered} onAnswer={vi.fn()} />);
    expect(screen.getByText('your policy Triage')).not.toBeNull();
  });

  it('is not dismissed by Escape', async () => {
    render(<DecisionCard decision={f.overLimitDecision()} onAnswer={vi.fn()} />);
    await userEvent.click(screen.getByRole('radio', { name: /Skip 3 molecules everywhere/ }));
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('group', { name: /3 molecules exceed/ })).not.toBeNull();
    expect((screen.getByRole('radio', { name: /Skip 3 molecules everywhere/ }) as HTMLInputElement).checked).toBe(true);
  });
});

describe('AC-NEW-04: every disabled control of a Decision card says why, in text', () => {
  it('names why Apply my choice waits, before an option is chosen', () => {
    render(<DecisionCard decision={f.overLimitDecision()} onAnswer={vi.fn()} />);
    expect(document.querySelectorAll('button[disabled]')).toHaveLength(1);
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });

  it('names why while the answer is being saved', () => {
    render(<DecisionCard decision={f.overLimitDecision()} onAnswer={vi.fn()} busy />);
    expect(screen.getByText('Saving your answer.')).not.toBeNull();
    expect(document.querySelectorAll('button[disabled]')).toHaveLength(1);
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });

  it('names where the acknowledgement is given, for a choice that needs one, when this page cannot take it', async () => {
    const base = f.overLimitDecision();
    const decision = { ...base, options: base.options.map((o, i) => (i === 0 ? { ...o, needs_ack: true, label: 'Dock as supplied' } : o)) };
    render(<DecisionCard decision={decision} onAnswer={vi.fn()} />);
    await userEvent.click(screen.getByRole('radio', { name: /Dock as supplied/ }));
    expect(screen.getByText('The acknowledgement is given on the Flexibility step.')).not.toBeNull();
    expect(document.querySelectorAll('button[disabled]')).toHaveLength(1);
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });
});

// H5: the server lists an option it will refuse (`available: false`, `why_not`): the Boltz-2 alignment's own-file option always, the ColabFold server while Work offline is on. The card
// drew it like any other, so it could be chosen and answered, and the answer failed. A listed option that cannot be chosen is disabled, says why in text, and is never the answer.
describe('an option the server says cannot be chosen', () => {
  const OWN = 'Give the path of your .a3m or .csv file as the MSA setting of Boltz-2 on the Engines step; this question then goes away.';
  const OFFLINE = 'Work offline is on, so nothing can be sent to the ColabFold server.';
  const msa = (over: Partial<Decision> = {}, online = false): Decision =>
    f.msaDecision({
      options: [
        { id: 'colabfold', label: 'Use the ColabFold server', consequence: "Your protein's sequence is sent to api.colabfold.com.", recommended: true, patch: [], needs_ack: false, policy_answerable: false, available: online, why_not: online ? null : OFFLINE },
        { id: 'own_file', label: 'Use my own alignment file', consequence: 'Nothing leaves this computer.', recommended: false, patch: [], needs_ack: false, policy_answerable: false, available: false, why_not: OWN },
        { id: 'skip', label: 'Skip the alignment', consequence: 'Less accurate predictions.', recommended: false, patch: [], needs_ack: false, policy_answerable: false, available: true, why_not: null },
      ],
      ...over,
    });
  const radio = (name: RegExp) => screen.getByRole('radio', { name }) as HTMLInputElement;

  it('is disabled with the server\'s reason as text beside it, linked to it, and the options that can be chosen stay live', () => {
    render(<DecisionCard decision={msa()} onAnswer={vi.fn()} />);
    for (const [name, why] of [[/ColabFold server/, OFFLINE], [/my own alignment file/, OWN]] as const) {
      expect(radio(name).disabled).toBe(true);
      const text = screen.getByText(why);
      expect(radio(name).getAttribute('aria-describedby')).toContain(text.id);
    }
    expect(radio(/Skip the alignment/).disabled).toBe(false);
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });

  it('cannot be chosen, answered or pressed with Use this, and the answer that can be given is the one that is sent', async () => {
    const onAnswer = vi.fn();
    render(<DecisionCard decision={msa()} onAnswer={onAnswer} />);
    await userEvent.click(radio(/ColabFold server/));
    await userEvent.click(radio(/my own alignment file/));
    expect(radio(/ColabFold server/).checked).toBe(false);
    expect((screen.getByRole('button', { name: 'Apply my choice' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /^Use this/ })).toBeNull();                       // the unavailable option is the recommended one: it is not offered as a shortcut
    await userEvent.click(radio(/Skip the alignment/));
    await userEvent.click(screen.getByRole('button', { name: 'Apply: Skip the alignment' }));
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer.mock.calls[0]?.[1].id).toBe('skip');
  });

  it('is live again when the server says it is available (online): the same card, no reason', async () => {
    const onAnswer = vi.fn();
    render(<DecisionCard decision={msa({}, true)} onAnswer={onAnswer} />);
    expect(radio(/ColabFold server/).disabled).toBe(false);
    expect(screen.queryByText(OFFLINE)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Use this: Use the ColabFold server/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Apply: Use the ColabFold server' }));
    expect(onAnswer.mock.calls[0]?.[1].id).toBe('colabfold');
  });

  it('still says something when the server gave no reason', () => {
    const bare = msa();
    bare.options = bare.options.map((o) => (o.id === 'own_file' ? { ...o, why_not: null } : o));
    render(<DecisionCard decision={bare} onAnswer={vi.fn()} />);
    expect(screen.getByText('This option cannot be chosen now.')).not.toBeNull();
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });

  it('is not preselected when an answer given before it became unavailable is changed', async () => {
    const answered = msa({ answered_by: { option: 'colabfold', at: '2026-12-05T12:00:00.000Z', policy: null, reason: null } });
    render(<DecisionCard decision={answered} onAnswer={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Change my answer' }));
    expect(radio(/ColabFold server/).checked).toBe(false);
    expect((screen.getByRole('button', { name: 'Apply my choice' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

// H5: the `salts` Decision (UX_SPEC 4.3) is answered on the entries of the molecule set (`PATCH /api/libraries/{id}/ligands/{name}` with `salt_choice`), never by the draft: the server refuses
// either option as an answer of the card. So the card has no options to choose from; it says where the answer is given and leads there.
describe('the salts Decision', () => {
  const NAMES = ['aspirin-na', 'ibuprofen-hcl', 'metformin-hcl'];
  const salts = (over: Partial<Decision> = {}): Decision => ({
    id: 'salts',
    kind: 'salts',
    question: '3 molecules are salts or mixtures of separate pieces and nobody chose what to do with them. Docked as they are, each would be docked as the whole mixture. What should happen?',
    required: true,
    options: [
      { id: 'keep_largest', label: 'Keep the largest piece of each', consequence: 'Each is docked as its largest piece; the original file stays in the set.', recommended: false, patch: [], needs_ack: false, policy_answerable: false, available: true, why_not: null },
      { id: 'reject', label: 'Reject them', consequence: 'Not docked by any engine; they stay in the set, unselected.', recommended: false, patch: [], needs_ack: false, policy_answerable: false, available: true, why_not: null },
    ],
    affects: { ligands: 3, engines: [], ligand_names: NAMES },
    step: 'molecules',
    answered_by: null,
    ligands: NAMES,
    link: { id: 'molecules', label: 'Choose on the Molecules step', kind: 'navigate', to: 'molecules' },
    ...over,
  });

  it('asks the server\'s question, offers no radio and no Apply (nothing it could send is accepted), and says where the answer is given', async () => {
    const onAnswer = vi.fn();
    await renderPage(<DecisionCard decision={salts()} onAnswer={onAnswer} />);
    expect(screen.getByText(/3 molecules are salts or mixtures of separate pieces/)).not.toBeNull();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /Apply/ })).toBeNull();
    const card = document.querySelector('[data-decision-card="salts"]') as HTMLElement;
    expect(card.getAttribute('data-kind')).toBe('salts');
    expect(within(card).getByText(/answered on each entry of the molecule set, not here/)).not.toBeNull();
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('names the entries that need a choice, five at most, and counts the rest', async () => {
    const many = Array.from({ length: 8 }, (_, i) => `salt-${i + 1}`);
    await renderPage(<DecisionCard decision={salts({ ligands: many, affects: { ligands: 8, engines: [], ligand_names: many } })} onAnswer={vi.fn()} />);
    const list = document.querySelector('[data-salts-entries]') as HTMLElement;
    expect(list.textContent).toContain('salt-1, salt-2, salt-3, salt-4, salt-5');
    expect(list.textContent).not.toContain('salt-6');
    expect(list.textContent).toContain('and 3 more');
  });

  it('leads to the Molecules step through the fix the server named', async () => {
    const { router } = await renderPage(<DecisionCard decision={salts()} onAnswer={vi.fn()} />, { path: '/screens/new/review' });
    await userEvent.click(screen.getByRole('button', { name: 'Choose on the Molecules step' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/screens/new/molecules'));
  });

  it('leads there too when the server sends no link, in the catalogue\'s words', async () => {
    const { router } = await renderPage(<DecisionCard decision={salts({ link: undefined })} onAnswer={vi.fn()} />, { path: '/screens/new/review' });
    await userEvent.click(screen.getByRole('button', { name: 'Choose on the Molecules step' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/screens/new/molecules'));
  });

  it('is what the inbox focuses first when a blocked Start leads to the open Decisions', async () => {
    await renderPage(<DecisionInbox decisions={[salts()]} onAnswer={vi.fn()} />);
    expect(focusFirstDecision()).toBe(true);
    expect(document.activeElement?.closest('[data-decision-card]')?.getAttribute('data-decision-card')).toBe('salts');
  });
});

describe('DecisionInbox', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => f.overLimitDecision({ id: `dec-${i}`, question: `Question ${i}?` }));

  it('expands at most three cards and lists the rest as a count', () => {
    render(<DecisionInbox decisions={many(5)} onAnswer={vi.fn()} />);
    expect(INBOX_EXPANDED).toBe(3);
    expect(document.querySelectorAll('[data-decision-card]:not([data-collapsed]):not([data-answered])')).toHaveLength(3);
    expect(screen.getByText('2 more Decisions')).not.toBeNull();
    expect(document.querySelectorAll('[data-decision-card][data-collapsed]')).toHaveLength(2);
  });

  it('opens a listed Decision by taking the place of the one opened longest ago, so no more than three are open', async () => {
    render(<DecisionInbox decisions={many(5)} onAnswer={vi.fn()} />);
    await userEvent.click(screen.getAllByRole('button', { name: 'Open' })[0] as HTMLElement);
    expect(document.querySelectorAll('[data-decision-card]:not([data-collapsed]):not([data-answered])')).toHaveLength(3);
    expect(document.querySelector('[data-decision-card="dec-3"]:not([data-collapsed])')).not.toBeNull();
    expect(document.querySelector('[data-decision-card="dec-0"][data-collapsed]')).not.toBeNull();
  });

  it('shows answered Decisions below as chips and says when nothing is open', () => {
    const answered = f.overLimitDecision({ id: 'done', answered_by: { option: 'skip_ad', at: '2026-10-13T12:04:00.000Z', policy: null, reason: null } });
    render(<DecisionInbox decisions={[answered]} onAnswer={vi.fn()} />);
    expect(screen.getByText('No Decision is waiting.')).not.toBeNull();
    expect(screen.getByText('1 Decision answered')).not.toBeNull();
    expect(document.querySelector('[data-decision-card="done"][data-answered]')).not.toBeNull();
  });

  it('moves focus to the first open Decision when asked (a blocked Start leads here, L5)', () => {
    render(<DecisionInbox decisions={many(2)} onAnswer={vi.fn()} />);
    expect(focusFirstDecision()).toBe(true);
    expect(document.activeElement?.getAttribute('type')).toBe('radio');
    expect(document.activeElement?.closest('[data-decision-card]')?.getAttribute('data-decision-card')).toBe('dec-0');
  });
});
