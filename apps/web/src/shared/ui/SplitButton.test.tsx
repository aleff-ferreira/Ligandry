// SplitButton (UX_SPEC 8.13): the chevron declares aria-haspopup="menu" and the list has the roles menu and menuitem, which promise what a menu does:
// focus moves into it, the arrow keys move between its items, Esc closes it and gives the focus back, a click outside dismisses it (F243).
// Until then only a toggle existed: focus stayed on the chevron, ArrowDown did nothing and the list stayed open.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SplitButton } from './Button';

function setup() {
  const onMain = vi.fn();
  const selected: string[] = [];
  render(
    <div>
      <SplitButton
        menuLabel="More export options"
        onClick={onMain}
        options={[
          { id: 'slurm', label: 'Export for Slurm', onSelect: () => selected.push('slurm') },
          { id: 'busy', label: 'Export to the cluster', onSelect: () => selected.push('busy'), disabledReason: 'Not while computing' },
          { id: 'json', label: 'Export as JSON', onSelect: () => selected.push('json') },
        ]}
      >
        Export script
      </SplitButton>
      <button type="button">outside</button>
    </div>,
  );
  const chevron = () => screen.getByRole('button', { name: 'More export options' });
  const item = (name: string) => screen.getByRole('menuitem', { name: new RegExp(name) });
  return { onMain, selected, chevron, item, user: userEvent.setup() };
}

describe('SplitButton menu', () => {
  it('opens on a click of the chevron and moves the focus to its first item; the main button does not open it', async () => {
    const { chevron, item, onMain, user } = setup();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(chevron().getAttribute('aria-expanded')).toBe('false');
    await user.click(screen.getByRole('button', { name: 'Export script' }));
    expect(onMain).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('menu')).toBeNull();

    await user.click(chevron());
    expect(screen.getByRole('menu')).not.toBeNull();
    expect(chevron().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(item('Export for Slurm'));
  });

  it('opens from the keyboard: Enter on the chevron to the first item, ArrowDown too, ArrowUp to the last', async () => {
    const { chevron, item, user } = setup();
    chevron().focus();
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(item('Export for Slurm'));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(chevron());

    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(item('Export for Slurm'));
    await user.keyboard('{Escape}');

    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(item('Export as JSON'));
  });

  it('moves between the items with the arrow keys, wraps round, skips a disabled item, and goes to the ends with Home and End', async () => {
    const { chevron, item, user } = setup();
    await user.click(chevron());
    expect(document.activeElement).toBe(item('Export for Slurm'));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(item('Export as JSON'));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(item('Export for Slurm'));
    await user.keyboard('{ArrowUp}');
    expect(document.activeElement).toBe(item('Export as JSON'));
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(item('Export for Slurm'));
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(item('Export as JSON'));
  });

  it('closes on Escape and gives the focus back to the chevron', async () => {
    const { chevron, user } = setup();
    await user.click(chevron());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(chevron());
    expect(chevron().getAttribute('aria-expanded')).toBe('false');
  });

  it('closes on a click outside, and on Tab (focus goes on to the next control)', async () => {
    const { chevron, user } = setup();
    await user.click(chevron());
    await user.click(screen.getByRole('button', { name: 'outside' }));
    expect(screen.queryByRole('menu')).toBeNull();

    await user.click(chevron());
    expect(screen.getByRole('menu')).not.toBeNull();
    await user.keyboard('{Tab}');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('runs the item chosen with Enter or a click, closes, and returns the focus to the chevron; a disabled item does nothing', async () => {
    const { chevron, item, selected, user } = setup();
    await user.click(chevron());
    await user.keyboard('{Enter}');
    expect(selected).toEqual(['slurm']);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(chevron());

    await user.click(chevron());
    await user.click(item('Export as JSON'));
    expect(selected).toEqual(['slurm', 'json']);
    expect(screen.queryByRole('menu')).toBeNull();

    await user.click(chevron());
    await user.click(item('Export to the cluster'));
    expect(selected).toEqual(['slurm', 'json']);
  });

  it('toggles shut when the chevron is clicked again, and points aria-controls at the list only while it exists', async () => {
    const { chevron, user } = setup();
    expect(chevron().getAttribute('aria-controls')).toBeNull();
    await user.click(chevron());
    expect(chevron().getAttribute('aria-controls')).toBe(screen.getByRole('menu').id);
    await user.click(chevron());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(chevron().getAttribute('aria-controls')).toBeNull();
  });
});
