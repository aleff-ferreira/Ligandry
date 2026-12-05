// N061: the Remove and Repair dialogs followed their job and closed when it ended, whatever the end was. F6 gave the job tracking two new errors (the server no longer has
// the job; contact was lost) and the server writes one on a job that failed; a dialog that closes shows none of them, so a removal that did not happen looked done.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, api, type ComponentDoc } from '../../shared/api';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { RemoveDialog, RepairDialog } from './dialogs';

const component = { id: 'autodock-gpu', title: 'AutoDock-GPU', name: 'AutoDock-GPU' } as unknown as ComponentDoc;
const answer = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;
const ref = (id: string) => answer({ job_id: id, events_url: `/api/jobs/${id}/events`, kind: 'component.remove', status: 'running', result_url: null });
const jobDoc = (id: string, status: string, error: unknown = null) => answer({ job_id: id, kind: 'component.remove', status, error });
const removePreview = (over: Record<string, unknown> = {}) => ({ removes: [{ path: '~/.ligandry/engines/autodock-gpu', bytes: 40_000_000 }], keeps: [], dependants: [], frees_bytes: 40_000_000, data_untouched: true, also_remove_offer: null, ...over });
const repairPreview = () => ({ environment_cause: null, needs_root: null, steps: [] });
const jobError = {
  code: 'E_JOB_FAILED',
  severity: 'failure',
  title: 'Removing AutoDock-GPU did not finish.',
  cause: 'Permission denied: ~/.ligandry/engines/autodock-gpu/bin',
  effect: 'Part of it may be gone. Nothing of yours was touched.',
  fixes: [{ id: 'retry', label: 'Try the removal again', kind: 'retry' }],
  raw: null,
  subject: null,
  request_id: 'abcd1234',
};

function mount(dialog: (handlers: { onClose: () => void; onDone: () => void }) => JSX.Element) {
  const onClose = vi.fn();
  const onDone = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ToastProvider>{dialog({ onClose, onDone })}</ToastProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { ...view, onClose, onDone };
}

/** The error of four parts on screen (the announcer of ErrorPanel is a second `alert`, so the panel is found by its code). */
const shown = () => document.querySelector('[data-error-code]') as HTMLElement;

/** Lets the promises of the preview, the start of the job and its first poll settle: each hop (the request, the render, the query's hand-over) needs its own turn. */
const settle = async () => {
  for (let round = 0; round < 5; round++) await act(async () => void (await vi.advanceTimersByTimeAsync(20)));
};

