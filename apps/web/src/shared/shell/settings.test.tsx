// H6 (c): the appearance is applied at once and then written. A write that failed said nothing for a caller that does not show the setting itself: the top bar's theme switch and
// the command palette's theme and layout entries. The person saw the new theme and, in the next session, the old one. A failure is shown now; a caller that has a place for it
// (Settings, Appearance: an error panel) keeps telling it there and the hook adds nothing on top.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, api } from '../api';
import { ToastProvider } from '../ui';
import { useAppearanceWriter } from './settings';
import { DEFAULT_APPEARANCE, useUiStore } from './store';

const refused = () => new AppError({ code: 'E_VALIDATION', status: 422, title: 'Ligandry could not save that setting.', cause: 'The server refused the value.' });
const saved = { data: { appearance: { theme: 'dark' } }, error: undefined, response: new Response(null, { status: 200 }) } as never;

function Switch({ onResult }: { onResult?: (error: unknown) => void }) {
  const write = useAppearanceWriter(onResult);
  return (
    <button type="button" onClick={() => write({ theme: 'dark' })}>
      go dark
    </button>
  );
}

function mount(onResult?: (error: unknown) => void) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ToastProvider>
        <Switch onResult={onResult} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  useUiStore.setState({ appearance: { ...DEFAULT_APPEARANCE }, serverSynced: true });
});
afterEach(() => vi.restoreAllMocks());

describe('useAppearanceWriter without a place of its own for a failure', () => {
  it('says the choice was applied here but not saved, with the server\'s title, when the write fails', async () => {
    const put = vi.spyOn(api, 'PUT').mockRejectedValue(refused());
    mount();
    await userEvent.click(screen.getByRole('button', { name: 'go dark' }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    const said = await screen.findByText(/was not saved/);
    expect(said.textContent).toContain('Ligandry could not save that setting.');
    expect(useUiStore.getState().appearance.theme).toBe('dark');                 // what the person chose stays applied: only the record did not keep it
  });

  it('says a network failure in the words of one', async () => {
    vi.spyOn(api, 'PUT').mockRejectedValue(new TypeError('Failed to fetch'));
    mount();
    await userEvent.click(screen.getByRole('button', { name: 'go dark' }));
    expect((await screen.findByText(/was not saved/)).textContent).toContain('Ligandry is not responding');
  });

  it('says nothing when the write works, and writes nothing before the interface has read its record', async () => {
    const put = vi.spyOn(api, 'PUT').mockResolvedValue(saved);
    mount();
    await userEvent.click(screen.getByRole('button', { name: 'go dark' }));
    await waitFor(() => expect(put).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/was not saved/)).toBeNull();
    useUiStore.setState({ serverSynced: false });
    await userEvent.click(screen.getByRole('button', { name: 'go dark' }));
    expect(put).toHaveBeenCalledTimes(1);
  });

  it('leaves the telling to a caller that asked to hear the result: it gets the error, and no toast is added', async () => {
    vi.spyOn(api, 'PUT').mockRejectedValue(refused());
    const onResult = vi.fn();
    mount(onResult);
    await userEvent.click(screen.getByRole('button', { name: 'go dark' }));
    await waitFor(() => expect(onResult).toHaveBeenCalledTimes(1));
    expect(onResult.mock.calls[0]?.[0]).toBeInstanceOf(AppError);
    expect(screen.queryByText(/was not saved/)).toBeNull();
  });
});
