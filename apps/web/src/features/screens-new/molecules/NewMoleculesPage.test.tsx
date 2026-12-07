// Component tests for NEW.MOLECULES (UX_SPEC 4.3: AC-NEW.MOLECULES-01..06, AC-NEW-04).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

describe('NEW.MOLECULES the selection belongs to the draft (F158, F155, F165)', () => {
  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => {
    wizard.reset();
    vi.restoreAllMocks();
  });

  type Held = { kind: 'all' | 'random' | 'query'; n?: number; seed?: number; filter?: string; count: number };
  interface WorldSet {
    id: string;
    name: string;
    held: Held;
    unique?: number;
    /** `pending`: the properties are on their way; `unavailable`: there is no chemistry worker. */
    properties?: 'ready' | 'pending' | 'unavailable';
  }
  const SET_A = 'c1c2c3d4e5f6';
  const SET_B = 'd1d2d3d4d5d6';

  /** The saved sets as the server keeps them, with the typed client faked the way it answers: POST /selection changes what a set holds, GET reads it back. */
  function world(sets: WorldSet[], queryKeeps = 5) {
    const state = sets.map((s) => ({ ...s, held: { ...s.held }, unique: s.unique ?? 8, properties: s.properties ?? 'ready' }));
    const byId = (id: string) => state.find((s) => s.id === id)!;
    const doc = (s: (typeof state)[number]) => ({
      kind: s.held.kind,
      count: s.held.count,
      total: s.unique,
      names: null,
      filter: s.held.filter ?? null,
      q: null,
      n: s.held.n ?? null,
      seed: s.held.seed ?? null,
      recorded: true,
    });
    const summary = (s: (typeof state)[number]) =>
      makeSummary({
        id: s.id,
        name: s.name,
        total: s.unique,
        n_errors: 0,
        supplied_pdbqt: null,
        funnel: { read: s.unique, valid: s.unique, unique: s.unique, selected: s.held.count, problems: 0, duplicates: 0, salts: 0 },
        selection: doc(s),
        descriptors_ready: s.properties === 'ready',
        validator: s.properties === 'ready' ? 'rdkit' : s.properties === 'pending' ? 'pending' : 'syntax',
      });
    const post = vi.spyOn(api, 'POST').mockImplementation((async (path: string, init: { params?: { path: { id: string } }; body: Record<string, unknown> }) => {
      if (path === '/api/libraries/{id}/selection') {
        const s = byId(init.params!.path.id);
        const body = init.body as { kind: 'all' | 'random' | 'query'; n?: number; seed?: number; filter?: string };
        s.held = { kind: body.kind, n: body.n, seed: body.seed, filter: body.filter, count: body.kind === 'all' ? s.unique : body.kind === 'query' ? queryKeeps : Math.min(body.n ?? 0, s.unique) };
        return ok(doc(s));
      }
      if (path === '/api/libraries/{id}/filters/preview') return ok({ would_remove: s_unique(init.params!.path.id) - queryKeeps, would_keep: queryKeeps, sample: [] });
      return ok({});
    }) as never);
    const s_unique = (id: string) => byId(id).unique;
    vi.spyOn(api, 'GET').mockImplementation((async (path: string, init?: { params?: { path?: { id: string } } }) => {
      if (path === '/api/libraries') return ok(state.map(summary));
      if (path === '/api/engines') return ok([]);
      if (path === '/api/libraries/{id}') {
        const s = byId(init!.params!.path!.id);
        return ok({ ...summary(s), offset: 0, limit: 200, ligands: makeRows(s.unique) });
      }
      return ok({});
    }) as never);
    return {
      state,
      selectionPosts: () =>
        post.mock.calls
          .filter((c) => c[0] === '/api/libraries/{id}/selection')
          .map((c) => ({ id: (c[1] as { params: { path: { id: string } } }).params.path.id, body: (c[1] as { body: unknown }).body })),
      seed: (client: QueryClient) => {
        client.setQueryData(keys.libraries(), state.map(summary));
        client.setQueryData(keys.settings(), { appearance: {}, network: { work_offline: false }, privacy: { pdb_fetch: true }, storage: { upload_roots: [] } });
        for (const s of state) client.setQueryData(keys.library(s.id, { limit: 200 }), { ...summary(s), offset: 0, limit: 200, ligands: makeRows(s.unique) });
      },
    };
  }

  const draftOn = (id: string | null, selection: unknown = null) =>
    f.draftDoc({ molecules: { library_id: id, selection, controls: [], shape: 'keep_file_3d', shape_seed: 1 } } as never);
  const selectedTile = () => screen.getByText('Selected', { selector: 'dt' }).nextElementSibling?.textContent;
  const modeRadio = (name: RegExp) => screen.getByRole('radio', { name }).getAttribute('data-state');
  const draftSelection = () => wizard.getState().effective?.molecules.selection as Record<string, unknown> | null | undefined;

  it('F158: a set that another screen left with a subset is put back to all when a new screen chooses it, so Use all is never next to a smaller Selected count', async () => {
    const user = userEvent.setup();
    const w = world([{ id: SET_A, name: 'Kinase set', held: { kind: 'random', n: 3, seed: 1, count: 3 } }]);
    bindDraft(draftOn(null));
    const { container } = await mountMolecules((client) => w.seed(client));

    await user.click(container.querySelector(`[data-library-choice="${SET_A}"]`) as HTMLElement);

    await waitFor(() => expect(w.selectionPosts()).toEqual([{ id: SET_A, body: { kind: 'all' } }]));
    await waitFor(() => expect(selectedTile()).toBe('8'));
    expect(modeRadio(/All unique valid molecules/)).toBe('checked');
    expect(draftSelection() ?? null).toBeNull();
  });

  it('F158: a draft that says all puts the set back to all when its Molecules step opens on a set another screen filtered', async () => {
    const w = world([{ id: SET_A, name: 'Kinase set', held: { kind: 'query', filter: 'mw<=100', count: 2 } }]);
    bindDraft(draftOn(SET_A));
    await mountMolecules((client) => w.seed(client));

    await waitFor(() => expect(w.selectionPosts()).toEqual([{ id: SET_A, body: { kind: 'all' } }]));
    await waitFor(() => expect(selectedTile()).toBe('8'));
  });

  it('F158: a draft that has a filter asks the set for that filter when the set holds something else, and keeps its own record', async () => {
    const filtered = { kind: 'query', count: 5, total: 8, names: null, filter: 'mw<=500', q: null, n: null, seed: null, recorded: true };
    const w = world([{ id: SET_A, name: 'Kinase set', held: { kind: 'all', count: 8 } }]);
    bindDraft(draftOn(SET_A, filtered));
    await mountMolecules((client) => w.seed(client));

    await waitFor(() => expect(w.selectionPosts()).toEqual([{ id: SET_A, body: { kind: 'query', filter: 'mw<=500' } }]));
    expect(draftSelection()).toMatchObject({ kind: 'query', filter: 'mw<=500' });
  });

  it('F158: a set that already holds what the draft needs is left alone', async () => {
    const w = world([{ id: SET_A, name: 'Kinase set', held: { kind: 'all', count: 8 } }]);
    bindDraft(draftOn(SET_A, { kind: 'random', n: 3, seed: 5, count: 3, total: 8, names: null, filter: null, q: null, recorded: true }));
    await mountMolecules((client) => w.seed(client));

    expect(await screen.findByText('Random sample of 3, seed 5.')).toBeTruthy();
    expect(selectedTile()).toBe('3');
    expect(w.selectionPosts()).toEqual([]);
  });

  it('F158: a random sample is the draft\'s own: the set is offered whole and the sample is recorded with its size and seed, never written to the shared set', async () => {
    const user = userEvent.setup();
    const w = world([{ id: SET_A, name: 'Kinase set', held: { kind: 'all', count: 8 } }]);
    bindDraft(draftOn(SET_A));
    await mountMolecules((client) => w.seed(client));

    await user.click(await screen.findByRole('radio', { name: /Random sample of N/ }));
    const n = screen.getByRole('textbox', { name: /Sample size N/ });
    await user.clear(n);
    await user.type(n, '3');
    await user.click(screen.getByRole('button', { name: 'Apply random sample' }));

    await waitFor(() => expect(draftSelection()).toMatchObject({ kind: 'random', n: 3, count: 3, total: 8 }));
    expect(w.selectionPosts().map((p) => (p.body as { kind: string }).kind)).toEqual(['all']);
    expect(selectedTile()).toBe('3');
    expect(w.state[0]!.held.kind).toBe('all');
  });

  it('F155: Turn filter on waits, and says why, while the molecules\' properties are being calculated; the page asks again until they are ready', async () => {
    const w = world([{ id: SET_A, name: 'Kinase set', held: { kind: 'all', count: 8 }, properties: 'pending' }]);
    bindDraft(draftOn(SET_A));
    const { container } = await mountMolecules((client) => w.seed(client));

    const apply = (await screen.findByRole('button', { name: /Turn filter on/ })) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(screen.getAllByText('The molecules\' properties are still being calculated, so a filter cannot be checked yet.').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /Drug-like/ })).toBeNull();
    expect(unexplainedDisabledControls(container)).toEqual([]);

    w.state[0]!.properties = 'ready';
    await waitFor(() => expect(screen.queryByText('The molecules\' properties are still being calculated, so a filter cannot be checked yet.')).toBeNull(), { timeout: 5000 });
    expect(screen.getByRole('button', { name: /Drug-like/ })).toBeTruthy();
  });

  it('F155: without the chemistry worker the properties never come, and the page says so instead of waiting', async () => {
    const w = world([{ id: SET_A, name: 'Kinase set', held: { kind: 'all', count: 8 }, properties: 'unavailable' }]);
    bindDraft(draftOn(SET_A));
    await mountMolecules((client) => w.seed(client));

    expect((await screen.findAllByText('The molecules\' properties were not calculated for this set (they need the RDKit chemistry environment), so a filter cannot be checked.')).length).toBeGreaterThan(0);
    expect((screen.getByRole('button', { name: /Turn filter on/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('F155: a preview made for one set is not offered for the next, and its expression is not carried over', async () => {
    const user = userEvent.setup();
    const w = world([
      { id: SET_A, name: 'Kinase set', held: { kind: 'all', count: 8 } },
      { id: SET_B, name: 'Fragment set', held: { kind: 'all', count: 8 } },
    ]);
    bindDraft(draftOn(SET_A));
    const { container } = await mountMolecules((client) => w.seed(client));

    await user.click(await screen.findByRole('button', { name: /Drug-like/ }));
    expect(await screen.findByText(/Turning this on would remove 3 molecules and keep 5/)).toBeTruthy();
    expect((screen.getByRole('button', { name: /Turn filter on/ }) as HTMLButtonElement).disabled).toBe(false);

    await user.click(container.querySelector(`[data-library-choice="${SET_B}"]`) as HTMLElement);

    await waitFor(() => expect(screen.queryByText(/Turning this on would remove 3 molecules and keep 5/)).toBeNull());
    expect((screen.getByRole('button', { name: /Turn filter on/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('textbox', { name: /Filter expression/ }) as HTMLInputElement).value).toBe('');
  });

  it('F155: a preview and Turn filter on count the same molecules: with a filter already on, another cannot be checked until it is turned off', async () => {
    const user = userEvent.setup();
    const on = { kind: 'query', count: 5, total: 8, names: null, filter: 'mw<=500', q: null, n: null, seed: null, recorded: true };
    const w = world([{ id: SET_A, name: 'Kinase set', held: { kind: 'query', filter: 'mw<=500', count: 5 } }]);
    bindDraft(draftOn(SET_A, on));
    await mountMolecules((client) => w.seed(client));

    expect((await screen.findByRole('button', { name: 'Check how many it would remove' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText('A filter is on. It chooses from the whole set: turn it off to check another expression.').length).toBeGreaterThan(0);
    expect(modeRadio(/All unique valid molecules/)).toBe('unchecked');

    await user.click(screen.getByRole('button', { name: 'Turn filter off (use all)' }));
    await waitFor(() => expect(w.selectionPosts()).toEqual([{ id: SET_A, body: { kind: 'all' } }]));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Check how many it would remove' }) as HTMLButtonElement).disabled).toBe(false)); // the expression is still there
    expect(screen.queryByText('A filter is on. It chooses from the whole set: turn it off to check another expression.')).toBeNull();
  });

  it('F155: a filter that no molecule passes cannot be turned on: there would be nothing to dock', async () => {
    const user = userEvent.setup();
    const w = world([{ id: SET_A, name: 'Kinase set', held: { kind: 'all', count: 8 } }], 0);
    bindDraft(draftOn(SET_A));
    await mountMolecules((client) => w.seed(client));

    await user.type(await screen.findByRole('textbox', { name: /Filter expression/ }), 'mw<=10');
    await user.click(screen.getByRole('button', { name: 'Check how many it would remove' }));

    expect(await screen.findByText(/Turning this on would remove 8 molecules and keep 0/)).toBeTruthy();
    expect((screen.getByRole('button', { name: /Turn filter on/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getAllByText('No molecule passes this filter, so there would be nothing to dock.').length).toBeGreaterThan(0);
  });

  it('F165: a set that is gone (404) when a selection is applied is not recorded in the draft: the error is shown', async () => {
    const user = userEvent.setup();
    const w = world([{ id: SET_A, name: 'Kinase set', held: { kind: 'all', count: 8 } }]);
    bindDraft(draftOn(SET_A));
    await mountMolecules((client) => w.seed(client));
    vi.mocked(api.POST).mockImplementation((async () => {
      throw failure(404, 'E_NOT_FOUND', 'No molecule set has this id.');
    }) as never);

    await user.click(await screen.findByRole('radio', { name: /Random sample of N/ }));
    await user.click(screen.getByRole('button', { name: 'Apply random sample' }));

    expect(await screen.findByText('No molecule set has this id.')).toBeTruthy();
    expect(draftSelection() ?? null).toBeNull();
  });
});

// N016: Settings, Privacy has a switch for the compound lookup (privacy.compound_lookup) and the server refuses the lookup with 409 E_OFFLINE when it is off or
// Work offline is on. The Target step already says so for the PDB; the molecules step kept offering a lookup that could not happen.
describe('NEW.MOLECULES compound lookup and its Privacy switch (N016)', () => {
  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => {
    wizard.reset();
    vi.restoreAllMocks();
  });

  const refusal = () =>
    toAppError(409, {
      error: {
        code: 'E_OFFLINE',
        severity: 'blocker',
        title: 'Compound lookup is turned off in Privacy settings.',
        cause: 'Settings, Privacy: Compound lookup is off, so Ligandry does not send the name to PubChem.',
        effect: 'Nothing was looked up.',
        fixes: [],
        raw: null,
        subject: null,
        request_id: 'req-off',
      },
    });

  /** The paste source of the step, with these settings; the lookup is what the test looks at. */
  async function openPaste(settings: { network?: Record<string, unknown>; privacy?: Record<string, unknown> } = {}) {
    const lib = makeSummary();
    bindDraft(f.draftDoc({ molecules: { library_id: lib.id, selection: null, controls: [], shape: 'keep_file_3d', shape_seed: 1 } }));
    const view = await mountMolecules((client) => {
      seedLibrary(client, lib, makeRows(2));
      client.setQueryData(keys.settings(), {
        appearance: {},
        network: { work_offline: false, ...settings.network },
        privacy: { pdb_fetch: true, ...settings.privacy },
        storage: { upload_roots: [] },
      });
    });
    await userEvent.setup().click(screen.getByRole('radio', { name: /Paste SMILES/ }));
    return view;
  }
  const lookupBox = () => screen.getByRole('textbox', { name: 'Look up by name, CAS, or PubChem CID' }) as HTMLInputElement;
  const lookupButton = () => screen.getByRole('button', { name: 'Look up and add' }) as HTMLButtonElement;

  it('with Compound lookup turned off in Privacy, says so in words, disables the box and the button, and sends nothing, not even on Enter', async () => {
    const post = vi.spyOn(api, 'POST');
    const { container } = await openPaste({ privacy: { compound_lookup: false } });
    expect(lookupBox().disabled).toBe(true);
    expect(lookupButton().disabled).toBe(true);
    expect(screen.getAllByText('Compound lookup is turned off in Settings, Privacy.').length).toBeGreaterThan(0);
    expect(screen.queryByText('Working offline is turned on in Network settings.')).toBeNull();
    fireEvent.keyDown(lookupBox(), { key: 'Enter' });
    expect(post).not.toHaveBeenCalled();
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('with Work offline on, says that in its own words and disables the box as well as the button', async () => {
    const post = vi.spyOn(api, 'POST');
    const { container } = await openPaste({ network: { work_offline: true } });
    expect(lookupBox().disabled).toBe(true);
    expect(lookupButton().disabled).toBe(true);
    expect(screen.getAllByText('Working offline is turned on in Network settings.').length).toBeGreaterThan(0);
    expect(screen.queryByText('Compound lookup is turned off in Settings, Privacy.')).toBeNull();
    expect(post).not.toHaveBeenCalled();
    expect(unexplainedDisabledControls(container)).toEqual([]);
  });

  it('Work offline wins when both are on: it stops every connection, the switch only this one', async () => {
    await openPaste({ network: { work_offline: true }, privacy: { compound_lookup: false } });
    expect(screen.getAllByText('Working offline is turned on in Network settings.').length).toBeGreaterThan(0);
    expect(screen.queryByText('Compound lookup is turned off in Settings, Privacy.')).toBeNull();
  });

  it('keeps the lookup open while the switch is on, or while the server has not said (an older server sends no switch)', async () => {
    await openPaste({ privacy: { compound_lookup: true } });
    expect(lookupBox().disabled).toBe(false);
    await userEvent.type(lookupBox(), 'quercetin');
    expect(lookupButton().disabled).toBe(false);
    cleanup();
    await openPaste();
    expect(lookupBox().disabled).toBe(false);
  });

  it('shows the server\'s own refusal (409 E_OFFLINE) when the switch was turned off elsewhere after this page read the settings', async () => {
    const post = vi.spyOn(api, 'POST').mockImplementation((async () => {
      throw refusal();
    }) as never);
    await openPaste({ privacy: { compound_lookup: true } });
    await userEvent.type(lookupBox(), 'quercetin');
    await userEvent.click(lookupButton());
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const shown = await waitFor(() => {
      const el = document.querySelector('[data-lookup-error]');
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(shown.textContent).toContain('Compound lookup is turned off in Privacy settings.');
    expect(shown.textContent).toContain('Settings, Privacy: Compound lookup is off, so Ligandry does not send the name to PubChem.');
    expect(shown.textContent).toContain('Nothing was looked up.');
  });
});

// N067: choosing another molecule set reset the draft's controls to [] whatever the new set held. A control is a molecule of the set that holds a control role (the server's row
// says it: F154), and the run counts a name in `controls` that holds no role in the set as a binder, so the old names cannot simply be carried over. The draft now takes the
// controls the new set itself holds, and says which of the earlier ones it took out.
describe('NEW.MOLECULES a set chosen after another (N067)', () => {
  beforeEach(() => {
    wizard.reset();
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
  afterEach(() => {
    wizard.reset();
    vi.restoreAllMocks();
  });

  const SET_A = 'c1c2c3d4e5f6';
  const SET_B = 'd1d2d3d4d5d6';
  type Roles = Record<string, 'control_binder' | 'control_nonbinder'>;
  const whole = { kind: 'all', count: 8, total: 8, names: null, filter: null, q: null, n: null, seed: null, recorded: true };

  /** Two saved sets of eight molecules each (the same names, lig_1 to lig_8) holding the control roles given; a request for the molecules that hold a role is answered with those. */
  function sets(roles: { a: Roles; b: Roles }, readFails = false) {
    const defs = [
      { id: SET_A, name: 'Kinase set', roles: roles.a },
      { id: SET_B, name: 'Fragment set', roles: roles.b },
    ];
    const rowsOf = (s: (typeof defs)[number]) => makeRows(8).map((r) => ({ ...r, role: s.roles[r.name] ?? null })) as unknown as LigandRow[];
    const summaryOf = (s: (typeof defs)[number]) =>
      makeSummary({ id: s.id, name: s.name, total: 8, n_errors: 0, supplied_pdbqt: null, funnel: { read: 8, valid: 8, unique: 8, selected: 8, problems: 0, duplicates: 0, salts: 0 }, selection: whole });
    const asked: Array<{ id: string; filter?: string }> = [];
    vi.spyOn(api, 'GET').mockImplementation((async (path: string, init?: { params?: { path?: { id: string }; query?: { filter?: string } } }) => {
      if (path === '/api/libraries') return ok(defs.map(summaryOf));
      if (path === '/api/engines') return ok([]);
      if (path !== '/api/libraries/{id}') return ok({});
      const s = defs.find((d) => d.id === init!.params!.path!.id)!;
      const filter = init?.params?.query?.filter;
      asked.push({ id: s.id, filter });
      if (filter && readFails) throw failure(500, 'E_INTERNAL', 'The set could not be read.');
      const rows = rowsOf(s);
      return ok({ ...summaryOf(s), offset: 0, limit: 200, ligands: filter?.startsWith('role') ? rows.filter((r) => r.role) : rows });
    }) as never);
    vi.spyOn(api, 'POST').mockImplementation((async () => ok(whole)) as never);
    return {
      asked,
      seed: (client: QueryClient) => {
        client.setQueryData(keys.libraries(), defs.map(summaryOf));
        client.setQueryData(keys.settings(), { appearance: {}, network: { work_offline: false }, privacy: { pdb_fetch: true }, storage: { upload_roots: [] } });
        for (const s of defs) client.setQueryData(keys.library(s.id, { limit: 200 }), { ...summaryOf(s), offset: 0, limit: 200, ligands: rowsOf(s) });
      },
    };
  }
  const draftWith = (library: string | null, controls: string[]) => f.draftDoc({ molecules: { library_id: library, selection: null, controls, shape: 'keep_file_3d', shape_seed: 1 } } as never);
  const controlsOf = () => wizard.getState().effective?.molecules.controls;
  const note = () => document.querySelector('[data-controls-note]') as HTMLElement | null;

  it('takes the controls the new set holds and takes out the earlier ones that are not controls there, and says which', async () => {
    const user = userEvent.setup();
    const w = sets({ a: { lig_1: 'control_binder', lig_2: 'control_nonbinder' }, b: { lig_2: 'control_nonbinder', lig_5: 'control_binder' } });
    bindDraft(draftWith(SET_A, ['lig_1', 'lig_2']));
    const { container } = await mountMolecules((client) => w.seed(client));
    expect(controlsOf()).toEqual(['lig_1', 'lig_2']);

    await user.click(container.querySelector(`[data-library-choice="${SET_B}"]`) as HTMLElement);

    await waitFor(() => expect(controlsOf()).toEqual(['lig_2', 'lig_5']));
    expect(wizard.getState().effective?.molecules.library_id).toBe(SET_B);
    expect(w.asked.filter((a) => a.filter)).toEqual([{ id: SET_B, filter: 'role in control_binder,control_nonbinder' }]);
    expect(note()?.textContent).toContain('The controls of the earlier set that are not controls in this one were taken out: lig_1.');
    expect(note()?.textContent).not.toContain('lig_2');
  });

  it('takes every earlier control out of a set that holds none, naming them, and leaves the draft with the new set and no controls', async () => {
    const user = userEvent.setup();
    const w = sets({ a: { lig_1: 'control_binder', lig_3: 'control_nonbinder' }, b: {} });
    bindDraft(draftWith(SET_A, ['lig_1', 'lig_3']));
    const { container } = await mountMolecules((client) => w.seed(client));

    await user.click(container.querySelector(`[data-library-choice="${SET_B}"]`) as HTMLElement);

    await waitFor(() => expect(wizard.getState().effective?.molecules.library_id).toBe(SET_B));
    expect(controlsOf()).toEqual([]);
    expect(note()?.textContent).toContain('taken out: lig_1, lig_3.');
  });

  it('says nothing when the draft had no controls, and takes the controls the new set holds', async () => {
    const user = userEvent.setup();
    const w = sets({ a: {}, b: { lig_4: 'control_binder' } });
    bindDraft(draftWith(SET_A, []));
    const { container } = await mountMolecules((client) => w.seed(client));

    await user.click(container.querySelector(`[data-library-choice="${SET_B}"]`) as HTMLElement);

    await waitFor(() => expect(controlsOf()).toEqual(['lig_4']));
    expect(note()).toBeNull();
  });

  it('keeps the controls and asks nothing when the set that is chosen is the one the draft already has', async () => {
    const user = userEvent.setup();
    const w = sets({ a: { lig_1: 'control_binder' }, b: {} });
    bindDraft(draftWith(SET_A, ['lig_1']));
    const { container } = await mountMolecules((client) => w.seed(client));

    await user.click(container.querySelector(`[data-library-choice="${SET_A}"]`) as HTMLElement);

    await waitFor(() => expect(wizard.getState().effective?.molecules.library_id).toBe(SET_A));
    expect(controlsOf()).toEqual(['lig_1']);
    expect(w.asked.filter((a) => a.filter)).toEqual([]);
    expect(note()).toBeNull();
  });

  it('does not guess when the controls of the new set cannot be read: the earlier ones are taken out, and the note says that they could not be checked', async () => {
    const user = userEvent.setup();
    const w = sets({ a: { lig_1: 'control_binder' }, b: { lig_1: 'control_binder' } }, true);
    bindDraft(draftWith(SET_A, ['lig_1']));
    const { container } = await mountMolecules((client) => w.seed(client));

    await user.click(container.querySelector(`[data-library-choice="${SET_B}"]`) as HTMLElement);

    await waitFor(() => expect(wizard.getState().effective?.molecules.library_id).toBe(SET_B));
    expect(controlsOf()).toEqual([]);
    expect(note()?.textContent).toContain('The controls of this set could not be read, so the controls of the earlier set were taken out: lig_1.');
  });

  it('lets the note be dismissed', async () => {
    const user = userEvent.setup();
    const w = sets({ a: { lig_1: 'control_binder' }, b: {} });
    bindDraft(draftWith(SET_A, ['lig_1']));
    const { container } = await mountMolecules((client) => w.seed(client));
    await user.click(container.querySelector(`[data-library-choice="${SET_B}"]`) as HTMLElement);
    await waitFor(() => expect(note()).not.toBeNull());

    await user.click(screen.getByRole('button', { name: 'Dismiss this note' }));
    expect(note()).toBeNull();
  });
});
