// Component tests for NEW.MOLECULES (UX_SPEC 4.3: AC-NEW.MOLECULES-01..06, AC-NEW-04).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keys, type Draft, type LibrarySummary, type LigandRow } from '../../../shared/api';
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
  afterEach(() => wizard.reset());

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
});
