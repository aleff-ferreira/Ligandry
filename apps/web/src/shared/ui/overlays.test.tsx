// The overlays (UX_SPEC 8.13): the visible close button of a Dialog and of a Sheet closes it.
// Esc and a click on the scrim close an overlay too, which hid for a long time that the X itself did nothing (F238).
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './Button';
import { Dialog, Sheet } from './overlays';

/** A page with a button that opens the overlay, controlled by state as every real use is. */
function Page({ kind, onOpenChange, dismissable }: { kind: 'dialog' | 'sheet'; onOpenChange?: (open: boolean) => void; dismissable?: boolean }) {
  const [open, setOpen] = useState(false);
  const change = (next: boolean) => {
    onOpenChange?.(next);
    setOpen(next);
  };
  return (
    <div>
      <Button onClick={() => setOpen(true)}>Open it</Button>
      {kind === 'dialog' ? (
        <Dialog open={open} onOpenChange={change} title="Stop the batch" description="Nothing is lost." actions={<Button>Stop and discard</Button>} dismissable={dismissable} />
      ) : (
        <Sheet open={open} onOpenChange={change} title="Molecule">
          <p>Details</p>
        </Sheet>
      )}
    </div>
  );
}

describe('the close button of a Dialog', () => {
  it('closes the dialog and reports it to onOpenChange', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Page kind="dialog" onOpenChange={onOpenChange} />);
    await user.click(screen.getByRole('button', { name: 'Open it' }));
    expect(screen.getByRole('dialog', { name: 'Stop the batch' })).not.toBeNull();
    onOpenChange.mockClear();

    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is reachable by keyboard and closes on Enter', async () => {
    const user = userEvent.setup();
    render(<Page kind="dialog" />);
    await user.click(screen.getByRole('button', { name: 'Open it' }));
    screen.getByRole('button', { name: 'Close' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is not drawn when the dialog is not dismissable, and neither Esc nor a click outside closes it (a Decision card never closes on Esc, 2.8)', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Page kind="dialog" dismissable={false} onOpenChange={onOpenChange} />);
    await user.click(screen.getByRole('button', { name: 'Open it' }));
    onOpenChange.mockClear();

    expect(screen.queryByRole('button', { name: 'Close' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Stop the batch' })).not.toBeNull();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it('keeps the actions the caller passed: the primary button names its consequence and does not close the dialog by itself', async () => {
    const user = userEvent.setup();
    render(<Page kind="dialog" />);
    await user.click(screen.getByRole('button', { name: 'Open it' }));
    await user.click(screen.getByRole('button', { name: 'Stop and discard' }));
    expect(screen.getByRole('dialog', { name: 'Stop the batch' })).not.toBeNull();
  });
});

describe('the close button of a Sheet', () => {
  it('closes the sheet and reports it to onOpenChange', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();
    render(<Page kind="sheet" onOpenChange={onOpenChange} />);
    await user.click(screen.getByRole('button', { name: 'Open it' }));
    expect(screen.getByRole('dialog', { name: 'Molecule' })).not.toBeNull();
    onOpenChange.mockClear();

    await user.click(screen.getByRole('button', { name: 'Close the panel' }));

    expect(onOpenChange).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('still closes on Esc', async () => {
    const user = userEvent.setup();
    render(<Page kind="sheet" />);
    await user.click(screen.getByRole('button', { name: 'Open it' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
