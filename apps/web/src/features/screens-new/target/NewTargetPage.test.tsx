// Unit tests for NEW.TARGET model and report (UX_SPEC 4.1: AC-NEW.TARGET-01..05, AC-NEW-04).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, api, keys, type Decision, type Draft, type ReceptorDoc } from '../../../shared/api';
import { planFixtures as f, unexplainedDisabledControls, wizard, type DraftTransport } from '../../../shared/plan';
import { CapabilitiesProvider } from '../../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../../shared/ui';
import { heteroDecisionFor } from './heteroDecision';
import { NewTargetPage } from './NewTargetPage';
import { TargetReport } from './TargetReport';
import { normalizeReceptor } from './model';

const COFACTOR_DOC = {
  id: 'tgt-cofactor',
  name: 'cofactor_fixture.pdb',
  filename: 'cofactor_fixture.pdb',
  format: 'pdb',
  sha256: 'c0fac70r00000000000000000000000000000000000000000000000000000000',
  atoms: 3184,
  heavy_atoms: 3184,
  hydrogens: 0,
  hydrogens_state: 'absent',
  models: 1,
  model_chosen: 1,
  chains: [{ id: 'A', residues: 212, keep: true, kind: 'protein', gaps: [{ after: 210, before: 219, missing: 8 }] }],
  altlocs: { atoms: 0, policy: 'highest_occupancy', near_pocket: null, labels: [] },
  waters: { count: 112, choice: 'remove' },
  hetero: [
    { key: 'GOL', resname: 'GOL', count: 3, atoms: 18, category: 'additive', role_label: 'glycerol', default: 'remove', choice: 'remove', per_engine: [] },
    { key: 'FAD', resname: 'FAD', count: 2, atoms: 106, category: 'cofactor', role_label: 'flavin adenine dinucleotide', default: null, choice: null, per_engine: [] },
    { key: 'NDP', resname: 'NDP', count: 2, atoms: 96, category: 'cofactor', role_label: 'NADPH', default: null, choice: null, per_engine: [] },
  ],
  nonstandard_residues: [],
  disulfides: [{ a: 'A:52', b: 'A:57' }],
  ph: 7.4,
  ph_used: true,
  histidines: [],
  prepared: null,
} as unknown as ReceptorDoc;

