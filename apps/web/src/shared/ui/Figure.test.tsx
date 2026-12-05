// The Figure (UX_SPEC 8.12): a number with no number is said to be missing, never printed as 0.0 (HT01: a blank is a bug, and an invented zero is worse), and
// its provenance popover follows the pointer: hovering shows it, leaving closes it, a click or Enter keeps it (F247). Until then hovering across a table
// left one 22 rem popover per cell until a click outside, and a click on a figure opened by hover closed it again.
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Figure, figureText } from './Figure';

describe('figureText for a figure whose state promises a number and has none', () => {
  it('says the number is not available, with the reason the document gives or the usual one, instead of 0', () => {
    const missing = { text: 'not available: engine did not report', unit: '', approx: false };
    expect(figureText({ figure: { state: 'value', value: null, unit: 'kcal/mol' }, kind: 'energy' })).toEqual(missing);
    expect(figureText({ figure: { state: 'value', unit: 'kcal/mol' }, kind: 'energy' })).toEqual(missing);
    expect(figureText({ figure: { state: 'estimated', value: undefined, unit: 'nM' }, kind: 'ki' })).toEqual(missing);
    expect(figureText({ figure: { state: 'value', value: Number.NaN, unit: 'kcal/mol' }, kind: 'energy' })).toEqual(missing);
    expect(figureText({ figure: { state: 'estimated', value: Number.POSITIVE_INFINITY, unit: 'nM' }, kind: 'ki' })).toEqual(missing);
    expect(figureText({ figure: { state: 'value', value: null, reason: 'the log was cut' }, kind: 'energy' }).text).toBe('not available: the log was cut');
  });

  it('still prints a real zero, a real number and the other states as before', () => {
    expect(figureText({ figure: { state: 'value', value: 0, unit: 'kcal/mol' }, kind: 'energy' }).text).toBe('0.0');
    expect(figureText({ figure: { state: 'zero', unit: 'kcal/mol' }, kind: 'energy' }).text).toBe('0.0');
    expect(figureText({ figure: { state: 'value', value: -7.2, unit: 'kcal/mol' }, kind: 'energy' }).text).toBe('−7.2');
    expect(figureText({ figure: { state: 'estimated', value: -7.2, unit: 'kcal/mol' }, kind: 'energy' })).toMatchObject({ text: '−7.2', approx: true });
    expect(figureText({ figure: { state: 'missing', reason: 'x' } }).text).toBe('not available: x');
  });

  it('draws it in a Figure as that text, not as a number', () => {
    render(<Figure figure={{ state: 'value', value: null, unit: 'kcal/mol' }} basis="a" kind="energy" />);
    expect(screen.getByRole('button').textContent).toContain('not available: engine did not report');
    expect(screen.getByRole('button').textContent).not.toContain('0.0');
  });
});

describe('the popover of a Figure', () => {
  const setup = () => {
    const user = userEvent.setup();
    render(
      <div>
        <Figure figure={{ state: 'value', value: -7.2, unit: 'kcal/mol' }} basis="a" kind="energy" />
        <Figure figure={{ state: 'value', value: -6.1, unit: 'kcal/mol' }} basis="b" kind="energy" />
      </div>,
    );
    const [a, b] = screen.getAllByRole('button') as [HTMLElement, HTMLElement];
    const popovers = () => document.querySelectorAll('[role="dialog"]').length;
    // Leaving a figure closes its popover after a short grace (so the pointer can cross the gap to the popover): wait it out.
    const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    return { user, a, b, popovers, wait };
  };

  it('opens on hover and closes when the pointer leaves, so hovering across a table leaves one popover, then none', async () => {
    const { user, a, b, popovers, wait } = setup();
    await user.hover(a);
    await waitFor(() => expect(popovers()).toBe(1));         // the portal mounts on the next commit: under load that is not yet when hover() returns
    await user.hover(b);
    await wait(400);
    expect(popovers()).toBe(1);
    expect(a.getAttribute('aria-expanded')).toBe('false');
    expect(b.getAttribute('aria-expanded')).toBe('true');
    await user.unhover(b);
    await wait(400);
    expect(popovers()).toBe(0);
  });

  it('stays open while the pointer is on the popover, so it can be read and its text selected, and closes when the pointer leaves that too', async () => {
    const { user, a, popovers, wait } = setup();
    await user.hover(a);
    const card = await screen.findByRole('dialog');
    await user.hover(card);
    await wait(600);
    expect(popovers()).toBe(1);
    await user.unhover(card);
    await wait(400);
    expect(popovers()).toBe(0);
  });

  it('keeps a popover that a click pinned, when the pointer leaves, and closes it on the next click or Esc', async () => {
    const { user, a, popovers, wait } = setup();
    await user.hover(a);
    await user.click(a);
    await waitFor(() => expect(popovers()).toBe(1));
    await user.unhover(a);
    await wait(500);
    expect(popovers()).toBe(1);
    await user.click(a);
    await waitFor(() => expect(popovers()).toBe(0));

    await user.click(a);
    await waitFor(() => expect(popovers()).toBe(1));
    await user.unhover(a);
    await wait(500);
    expect(popovers()).toBe(1);
    await user.keyboard('{Escape}');
    expect(popovers()).toBe(0);
  });

  it('opens on Enter and stays until dismissed; focus alone opens nothing (Tab must not trap, 2.1.2)', async () => {
    const { user, a, popovers, wait } = setup();
    await user.tab();
    expect(document.activeElement).toBe(a);
    expect(popovers()).toBe(0);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(popovers()).toBe(1));
    await wait(500);
    expect(popovers()).toBe(1);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(popovers()).toBe(0));
  });

  it('closes a pinned popover when another figure is clicked', async () => {
    const { user, a, b, popovers } = setup();
    await user.click(a);
    await waitFor(() => expect(popovers()).toBe(1));
    await user.click(b);
    await waitFor(() => expect(a.getAttribute('aria-expanded')).toBe('false'));
    expect(popovers()).toBe(1);
    expect(a.getAttribute('aria-expanded')).toBe('false');
    expect(b.getAttribute('aria-expanded')).toBe('true');
  });
});
