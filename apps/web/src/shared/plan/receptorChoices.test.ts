import { QueryClient } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, api, keys, type ReceptorDoc } from '../api';
import { applyReceptorChoices, clearReceptorEdits, describeChoices, inverseChoices, patchReceptorChoices, recordReceptorEdit, restoreLabel, useReceptorEdits } from './receptorChoices';
import { normalizeReceptor } from './receptor';
import { wizard } from './store';

// The Target step's own history (UX_SPEC 4.4): a choice of the receptor is not an edit of the draft, so each change is recorded with the request that
// puts the previous value back, and applied through the one request the controls use.

const doc = (over: Record<string, unknown> = {}): ReceptorDoc =>
  ({
    id: 'r1',
    name: 'tr.pdb',
    filename: 'tr.pdb',
    ph: 7.4,
    waters: { count: 3, choice: 'remove' },
    hydrogens_state: 'absent',
    hetero: [
      { key: 'GOL', resname: 'GOL', category: 'additive', count: 2, default: 'remove', choice: 'remove' },
      { key: 'FAD', resname: 'FAD', category: 'cofactor', count: 1, default: null, choice: null },
    ],
    ...over,
  }) as unknown as ReceptorDoc;

const answer = (d: ReceptorDoc) => ({ data: d, error: undefined, response: new Response(null, { status: 200 }) }) as never;

describe('inverseChoices', () => {
  const receptor = normalizeReceptor(doc());

  it('names the value the receptor has now for each choice that is touched', () => {
    expect(inverseChoices(receptor, { ph: 8 })).toEqual({ ph: 7.4 });
    expect(inverseChoices(receptor, { waters: 'keep' })).toEqual({ waters: 'remove' });
    expect(inverseChoices(receptor, { hetero: { GOL: 'keep' } })).toEqual({ hetero: { GOL: 'remove' } });
  });

  it('offers no way back for a pH the document does not carry: a default is never filled in', () => {
    expect(inverseChoices(normalizeReceptor(doc({ ph: null })), { ph: 8 })).toBeNull();
  });

  it('offers no way back for an answer that was not given yet, because the request names only keep and remove', () => {
    expect(inverseChoices(receptor, { hetero: { FAD: 'keep' } })).toBeNull();
  });

  it('gives nothing back unless every touched choice can be put back', () => {
    expect(inverseChoices(receptor, { ph: 8, hetero: { FAD: 'keep' } })).toBeNull();
    expect(inverseChoices(receptor, {})).toBeNull();
  });
});

describe('describeChoices', () => {
  const receptor = normalizeReceptor(doc());

  it('says what one setting was and what it becomes, in the words of the report', () => {
    expect(describeChoices(receptor, { ph: 8 })).toMatchObject({ key: 'ph', from: '7.4', to: '8.0' });
    expect(describeChoices(receptor, { waters: 'keep' })).toMatchObject({ key: 'waters' });
    const water = describeChoices(receptor, { waters: 'keep' });
    expect(water?.from).not.toBe(water?.to);
  });

  it('names a molecule by its residue name, and says it was not answered yet when it was not', () => {
    expect(describeChoices(receptor, { hetero: { GOL: 'keep' } })).toMatchObject({ key: 'hetero:GOL', label: 'GOL' });
    const fad = describeChoices(receptor, { hetero: { FAD: 'keep' } });
    expect(fad?.key).toBe('hetero:FAD');
    expect(fad?.from).toBe('Needs your choice: Keep or Remove');
  });

  it('does not describe a change of several settings at once', () => {
    expect(describeChoices(receptor, { ph: 8, waters: 'keep' })).toBeNull();
    expect(describeChoices(receptor, {})).toBeNull();
  });
});

