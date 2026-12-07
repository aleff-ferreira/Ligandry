// F230: answering a Decision that belongs to the receptor (a cofactor, a zinc, a non-standard residue). The target's own Decisions carry option patches rooted at the
// receptor's choices (`/hetero/ZN`, `/nonstandard/MSE`), and `PATCH /api/receptors/{id}` is where they land ("every Decision option's patch lands here"). The page
// used to apply them to the DRAFT, where they name nothing (`target.hetero` is the draft's place), and to record the answer there: the Plan counted the Decision
// answered, Start was enabled, and the receptor still held no choice (prepare answered 409 DECISIONS_OPEN, the Methods did not list the group).
// Everything here goes through the real store, the real hooks and the real cards; only the requests are stubbed. The receptor is a real server document.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, api, keys, type Draft, type Plan, type ReceptorDoc } from '../api';
import { CapabilitiesProvider } from '../shell';
import { ToastProvider, TooltipProvider } from '../ui';
import { DecisionInbox } from './DecisionInbox';
import { planFixtures as f } from './index';
import { receptorChoicesOf, useDecisionActions, useWizard } from './hooks';
import { applyMergePatch } from './patch';
import type { Decision } from './decisionTypes';
import { wizard, type DraftTransport } from './store';

const receptor = f.receptorDoc();
const RID = receptor.id;
/** The target's own Decisions as the plan carries them (`plan.decisions`, step target), straight from the receptor document. */
const targetDecisions = (receptor.decisions as unknown as Decision[]).map((d) => ({ ...d, step: 'target' }) as Decision);
const decision = (id: string): Decision => targetDecisions.find((d) => d.id === id)!;
const option = (d: Decision, id: string) => d.options.find((o) => o.id === id)!;

const ok = (data: unknown) => ({ data, error: undefined, response: new Response(null, { status: 200 }) }) as never;
const answered = (choices: Record<string, unknown>): ReceptorDoc => f.receptorDoc({ etag: '"after"', choices: { ...((receptor as unknown as { choices: object }).choices), ...choices } });

interface World {
  transport: DraftTransport;
  patched: Array<Record<string, unknown>>;
  plans: number;
  draft: Draft;
}

function world(draftOverrides: Partial<Draft> = {}): World {
  const draft = f.draftDoc({ target: { receptor_id: RID, hetero: {} } as never, ...draftOverrides });
  const w: World = {
    draft,
    patched: [],
    plans: 0,
    transport: {
      listDrafts: async () => [w.draft],
      createDraft: async () => w.draft,
      patchDraft: async (_id, _etag, body) => {
        w.patched.push(body);
        w.draft = { ...applyMergePatch(w.draft, body), etag: `"v${w.patched.length + 1}"`, draft_hash: `hash-${w.patched.length + 1}` };
        return w.draft;
      },
      computePlan: async (id, hash) => {
        w.plans += 1;
        return f.planDoc({ draft_id: id, draft_hash: hash, decisions: targetDecisions, can_start: false }) as Plan;
      },
      getPlan: async () => f.planDoc({ decisions: targetDecisions }),
    },
  };
  return w;
}

let client: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={client}>
    <CapabilitiesProvider flags={{}} loaded={true}>
      <TooltipProvider>
        <ToastProvider>{children}</ToastProvider>
      </TooltipProvider>
    </CapabilitiesProvider>
  </QueryClientProvider>
);

