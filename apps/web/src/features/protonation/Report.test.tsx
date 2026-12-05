import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { Report } from './Report';
import type { Analysis, State } from './model';

it('keeps an explicitly selected minor state while exploring pH and distinguishes a missing population from zero', async () => {
  const state = (id: string, charge: number, populations: (number | null)[], site?: string): State => ({
    id,
    charge,
    populations,
    supplied: !site,
    smiles: '',
    changes: site
      ? [{ atom: site === '3-O' ? 3 : 5, site, element: 'O', before_h: 1, after_h: 0, before_q: 0, after_q: -1 }]
      : [],
  });
  const doc: Analysis = {
    id: 'quantitative-regression',
    name: 'Model compound',
    parent_smiles: '',
    supplied_id: 'parent',
    ph: 7,
    points: [3, 7],
    range: { lower: 3, upper: 7, step: 1 },
    states: [
      state('parent', 0, [1, 0.01]),
      state('main', -1, [null, 0.988], '5-O'),
      state('minor', -1, [null, 0.002], '3-O'),
    ],
    coverage: [1, 1],
    returned: [1, 3],
    rejected: 0,
    state_cap: 128,
    site_pkas: [],
    macro: [],
    method: { predictor: 'pKasso', version: 'test', model: 'MolGpKa', rdkit: 'test', torch: 'test' },
  };
  const root = createRootRoute({ component: () => <Report doc={doc} onEdit={vi.fn()} /> });
  const router = createRouter({ routeTree: root, history: createMemoryHistory() });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  const includeMinor = await screen.findByRole('checkbox', { name: 'Keep 3-O loses H' });
  await userEvent.click(includeMinor);
  await userEvent.click(screen.getByRole('button', { name: '3-O loses H' }));
  expect(screen.getByText(/0.2% predicted solution population/)).toBeTruthy();
  await userEvent.click(screen.getByRole('checkbox', { name: 'Compare with supplied structure' }));
  expect(screen.getByRole('img', { name: /structure of the supplied molecule/i })).toBeTruthy();
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Group curves' }), 'charge');
  await userEvent.click(screen.getByRole('checkbox', { name: 'Log scale' }));
  expect(screen.getByText('0.0001%')).toBeTruthy();
  await userEvent.click(screen.getByText('Show plotted values'));
  const firstPh = within(screen.getByRole('columnheader', { name: 'pH' }).closest('table')!)
    .getByRole('rowheader', { name: '3' })
    .closest('tr')!;
  expect(firstPh.textContent).toMatch(/unreported|not reported/i);
  await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Selected pH' }), '0');
  expect((includeMinor as HTMLInputElement).checked).toBe(true);
  expect(screen.getByText(/Use selected structures \(3\)/)).toBeTruthy();
});

it('adds both experimentally referenced charge groups without dropping a previously selected higher charge', async () => {
  const states: State[] = ['supplied', 'major', 'minor', 'higher'].map((id, i) => ({
    id,
    supplied: i === 0,
    smiles: '',
    charge: [0, -1, -1, -2][i]!,
    populations: [[0.01], [0.8], [0.01], [0.18]][i]!,
    changes: i
      ? [
          {
            atom: i,
            site: ['', '5-O', '3-O', '7-O'][i],
            element: 'O',
            before_h: 1,
            after_h: 0,
            before_q: 0,
            after_q: -1,
          },
        ]
      : [],
  }));
  const doc: Analysis = {
    id: 'reference-alternatives',
    name: 'Reference test',
    parent_smiles: '',
    supplied_id: 'supplied',
    ph: 7.5,
    points: [7.5],
    range: { lower: 7.5, upper: 7.5, step: 0.5 },
    states,
    coverage: [1],
    returned: [4],
    rejected: 0,
    state_cap: 128,
    site_pkas: [],
    macro: [{ from_charge: 0, to_charge: -1, pka: 5.33 }],
    reference: {
      name: 'Reference test',
      pka: 7.08,
      sd: 0.04,
      from_charge: 0,
      to_charge: -1,
      conditions: 'Aqueous',
      url: 'https://example.org/reference',
    },
    method: {
      predictor: 'pKasso',
      version: 'test',
      model: 'MolGpKa',
      rdkit: 'test',
      torch: 'test',
    },
  };
  const onCalculated = vi.fn();
  const root = createRootRoute({
    component: () => <Report doc={doc} onEdit={vi.fn()} onCalculated={onCalculated} />,
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory(),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Keep 7-O loses H' }));
  await userEvent.click(screen.getByRole('button', { name: 'Add unselected structures (1)' }));
  expect(screen.getByText('3 of 3 structures at these charges selected.')).toBeTruthy();
  expect(screen.getByText(/Use selected structures \(4\)/)).toBeTruthy();
  expect(
    (
      screen.getByRole('checkbox', {
        name: 'Keep 3-O loses H',
      }) as HTMLInputElement
    ).checked,
  ).toBe(true);
  const migrated = { ...doc, id: 'reference-recalculated' };
  const fetcher = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response('original MOL'))
    .mockResolvedValueOnce(new Response(JSON.stringify(migrated)));
  try {
    const chooser = screen.getByRole('combobox', { name: 'Population basis' });
    expect((chooser as HTMLSelectElement).value).toBe('model');
    await userEvent.selectOptions(chooser, 'reference37');
    await waitFor(() => expect(onCalculated).toHaveBeenCalledWith(migrated));
    expect(JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body))).toMatchObject({
      structure: 'original MOL', format: 'mol', population_basis: 'auto', ph: 7.5,
    });
    expect(JSON.parse(sessionStorage.getItem('protonation:' + migrated.id)!).pins).toHaveLength(4);
  } finally {
    fetcher.mockRestore();
  }
});

