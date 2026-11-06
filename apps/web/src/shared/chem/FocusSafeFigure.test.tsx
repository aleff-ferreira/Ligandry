// A number that a keyboard can pass (WCAG 2.1.2): the provenance opens on hover and Enter, never from the focus alone, so Tab goes on
// instead of being taken into a popover (the trap of the shared Figure inside a dialog).
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { FocusSafeFigure as Figure } from './FocusSafeFigure';

const numbers = () => (
  <p>
    <Figure figure={{ state: 'value', value: 5 }} kind="count" basis="audit:benznidazole:branch" />
    <Figure figure={{ state: 'value', value: 15 }} kind="count" basis="audit:benznidazole:frozen" />
    <button type="button">Next control</button>
  </p>
);

describe('FocusSafeFigure', () => {
  it('does not open its provenance when it only receives the focus, so Tab moves on from one number to the next and out', async () => {
    const user = userEvent.setup();
    render(numbers());
    await user.tab();
    const first = screen.getAllByRole('button')[0] as HTMLElement;
    expect(document.activeElement).toBe(first);
    expect(document.querySelector('[data-radix-popper-content-wrapper]')).toBeNull();
    await user.tab();
    expect(document.activeElement).toBe(screen.getAllByRole('button')[1]);
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Next control' }));
    expect(document.querySelector('[data-radix-popper-content-wrapper]')).toBeNull();
  });

  it('opens its provenance on Enter and says where the number comes from', async () => {
    const user = userEvent.setup();
    render(numbers());
    await user.tab();
    await user.keyboard('{Enter}');
    const content = document.querySelector('[data-radix-popper-content-wrapper]');
    expect(content).not.toBeNull();
    expect(content?.textContent).toContain('audit:benznidazole:branch');
  });

  it('still opens on hover and still shows the number as the shared Figure does', async () => {
    const user = userEvent.setup();
    render(numbers());
    const first = screen.getAllByRole('button')[0] as HTMLElement;
    expect(first.textContent).toContain('5');
    expect(first.getAttribute('data-figure-state')).toBe('value');
    await user.hover(first);
    expect(document.querySelector('[data-radix-popper-content-wrapper]')).not.toBeNull();
  });
});
