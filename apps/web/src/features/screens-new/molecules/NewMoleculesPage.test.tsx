// Component tests for NEW.MOLECULES (UX_SPEC 4.3: AC-NEW.MOLECULES-01..06, AC-NEW-04).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, keys, toAppError, type Draft, type LibrarySummary, type LigandRow } from '../../../shared/api';
import { planFixtures as f, unexplainedDisabledControls, wizard, type DraftTransport } from '../../../shared/plan';
import { CapabilitiesProvider } from '../../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../../shared/ui';
import { NewMoleculesPage } from './NewMoleculesPage';

function makeSummary(overrides: Record<string, unknown> = {}): LibrarySummary {
  return {
    id: 'c1c2c3d4e5f6',
    name: 'Test kinase set',
    created: 1700000000,
    total: 120,
    molecule_class: 'small_molecule',
    formats: ['smi'],
    errors: [],
    n_errors: 2,
    funnel: { read: 125, valid: 123, unique: 120, selected: 120, problems: 2, duplicates: 3, salts: 0 },
    supplied_pdbqt: { count: 4, zero_free_bonds: 2, with_remark_smiles: 0 },
    needs_mapping: [],
    name_collisions: [],
    ...overrides,
  } as unknown as LibrarySummary;
}

function makeRows(count: number): LigandRow[] {
  return Array.from({ length: count }, (_, idx) => ({
    name: `lig_${idx + 1}`,
    smiles: 'CCO',
    sequence: null,
    files: {},
    is_3d: false,
    source: { file: 'input.smi', line: idx + 1, record: idx + 1, format: 'smi' },
    descriptors: {
      mw: 180.2,
      heavy_atoms: 13,
      atoms: 21,
      rotatable_bonds_rdkit: 3,
      hbd: 1,
      hba: 3,
      logp: 1.2,
      charge: 0,
      formula: 'C9H8O4',
      longest_A: 8.4,
    },
    role: null,
    tags: [],
    selected: true,
    prechecks: [],
    shape: { kind: 'will_be_built', method: 'etkdgv3', seed: 1 },
    thumbnail_ready: false,
  })) as unknown as LigandRow[];
}

function bindDraft(initial: Draft) {
  let doc = initial;
  const plan = f.planDoc({ draft_id: doc.id, draft_hash: doc.draft_hash });
  const transport: DraftTransport = {
    listDrafts: async () => [doc],
    createDraft: async () => doc,
    patchDraft: async (_id, _etag, patchBody) => {
      doc = {
        ...doc,
        ...(patchBody as Partial<Draft>),
        molecules: { ...doc.molecules, ...((patchBody as Partial<Draft>).molecules ?? {}) },
      };
      return doc;
    },
    computePlan: async () => plan,
    getPlan: async () => plan,
  };
  wizard.bind({ transport });
  return () => doc;
}

/** The answer of a typed client call: what openapi-fetch resolves with when the request succeeded. */
function ok<T>(data: T, status = 200) {
  return { data, error: undefined, response: new Response(null, { status }) } as never;
}

/** An error the way the client's middleware throws it for a failed request (404 `E_NOT_FOUND`, 409 `REFERENCED`, ...). */
function failure(status: number, code: string, title: string, extra: Record<string, unknown> = {}) {
  return toAppError(status, { error: { code, severity: 'failure', title, cause: null, effect: null, fixes: [], raw: null, subject: null, request_id: 'req-test', ...extra } });
}

/** The seed of a page test: the settings, the sets and the first page of one set. */
function seedLibrary(client: QueryClient, lib: LibrarySummary, rows: LigandRow[], extra: Record<string, unknown> = {}) {
  client.setQueryData(keys.libraries(), [lib]);
  client.setQueryData(keys.settings(), { appearance: {}, network: { work_offline: false }, privacy: { pdb_fetch: true }, storage: { upload_roots: [] } });
  client.setQueryData(keys.library(lib.id, { limit: 200 }), { ...lib, offset: 0, limit: 200, ligands: rows, ...extra });
}

async function mountMolecules(seedClient: (client: QueryClient) => void) {
  window.scrollTo = (() => undefined) as typeof window.scrollTo;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity }, mutations: { retry: false } } });
  seedClient(client);

  const root = createRootRoute({ component: () => <Outlet /> });
  const route = createRoute({ getParentRoute: () => root, path: '$', component: () => <NewMoleculesPage /> });
  const router = createRouter({
    routeTree: root.addChildren([route]),
    history: createMemoryHistory({ initialEntries: ['/screens/new/molecules'] }),
  });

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