describe('NEW.TARGET TargetReport', () => {
  it('AC-NEW.TARGET-01..03 & AC-NEW-04: defaults waters and additives to Remove, keeps FAD/NDP unanswered with no default, shows protein-rigid line, and leaves zero unexplained disabled controls', () => {
    const normalized = normalizeReceptor(COFACTOR_DOC);
    expect(normalized.waterChoice).toBe('remove');
    expect(normalized.additives[0]?.choice).toBe('remove');
    expect(normalized.otherHetero.map((h) => [h.resname, h.choice])).toEqual([
      ['FAD', null],
      ['NDP', null],
    ]);

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <TargetReport
            receptor={normalized}
            onPatchChoices={vi.fn()}
            onPrepare={vi.fn()}
            preparing={false}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByText(/112 waters are removed/)).toBeTruthy();
    expect(screen.getByText(/glycerol \(GOL\) ×3/)).toBeTruthy();
    expect(screen.getAllByText(/Needs your choice: Keep or Remove/)).toHaveLength(2);
    expect(screen.getByText(/The protein is held still/)).toBeTruthy();
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  const metalDoc = {
    ...COFACTOR_DOC,
    chains: [
      { id: 'A', residues: 200, keep: true, kind: 'protein', gaps: [] },
      { id: 'M', residues: 200, keep: true, kind: 'protein', gaps: [] },
    ],
    hetero: [
      { key: 'ZN', resname: 'ZN', chain: 'A', count: 2, atoms: 2, category: 'metal', role_label: 'zinc', default: null, choice: null, decision_id: 'hetero_group:ZN', per_engine: [] },
      { key: 'ZN', resname: 'ZN', chain: 'M', count: 2, atoms: 2, category: 'metal', role_label: 'zinc', default: null, choice: null, decision_id: 'hetero_group:ZN', per_engine: [] },
      { key: 'FE', resname: 'FE', chain: 'A', count: 1, atoms: 1, category: 'metal', role_label: 'iron', default: null, choice: null, decision_id: 'hetero_group:FE', per_engine: [] },
    ],
    histidines: [
      { id: 'M:222', near_pocket: null, from_file: null, propka: null, choice: null },
      { id: 'M:218', near_pocket: null, from_file: null, propka: 'HID', choice: null },
    ],
  } as unknown as ReceptorDoc;
  const renderReport = (props: Partial<Parameters<typeof TargetReport>[0]> = {}) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <TargetReport receptor={normalizeReceptor(metalDoc)} onPatchChoices={vi.fn()} onPrepare={vi.fn()} preparing={false} {...props} />
        </TooltipProvider>
      </QueryClientProvider>,
    );
  };

  it('defaults unset histidines to auto instead of HIE and names the chains of a metal without repeating a key', () => {
    renderReport();
    // A name found in one chain reads with its chain; one found in several is one card that lists them (F162).
    expect(screen.getAllByText('FE (Chain A) ×1').length).toBeGreaterThan(0);
    expect(screen.getAllByText('ZN ×4 (chains A, M)').length).toBeGreaterThan(0);
    const s222 = screen.getByLabelText('M:222') as HTMLSelectElement;
    const s218 = screen.getByLabelText('M:218') as HTMLSelectElement;
    expect(s222.value).toBe('auto');
    expect(s218.value).toBe('HID');
    expect(screen.getByText('PROPKA: HID')).toBeTruthy();
  });

  it('F162: Keep and Remove are one choice for a residue name, so a metal in two chains is one card and its Keep answers once', () => {
    const onPatchChoices = vi.fn();
    const onHeteroDecision = vi.fn();
    const { container } = renderReport({ onPatchChoices, onHeteroDecision });

    expect(container.querySelectorAll('[data-hetero-group="ZN"]')).toHaveLength(1);
    expect(container.querySelectorAll('[data-hetero-action="ZN:keep"]')).toHaveLength(1);
    expect(screen.queryByText('ZN (Chain A) ×2')).toBeNull();
    expect(screen.queryByText('ZN (Chain M) ×2')).toBeNull();

    fireEvent.click(container.querySelector('[data-hetero-action="ZN:keep"]') as HTMLElement);
    expect(onPatchChoices).toHaveBeenCalledTimes(1);
    expect(onPatchChoices.mock.calls[0]?.[0]).toEqual({ hetero: { ZN: 'keep' } });
    expect(onHeteroDecision).toHaveBeenCalledTimes(1);
    expect(onHeteroDecision).toHaveBeenCalledWith('ZN', 'keep', 'hetero_group:ZN');
  });

  it('F160: shows the receptor notices the rows do not say (a histidine kept off a metal), once, and not the ones a row already carries', () => {
    const notice = (code: string, severity: string, title: string) => ({
      id: code, code, severity, title, cause: null, effect: null, raw: null, subject: null, fixes: [], evidence: null, persistent: false,
    });
    const doc = {
      ...COFACTOR_DOC,
      prepared: { sha256: 'deadbeef0000', actions: ['added hydrogens at pH 7.4'], kept_hetero_verified: false },
      notices: [
        notice('T-HIS-METAL-CLASH', 'heads_up', 'set HIS M:222 to HID near ZN M:301 so NE2 stays unprotonated for coordination'),
        notice('T-HIS-METAL-OVERRIDE', 'heads_up', 'HIS M:218 is HIE as you chose, but its NE2 binds ZN M:301. HE2 then sits 1.0 Å from it. HID keeps that nitrogen free.'),
        notice('T-GAPS', 'heads_up', 'Chain A: residues 211 to 218 are missing in the file.'),
        notice('T-WATER', 'heads_up', '112 waters are kept as part of the protein.'),
        notice('T-ALTLOC', 'info', '2 atoms have two possible positions. Using the more likely one (A).'),
        { code: 'no-title' },
      ],
    } as unknown as ReceptorDoc;
    const normalized = normalizeReceptor(doc);
    expect(normalized.notices.map((n) => n.code)).toEqual(['T-HIS-METAL-CLASH', 'T-HIS-METAL-OVERRIDE', 'T-GAPS', 'T-WATER', 'T-ALTLOC']);
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <TargetReport receptor={normalized} onPatchChoices={vi.fn()} onPrepare={vi.fn()} preparing={false} />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const shown = Array.from(container.querySelectorAll('[data-target-notices] [data-notice]')).map((el) => el.getAttribute('data-notice'));
    expect(shown).toEqual(['T-HIS-METAL-CLASH', 'T-HIS-METAL-OVERRIDE']);
    expect(screen.getByText(/set HIS M:222 to HID near ZN M:301/)).toBeTruthy();
    expect(screen.getByText(/HIS M:218 is HIE as you chose/)).toBeTruthy();
  });

  it('F160: a receptor with no notices shows no notes section', () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <TargetReport receptor={normalizeReceptor(COFACTOR_DOC)} onPatchChoices={vi.fn()} onPrepare={vi.fn()} preparing={false} />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(normalizeReceptor(COFACTOR_DOC).notices).toEqual([]);
    expect(container.querySelector('[data-target-notices]')).toBeNull();
  });
});