describe('the step-local history', () => {
  beforeEach(() => clearReceptorEdits());
  afterEach(() => clearReceptorEdits());

  const edit = (n: number, receptorId = 'r1') => ({ receptorId, key: `k${n}`, label: `L${n}`, from: 'a', to: 'b', restore: vi.fn() });

  it('keeps the newest first, only for the receptor asked about', () => {
    const { result } = renderHook(() => useReceptorEdits('r1'));
    act(() => {
      recordReceptorEdit(edit(1));
      recordReceptorEdit(edit(2));
      recordReceptorEdit(edit(3, 'other'));
    });
    expect(result.current.map((e) => e.key)).toEqual(['k2', 'k1']);
  });

  it('keeps twenty at most, dropping the oldest', () => {
    const { result } = renderHook(() => useReceptorEdits('r1'));
    act(() => {
      for (let n = 1; n <= 25; n += 1) recordReceptorEdit(edit(n));
    });
    expect(result.current).toHaveLength(20);
    expect(result.current[0]?.key).toBe('k25');
    expect(result.current.at(-1)?.key).toBe('k6');
  });

  it('answers nothing when there is no receptor', () => {
    act(() => recordReceptorEdit(edit(1)));
    const { result } = renderHook(() => useReceptorEdits(null));
    expect(result.current).toEqual([]);
  });

  it('forgets everything on request', () => {
    const { result } = renderHook(() => useReceptorEdits('r1'));
    act(() => recordReceptorEdit(edit(1)));
    act(() => clearReceptorEdits());
    expect(result.current).toEqual([]);
  });
});

