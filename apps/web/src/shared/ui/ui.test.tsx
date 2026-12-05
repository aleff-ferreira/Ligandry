// Regression coverage for W2 cross-stream accessibility contracts (UX_SPEC 8.12, 8.13, AC-NEW-04, WCAG 2.1.2).
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Button, ChoiceCardGroup, Figure } from './index';

describe('Figure keyboard behaviour', () => {
  it('does not trap Tab focus when tabbing across numbers, and opens provenance on Enter', async () => {
    const user = userEvent.setup();
    render(
      <div>
        <Figure figure={{ state: 'value', value: 12 }} kind="count" basis="receptor:tr:atoms" />
        <Figure figure={{ state: 'value', value: 4 }} kind="count" basis="receptor:tr:chains" />
        <button type="button">After figures</button>
      </div>,
    );
    await user.tab();
    expect(document.querySelector('[data-radix-popper-content-wrapper]')).toBeNull();
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'After figures' }));

    const first = screen.getAllByRole('button')[0] as HTMLElement;
    first.focus();
    await user.keyboard('{Enter}');
    const popper = document.querySelector('[data-radix-popper-content-wrapper]');
    expect(popper).not.toBeNull();
    expect(popper?.textContent).toContain('receptor:tr:atoms');
  });
});

describe('Button disabled and loading reasons', () => {
  it('provides a visible reason when loading without disabledReason and preserves caller aria-describedby', () => {
    render(
      <div>
        <p id="extra-desc">Supported formats</p>
        <Button loading aria-describedby="extra-desc">
          Save
        </Button>
      </div>,
    );
    const btn = screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    const described = btn.getAttribute('aria-describedby') ?? '';
    expect(described).toContain('extra-desc');
    const ids = described.split(/\s+/).filter(Boolean);
    expect(ids.length).toBe(2);
    const reasonEl = document.getElementById(ids.find((id) => id !== 'extra-desc') ?? '');
    expect(reasonEl?.textContent?.trim().length).toBeGreaterThan(0);
  });

  it('can leave the sentence to the field that owns it: disabled and described by that text, with no second copy beside the button', () => {
    render(
      <div>
        <p id="field-why">This version does not use it yet.</p>
        <Button disabledReason="This version does not use it yet." reasonElsewhere="field-why">
          Step
        </Button>
      </div>,
    );
    const btn = screen.getByRole('button', { name: 'Step' }) as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.getAttribute('aria-describedby')).toBe('field-why');
    expect(screen.getAllByText('This version does not use it yet.')).toHaveLength(1);
  });
});

describe('ChoiceCardGroup unique option ids', () => {
  it('generates distinct element ids when two groups share option values on one page', () => {
    render(
      <div>
        <ChoiceCardGroup
          legend="First question"
          value="keep"
          onChange={() => undefined}
          options={[{ value: 'keep', title: 'Keep', consequence: 'Stays in place.' }]}
        />
        <ChoiceCardGroup
          legend="Second question"
          value="keep"
          onChange={() => undefined}
          options={[{ value: 'keep', title: 'Keep too', consequence: 'Also stays.' }]}
        />
      </div>,
    );
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(radios[0]?.id).not.toBe(radios[1]?.id);
  });
});