describe('NEW.TARGET page prepare job polling & error surface', () => {
  beforeEach(() => {
    wizard.reset();
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    wizard.reset();
  });

  it('polls prepare_job until finished, refreshes receptor with new ETag, and renders ErrorPanel on patch failure', async () => {
    const baseDoc = {
      ...COFACTOR_DOC,
      etag: '"v1"',
      choices: { chains: ['A'], waters: 'remove', ph: 7.4, hetero: { FAD: 'keep', NDP: 'remove' }, histidines: {} },
      prepared: null,
      prepared_state: { state: 'none', text: null, error: null, job_id: null },
      prepare_job: null,
    } as unknown as ReceptorDoc;
    const finishedDoc = {
      ...baseDoc,
      etag: '"v2"',
      prepared: { sha256: 'deadbeef0000', actions: ['added hydrogens at pH 7.4'], kept_hetero_verified: false },
      prepared_state: { state: 'done', text: null, error: null, job_id: null },
    } as unknown as ReceptorDoc;

    let currentDoc = baseDoc;
    const draft = f.draftDoc({ target: { receptor_id: 'tgt-cofactor' } });
    const plan = f.planDoc({ draft_id: draft.id, draft_hash: draft.draft_hash });
    const transport: DraftTransport = {
      listDrafts: async () => [draft],
      createDraft: async () => draft,
      patchDraft: async () => draft,
      computePlan: async () => plan,
      getPlan: async () => plan,
    };
    wizard.bind({ transport });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    client.setQueryData(keys.receptors(), [baseDoc]);
    client.setQueryData(keys.engines(), []);
    client.setQueryData(keys.defaults(), f.defaultsDoc());
    client.setQueryData(keys.settings(), { storage: { upload_roots: [] }, network: { work_offline: false }, privacy: { pdb_fetch: true } });
    client.setQueryData(keys.network(), { online: true });
    client.setQueryData(['receptor-structure', 'tgt-cofactor', 'original'], 'ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C\nEND\n');

    let jobPolls = 0;
    vi.spyOn(api, 'GET').mockImplementation(async (path: string) => {
      if (path === '/api/receptors/{id}') {
        return { data: currentDoc, error: undefined, response: new Response(null, { status: 200 }) } as never;
      }
      if (path === '/api/receptors') {
        return { data: { rows: [currentDoc], next_cursor: null, total: 1 }, error: undefined, response: new Response(null, { status: 200 }) } as never;
      }
      if (path === '/api/engines') {
        return { data: [], error: undefined, response: new Response(null, { status: 200 }) } as never;
      }
      if (path === '/api/defaults') {
        return { data: f.defaultsDoc(), error: undefined, response: new Response(null, { status: 200 }) } as never;
      }
      if (path === '/api/jobs/{id}') {
        jobPolls += 1;
        if (jobPolls >= 2) currentDoc = finishedDoc;
        return {
          data: { job_id: 'job-prep-1', kind: 'receptor.prepare', status: jobPolls >= 2 ? 'finished' : 'running', events_url: '/api/jobs/job-prep-1/events', result_url: '/api/receptors/tgt-cofactor' },
          error: undefined,
          response: new Response(null, { status: 200 }),
        } as never;
      }
      return { data: {}, error: undefined, response: new Response(null, { status: 200 }) } as never;
    });
    vi.spyOn(api, 'POST').mockImplementation(async (path: string) => {
      if (path === '/api/receptors/{id}/prepare') {
        return {
          data: { job_id: 'job-prep-1', kind: 'receptor.prepare', status: 'running', events_url: '/api/jobs/job-prep-1/events', result_url: '/api/receptors/tgt-cofactor' },
          error: undefined,
          response: new Response(null, { status: 202 }),
        } as never;
      }
      return { data: {}, error: undefined, response: new Response(null, { status: 200 }) } as never;
    });
    vi.spyOn(api, 'PATCH').mockRejectedValueOnce(new AppError({ code: 'E_ETAG', status: 412, title: 'This protein changed in another tab.' }));

    const root = createRootRoute({ component: () => <Outlet /> });
    const route = createRoute({ getParentRoute: () => root, path: '$', component: () => <NewTargetPage /> });
    const router = createRouter({
      routeTree: root.addChildren([route]),
      history: createMemoryHistory({ initialEntries: ['/screens/new/target'] }),
    });
    render(
      <QueryClientProvider client={client}>
        <CapabilitiesProvider flags={{}} loaded={true}>
          <TooltipProvider>
            <ToastProvider>
              <RouterProvider router={router} />
            </ToastProvider>
          </TooltipProvider>
        </CapabilitiesProvider>
      </QueryClientProvider>,
    );
    await router.load();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Prepare protein now' })).toBeTruthy());

    fireEvent.click(screen.getByRole('button', { name: 'Prepare protein now' }));
    await waitFor(() => expect(screen.getByText(/Prepared protein sha256/)).toBeTruthy(), { timeout: 3000 });
    expect(jobPolls).toBeGreaterThanOrEqual(2);
    expect((client.getQueryData(keys.receptor('tgt-cofactor')) as { etag?: string }).etag).toBe('"v2"');

    // Triggering a PATCH failure surfaces ErrorPanel
    fireEvent.click(screen.getByRole('switch', { name: /Keep crystallographic waters/ }));
    await waitFor(() => expect(screen.getByText('This protein changed in another tab.')).toBeTruthy());
  });
});

