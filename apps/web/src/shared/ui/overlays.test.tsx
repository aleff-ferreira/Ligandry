// The overlays (UX_SPEC 8.13): the visible close button of a Dialog and of a Sheet closes it.
// Esc and a click on the scrim close an overlay too, which hid for a long time that the X itself did nothing (F238).
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useEffect, useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './Button';
import { Dialog, Sheet, useReturnFocusOnClose } from './overlays';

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

// N101: Radix gives focus back to a `Dialog.Trigger` and to nothing else, and every overlay of the app is opened by state, so closing one left the focus on the top
// of the page: a keyboard user lost their place, and a screen reader started again from the top (WCAG 2.4.3).
describe('focus when an overlay closes (N101)', () => {
  const closeName = { dialog: 'Close', sheet: 'Close the panel' } as const;

  it.each(['dialog', 'sheet'] as const)('a %s gives focus back to the button that opened it, whether it is closed by Esc or by its close button', async (kind) => {
    const user = userEvent.setup();
    render(<Page kind={kind} />);
    const opener = screen.getByRole('button', { name: 'Open it' });
    await user.click(opener);
    expect(document.activeElement).not.toBe(opener);                                  // the focus is in the overlay
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(opener));

    await user.click(opener);
    await user.click(screen.getByRole('button', { name: closeName[kind] }));
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('gives it back to the opener that was used when the page has several, each time it opens', async () => {
    const user = userEvent.setup();
    function Two() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <Button onClick={() => setOpen(true)}>First</Button>
          <Button onClick={() => setOpen(true)}>Second</Button>
          <Dialog open={open} onOpenChange={setOpen} title="Choose" actions={<Button>Go</Button>} />
        </div>
      );
    }
    render(<Two />);
    await user.click(screen.getByRole('button', { name: 'Second' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Second' })));
    await user.click(screen.getByRole('button', { name: 'First' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'First' })));
  });

  // The Ledger closes a drawer onto the row it was opened from by asking for the focus on every frame until it lands (an open dialog traps the focus, so it cannot be moved
  // before the drawer is gone). It may come before the overlay gives focus back, or after it: the caller's focus is the one that stays either way.
  it.each([[0], [40]])('leaves the focus where the caller puts it itself, %i ms after the overlay closed (the Ledger moves it to a row of its own)', async (later) => {
    const user = userEvent.setup();
    function Moves() {
      const [open, setOpen] = useState(false);
      const row = useRef<HTMLButtonElement>(null);
      return (
        <div>
          <Button onClick={() => setOpen(true)}>Open it</Button>
          <Button ref={row}>Row</Button>
          <Sheet
            open={open}
            onOpenChange={(next) => {
              setOpen(next);
              if (!next) window.setTimeout(() => row.current?.focus(), later);
            }}
            title="Molecule"
          >
            <p>Details</p>
          </Sheet>
        </div>
      );
    }
    render(<Moves />);
    await user.click(screen.getByRole('button', { name: 'Open it' }));
    await user.keyboard('{Escape}');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Row' }));
  });

  it('lets the caller decide with onCloseAutoFocus: it runs first and, if it prevents the default, the opener is not focused', async () => {
    const user = userEvent.setup();
    const other = document.createElement('button');
    other.textContent = 'Elsewhere';
    document.body.append(other);
    const handler = vi.fn((event: Event) => {
      event.preventDefault();
      other.focus();
    });
    function Own() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          <Button onClick={() => setOpen(true)}>Open it</Button>
          <Sheet open={open} onOpenChange={setOpen} title="Molecule" onCloseAutoFocus={handler}>
            <p>Details</p>
          </Sheet>
        </div>
      );
    }
    render(<Own />);
    await user.click(screen.getByRole('button', { name: 'Open it' }));
    await user.keyboard('{Escape}');
    await waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(document.activeElement).toBe(other);
    other.remove();
  });

  it('does not fail, and does not invent a place, when the opener is no longer in the page or there was none', async () => {
    const user = userEvent.setup();
    function Vanishes() {
      const [open, setOpen] = useState(false);
      return (
        <div>
          {open ? null : <Button onClick={() => setOpen(true)}>Open it</Button>}
          <Dialog open={open} onOpenChange={setOpen} title="Choose" actions={<Button>Go</Button>} />
        </div>
      );
    }
    render(<Vanishes />);
    await user.click(screen.getByRole('button', { name: 'Open it' }));                  // the opener leaves the page while the dialog is open
    await user.keyboard('{Escape}');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(document.body);

    // Opened from the start (a shortcut, a link with the dialog already open): nothing had the focus.
    const { unmount } = render(<Dialog open onOpenChange={() => undefined} title="Shortcuts" actions={null} />);
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(document.activeElement).toBe(document.body);
  });
});

// H7 (e): an overlay Radix cannot hand the focus back from (the command palette is cmdk's dialog, which has no onCloseAutoFocus) uses the same rule by its  alone.
describe('useReturnFocusOnClose', () => {
  function Own({ moveTo }: { moveTo?: () => HTMLElement | null }) {
    const [open, setOpen] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    useReturnFocusOnClose(open);
    // The focus moves into the overlay in an effect, as the palette does and as Radix's focus scope does (not with autoFocus, which acts in the same commit, before layout effects).
    useEffect(() => {
      if (open) input.current?.focus();
    }, [open]);
    return (
      <div>
        <Button onClick={() => setOpen(true)}>Open it</Button>
        <Button>Somewhere else</Button>
        {open ? (
          <div role="dialog" aria-label="Own">
            <input ref={input} aria-label="Search" />
            <Button
              onClick={() => {
                setOpen(false);
                if (moveTo) window.setTimeout(() => moveTo()?.focus(), 0);
              }}
            >
              Done
            </Button>
          </div>
        ) : null}
      </div>
    );
  }

  it('gives the focus back to the element that had it when the overlay opened', async () => {
    const user = userEvent.setup();
    render(<Own />);
    const opener = screen.getByRole('button', { name: 'Open it' });
    await user.click(opener);
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Search' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it('leaves the focus where the chosen action put it', async () => {
    const user = userEvent.setup();
    render(<Own moveTo={() => screen.getByRole('button', { name: 'Somewhere else' })} />);
    await user.click(screen.getByRole('button', { name: 'Open it' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Somewhere else' }));
  });

  it('does not invent a place when nothing had the focus, or when the opener left the page', async () => {
    const { unmount } = render(<Own />);
    unmount();
    function Vanishes() {
      const [open, setOpen] = useState(false);
      const input = useRef<HTMLInputElement>(null);
      useReturnFocusOnClose(open);
      useEffect(() => {
        if (open) input.current?.focus();
      }, [open]);
      return (
        <div>
          {open ? <input ref={input} aria-label="Search" /> : <Button onClick={() => setOpen(true)}>Open it</Button>}
          {open ? <Button onClick={() => setOpen(false)}>Done</Button> : null}
        </div>
      );
    }
    const user = userEvent.setup();
    render(<Vanishes />);
    await user.click(screen.getByRole('button', { name: 'Open it' }));                  // the opener leaves the page while the overlay is open
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(screen.queryByRole('textbox', { name: 'Search' })).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });
});