it('warns, above the structures, when the model prefers to deprotonate a hydroxyl that is hydrogen-bonded to a carbonyl, and not otherwise', async () => {
  const state = (id: string, charge: number, populations: (number | null)[], atom?: number, site?: string): State => ({
    id,
    charge,
    populations,
    supplied: atom === undefined,
    smiles: '',
    changes: atom === undefined ? [] : [{ atom, site, element: 'O', before_h: 1, after_h: 0, before_q: 0, after_q: -1 }],
  });
  const build = (flagged: boolean): Analysis => ({
    id: 'hbond-caution',
    name: 'Flavone',
    parent_smiles: '',
    supplied_id: 'parent',
    ph: 7.5,
    points: [7.5],
    range: { lower: 7.5, upper: 7.5, step: 1 },
    states: [state('parent', 0, [0.2]), state('five', -1, [0.7], 20, '5-O'), state('seven', -1, [0.1], 17, '7-O')],
    coverage: [1],
    returned: [3],
    rejected: 0,
    state_cap: 128,
    site_pkas: [
      { atom: 20, element: 'O', site: '5-O', kind: 'acid', pka: 5.94, hbond: flagged },
      { atom: 17, element: 'O', site: '7-O', kind: 'acid', pka: 6.18, hbond: false },
    ],
    macro: [],
    method: { predictor: 'pKasso', version: 'test', model: 'MolGpKa', rdkit: 'test', torch: 'test' },
  });
  async function show(doc: Analysis) {
    const root = createRootRoute({ component: () => <Report doc={doc} onEdit={vi.fn()} /> });
    const router = createRouter({ routeTree: root, history: createMemoryHistory() });
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await router.load();
    return view;
  }
  const first = await show(build(true));
  const caution = await first.findByText(/Check the site the model prefers: 5-O is hydrogen-bonded to a carbonyl/);
  expect(caution.closest('[data-site-caution]')).toBeTruthy();
  expect(first.getByText(/puts 87\.5% of the singly deprotonated molecules on 5-O/)).toBeTruthy();
  expect(first.getByText(/in chrysin the 7-OH has a measured pKa of 7\.15 and the 5-OH 12\.04/)).toBeTruthy();
  first.unmount();
  const second = await show(build(false));
  await second.findAllByRole('heading', { level: 2 });
  expect(second.queryByText(/Check the site the model prefers/)).toBeNull();
});