// ---- F157: Keep and Remove on a cofactor or an ion answer that group's Decision, and no other -------------------------------------------------------------

/** What the server asks about one group (ligandry/plan/decisions.py `hetero_group`): the id names the group, and every question holds the word "Keep". */
function heteroDecision(group: string, count: number, role: string | null): Decision {
  return {
    id: `hetero_group:${group}`,
    kind: 'hetero_group',
    question: `${group} x${count}${role ? ` (${role})` : ''} found. Cofactors shape many pockets. Keep them as part of the protein?`,
    required: true,
    options: [
      { id: 'keep', label: 'Keep as part of the protein', consequence: 'Part of the receptor for AutoDock-GPU, GNINA and Vina-GPU.', recommended: false, patch: [{ op: 'add', path: `/target/hetero/${group}`, value: 'keep' }], needs_ack: false, policy_answerable: false },
      { id: 'remove', label: 'Remove', consequence: 'Taken out of the protein before docking.', recommended: false, patch: [{ op: 'add', path: `/target/hetero/${group}`, value: 'remove' }], needs_ack: false, policy_answerable: false },
    ],
    affects: { ligands: 0, engines: [] },
    step: 'target',
    answered_by: null,
  } as unknown as Decision;
}

describe('heteroDecisionFor (F157)', () => {
  const decisions = [heteroDecision('NAD', 2, 'cofactor'), heteroDecision('NA', 1, 'sodium'), heteroDecision('K', 1, 'potassium'), heteroDecision('FAD', 2, 'cofactor')];

  it('finds the Decision of a group by its id, never by a part of its id or of its words: NA is not NAD, and K is not every question that says Keep', () => {
    expect(heteroDecisionFor(decisions, 'NA', 'hetero_group:NA')?.id).toBe('hetero_group:NA');
    expect(heteroDecisionFor(decisions, 'K', 'hetero_group:K')?.id).toBe('hetero_group:K');
    expect(heteroDecisionFor(decisions, 'FAD', 'hetero_group:FAD')?.id).toBe('hetero_group:FAD');
  });

  it('still finds it once it is answered, when the receptor no longer names the Decision (decision_id is null)', () => {
    expect(heteroDecisionFor(decisions, 'NA', null)?.id).toBe('hetero_group:NA');
    expect(heteroDecisionFor(decisions, 'K', null)?.id).toBe('hetero_group:K');
  });

  it('answers nothing for a group that has no Decision', () => {
    expect(heteroDecisionFor(decisions, 'ZN', null)).toBeUndefined();
    expect(heteroDecisionFor(decisions, 'N', null)).toBeUndefined();
    expect(heteroDecisionFor([], 'NA', 'hetero_group:NA')).toBeUndefined();
  });
});

