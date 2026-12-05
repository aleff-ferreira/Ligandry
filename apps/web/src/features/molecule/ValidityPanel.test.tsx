// Unit tests for the PHYSICAL CHECKS tab (API_CONTRACT 9.6): a diagnostic, never a filter; every state printed; no raw placeholder on screen.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { validityQuery, validityReferenceQuery } from '../../shared/api';
import { CapabilitiesProvider } from '../../shared/shell';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { ValidityPanel } from './ValidityPanel';

const IDS: Array<[string, string]> = [
  ['loaded', 'chemistry'], ['sanitization', 'chemistry'], ['molecular_formula', 'chemistry'], ['molecular_bonds', 'chemistry'],
  ['tetrahedral_chirality', 'chemistry'], ['double_bond_stereochemistry', 'chemistry'], ['bond_lengths', 'intramolecular'], ['bond_angles', 'intramolecular'],
  ['aromatic_ring_flatness', 'intramolecular'], ['double_bond_flatness', 'intramolecular'], ['internal_steric_clash', 'intramolecular'],
  ['internal_energy', 'intramolecular'], ['minimum_distance_to_protein', 'intermolecular'], ['minimum_distance_to_organic_cofactors', 'intermolecular'],
  ['minimum_distance_to_inorganic_cofactors', 'intermolecular'], ['volume_overlap_with_protein', 'intermolecular'],
  ['volume_overlap_with_organic_cofactors', 'intermolecular'], ['volume_overlap_with_inorganic_cofactors', 'intermolecular'],
];

function checks(over: Record<string, unknown> = {}) {
  return IDS.map(([id, group]) => {
    const notApplicable = id.endsWith('cofactors');
    return { id, group, state: notApplicable ? 'not_applicable' : 'pass', ...(notApplicable ? { reason: 'no such atoms in the receptor the engines read' } : {}), ...(over[id] as object) };
  });
}

function pose(id: string, outcome: string, list: ReturnType<typeof checks>, extra: Record<string, unknown> = {}) {
  const failed = list.filter((c) => c.state === 'fail').map((c) => c.id);
  return {
    state: 'value', pose_id: id, index: 1, is_best: true, is_engine_top: true, outcome, in_contact: true, of: 18, passed: list.filter((c) => c.state === 'pass').length,
    failed: failed.length, not_applicable: list.filter((c) => c.state === 'not_applicable').length, not_evaluated: 0, failed_checks: failed, checks: list, added_checks: [],
    ...extra,
  };
}

const DOC = {
  ligand: 'benznidazole', diagnostic: true,
  paper: { authors: 'Buttenschoen M, Morris GM, Deane CM', journal: 'Chem Sci 2024;15(9):3130-3139', doi: '10.1039/d3sc04185a' },
  tool: { name: 'PoseBusters', version: '0.6.5', rdkit: '2026.09.2', preset: 'redock without the RMSD module' },
  planned: { source: 'input_smiles' }, receptor: { source: 'prepared PDBQT', frame: 'docking', sha256: 'ab', cofactor_atoms: 0 },
  engines: {
    'autodock-gpu': { state: 'value', frame: 'receptor', scope: 'top', computed: 1, total_poses: 20, poses: [pose('a-1', 'passes', checks())] },
    gnina: {
      state: 'value', frame: 'receptor', scope: 'top', computed: 1, total_poses: 9,
      poses: [pose('g-1', 'fails', checks({ bond_angles: { state: 'fail', detail: { outliers: 1, of: 28, most_extreme_relative: 1.31 }, threshold: { lower_factor: 0.75, upper_factor: 1.25 } } }))],
    },
    boltz2: { state: 'not_applicable', frame: 'prediction', code: 'VAL-BOLTZ2-FRAME', reason: 'server sentence', poses: [] },
  },
};
const REFERENCE = {
  available: true, set_descriptions: { posebusters308: 'PoseBusters Benchmark, 308 complexes' },
  source: { zenodo_record: '8278563', license: 'CC-BY-4.0' },
  sets: { posebusters308: {
    vina: { n: 308, correct: 184, valid: 300, both: 179, valid_given_correct: [179, 184], valid_given_incorrect: [121, 124] },
    diffdock: { n: 308, correct: 117, valid: 67, both: 39, valid_given_correct: [39, 117], valid_given_incorrect: [28, 191] },
    crystal_structures: { n: 308, correct: 308, valid: 307, both: 307, valid_given_correct: [307, 308], valid_given_incorrect: [0, 0] },
  } },
};

