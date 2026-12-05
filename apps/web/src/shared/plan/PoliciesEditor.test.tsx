import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The Policies editor of Settings (UX_SPEC 2.8): a Policy is named, saved, visible, and never the default.

const calls = vi.hoisted(() => ({ GET: vi.fn(), POST: vi.fn(), PUT: vi.fn(), DELETE: vi.fn() }));
vi.mock('../api/client', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), api: calls }));

import { unexplainedDisabledControls } from './a11y';
import { PoliciesEditor } from './PoliciesEditor';
import { renderPage } from './test-utils';

const triage = { id: 'p1', name: 'Triage', class: 'over_limit', answer: 'skip_and_list', created_at: '2026-10-13T12:00:00.000Z', description: '', used_by: [{ run_id: 'r1', name: 'First screen' }] };

describe('PoliciesEditor', () => {
  let saved: Record<string, unknown>[];
  beforeEach(() => {
    saved = [triage];
    calls.GET.mockReset().mockImplementation(async () => ({ data: { policies: saved } }));
    calls.POST.mockReset().mockImplementation(async (_path: string, init: { body: Record<string, unknown> }) => {
      const policy = { id: 'p2', created_at: '2026-10-13T12:05:00.000Z', description: '', used_by: [], ...init.body };
      saved = [...saved, policy];
      return { data: policy };
    });
    calls.PUT.mockReset();
    calls.DELETE.mockReset().mockImplementation(async (_path: string, init: { params: { path: { id: string } } }) => {
      saved = saved.filter((p) => p.id !== init.params.path.id);
      return { data: { ok: true } };
    });
  });

  it('says there is no default policy and what a Policy can never answer', async () => {
    await renderPage(<PoliciesEditor />);
    expect(await screen.findByText(/A Policy never answers these: a Rigid body \(your choice\) acknowledgement/)).not.toBeNull();
  });

  it('lists the saved Policies with their class, their answer and where they were used', async () => {
    await renderPage(<PoliciesEditor />);
    const row = await screen.findByRole('heading', { name: 'Triage' });
    const card = row.closest('li') as HTMLElement;
    expect(within(card).getByText("Molecules over an engine's limit")).not.toBeNull();
    expect(within(card).getByText('Skip them and list them')).not.toBeNull();
    expect(within(card).getByRole('link', { name: 'First screen' })).not.toBeNull();
  });

  it('offers only the three classes, and Save names what it saves, disabled with its reason until the form is complete', async () => {
    await renderPage(<PoliciesEditor />);
    await userEvent.click(await screen.findByRole('button', { name: 'New policy' }));
    const form = await screen.findByRole('form', { name: 'New policy' });
    const classSelect = within(form).getByRole('combobox', { name: 'Class' });
    expect(within(classSelect).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose what it answers', "Molecules over an engine's limit", 'Files prepared elsewhere', 'An engine cannot honour a flexibility request']);
    const save = within(form).getByRole('button', { name: 'Save policy' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(within(form).getByText('Give the policy a name, then choose what it answers and the answer.')).not.toBeNull();
    // AC-NEW-04: the answer is asked once the class is known, so no control sits there disabled; the one disabled button says why.
    expect(within(form).queryByRole('combobox', { name: 'Answer' })).toBeNull();
    expect(within(form).getByText('Choose what the policy answers first.')).not.toBeNull();
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
    await userEvent.type(within(form).getByRole('textbox', { name: 'Name' }), 'Quick look');
    await userEvent.selectOptions(classSelect, 'over_limit');
    // the two answers a screen carries out; a third, "pause the screen and ask me", was taken away because no screen waits for a Decision (F257)
    const answer = within(form).getByRole('combobox', { name: 'Answer' });
    expect(within(answer).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choose the answer', 'Skip them and list them', 'Fail them visibly']);
    await userEvent.selectOptions(answer, 'fail_visibly');
    const named = within(form).getByRole('button', { name: 'Save the policy Quick look' }) as HTMLButtonElement;
    expect(named.disabled).toBe(false);
    await userEvent.click(named);
    await waitFor(() => expect(calls.POST).toHaveBeenCalledTimes(1));
    expect(calls.POST.mock.calls[0]?.[1].body).toEqual({ name: 'Quick look', class: 'over_limit', answer: 'fail_visibly' });
    expect(await screen.findByRole('heading', { name: 'Quick look' })).not.toBeNull();
  });

  it('deletes through a dialog whose button names the consequence, and says the Record is never changed', async () => {
    await renderPage(<PoliciesEditor />);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete the policy Triage' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText("Deleting a Policy never changes a finished screen's Record.")).not.toBeNull();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete the policy Triage' }));
    await waitFor(() => expect(calls.DELETE).toHaveBeenCalledTimes(1));
    expect(calls.DELETE.mock.calls[0]?.[1].params.path.id).toBe('p1');
  });
});