describe('NEW.TARGET Keep and Remove on a cofactor or an ion (F157)', () => {
  beforeEach(() => {
    wizard.reset();
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    wizard.reset();
  });

  const IONS_DOC = {
    ...COFACTOR_DOC,
    id: 'tgt-ions',
    etag: '"v1"',
    hetero: [
      { key: 'NAD', resname: 'NAD', count: 2, atoms: 88, category: 'cofactor', role_label: 'NAD', default: null, choice: null, decision_id: 'hetero_group:NAD', per_engine: [] },
      { key: 'NA', resname: 'NA', count: 1, atoms: 1, category: 'ion', role_label: 'sodium', default: null, choice: null, decision_id: 'hetero_group:NA', per_engine: [] },
      { key: 'K', resname: 'K', count: 1, atoms: 1, category: 'ion', role_label: 'potassium', default: null, choice: null, decision_id: 'hetero_group:K', per_engine: [] },
    ],
    choices: { chains: ['A'], waters: 'remove', ph: 7.4, hetero: {}, histidines: {} },
  } as unknown as ReceptorDoc;

  async function mountIons() {
    // A stored draft carries `target.hetero` (the answers by group): an answer's patch adds to it.
    let draft = f.draftDoc({ target: { receptor_id: 'tgt-ions', hetero: {} } as never });
    // The server's list order: NAD comes before NA and K, so a test of the words of the questions would answer NAD for both.
    const plan = f.planDoc({ draft_id: draft.id, draft_hash: draft.draft_hash, decisions: [heteroDecision('NAD', 2, 'cofactor'), heteroDecision('NA', 1, 'sodium'), heteroDecision('K', 1, 'potassium')] });
    wizard.bind({
      transport: {
        listDrafts: async () => [draft],
        createDraft: async () => draft,
        // The server keeps what is saved: the answers stay in the draft after the save.
        patchDraft: async (_id, _etag, body) => {
          const change = body as Partial<Draft>;
          draft = { ...draft, ...change, target: { ...draft.target, ...change.target }, decisions: { ...draft.decisions, ...change.decisions } };
          return draft;
        },
        computePlan: async () => plan,
        getPlan: async () => plan,
      },
    });

    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
    client.setQueryData(keys.receptors(), [IONS_DOC]);
    client.setQueryData(keys.receptor('tgt-ions'), IONS_DOC);
    client.setQueryData(keys.engines(), []);
    client.setQueryData(keys.defaults(), f.defaultsDoc());
    client.setQueryData(keys.settings(), { storage: { upload_roots: [] }, network: { work_offline: false }, privacy: { pdb_fetch: true } });
    client.setQueryData(keys.network(), { online: true });
    client.setQueryData(['receptor-structure', 'tgt-ions', 'original'], 'END\n');
    vi.spyOn(api, 'GET').mockImplementation((async () => ({ data: {}, error: undefined, response: new Response(null, { status: 200 }) })) as never);
    const answered = (group: string, choice: string) => ({
      ...IONS_DOC,
      etag: '"v2"',
      hetero: (IONS_DOC as unknown as { hetero: Record<string, unknown>[] }).hetero.map((h) => (h.key === group ? { ...h, choice, decision_id: null } : h)),
    });
    vi.spyOn(api, 'PATCH').mockImplementation((async (_path: string, init: { body: { hetero?: Record<string, string> } }) => {
      const [group, choice] = Object.entries(init.body.hetero ?? {})[0] ?? ['NA', 'keep'];
      return { data: answered(group!, choice!), error: undefined, response: new Response(null, { status: 200 }) };
    }) as never);

    const root = createRootRoute({ component: () => <Outlet /> });
    const route = createRoute({ getParentRoute: () => root, path: '$', component: () => <NewTargetPage /> });
    const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: ['/screens/new/target'] }) });
    const view = render(
      <QueryClientProvider client={client}>
        <CapabilitiesProvider flags={{}} loaded={true}>
          <TooltipProvider>
            <ToastProvider>
              <RouterProvider router={router} />
            </ToastProvider>
          </TooltipProvider>
        </CapabilitiesProvider>
      </QueryClientProvider>,
    );
    await router.load();
    return view;
  }
  const answers = () => Object.keys(wizard.getState().effective?.decisions ?? {}).sort();
  /** The [group, choice] of every PATCH the page sent to the receptor, in order: the receptor holds the answers to its own Decisions (F230). */
  const patched = () =>
    (api.PATCH as unknown as { mock: { calls: Array<[string, { body: { hetero?: Record<string, string> } }]> } }).mock.calls.map(
      ([, init]) => Object.entries(init.body.hetero ?? {})[0],
    );
  /** The cards and the Plan's Decisions are both there: the Plan is computed after the draft is found. */
  const ready = async (container: HTMLElement) => {
    await waitFor(() => expect(screen.getAllByText(/found\. Cofactors shape many pockets/).length).toBeGreaterThanOrEqual(3));
    return (action: string) => container.querySelector(`[data-hetero-action="${action}"]`) as HTMLElement;
  };

  it('Keep on sodium changes the sodium group of the receptor and no other; Keep on potassium changes potassium only; the draft records no answer', async () => {
    const { container } = await mountIons();
    const button = await ready(container);

    fireEvent.click(button('NA:keep'));
    await waitFor(() => expect(patched()).toEqual([['NA', 'keep']]));

    fireEvent.click(button('K:keep'));
    await waitFor(() => expect(patched()).toEqual([['NA', 'keep'], ['K', 'keep']]));
    expect(answers()).toEqual([]);                                            // the receptor holds the answers to its own Decisions, the draft keeps none (F230)
  });

  it('a second click on the same ion changes that group again and no other', async () => {
    const { container } = await mountIons();
    const button = await ready(container);

    fireEvent.click(button('NA:keep'));
    await waitFor(() => expect(container.querySelector('[data-hetero-group="NA"] [aria-pressed="true"]')?.getAttribute('data-hetero-action')).toBe('NA:keep'));

    fireEvent.click(button('NA:remove'));
    await waitFor(() => expect(patched()).toEqual([['NA', 'keep'], ['NA', 'remove']]));
    expect(answers()).toEqual([]);
  });
});