function mount(doc: unknown, flags: Record<string, boolean> = { pose_validity: true }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } } });
  qc.setQueryData(validityQuery('run-1', 'benznidazole', 'top').queryKey, doc as never);
  qc.setQueryData(validityReferenceQuery().queryKey, REFERENCE as never);
  return render(
    <QueryClientProvider client={qc}>
      <CapabilitiesProvider flags={flags} loaded>
        <TooltipProvider>
          <ToastProvider>
            <ValidityPanel id="run-1" ligand="benznidazole" selectedPoseId="g-1" />
          </ToastProvider>
        </TooltipProvider>
      </CapabilitiesProvider>
    </QueryClientProvider>,
  );
}

describe('ValidityPanel', () => {
  it('says it is a diagnostic and prints every pose, check and state without a raw placeholder', () => {
    const { container } = mount(DOC);
    expect(screen.getByText(/A diagnostic, not a filter\. It never changes a ranking/)).toBeTruthy();
    expect(screen.getByText('Passes the published checks')).toBeTruthy();
    expect(screen.getByText('Fails 1 of 18 published checks')).toBeTruthy();
    const failing = container.querySelector('[data-pose-validity="g-1"]') as HTMLElement;
    const row = failing.querySelector('[data-check="bond_angles"]') as HTMLElement;
    expect(row.getAttribute('data-state')).toBe('fail');
    expect(within(row).getByText('Fail')).toBeTruthy();
    expect(within(row).getByText('1 of 28 angles outside the range')).toBeTruthy();
    expect(within(row).getByText('Every angle is within 0.75 to 1.25 times its expected range.')).toBeTruthy();
    const cofactor = failing.querySelector('[data-check="minimum_distance_to_organic_cofactors"]') as HTMLElement;
    expect(within(cofactor).getByText('Not applicable')).toBeTruthy();
    expect(within(cofactor).getByText('no such atoms in the receptor the engines read')).toBeTruthy();
    expect(failing.querySelectorAll('tbody tr[data-check]').length).toBe(18);
    expect(container.textContent).not.toMatch(/\{\w+\}/);
    expect(container.textContent).not.toMatch(/valid pose|wrong pose/i);
  });

  it("opens Ligandry's own metal-contact check when a carbon sits in bonding distance of zinc, while the published checks still pass", () => {
    // The shape the real server answered for a docked pose: carbon 2.26 Å from zinc, published metal check "Pass".
    const metal = {
      id: 'metal_contact', group: 'intermolecular', state: 'fail',
      detail: { closest_A: 2.261, limit_A: 2.574, relative: 0.878, ligand_atom: 15, ligand_element: 'C', metal_element: 'Zn', atoms_in_range: 3 },
      threshold: { bond_factor: 1.3, radii: 'covalent' },
    };
    const doc = { ...DOC, engines: { 'autodock-gpu': { ...DOC.engines['autodock-gpu'], poses: [pose('a-1', 'passes', checks(), { added_checks: [metal] })] } } };
    const { container } = mount(doc);
    expect(screen.getByText('Passes the published checks')).toBeTruthy();
    const details = container.querySelector('[data-pose-validity="a-1"] details') as HTMLDetailsElement;
    expect(details.open).toBe(true);
    const row = details.querySelector('[data-check="metal_contact"]') as HTMLElement;
    expect(row.getAttribute('data-state')).toBe('fail');
    expect(within(row).getByText(/Closest such atom: C, 2\.26 Å from Zn \(limit for this pair 2\.57 Å\)/)).toBeTruthy();
    expect(within(row).getByText(/closer to a metal ion than 1\.3 times the sum of their covalent radii/)).toBeTruthy();
    expect(container.textContent).not.toMatch(/\{\w+\}/);
  });

  it('keeps the added checks folded while every one passes or has nothing to measure', () => {
    const metal = { id: 'metal_contact', group: 'intermolecular', state: 'not_applicable', reason: 'no transition-metal ion in the receptor the engines read' };
    const doc = { ...DOC, engines: { 'autodock-gpu': { ...DOC.engines['autodock-gpu'], poses: [pose('a-1', 'passes', checks(), { added_checks: [metal] })] } } };
    const { container } = mount(doc);
    const details = container.querySelector('[data-pose-validity="a-1"] details') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(within(details.querySelector('[data-check="metal_contact"]') as HTMLElement).getByText('no transition-metal ion in the receptor the engines read')).toBeTruthy();
  });

  it('gives an engine that cannot be checked its reason from the catalogue, not a verdict', () => {
    const { container } = mount(DOC);
    const boltz = container.querySelector('[data-validity-engine="boltz2"]') as HTMLElement;
    expect(boltz.getAttribute('data-state')).toBe('not_applicable');
    expect(within(boltz).getByText('Boltz-2 poses are not checked')).toBeTruthy();
    expect(boltz.querySelector('[data-pose-validity]')).toBeNull();
  });

  it('withholds a verdict from a pose that never touches the receptor and says why', () => {
    const lone = pose('g-1', 'incomplete', checks({ minimum_distance_to_protein: { state: 'not_applicable', reason: 'nothing to measure' }, volume_overlap_with_protein: { state: 'not_applicable', reason: 'nothing to measure' } }), { in_contact: false });
    const doc = { ...DOC, engines: { gnina: { ...DOC.engines.gnina, poses: [lone] } } };
    mount(doc);
    expect(screen.getByText('No verdict: some checks could not be measured')).toBeTruthy();
    expect(screen.getByText(/farther than 5 Å from every atom of the receptor/)).toBeTruthy();
    expect(screen.queryByText('Passes the published checks')).toBeNull();
  });

  it('quotes the published numbers from the reference, so the limits travel with the flag', () => {
    const { container } = mount(DOC);
    const reading = container.querySelector('[data-validity-reading]') as HTMLElement;
    expect(within(reading).getByText(/179 of 184 correct AutoDock Vina poses passed all the checks, and so did 121 of 124 incorrect ones/)).toBeTruthy();
    expect(within(reading).getByText(/39 of 117 correct DiffDock poses passed, against 28 of 191 incorrect ones/)).toBeTruthy();
    expect(within(reading).getByText(/of the 8 AutoDock Vina poses that failed a check, 5 were within 2 Å/)).toBeTruthy();
    expect(within(reading).getByText(/1 of 308 crystal ligands/)).toBeTruthy();
    expect(within(reading).getByText(/no study shows that these checks improve a virtual screen/)).toBeTruthy();
    expect(within(reading).getByText(/Zenodo record 8278563, licence CC-BY-4.0/)).toBeTruthy();
  });

  it('shows how to install the optional component, and still the reading guide, when the capability is off', () => {
    const { container } = mount(undefined, { pose_validity: false });
    expect(container.querySelector('[data-validity-unavailable]')).toBeTruthy();
    expect(screen.getByText(/optional part of Ligandry and are not installed/)).toBeTruthy();
    expect(container.textContent).toContain('ligandry install --with pose-validity');
    expect(container.querySelector('[data-validity-reading]')).toBeTruthy();
    expect(container.querySelector('[data-pose-validity]')).toBeNull();
  });

  it('surfaces non-donor metal clashes outside details and shows cofactor/paired-receptor warnings for extension engines', () => {
    const donor = {
      id: 'metal_contact', group: 'intermolecular', state: 'pass',
      detail: { closest_A: 2.15, limit_A: 2.57, ligand_atom: 'O17', ligand_element: 'O', metal_element: 'Zn', is_donor: true },
      threshold: { bond_factor: 1.3, radii: 'covalent' },
    };
    const nonDonor = {
      id: 'non_donor_metal_contact', group: 'intermolecular', state: 'fail',
      detail: { closest_A: 2.42, limit_A: 2.8, ligand_atom: 'C9', ligand_element: 'C', metal_element: 'Zn', is_donor: false },
      threshold: { cutoff_A: 2.8 },
    };
    const doc = {
      ...DOC,
      engines: {
        'autodock-gpu': { ...DOC.engines['autodock-gpu'], poses: [pose('a-1', 'passes', checks(), { added_checks: [donor, nonDonor] })] },
        dynamicbind: {
          state: 'value', frame: 'paired_receptor', scope: 'top', computed: 1, total_poses: 5,
          cofactors_excluded: true, excluded_cofactors: ['ZN'], waters_excluded: true,
          poses: [pose('d-1', 'fails', checks({ minimum_distance_to_protein: { state: 'fail', detail: { closest_A: 1.48, relative: 0.49 } } }))],
        },
      },
    };
    const { container } = mount(doc);
    const banner = container.querySelector('[data-non-donor-metal-banner="a-1"]') as HTMLElement;
    expect(banner).toBeTruthy();
    expect(banner.textContent).toContain('C9');
    expect(banner.textContent).toContain('2.42');
    expect(banner.textContent).toContain('Zn');
    const details = container.querySelector('[data-pose-validity="a-1"] details') as HTMLDetailsElement;
    expect(details.open).toBe(true);
    expect(within(details.querySelector('[data-check="metal_contact"]') as HTMLElement).getByText('Polar ZBG donor coordination')).toBeTruthy();
    expect(within(details.querySelector('[data-check="non_donor_metal_contact"]') as HTMLElement).getByText('Non-donor metal clash')).toBeTruthy();
    const cofactorBanner = container.querySelector('[data-cofactor-warning="dynamicbind"]') as HTMLElement;
    expect(cofactorBanner.textContent).toContain('ZN');
    expect(cofactorBanner.textContent).toContain('DynamicBind');                 // N049: the engine's name, not the catalogue id `engines.dynamicbind.name` that does not exist
    expect(cofactorBanner.textContent).not.toContain('dynamicbind');
    expect(container.querySelector('[data-paired-receptor="dynamicbind"]')).toBeTruthy();
  });

  it('does not render Non-donor metal clash tag on passing metal checks with is_donor false', () => {
    const passingMetal = {
      id: 'metal_contact', group: 'intermolecular', state: 'pass',
      detail: { closest_A: 4.5, limit_A: 2.574, relative: 1.748, ligand_atom: 1, ligand_element: 'C', metal_element: 'Zn', atoms_in_range: 0, is_donor: false },
      threshold: { bond_factor: 1.3, radii: 'covalent' },
    };
    const passingNonDonor = {
      id: 'non_donor_metal_contact', group: 'intermolecular', state: 'pass',
      detail: { closest_A: 4.5, limit_A: 2.8, covalent_limit_A: 2.574, ligand_atom: 1, ligand_element: 'C', metal_element: 'Zn', atoms_in_range: 0, is_donor: false },
      threshold: { cutoff_A: 2.8 },
    };
    const doc = {
      ...DOC,
      engines: {
        'autodock-gpu': { ...DOC.engines['autodock-gpu'], poses: [pose('a-pass', 'passes', checks(), { added_checks: [passingMetal, passingNonDonor] })] },
      },
    };
    const { container } = mount(doc);
    expect(container.querySelector('[data-non-donor-metal-banner="a-pass"]')).toBeNull();
    expect(screen.queryByText('Non-donor metal clash')).toBeNull();
  });

  describe('F175: one panel per molecule', () => {
    const forLigand = (ligand: string, poseId: string) => ({ ...DOC, ligand, engines: { 'autodock-gpu': { ...DOC.engines['autodock-gpu'], poses: [pose(poseId, 'passes', checks())] } } });
    const wrap = (qc: QueryClient, ligand: string) => (
      <QueryClientProvider client={qc}>
        <CapabilitiesProvider flags={{ pose_validity: true }} loaded>
          <TooltipProvider>
            <ToastProvider>
              <ValidityPanel id="run-1" ligand={ligand} />
            </ToastProvider>
          </TooltipProvider>
        </CapabilitiesProvider>
      </QueryClientProvider>
    );
    const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, refetchOnMount: false, refetchOnWindowFocus: false } } });

    it("never prints the previous molecule's verdicts under the next molecule while its checks load", () => {
      const qc = client();
      qc.setQueryData(validityReferenceQuery().queryKey, REFERENCE as never);
      qc.setQueryData(validityQuery('run-1', 'mol-a', 'top').queryKey, forLigand('mol-a', 'A-pose-1') as never);
      void qc.prefetchQuery({ queryKey: validityQuery('run-1', 'mol-b', 'top').queryKey, queryFn: () => new Promise(() => undefined) }); // the checks of the next molecule take a few seconds
      const view = render(wrap(qc, 'mol-a'));
      expect(view.container.querySelector('[data-pose-validity="A-pose-1"]')).toBeTruthy();
      view.rerender(wrap(qc, 'mol-b'));
      expect(view.container.querySelector('[data-validity-panel]')).toBeTruthy();
      expect(view.container.querySelector('[data-pose-validity]')).toBeNull();
      expect(screen.queryByText('Passes the published checks')).toBeNull();
    });

    it('asks again for the top pose of the next molecule: `Check every pose` belongs to the molecule it was pressed for', async () => {
      const qc = client();
      qc.setQueryData(validityReferenceQuery().queryKey, REFERENCE as never);
      qc.setQueryData(validityQuery('run-1', 'mol-a', 'top').queryKey, forLigand('mol-a', 'A-pose-1') as never);
      qc.setQueryData(validityQuery('run-1', 'mol-a', 'all').queryKey, forLigand('mol-a', 'A-pose-1') as never);
      qc.setQueryData(validityQuery('run-1', 'mol-b', 'top').queryKey, forLigand('mol-b', 'B-pose-1') as never);
      const view = render(wrap(qc, 'mol-a'));
      await userEvent.setup().click(screen.getByRole('button', { name: 'Check every pose' }));
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Check every pose' })).toBeNull()); // the scope is now `all`
      view.rerender(wrap(qc, 'mol-b'));
      expect(view.container.querySelector('[data-pose-validity="B-pose-1"]')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Check every pose' })).toBeTruthy();
    });
  });
});