it('shows per-charge-class totals, mixed-scale warning, and submits custom measured pKa profiles for non-quercetin molecules', async () => {
  const state = (id: string, charge: number, populations: (number | null)[], site?: string): State => ({
    id,
    charge,
    populations,
    supplied: !site,
    smiles: 'O=C(O)c1ccccc1O',
    changes: site ? [{ atom: 3, site, element: 'O', before_h: 1, after_h: 0, before_q: 0, after_q: -1 }] : [],
  });
  const doc: Analysis = {
    id: 'salicylic-mixed-check',
    name: 'Salicylic acid',
    parent_smiles: 'O=C(O)c1ccccc1O',
    supplied_id: 'neutral',
    ph: 7.4,
    points: [7.4],
    range: { lower: 7.4, upper: 7.4, step: 0.5 },
    states: [
      state('neutral', 0, [0.001]),
      state('anion', -1, [0.998], '1-O'),
      state('dianion', -2, [0.001], '2-O'),
    ],
    coverage: [1],
    returned: [3],
    rejected: 0,
    state_cap: 128,
    site_pkas: [],
    macro: [
      { from_charge: 0, to_charge: -1, pka: 2.97, sd: 0.02, source: 'measurement' },
      { from_charge: -1, to_charge: -2, pka: 13.4, source: 'model' },
    ],
    method: {
      predictor: 'pKasso',
      version: 'test',
      model: 'MolGpKa',
      rdkit: 'test',
      torch: 'test',
      population_basis: {
        id: 'custom',
        raw_macro: [
          { from_charge: 0, to_charge: -1, pka: 3.12 },
          { from_charge: -1, to_charge: -2, pka: 13.4 },
        ],
        mixed_scale: true,
        conditions: '25 C aqueous',
        source: 'Albert 1962',
        site_order: [3, 9],
      },
    },
  };
  const onCalculated = vi.fn();
  const root = createRootRoute({
    component: () => <Report doc={doc} onEdit={vi.fn()} onCalculated={onCalculated} />,
  });
  const router = createRouter({ routeTree: root, history: createMemoryHistory() });
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();

  // Per-charge-class totals & charge CSV download are visible even for non-quercetin molecules
  const totalsRegion = await screen.findByLabelText(/Solution fractions by net charge/);
  expect(totalsRegion.textContent).toContain('99.8%');
  expect(totalsRegion.textContent).toContain('0.1%');
  const chargeCsv = within(totalsRegion).getByRole('link', { name: 'Download charge-class totals CSV' });
  expect(chargeCsv.getAttribute('href')).toContain('/populations.csv?group=charge');

  // Mixed-scale warning banner is explicitly displayed
  const warning = view.container.querySelector('[data-mixed-scale-warning]');
  expect(warning).toBeTruthy();
  expect(warning!.textContent).toMatch(/Mixed pKa scale/i);

  // Switch basis to custom and submit user-supplied measured pKa
  const migrated = { ...doc, id: 'salicylic-custom-resubmitted' };
  const fetcher = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response('salicylic MOL'))
    .mockResolvedValueOnce(new Response(JSON.stringify(migrated)));
  try {
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Population basis' }), 'custom');
    const editor = view.container.querySelector('[data-custom-pka-editor]')! as HTMLElement;
    expect(editor).toBeTruthy();
    const removeButtons = within(editor).getAllByRole('button', { name: 'Remove' });
    if (removeButtons.length > 1) {
      await userEvent.click(removeButtons[1]!);
    }
    await userEvent.clear(within(editor).getByLabelText('Measured pKa'));
    await userEvent.type(within(editor).getByLabelText('Measured pKa'), '2.97');
    await userEvent.clear(within(editor).getByLabelText('SD (optional)'));
    await userEvent.type(within(editor).getByLabelText('SD (optional)'), '0.02');
    await userEvent.clear(within(editor).getByLabelText(/Conditions/));
    await userEvent.type(within(editor).getByLabelText(/Conditions/), '25 C, I=0.1 M');
    await userEvent.clear(within(editor).getByLabelText(/Citation or URL/));
    await userEvent.type(within(editor).getByLabelText(/Citation or URL/), 'Serjeant & Dempsey 1979');
    await userEvent.clear(within(editor).getByLabelText(/Site order/));
    await userEvent.type(within(editor).getByLabelText(/Site order/), '3, 9');
    await userEvent.click(within(editor).getByRole('button', { name: 'Apply measured pKa profile' }));
    await waitFor(() => expect(onCalculated).toHaveBeenCalledWith(migrated));
    const body = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
    expect(body).toMatchObject({
      structure: 'salicylic MOL',
      format: 'mol',
      population_basis: 'custom',
      measured_pkas: [{ from_charge: 0, to_charge: -1, pka: 2.97, sd: 0.02 }],
      measurement_conditions: '25 C, I=0.1 M',
      measurement_source: 'Serjeant & Dempsey 1979',
      site_order: [3, 9],
    });
  } finally {
    fetcher.mockRestore();
  }
});