// ---- F156: a refused upload says what the server said ----------------------------------------------------------------------------------------------------

describe('NEW.TARGET a refused protein upload (F156)', () => {
  beforeEach(() => {
    wizard.reset();
    window.scrollTo = (() => undefined) as typeof window.scrollTo;
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    wizard.reset();
  });

  /** The body the server sent for a small molecule uploaded as a protein (checked on a throwaway server). */
  const NOT_PROTEIN = {
    code: 'T-NOT-PROTEIN',
    severity: 'invalid',
    title: 'This file looks like a small molecule, not a protein. Add it in the Molecules step.',
    cause: null,
    effect: 'Nothing was stored.',
    fixes: [{ id: 'molecules', label: 'Add it in the Molecules step', kind: 'navigate', patch: null, to: 'molecules', command: null, check_ids: null, component: null }],
    raw: null,
    subject: null,
    request_id: '39ffe79e',
  };

  async function mountUpload() {
    const draft = f.draftDoc({ target: { receptor_id: null } as never });
    wizard.bind({ transport: { listDrafts: async () => [draft], createDraft: async () => draft, patchDraft: async () => draft, computePlan: async () => f.planDoc({ draft_id: draft.id }), getPlan: async () => f.planDoc({ draft_id: draft.id }) } });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
    client.setQueryData(keys.receptors(), { rows: [], next_cursor: null, total: 0 });
    client.setQueryData(keys.engines(), []);
    client.setQueryData(keys.defaults(), f.defaultsDoc());
    client.setQueryData(keys.settings(), { storage: { upload_roots: [] }, network: { work_offline: false }, privacy: { pdb_fetch: true } });
    client.setQueryData(keys.network(), { online: true });
    vi.spyOn(api, 'GET').mockImplementation((async () => ({ data: {}, error: undefined, response: new Response(null, { status: 200 }) })) as never);
    const root = createRootRoute({ component: () => <Outlet /> });
    const route = createRoute({ getParentRoute: () => root, path: '$', component: () => <NewTargetPage /> });
    const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: ['/screens/new/target'] }) });
    const view = render(
      <QueryClientProvider client={client}>
        <CapabilitiesProvider flags={{}} loaded={true}>
          <TooltipProvider>
            <ToastProvider>
              <RouterProvider router={router} />
            </ToastProvider>
          </TooltipProvider>
        </CapabilitiesProvider>
      </QueryClientProvider>,
    );
    await router.load();
    return view;
  }
  const dropFile = async (container: HTMLElement) => {
    const input = await waitFor(() => {
      const el = container.querySelector('input[type="file"]');
      if (!el) throw new Error('no file input yet');
      return el as HTMLInputElement;
    });
    fireEvent.change(input, { target: { files: [new File(['HETATM    1  C1  LIG A   1       0.000   0.000   0.000  1.00  0.00           C\nEND\n'], 'lig.pdb', { type: 'chemical/x-pdb' })] } });
  };

  it('shows the server\'s own title, what it affected and its fix (a way to the Molecules step), not "Something went wrong" with an object as the cause, and offers no Try again for a refusal that repeats', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(NOT_PROTEIN), { status: 422, headers: { 'Content-Type': 'application/json' } })));
    const { container } = await mountUpload();

    await dropFile(container);

    expect(await screen.findByText(NOT_PROTEIN.title)).toBeTruthy();
    expect(screen.getByText('Nothing was stored.')).toBeTruthy();
    expect(screen.queryByText('Something went wrong.')).toBeNull();
    expect(container.textContent).not.toContain('[object Object]');
    const fix = screen.getByRole('link', { name: 'Add it in the Molecules step' });
    expect(fix.getAttribute('href')).toBe('/screens/new/molecules');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('says that Ligandry did not answer, and offers Try again, when the request never got an answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    const { container } = await mountUpload();

    await dropFile(container);

    expect(await screen.findByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(container.querySelector('[data-error-code="NETWORK"]')).toBeTruthy();
  });
});