async function open(w: World) {
  wizard.bind({ transport: w.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
  await act(async () => {
    await wizard.resolveActive({ force: true });
  });
  // The first Plan of the draft is in before anything is answered, so that a later request for one is told apart from it.
  await waitFor(() => expect(wizard.getState().planPhase).toBe('ready'));
  const hook = renderHook(() => useDecisionActions(), { wrapper });
  return hook.result;
}

describe('answering a Decision of the receptor (F230)', () => {
  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(keys.receptor(RID), receptor);
  });
  afterEach(() => {
    wizard.reset();
    vi.restoreAllMocks();
  });

  it('reads an option patch rooted at the receptor\'s choices as the receptor choices it makes', () => {
    const zinc = decision('hetero_group:ZN');
    expect(zinc.options.map((o) => o.patch)).toEqual([[{ op: 'add', path: '/hetero/ZN', value: 'keep' }], [{ op: 'add', path: '/hetero/ZN', value: 'remove' }]]); // the server's own
    expect(receptorChoicesOf(option(zinc, 'keep').patch as never)).toEqual({ hetero: { ZN: 'keep' } });
    expect(receptorChoicesOf(option(decision('nonstandard_residue:MSE'), 'treat').patch as never)).toEqual({ nonstandard: { MSE: 'MET' } });
    expect(receptorChoicesOf([{ op: 'replace', path: '/model', value: 2 }])).toEqual({ model: 2 });
    // The draft's own places are not the receptor's: the fallback Decisions of plan/decisions.py are rooted at `/target/...`.
    expect(receptorChoicesOf([{ op: 'add', path: '/target/hetero/ZN', value: 'keep' }])).toBeNull();
    expect(receptorChoicesOf([{ op: 'replace', path: '/pocket/spacing', value: 0.5 }])).toBeNull();
    expect(receptorChoicesOf([{ op: 'add', path: '/hetero/ZN', value: 'keep' }, { op: 'replace', path: '/pocket/spacing', value: 0.5 }])).toBeNull();
    expect(receptorChoicesOf(undefined)).toBeNull();
    expect(receptorChoicesOf([])).toBeNull();
  });

  it('answers through the receptor, with its ETag, and records nothing on the draft: the receptor is the one place that holds the answer', async () => {
    const w = world();
    const patch = vi.spyOn(api, 'PATCH').mockResolvedValue(ok(answered({ hetero: { FAD: null, NDP: null, ZN: 'keep' } })));
    const actions = await open(w);
    await act(async () => {
      await actions.current.answer(decision('hetero_group:ZN'), option(decision('hetero_group:ZN'), 'keep'));
    });
    expect(patch).toHaveBeenCalledTimes(1);
    expect(patch.mock.calls[0]).toEqual(['/api/receptors/{id}', { params: { path: { id: RID }, header: { 'If-Match': receptor.etag } }, body: { hetero: { ZN: 'keep' } } }]);
    // The receptor's document in the cache is the one the server answered with, and the Plan is asked for again.
    expect((client.getQueryData(keys.receptor(RID)) as ReceptorDoc).etag).toBe('"after"');
    await waitFor(() => expect(w.plans).toBe(2));
    // Nothing went to the draft: no answer under `decisions`, and no `hetero` key that names nothing in a draft.
    await act(async () => {
      await wizard.saveNow();
    });
    expect(w.patched).toEqual([]);
    expect(wizard.getState().effective?.decisions).toEqual({});
  });

  it('answers a non-standard residue the same way', async () => {
    const w = world();
    const patch = vi.spyOn(api, 'PATCH').mockResolvedValue(ok(answered({ nonstandard: { MSE: 'MET' } })));
    const actions = await open(w);
    await act(async () => {
      await actions.current.answer(decision('nonstandard_residue:MSE'), option(decision('nonstandard_residue:MSE'), 'treat'));
    });
    expect((patch.mock.calls[0]?.[1] as unknown as { body: unknown }).body).toEqual({ nonstandard: { MSE: 'MET' } });
    expect(w.patched).toEqual([]);
  });

  it('when the receptor refuses, the answer is refused to the caller and the draft is left as it was: the Plan never says decided for a choice that was not made', async () => {
    const w = world();
    const refusal = new AppError({ code: 'REFERENCED', status: 409, title: "This target's prepared protein is used by 1 screen: F8 Lu SAR panel." });
    vi.spyOn(api, 'PATCH').mockRejectedValue(refusal);
    const actions = await open(w);
    const plansBefore = w.plans;
    await act(async () => {
      await expect(Promise.resolve(actions.current.answer(decision('hetero_group:ZN'), option(decision('hetero_group:ZN'), 'keep')))).rejects.toBe(refusal);
    });
    await act(async () => {
      await wizard.saveNow();
    });
    expect(w.patched).toEqual([]);
    expect(wizard.getState().effective?.decisions).toEqual({});
    expect(w.plans).toBe(plansBefore);
  });

  it('takes back an answer that an earlier version left on the draft, once the receptor holds the choice, so it cannot contradict it', async () => {
    const stale = { 'hetero_group:ZN': { option: 'keep', reason: null, at: '2026-12-01T10:00:00.000Z' } };
    const w = world({ decisions: stale as never });
    vi.spyOn(api, 'PATCH').mockResolvedValue(ok(answered({ hetero: { FAD: null, NDP: null, ZN: 'remove' } })));
    const actions = await open(w);
    expect(wizard.getState().effective?.decisions).toEqual(stale);
    await act(async () => {
      await actions.current.answer(decision('hetero_group:ZN'), option(decision('hetero_group:ZN'), 'remove'));
    });
    await act(async () => {
      await wizard.saveNow();
    });
    expect(w.patched).toEqual([{ decisions: { 'hetero_group:ZN': null } }]);
    expect(wizard.getState().effective?.decisions).toEqual({});
  });

  it('asks for the receptor first when this page never opened it, so the request carries its ETag', async () => {
    const w = world();
    client.removeQueries({ queryKey: keys.receptor(RID) });
    const get = vi.spyOn(api, 'GET').mockResolvedValue(ok(receptor));
    const patch = vi.spyOn(api, 'PATCH').mockResolvedValue(ok(answered({ hetero: { FAD: null, NDP: null, ZN: 'keep' } })));
    const actions = await open(w);
    await act(async () => {
      await actions.current.answer(decision('hetero_group:ZN'), option(decision('hetero_group:ZN'), 'keep'));
    });
    expect(get).toHaveBeenCalledWith('/api/receptors/{id}', { params: { path: { id: RID } } });
    expect((patch.mock.calls[0]?.[1] as unknown as { params: { header: unknown } }).params.header).toEqual({ 'If-Match': receptor.etag });
  });

  it('a Decision whose patch is rooted at the draft (the plan\'s own fallback) is still an edit of the draft, with its answer', async () => {
    const w = world();
    const fallback = { id: 'hetero_group:ZN', kind: 'hetero_group', question: 'ZN x1 found. Keep them?', required: true, step: 'target', answered_by: null, affects: { ligands: 0, engines: [] },
      options: [{ id: 'keep', label: 'Keep as part of the protein', consequence: '', recommended: false, needs_ack: false, policy_answerable: false, patch: [{ op: 'add', path: '/target/hetero/ZN', value: 'keep' }] }] } as unknown as Decision;
    const patch = vi.spyOn(api, 'PATCH');
    const actions = await open(w);
    await act(async () => {
      actions.current.answer(fallback, fallback.options[0]!);
      await wizard.saveNow();
    });
    expect(patch).not.toHaveBeenCalled();
    expect(w.patched).toHaveLength(1);
    // The change says what changed inside the target (N038: not the whole target again, which could not delete a key), and the draft that comes of it still points at its receptor.
    expect(w.patched[0]).toMatchObject({ target: { hetero: { ZN: 'keep' } }, decisions: { 'hetero_group:ZN': { option: 'keep' } } });
    expect(w.patched[0]).not.toHaveProperty('target.receptor_id');
    expect(w.draft.target).toMatchObject({ receptor_id: RID, hetero: { ZN: 'keep' } });
  });

  it('a Decision with no patch of its own is recorded on the draft, as before', async () => {
    const w = world();
    const patch = vi.spyOn(api, 'PATCH');
    const actions = await open(w);
    const overLimit = f.overLimitDecision();
    await act(async () => {
      actions.current.answer(overLimit, overLimit.options[0]!);
      await wizard.saveNow();
    });
    expect(patch).not.toHaveBeenCalled();
    expect(w.patched[0]).toMatchObject({ decisions: { 'dec-over-limit': { option: 'skip_ad' } } });
  });
});