describe('NEW.MOLECULES page', () => {
  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => {
    wizard.reset();
    vi.restoreAllMocks();
  });

  it('AC-NEW.MOLECULES-01, 02, 04, 05 & AC-NEW-04: shows intake funnel, line-numbered problems, supplied-PDBQT rigid count banner, requires filter preview before apply, and leaves zero unexplained disabled controls', async () => {
    const user = userEvent.setup();
    const lib = makeSummary();
    const draft = f.draftDoc({
      molecules: {
        library_id: lib.id,
        selection: null,
        controls: [],
        shape: 'keep_file_3d',
        shape_seed: 1,
      },
    });
    bindDraft(draft);

    const { container } = await mountMolecules((client) => {
      client.setQueryData(keys.libraries(), [lib]);
      client.setQueryData(keys.settings(), {
        appearance: {},
        network: { work_offline: false },
        privacy: { pdb_fetch: true },
        storage: { upload_roots: [] },
      });
      client.setQueryData(keys.library(lib.id, { limit: 200 }), {
        ...lib,
        offset: 0,
        limit: 200,
        ligands: makeRows(6),
      });
      client.setQueryData(keys.libraryProblems(lib.id, { limit: 100 }), {
        rows: [
          { file: 'pasted.smi', line: 4, text: 'C1CC', code: 'INVALID', reason: 'Unclosed ring 1', choice: [] },
        ],
        next_cursor: null,
        total: 1,
      });
    });

    // AC-NEW.MOLECULES-05: Supplied PDBQT banner names 4 prepared entries and 2 with zero free bonds
    const pdbqtBanner = await screen.findByText(/4 prepared entries read; 2 have zero free bonds/);
    expect(pdbqtBanner).toBeTruthy();

    // AC-NEW.MOLECULES-01: Funnel counts
    expect(screen.getByText('125')).toBeTruthy();
    expect(screen.getByText('123')).toBeTruthy();

    // AC-NEW.MOLECULES-02: See problems reveals line-numbered problem
    const seeProblems = screen.getByRole('button', { name: 'See problems' });
    await user.click(seeProblems);
    expect(await screen.findByText(/Line 4: Unclosed ring 1 \(C1CC\)/)).toBeTruthy();

    // AC-NEW.MOLECULES-04: Turn filter on button is disabled until previewed
    const applyFilterBtn = screen.getByRole('button', { name: /Turn filter on/ }) as HTMLButtonElement;
    expect(applyFilterBtn.disabled).toBe(true);

    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('AC-NEW.MOLECULES-03 & AC-NEW.MOLECULES-06: displays recorded random subset seed and virtualises 5,000 rows without DOM bloat', async () => {
    const lib = makeSummary({ total: 5000, funnel: { read: 5000, valid: 5000, unique: 5000, selected: 25, problems: 0, duplicates: 0, salts: 0 } });
    const draft = f.draftDoc({
      molecules: {
        library_id: lib.id,
        selection: {
          kind: 'random',
          count: 25,
          total: 5000,
          names: null,
          filter: null,
          q: null,
          n: 25,
          seed: 20260401,
          recorded: true,
        },
        controls: [],
        shape: 'keep_file_3d',
        shape_seed: 1,
      },
    });
    bindDraft(draft);

    const { container } = await mountMolecules((client) => {
      client.setQueryData(keys.libraries(), [lib]);
      client.setQueryData(keys.settings(), {
        appearance: {},
        network: { work_offline: false },
        privacy: { pdb_fetch: true },
        storage: { upload_roots: [] },
      });
      client.setQueryData(keys.library(lib.id, { limit: 200 }), {
        rows: makeRows(5000),
        next_cursor: null,
        total: 5000,
      });
    });

    // AC-NEW.MOLECULES-03: Random sample of 25, seed 20260401 is displayed
    await waitFor(() => {
      expect(screen.getByText('Random sample of 25, seed 20260401.')).toBeTruthy();
    });

    // AC-NEW.MOLECULES-06: Only a bounded viewport slice is mounted in the DOM, never 5,000 rows
    const renderedRows = container.querySelectorAll('[data-molecule-row]');
    expect(renderedRows.length).toBeGreaterThan(0);
    expect(renderedRows.length).toBeLessThanOrEqual(25);

    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('O5: resolves compound name/CAS/CID via /api/libraries/lookup into pasted SMILES and shows inline errors', async () => {
    const user = userEvent.setup();
    const lib = makeSummary();
    bindDraft(f.draftDoc({ molecules: { library_id: lib.id, selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 1 } }));

    const postSpy = vi.spyOn(api, 'POST').mockImplementation((async (path: string, init?: { body?: { query?: string } }) => {
      if (path === '/api/libraries/lookup' && init?.body?.query === '117-39-5') {
        return {
          data: {
            query: '117-39-5',
            cid: 5280343,
            name: 'Quercetin',
            smiles: 'O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12',
            inchikey: 'REFJWTPEDVJJIY-UHFFFAOYSA-N',
            formula: 'C15H10O7',
            mw: 302.23,
            source: 'pubchem',
          },
          error: undefined,
          response: new Response(null, { status: 200 }),
        };
      }
      throw toAppError(404, {
        error: {
          code: 'E_NOT_FOUND',
          severity: 'failure',
          title: 'Not found',
          cause: "No compound matching 'unknown-x' was found in PubChem.",
          effect: 'Nothing was added.',
          fixes: [],
          raw: null,
          subject: null,
          request_id: 'req1',
        },
      });
    }) as never);

    const { container } = await mountMolecules((client) => {
      client.setQueryData(keys.libraries(), [lib]);
      client.setQueryData(keys.settings(), {
        appearance: {},
        network: { work_offline: false },
        privacy: { pdb_fetch: true },
        storage: { upload_roots: [] },
      });
      client.setQueryData(keys.library(lib.id, { limit: 200 }), { ...lib, offset: 0, limit: 200, ligands: makeRows(2) });
    });

    await user.click(screen.getByRole('radio', { name: /Paste SMILES/ }));
    const lookupInput = screen.getByRole('textbox', { name: 'Look up by name, CAS, or PubChem CID' });
    await user.type(lookupInput, '117-39-5');
    await user.click(screen.getByRole('button', { name: 'Look up and add' }));

    await waitFor(() => {
      expect(document.querySelector('[data-lookup-result]')?.textContent).toContain('Added Quercetin (CID 5280343)');
    });
    expect((screen.getByRole('textbox', { name: 'Set name' }) as HTMLInputElement).value).toBe('Quercetin');
    const smilesBox = screen.getByRole('textbox', { name: /^SMILES$/ }) as HTMLTextAreaElement;
    expect(smilesBox.value).toContain('O=c1c(O)c(-c2ccc(O)c(O)c2)oc2cc(O)cc(O)c12 Quercetin');

    await user.type(lookupInput, 'unknown-x');
    await user.click(screen.getByRole('button', { name: 'Look up and add' }));
    await waitFor(() => {
      expect(document.querySelector('[data-lookup-error]')?.textContent).toContain("No compound matching 'unknown-x' was found in PubChem.");
    });
    expect(postSpy).toHaveBeenCalledTimes(2);

    expect(unexplainedDisabledControls(container)).toEqual([]);
  });
});

describe('NEW.MOLECULES controls (F154, F165)', () => {
  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => {
    wizard.reset();
    vi.restoreAllMocks();
  });

  const controlDraft = (controls: string[]) =>
    f.draftDoc({ molecules: { library_id: 'c1c2c3d4e5f6', selection: null, controls, shape: 'keep_file_3d', shape_seed: 1 } });
  const controlsOf = () => wizard.getState().effective?.molecules.controls;

  it('F154: None takes the control mark off with clear_role (the server reads role:null as "not given") and the draft follows the row the server returns', async () => {
    const user = userEvent.setup();
    const lib = makeSummary();
    const rows = makeRows(3);
    (rows[0] as { role: string | null }).role = 'control_binder';
    bindDraft(controlDraft(['lig_1']));
    const patchSpy = vi.spyOn(api, 'PATCH').mockImplementation((async () => ok({ ...rows[0], role: null })) as never);

    await mountMolecules((client) => seedLibrary(client, lib, rows));
    const select = (await screen.findByLabelText('Control: lig_1')) as HTMLSelectElement;
    expect(select.value).toBe('control_binder');
    expect(controlsOf()).toEqual(['lig_1']);

    await user.selectOptions(select, 'none');

    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    const [path, init] = patchSpy.mock.calls[0] as unknown as [string, { params: { path: { id: string; name: string } }; body: Record<string, unknown> }];
    expect(path).toBe('/api/libraries/{id}/ligands/{name}');
    expect(init.params.path).toEqual({ id: lib.id, name: 'lig_1' });
    expect(init.body).toEqual({ clear_role: true });
    await waitFor(() => expect(controlsOf()).toEqual([]));
  });

  it('F154: the draft lists a control only when the server says the molecule holds a role', async () => {
    const user = userEvent.setup();
    const lib = makeSummary();
    const rows = makeRows(3);
    bindDraft(controlDraft([]));
    // The server keeps whatever the request could not change: its row still carries the role.
    const patchSpy = vi.spyOn(api, 'PATCH').mockImplementation((async () => ok({ ...rows[1], role: 'control_nonbinder' })) as never);

    await mountMolecules((client) => seedLibrary(client, lib, rows));
    await user.selectOptions(await screen.findByLabelText('Control: lig_2'), 'control_nonbinder');

    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect((patchSpy.mock.calls[0] as unknown as [string, { body: unknown }])[1].body).toEqual({ role: 'control_nonbinder' });
    await waitFor(() => expect(controlsOf()).toEqual(['lig_2']));
  });

  it('F165: a molecule that is gone (404) is not made a control: the draft stays as it was and the server error is shown', async () => {
    const user = userEvent.setup();
    const lib = makeSummary();
    const rows = makeRows(2);
    bindDraft(controlDraft([]));
    const patchSpy = vi.spyOn(api, 'PATCH').mockImplementation((async () => {
      throw failure(404, 'E_NOT_FOUND', "No molecule named 'lig_1' in this set.");
    }) as never);

    await mountMolecules((client) => seedLibrary(client, lib, rows));
    await user.selectOptions(await screen.findByLabelText('Control: lig_1'), 'control_binder');

    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("No molecule named 'lig_1' in this set.")).toBeTruthy();
    expect(controlsOf()).toEqual([]);
  });
});

describe('NEW.MOLECULES salts and mixtures (F043)', () => {
  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => {
    wizard.reset();
    vi.restoreAllMocks();
  });

  const SALT_TEXT = 'This entry has 3 separate pieces (a salt or a mixture). Keep the largest, or reject it.';
  const saltPrechecks = [
    { code: 'SALT', engine: null, text: SALT_TEXT, values: { fragments: 3 } },
    { code: 'ELEMENT', engine: null, text: 'Contains Na: not every engine has parameters for it.', values: { elements: 'Na' } },
    { code: 'ATOMTYPE_NO_MAP', engine: null, text: 'Halogens and phosphorus need extra affinity maps; the grid step adds them.', values: {} },
  ];
  const saltDraft = () => f.draftDoc({ molecules: { library_id: 'c1c2c3d4e5f6', selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 1 } });

  /** A set with a few multi-piece entries; the typed client is faked the way the server answers: PATCH changes the row, GET reads it back. */
  function saltWorld(names: string[], decided: Record<string, 'largest' | 'reject'> = {}) {
    const lib = makeSummary({ funnel: { read: 6, valid: 6, unique: 6, selected: 6, problems: 0, duplicates: 0, salts: names.length }, n_errors: 0, supplied_pdbqt: null });
    const rows = makeRows(6).map((row) => {
      const salty = names.includes(row.name);
      return { ...row, prechecks: salty ? saltPrechecks : [], salt_choice: decided[row.name] ?? null } as unknown as LigandRow;
    });
    const choices: Record<string, string | null> = {};
    const patchSpy = vi.spyOn(api, 'PATCH').mockImplementation((async (_path: string, init: { params: { path: { name: string } }; body: { salt_choice?: 'largest' | 'reject' } }) => {
      const row = rows.find((r) => r.name === init.params.path.name)!;
      (row as unknown as { salt_choice: string | null }).salt_choice = init.body.salt_choice ?? null;
      choices[row.name] = init.body.salt_choice ?? null;
      return ok(row);
    }) as never);
    const getSpy = vi.spyOn(api, 'GET').mockImplementation((async (path: string, init?: { params?: { query?: { filter?: string } } }) => {
      if (path === '/api/libraries') return ok([lib]);
      if (path === '/api/engines') return ok([]);
      if (path !== '/api/libraries/{id}') return ok({});
      if (init?.params?.query?.filter === 'flag has SALT') {
        const salty = rows.filter((r) => names.includes(r.name));
        return ok({ rows: salty, next_cursor: null, total: salty.length, total_is_estimate: false, applied: { sort: 'seq', filter: 'flag has SALT', q: '' } });
      }
      return ok({ ...lib, offset: 0, limit: 200, ligands: rows });
    }) as never);
    return { lib, rows, patchSpy, getSpy, choices };
  }

  it('shows what each pre-check says (all of them) and a Keep the largest / Reject choice on a salt row; Keep the largest answers with salt_choice: largest', async () => {
    const user = userEvent.setup();
    const { lib, rows, patchSpy } = saltWorld(['lig_2']);
    bindDraft(saltDraft());

    const { container } = await mountMolecules((client) => seedLibrary(client, lib, rows));

    // The bare code chips are one button per row that opens every sentence, the third one too.
    const flags = await screen.findByRole('button', { name: /Pre-checks for lig_2/ });
    expect(flags.textContent).toContain('SALT');
    expect(flags.textContent).toContain('+1');
    await user.click(flags);
    expect(await screen.findByText(SALT_TEXT)).toBeTruthy();
    expect(screen.getByText('Halogens and phosphorus need extra affinity maps; the grid step adds them.')).toBeTruthy();
    await user.keyboard('{Escape}');

    // Only the salt row asks for a choice.
    expect(screen.queryByRole('button', { name: 'Keep the largest piece of lig_1' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reject lig_2' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Keep the largest piece of lig_2' }));

    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    const [path, init] = patchSpy.mock.calls[0] as unknown as [string, { params: { path: { id: string; name: string } }; body: unknown }];
    expect(path).toBe('/api/libraries/{id}/ligands/{name}');
    expect(init.params.path).toEqual({ id: lib.id, name: 'lig_2' });
    expect(init.body).toEqual({ salt_choice: 'largest' });
    // The row says what was chosen once the server's row is read back.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Keep the largest piece of lig_2' }).getAttribute('aria-pressed')).toBe('true'));
    expect(screen.getByRole('button', { name: 'Reject lig_2' }).getAttribute('aria-pressed')).toBe('false');
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('Reject sends salt_choice: reject', async () => {
    const user = userEvent.setup();
    const { lib, rows, patchSpy } = saltWorld(['lig_3']);
    bindDraft(saltDraft());
    await mountMolecules((client) => seedLibrary(client, lib, rows));

    await user.click(await screen.findByRole('button', { name: 'Reject lig_3' }));

    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(1));
    expect((patchSpy.mock.calls[0] as unknown as [string, { body: unknown }])[1].body).toEqual({ salt_choice: 'reject' });
  });

  it('answers every undecided salt of the set at once and leaves the ones that already have a choice alone', async () => {
    const user = userEvent.setup();
    const { lib, rows, patchSpy, choices } = saltWorld(['lig_1', 'lig_2', 'lig_4'], { lig_2: 'reject' });
    bindDraft(saltDraft());
    await mountMolecules((client) => seedLibrary(client, lib, rows));

    expect(await screen.findByText(/3 entries are salts or mixtures/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Keep the largest piece of every undecided entry' }));

    await waitFor(() => expect(patchSpy).toHaveBeenCalledTimes(2));
    expect(choices).toEqual({ lig_1: 'largest', lig_4: 'largest' });
  });

  it('shows the refusal when the set is used by a screen (409): its title and what it would change', async () => {
    const user = userEvent.setup();
    const { lib, rows, patchSpy } = saltWorld(['lig_1']);
    patchSpy.mockImplementation((async () => {
      throw failure(409, 'REFERENCED', 'This molecule set is used by 1 screen: Old screen.', { effect: 'Renaming or changing a molecule would change what those screens recorded.' });
    }) as never);
    bindDraft(saltDraft());
    await mountMolecules((client) => seedLibrary(client, lib, rows));

    await user.click(await screen.findByRole('button', { name: 'Reject lig_1' }));

    expect(await screen.findByText('This molecule set is used by 1 screen: Old screen.')).toBeTruthy();
    expect(screen.getByText('Renaming or changing a molecule would change what those screens recorded.')).toBeTruthy();
  });
});
