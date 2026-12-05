// Unit tests for NEW.TARGET model and report (UX_SPEC 4.1: AC-NEW.TARGET-01..05, AC-NEW-04).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, api, keys, type ReceptorDoc } from '../../../shared/api';
import { planFixtures as f, unexplainedDisabledControls, wizard, type DraftTransport } from '../../../shared/plan';
import { CapabilitiesProvider } from '../../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../../shared/ui';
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
  altlocs: [],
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

  it('renders chain labels on metal cards with unique keys across chains and defaults unset histidines to auto instead of HIE', () => {
    const metalDoc = {
      ...COFACTOR_DOC,
      chains: [
        { id: 'A', residues: 200, keep: true, kind: 'protein', gaps: [] },
        { id: 'M', residues: 200, keep: true, kind: 'protein', gaps: [] },
      ],
      hetero: [
        { key: 'ZN', resname: 'ZN', chain: 'A', count: 2, atoms: 2, category: 'metal', role_label: 'zinc', default: null, choice: null, per_engine: [] },
        { key: 'ZN', resname: 'ZN', chain: 'M', count: 2, atoms: 2, category: 'metal', role_label: 'zinc', default: null, choice: null, per_engine: [] },
      ],
      histidines: [
        { id: 'M:222', near_pocket: null, from_file: null, propka: null, choice: null },
        { id: 'M:218', near_pocket: null, from_file: null, propka: 'HID', choice: null },
      ],
    } as unknown as ReceptorDoc;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <TargetReport receptor={normalizeReceptor(metalDoc)} onPatchChoices={vi.fn()} onPrepare={vi.fn()} preparing={false} />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(screen.getAllByText('ZN (Chain A) ×2').length).toBeGreaterThan(0);
    expect(screen.getAllByText('ZN (Chain M) ×2').length).toBeGreaterThan(0);
    const s222 = screen.getByLabelText('M:222') as HTMLSelectElement;
    const s218 = screen.getByLabelText('M:218') as HTMLSelectElement;
    expect(s222.value).toBe('auto');
    expect(s218.value).toBe('HID');
    expect(screen.getByText('PROPKA: HID')).toBeTruthy();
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