describe('the Remove dialog follows its job', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** The dialog with its preview loaded; the first DELETE answers the preview, the next ones start jobs (`jobs` in order). */
  async function open(jobs: string[], preview = removePreview()) {
    let started = 0;
    const del = vi.spyOn(api, 'DELETE').mockImplementation((async (_path: string, init: { params: { query: { preview: number } } }) => {
      if (init.params.query.preview === 1) return answer(preview);
      return ref(jobs[started++] ?? 'job-x');
    }) as never);
    const view = mount((h) => <RemoveDialog component={component} {...h} />);
    await settle();
    expect(screen.getByRole('button', { name: /Remove AutoDock-GPU and free/ })).not.toBeNull();
    return { ...view, del };
  }
  const confirmRemoval = async () => {
    fireEvent.click(screen.getByRole('button', { name: /Remove AutoDock-GPU and free/ }));
    await settle();
  };

  it('closes when the job finished, once', async () => {
    vi.spyOn(api, 'GET').mockResolvedValue(jobDoc('job-1', 'finished'));
    const { onDone, onClose } = await open(['job-1']);
    await confirmRemoval();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('stays open when the job failed on the server, and shows the error the server wrote in four parts', async () => {
    vi.spyOn(api, 'GET').mockResolvedValue(jobDoc('job-1', 'failed', jobError));
    const { onDone } = await open(['job-1']);
    await confirmRemoval();
    expect(onDone).not.toHaveBeenCalled();
    const panel = shown();
    for (const part of ['What happened', 'Why', 'What it affects', 'What to do']) expect(within(panel).getByText(part)).not.toBeNull();
    expect(panel.textContent).toContain('Removing AutoDock-GPU did not finish.');
    expect(panel.textContent).toContain('Permission denied: ~/.ligandry/engines/autodock-gpu/bin');
    expect(panel.textContent).toContain('Part of it may be gone. Nothing of yours was touched.');
    expect(panel.textContent).toContain('Try the removal again');
    expect(within(panel).getByRole('button', { name: 'Copy details' })).not.toBeNull();
    // It can be tried again, or the dialog closed.
    expect(screen.getByRole('button', { name: 'Keep it' })).not.toBeNull();
    expect((screen.getByRole('button', { name: /Remove AutoDock-GPU and free/ }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('stays open and says so when the server no longer has the job (it was restarted)', async () => {
    vi.spyOn(api, 'GET').mockRejectedValue(new AppError({ code: 'E_NOT_FOUND', status: 404, title: "Unknown job 'job-1'." }));
    const { onDone } = await open(['job-1']);
    await confirmRemoval();
    expect(onDone).not.toHaveBeenCalled();
    const panel = shown();
    expect(panel.textContent).toContain('Ligandry no longer has this job');
    expect(panel.textContent).toContain('restarted');
    expect(panel.textContent).toContain('Run it again.');
    expect(panel.textContent).toContain('Code E_JOB_GONE');
  });

  it('stays open and says so when contact with the server was lost for good', async () => {
    vi.spyOn(api, 'GET').mockRejectedValue(new AppError({ code: 'NETWORK', status: 0, title: 'Ligandry is not responding.' }));
    const { onDone } = await open(['job-1']);
    await confirmRemoval();
    // The polling goes on by itself every 0.8 s (a failed poll is not retried on top of that) and is given up on after ten failures in a row.
    await act(async () => void (await vi.advanceTimersByTimeAsync(12_000)));
    await settle();
    expect(onDone).not.toHaveBeenCalled();
    const panel = shown();
    expect(panel.textContent).toContain('Ligandry lost contact with this job');
    expect(panel.textContent).toContain('may still be running');
    expect(panel.textContent).toContain('Code E_JOB_LOST');
  });

  it('stays open when the removal could not even be started (the server refused it)', async () => {
    let calls = 0;
    vi.spyOn(api, 'DELETE').mockImplementation((async (_path: string, init: { params: { query: { preview: number } } }) => {
      if (init.params.query.preview === 1) return answer(removePreview());
      calls += 1;
      throw new AppError({ code: 'E_LOCKED', status: 409, title: 'Another installation is running', cause: 'Wait for it to finish.' });
    }) as never);
    const { onDone } = mount((h) => <RemoveDialog component={component} {...h} />);
    await settle();
    await confirmRemoval();
    expect(calls).toBe(1);
    expect(onDone).not.toHaveBeenCalled();
    expect(shown().textContent).toContain('Another installation is running');
  });

  it('says that a removal that ended without finishing (cancelled) did not finish, and does not close', async () => {
    vi.spyOn(api, 'GET').mockResolvedValue(jobDoc('job-1', 'cancelled'));
    const { onDone } = await open(['job-1']);
    await confirmRemoval();
    expect(onDone).not.toHaveBeenCalled();
    expect(shown().textContent).toContain('The removal of AutoDock-GPU did not finish');
  });

  it('removes the offered part after the first, and closes only when that one finished', async () => {
    const preview = removePreview({ also_remove_offer: { id: 'vina-gpu-build', text: 'Nothing else needs the build tools.' } });
    vi.spyOn(api, 'GET').mockImplementation((async (_path: string, init: { params: { path: { id: string } } }) => jobDoc(init.params.path.id, 'finished')) as never);
    const { onDone, del } = await open(['job-1', 'job-2'], preview);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Also remove vina-gpu-build' }));
    await confirmRemoval();
    expect(del.mock.calls.map((c) => (c[1] as { params: { path: { id: string } } }).params.path.id)).toEqual(['autodock-gpu', 'autodock-gpu', 'vina-gpu-build']);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('stays open when the offered part could not be removed, says which removal did not finish, and refreshes the list when the dialog is closed (the first part is gone)', async () => {
    const preview = removePreview({ also_remove_offer: { id: 'vina-gpu-build', text: 'Nothing else needs the build tools.' } });
    vi.spyOn(api, 'GET').mockImplementation((async (_path: string, init: { params: { path: { id: string } } }) =>
      init.params.path.id === 'job-1' ? jobDoc('job-1', 'finished') : jobDoc('job-2', 'failed', { ...jobError, title: 'Removing vina-gpu-build did not finish.' })) as never);
    const { onDone, onClose } = await open(['job-1', 'job-2'], preview);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Also remove vina-gpu-build' }));
    await confirmRemoval();
    expect(onDone).not.toHaveBeenCalled();
    expect(shown().textContent).toContain('Removing vina-gpu-build did not finish.');
    fireEvent.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(onDone).toHaveBeenCalledTimes(1);                       // what the first removal changed has to show in the list
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows a preview that could not be read as an error of four parts', async () => {
    vi.spyOn(api, 'DELETE').mockRejectedValue(new AppError({ code: 'E_NOT_FOUND', status: 404, title: "No part named 'autodock-gpu'.", todo: 'Reload the list.' }));
    mount((h) => <RemoveDialog component={component} {...h} />);
    await settle();
    expect(shown().textContent).toContain("No part named 'autodock-gpu'.");
    expect(shown().textContent).toContain('Reload the list.');
  });
});

describe('the Repair dialog follows its job', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  async function open(mode: 'repair' | 'rebuild', status: string, error: unknown = null) {
    vi.spyOn(api, 'POST').mockImplementation((async (_path: string, init: { body: { preview?: boolean } }) => (init.body.preview ? answer(repairPreview()) : ref('job-1'))) as never);
    vi.spyOn(api, 'GET').mockResolvedValue(jobDoc('job-1', status, error));
    const view = mount((h) => <RepairDialog component={component} mode={mode} {...h} />);
    await settle();
    const confirmName = mode === 'rebuild' ? 'Rebuild AutoDock-GPU' : 'Repair AutoDock-GPU';
    fireEvent.click(screen.getByRole('button', { name: confirmName }));
    await settle();
    return view;
  }

  it('closes when the repair finished', async () => {
    const { onDone } = await open('repair', 'finished');
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('stays open when the repair failed and shows the server\'s error in four parts', async () => {
    const { onDone } = await open('repair', 'failed', { ...jobError, title: 'Repairing AutoDock-GPU did not finish.' });
    expect(onDone).not.toHaveBeenCalled();
    const panel = shown();
    expect(panel.textContent).toContain('Repairing AutoDock-GPU did not finish.');
    expect(panel.textContent).toContain('Permission denied');
    expect(panel.textContent).toContain('Try the removal again');
  });

  it('names a rebuild that did not finish a rebuild', async () => {
    const { onDone } = await open('rebuild', 'cancelled');
    expect(onDone).not.toHaveBeenCalled();
    expect(shown().textContent).toContain('The rebuild of AutoDock-GPU did not finish');
  });
});
