import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { unexplainedDisabledControls } from './a11y';
import { DecisionCard } from './DecisionCard';
import { DecisionInbox, INBOX_EXPANDED, focusFirstDecision } from './DecisionInbox';
import { planFixtures as f } from './index';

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
