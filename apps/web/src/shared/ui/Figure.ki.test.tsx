// A docking-derived Ki is read with two significant digits and its range is worded in its own units (UX_SPEC 8.11): a docking score
// carries a few kcal/mol of error, so `696.22 nM` would claim a precision the number does not have.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Figure, figureText } from './index';

const NBSP = '\u00a0';

describe('Figure kind ki', () => {
  it('prints an estimated Ki with two significant digits and the unit its rounded number needs', () => {
    const estimated = { state: 'estimated' as const, value: 696.22, unit: 'nM', evidence: 'estimate' as const };
    expect(figureText({ figure: estimated, kind: 'ki' })).toEqual({ text: '700', unit: 'nM', approx: true });
    expect(figureText({ figure: { ...estimated, value: 6200 }, kind: 'ki', where: 'popover' })).toEqual({ text: '6.2', unit: 'µM', approx: true });
    expect(figureText({ figure: { ...estimated, value: 999.6 }, kind: 'ki' })).toEqual({ text: '1', unit: 'µM', approx: true });
  });

  it('reads a Ki the server sent in micromolar', () => {
    const figure = { state: 'estimated' as const, value: 0.69622, unit: 'µM', evidence: 'estimate' as const };
    expect(figureText({ figure, kind: 'ki' })).toEqual({ text: '700', unit: 'nM', approx: true });
  });

  it('does not reinterpret a number whose unit is not a concentration', () => {
    const figure = { state: 'value' as const, value: -8.4, unit: 'kcal/mol' };
    const shown = figureText({ figure, kind: 'ki' });
    expect(shown.text).toBe('−8.40');
    expect(shown.unit).toBe('kcal/mol');
  });

  it('puts the range in the provenance popover in the same units, not as two bare numbers', async () => {
    const user = userEvent.setup();
    render(
      <Figure
        figure={{ state: 'estimated', value: 696.22, unit: 'nM', evidence: 'estimate', uncertainty: { low: 23.2, high: 20886 } }}
        kind="ki"
        basis="derived:ki:benznidazole"
      />,
    );
    const trigger = screen.getByRole('button');
    expect(trigger.textContent).toContain('700');
    expect(trigger.textContent).not.toContain('696');
    trigger.focus();
    await user.keyboard('{Enter}');
    const popper = document.querySelector('[data-radix-popper-content-wrapper]');
    expect(popper?.textContent).toContain(`23${NBSP}nM to 21${NBSP}µM`);
    expect(popper?.textContent).not.toContain('23.20');
    expect(popper?.textContent).not.toContain('20,886');
  });
});