describe('the Decision card of a receptor Decision (the inbox of the frame and of the steps)', () => {
  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(keys.receptor(RID), receptor);
  });
  afterEach(() => {
    wizard.reset();
    vi.restoreAllMocks();
  });

  function Inbox() {
    const { planApi } = useWizard();
    const { answer } = useDecisionActions();
    return <DecisionInbox decisions={planApi.plan?.decisions ?? []} onAnswer={answer} />;
  }
  const mount = (w: World) => {
    wizard.bind({ transport: w.transport, timing: { saveDebounceMs: 0, planDebounceMs: 0 } });
    return render(<Inbox />, { wrapper });
  };
  const card = (id: string) => document.querySelector(`[data-decision-card="${id}"]`) as HTMLElement;

  it('Apply my choice on the zinc card issues PATCH /api/receptors/{id} with hetero ZN keep, and nothing is saved on the draft', async () => {
    const w = world();
    const patch = vi.spyOn(api, 'PATCH').mockResolvedValue(ok(answered({ hetero: { FAD: null, NDP: null, ZN: 'keep' } })));
    mount(w);
    await waitFor(() => expect(card('hetero_group:ZN')).not.toBeNull());
    const zinc = card('hetero_group:ZN');
    fireEvent.click(zinc.querySelector('input[type="radio"][value="keep"]') as HTMLElement);
    fireEvent.click(Array.from(zinc.querySelectorAll('button')).find((b) => /Apply/.test(b.textContent ?? ''))!);
    await waitFor(() => expect(patch).toHaveBeenCalledTimes(1));
    expect(patch.mock.calls[0]?.[1]).toMatchObject({ params: { path: { id: RID } }, body: { hetero: { ZN: 'keep' } } });
    await act(async () => {
      await wizard.saveNow();
    });
    expect(w.patched).toEqual([]);
  });

  it('shows why the receptor refused, on the card, and keeps the option chosen so the person can try again', async () => {
    const w = world();
    vi.spyOn(api, 'PATCH').mockRejectedValue(new AppError({ code: 'REFERENCED', status: 409, title: "This target's prepared protein is used by 1 screen: F8 Lu SAR panel." }));
    mount(w);
    await waitFor(() => expect(card('hetero_group:ZN')).not.toBeNull());
    const zinc = card('hetero_group:ZN');
    fireEvent.click(zinc.querySelector('input[type="radio"][value="remove"]') as HTMLElement);
    fireEvent.click(Array.from(zinc.querySelectorAll('button')).find((b) => /Apply/.test(b.textContent ?? ''))!);
    await waitFor(() => expect(zinc.querySelector('[data-decision-failed]')).not.toBeNull());
    expect(zinc.querySelector('[data-decision-failed]')?.textContent).toContain("This target's prepared protein is used by 1 screen");
    expect((zinc.querySelector('input[type="radio"][value="remove"]') as HTMLInputElement).checked).toBe(true);
    const apply = Array.from(zinc.querySelectorAll('button')).find((b) => /Apply/.test(b.textContent ?? ''))!;
    expect(apply.hasAttribute('disabled')).toBe(false);
    expect(w.patched).toEqual([]);
  });
});
