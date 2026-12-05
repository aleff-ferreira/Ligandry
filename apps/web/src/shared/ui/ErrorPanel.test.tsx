// ErrorPanel (UX_SPEC 2.9, 9.4): the "Copy details" button is how a person gets an error into a bug report. It called navigator.clipboard.writeText with no
// handler for a refusal and no check that the API exists: a denied permission was an unhandled rejection and no word to the person, plain http over a LAN
// name (no Clipboard API) threw inside the click handler, and the "Copied" label never went back (F248).
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorPanel } from './feedback';

const error = { code: 'E_X', title: 'The engine stopped', cause_text: 'It ran out of memory', effect: 'Nothing was docked', todo: 'Use a smaller box', raw: undefined, id: 'err-1', fixes: [] };
const DETAILS = 'E_X\nThe engine stopped\nIt ran out of memory\nNothing was docked\nUse a smaller box';

const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
const originalExec = Object.getOwnPropertyDescriptor(document, 'execCommand');
const clipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
const exec = (value: unknown) => Object.defineProperty(document, 'execCommand', { value, configurable: true });

const unhandled: unknown[] = [];
const onUnhandled = (reason: unknown) => unhandled.push(reason);

beforeEach(() => {
  unhandled.length = 0;
  process.on('unhandledRejection', onUnhandled);
});
afterEach(() => {
  process.off('unhandledRejection', onUnhandled);
  if (original) Object.defineProperty(navigator, 'clipboard', original);
  else Reflect.deleteProperty(navigator, 'clipboard');
  if (originalExec) Object.defineProperty(document, 'execCommand', originalExec);
  else Reflect.deleteProperty(document, 'execCommand');
});

const copyButton = () => screen.getByRole('button', { name: /^Cop(y details|ied)$/ });
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));

describe('ErrorPanel Copy details', () => {
  it('copies the details, says Copied, and goes back to Copy details', async () => {
    const writeText = vi.fn(() => Promise.resolve());
    clipboard({ writeText });
    render(<ErrorPanel error={error} />);
    await userEvent.click(copyButton());
    expect(writeText).toHaveBeenCalledWith(DETAILS);
    expect(copyButton().textContent).toBe('Copied');
    expect(screen.queryByText(/did not allow copying/)).toBeNull();
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 1700)));
    expect(copyButton().textContent).toBe('Copy details');
  });

  it('says so, with the details to select, when the browser refuses; no unhandled rejection, and the label stays', async () => {
    clipboard({ writeText: () => Promise.reject(new Error('denied')) });
    exec(() => false);
    render(<ErrorPanel error={error} />);
    await userEvent.click(copyButton());
    await settle();
    expect(unhandled).toEqual([]);
    expect(copyButton().textContent).toBe('Copy details');
    expect(screen.getByText('Your browser did not allow copying. Select the text below and copy it yourself.')).not.toBeNull();
    const box = screen.getByRole('textbox', { name: 'Details to copy' }) as HTMLTextAreaElement;
    expect(box.readOnly).toBe(true);
    expect(box.value).toBe(DETAILS);
    box.focus();
    expect(box.selectionStart).toBe(0);
    expect(box.selectionEnd).toBe(DETAILS.length);
  });

  it('does not throw where there is no Clipboard API (plain http on a LAN name), and says so the same way', async () => {
    clipboard(undefined);
    exec(undefined);
    render(<ErrorPanel error={error} />);
    await userEvent.click(copyButton());
    await settle();
    expect(unhandled).toEqual([]);
    expect(screen.getByText(/did not allow copying/)).not.toBeNull();
    expect(screen.getByRole('textbox', { name: 'Details to copy' })).not.toBeNull();
  });

  it('copies through the old route when the Clipboard API is closed to the page but the browser still copies a selection', async () => {
    clipboard(undefined);
    const execCommand = vi.fn(() => true);
    exec(execCommand);
    render(<ErrorPanel error={error} />);
    await userEvent.click(copyButton());
    await settle();
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(copyButton().textContent).toBe('Copied');
    expect(screen.queryByText(/did not allow copying/)).toBeNull();
    // The hidden field used for it is gone again.
    expect(document.querySelectorAll('textarea')).toHaveLength(0);
  });

  it('takes the failure line away after a copy that works', async () => {
    clipboard({ writeText: () => Promise.reject(new Error('denied')) });
    exec(() => false);
    render(<ErrorPanel error={error} />);
    await userEvent.click(copyButton());
    await settle();
    expect(screen.getByText(/did not allow copying/)).not.toBeNull();
    clipboard({ writeText: () => Promise.resolve() });
    await userEvent.click(copyButton());
    await settle();
    expect(screen.queryByText(/did not allow copying/)).toBeNull();
  });
});