describe('applyReceptorChoices', () => {
  let client: QueryClient;
  beforeEach(() => {
    clearReceptorEdits();
    client = new QueryClient();
    client.setQueryData(keys.receptor('r1'), { ...doc(), etag: '"v1"' });
    vi.spyOn(wizard, 'refreshPlan').mockImplementation(() => undefined as never);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    clearReceptorEdits();
  });

  it('sends the one request with the ETag it holds, keeps the answer, refreshes the Plan, and records what undoes it', async () => {
    const patch = vi.spyOn(api, 'PATCH').mockResolvedValue(answer(doc({ ph: 8 })));
    const { result } = renderHook(() => useReceptorEdits('r1'));
    await act(async () => {
      await applyReceptorChoices(client, normalizeReceptor(doc()), { ph: 8 });
    });
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch.mock.calls[0]?.[1]).toMatchObject({ params: { path: { id: 'r1' }, header: { 'If-Match': '"v1"' } }, body: { ph: 8 } });
    expect((client.getQueryData(keys.receptor('r1')) as { ph: number }).ph).toBe(8);
    expect(wizard.refreshPlan).toHaveBeenCalledTimes(1);
    expect(result.current).toHaveLength(1);
    expect(result.current[0]).toMatchObject({ key: 'ph', from: '7.4', to: '8.0' });
  });

  it('puts the previous value back by the same request, and records that too so it can be put back', async () => {
    const patch = vi.spyOn(api, 'PATCH').mockResolvedValueOnce(answer(doc({ ph: 8 }))).mockResolvedValueOnce(answer(doc({ ph: 7.4 })));
    const { result } = renderHook(() => useReceptorEdits('r1'));
    const afterRestore = vi.fn();
    await act(async () => {
      await applyReceptorChoices(client, normalizeReceptor(doc()), { ph: 8 }, { afterRestore });
    });
    await act(async () => {
      result.current[0]?.restore();
      await vi.waitFor(() => expect(afterRestore).toHaveBeenCalledTimes(1));
    });
    expect(patch.mock.calls[1]?.[1]).toMatchObject({ body: { ph: 7.4 } });
    // The restore is an edit of its own: its own restore would go to 8 again.
    expect(result.current.map((e) => `${e.from}>${e.to}`)).toEqual(['8.0>7.4', '7.4>8.0']);
  });

  it('records nothing for a change that cannot be put back, but still applies it', async () => {
    vi.spyOn(api, 'PATCH').mockResolvedValue(answer(doc()));
    const { result } = renderHook(() => useReceptorEdits('r1'));
    await act(async () => {
      await applyReceptorChoices(client, normalizeReceptor(doc()), { hetero: { FAD: 'keep' } });
    });
    expect(api.PATCH).toHaveBeenCalledTimes(1);
    expect(result.current).toEqual([]);
  });

  it('records nothing when the server refuses the change, and says why by throwing', async () => {
    vi.spyOn(api, 'PATCH').mockResolvedValue({ data: undefined, error: { code: 'E_VALIDATION', title: 'No', status: 422 }, response: new Response(null, { status: 422 }) } as never);
    const { result } = renderHook(() => useReceptorEdits('r1'));
    await expect(applyReceptorChoices(client, normalizeReceptor(doc()), { ph: 99 })).rejects.toBeTruthy();
    expect(result.current).toEqual([]);
    expect(wizard.refreshPlan).not.toHaveBeenCalled();
  });

  it('on 412 with matching choices in err.current, refreshes cache and retries once with current.etag', async () => {
    const initial = { ...doc(), etag: '"v1"', choices: { ph: 7.4, waters: 'remove', chains: ['A'] } } as unknown as ReceptorDoc;
    const afterPrep = { ...doc(), etag: '"v2"', choices: { ph: 7.4, waters: 'remove', chains: ['A'] }, prepared: { sha256: 'abc', actions: [] } } as unknown as ReceptorDoc;
    const afterPatch = { ...doc({ waters: { count: 3, choice: 'keep' } }), etag: '"v3"', choices: { ph: 7.4, waters: 'keep', chains: ['A'] } } as unknown as ReceptorDoc;
    client.setQueryData(keys.receptor('r1'), initial);
    const patch = vi.spyOn(api, 'PATCH')
      .mockRejectedValueOnce(new AppError({ code: 'E_PRECONDITION', status: 412, title: 'Target changed', current: afterPrep }))
      .mockResolvedValueOnce(answer(afterPatch));
    const res = await patchReceptorChoices(client, 'r1', { waters: 'keep' });
    expect(patch).toHaveBeenCalledTimes(2);
    expect(patch.mock.calls[0]?.[1]).toMatchObject({ params: { header: { 'If-Match': '"v1"' } } });
    expect(patch.mock.calls[1]?.[1]).toMatchObject({ params: { header: { 'If-Match': '"v2"' } } });
    expect(res).toBe(afterPatch);
    expect((client.getQueryData(keys.receptor('r1')) as { etag?: string }).etag).toBe('"v3"');
    expect(wizard.refreshPlan).toHaveBeenCalledTimes(1);
  });

  it('on 412 without err.current or with changed choices, invalidates and throws without retrying', async () => {
    const initial = { ...doc(), etag: '"v1"', choices: { ph: 7.4, waters: 'remove', chains: ['A'] } } as unknown as ReceptorDoc;
    const otherTab = { ...doc({ ph: 6.5 }), etag: '"v2"', choices: { ph: 6.5, waters: 'remove', chains: ['A'] } } as unknown as ReceptorDoc;
    client.setQueryData(keys.receptor('r1'), initial);
    const inv = vi.spyOn(client, 'invalidateQueries');
    const patch = vi.spyOn(api, 'PATCH')
      .mockRejectedValueOnce(new AppError({ code: 'E_ETAG', status: 412, title: 'Another tab' }))
      .mockRejectedValueOnce(new AppError({ code: 'E_PRECONDITION', status: 412, title: 'Another tab', current: otherTab }));

    await expect(patchReceptorChoices(client, 'r1', { waters: 'keep' })).rejects.toMatchObject({ status: 412 });
    expect(patch).toHaveBeenCalledTimes(1);
    expect(inv).toHaveBeenCalledTimes(1);

    await expect(patchReceptorChoices(client, 'r1', { waters: 'keep' })).rejects.toMatchObject({ status: 412 });
    expect(patch).toHaveBeenCalledTimes(2);
    expect((client.getQueryData(keys.receptor('r1')) as { etag?: string }).etag).toBe('"v2"');
  });
});

describe('restoreLabel', () => {
  it('reads a number as it is and quotes words, so a choice does not run into the verb', () => {
    expect(restoreLabel('7.4')).toBe('Restore 7.4');
    expect(restoreLabel('8 threads')).toBe('Restore 8 threads');
    expect(restoreLabel('Remove')).toBe('Restore “Remove”');
    expect(restoreLabel('Keep as part of the protein')).toBe('Restore “Keep as part of the protein”');
  });
});