it('forwards active measured_pkas, conditions, source, and site_order when applying positional sensitivity anchor pH on a custom profile', async () => {
  const state = (id: string, charge: number, populations: (number | null)[], site?: string): State => ({
    id,
    charge,
    populations,
    supplied: !site,
    smiles: 'O=C(O)c1ccccc1O',
    changes: site ? [{ atom: 3, site, element: 'O', before_h: 1, after_h: 0, before_q: 0, after_q: -1 }] : [],
  });
  const doc: Analysis = {
    id: 'salicylic-custom-anchor',
    name: 'Salicylic acid',
    parent_smiles: 'O=C(O)c1ccccc1O',
    supplied_id: 'neutral',
    ph: 7.4,
    points: [7.4],
    range: { lower: 7.4, upper: 7.4, step: 0.5 },
    states: [
      state('neutral', 0, [0.001]),
      state('anion', -1, [0.998], '1-O'),
      state('dianion', -2, [0.001], '2-O'),
    ],
    coverage: [1],
    returned: [3],
    rejected: 0,
    state_cap: 128,
    site_pkas: [],
    macro: [
      { from_charge: 0, to_charge: -1, pka: 2.97, sd: 0.02, source: 'measurement' },
      { from_charge: -1, to_charge: -2, pka: 13.4, source: 'model' },
    ],
    reference: {
      name: 'Salicylic acid',
      pka: 2.97,
      sd: 0.02,
      from_charge: 0,
      to_charge: -1,
      conditions: '25 C aqueous',
      source: 'Albert 1962',
      site_order: [3, 9],
      measured_steps: [{ from_charge: 0, to_charge: -1, pka: 2.97, sd: 0.02 }],
      mixed_scale: true,
    },
    method: {
      predictor: 'pKasso',
      version: 'test',
      model: 'MolGpKa',
      rdkit: 'test',
      torch: 'test',
      population_basis: {
        id: 'custom',
        conditional_ph: 7.5,
        raw_macro: [
          { from_charge: 0, to_charge: -1, pka: 3.12 },
          { from_charge: -1, to_charge: -2, pka: 13.4 },
        ],
        mixed_scale: true,
        conditions: '25 C aqueous',
        source: 'Albert 1962',
        site_order: [3, 9],
      },
    },
  };
  const onCalculated = vi.fn();
  const root = createRootRoute({
    component: () => <Report doc={doc} onEdit={vi.fn()} onCalculated={onCalculated} />,
  });
  const router = createRouter({ routeTree: root, history: createMemoryHistory() });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await router.load();

  const migrated = { ...doc, id: 'salicylic-custom-anchor-6' };
  const fetcher = vi.spyOn(globalThis, 'fetch')
    .mockResolvedValueOnce(new Response('salicylic MOL'))
    .mockResolvedValueOnce(new Response(JSON.stringify(migrated)));
  try {
    await userEvent.click(await screen.findByText('Advanced · test site proportions'));
    const anchorInput = screen.getByLabelText('Reference pH for site proportions');
    await userEvent.clear(anchorInput);
    await userEvent.type(anchorInput, '6');
    await userEvent.click(screen.getByRole('button', { name: 'Recalculate site proportions' }));
    await waitFor(() => expect(onCalculated).toHaveBeenCalledWith(migrated));
    const body = JSON.parse(String(fetcher.mock.calls[1]?.[1]?.body));
    expect(body).toMatchObject({
      structure: 'salicylic MOL',
      format: 'mol',
      population_basis: 'custom',
      conditional_ph: 6,
      measured_pkas: [{ from_charge: 0, to_charge: -1, pka: 2.97, sd: 0.02 }],
      measurement_conditions: '25 C aqueous',
      measurement_source: 'Albert 1962',
      site_order: [3, 9],
    });
  } finally {
    fetcher.mockRestore();
  }
});

// N103: "Copy SMILES" asked navigator.clipboard.writeText directly, so a page the Clipboard API is closed to (plain http on a LAN name) told the person to select the SMILES
// by hand although the old copy route worked. It goes through the shared copy helper, which tries both and says nothing false.
it('copies the shown SMILES through the old route when the Clipboard API is closed to the page, and says Copied', async () => {
  const doc: Analysis = {
    id: 'copy-smiles',
    name: 'Acetic acid',
    parent_smiles: 'CC(=O)O',
    supplied_id: 'parent',
    ph: 7,
    points: [3, 7],
    range: { lower: 3, upper: 7, step: 1 },
    states: [{ id: 'parent', charge: 0, populations: [1, 0.01], supplied: true, smiles: 'CC(=O)O', changes: [] }],
    coverage: [1, 1],
    returned: [1, 1],
    rejected: 0,
    state_cap: 128,
    site_pkas: [],
    macro: [],
    method: { predictor: 'pKasso', version: 'test', model: 'MolGpKa', rdkit: 'test', torch: 'test' },
  };
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const originalExec = Object.getOwnPropertyDescriptor(document, 'execCommand');
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  const exec = vi.fn(() => true);
  Object.defineProperty(document, 'execCommand', { value: exec, configurable: true });
  try {
    const root = createRootRoute({ component: () => <Report doc={doc} onEdit={vi.fn()} /> });
    const router = createRouter({ routeTree: root, history: createMemoryHistory() });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await router.load();
    await userEvent.click(await screen.findByRole('button', { name: 'Copy SMILES' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy());
    expect(exec).toHaveBeenCalledWith('copy');
    expect(screen.queryByText('Select and copy the displayed SMILES.')).toBeNull();
  } finally {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
    if (originalExec) Object.defineProperty(document, 'execCommand', originalExec);
    else Reflect.deleteProperty(document, 'execCommand');
  }
});
