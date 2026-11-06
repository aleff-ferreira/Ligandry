// The per-molecule drawer (UX_SPEC 5.6, owner W7): the audit of one molecule in a sheet addressed by `?ligand=`. It reads the
// audit, turns the panel's requests into edits of the draft, and treats a molecule that is not in the screen as a 404, never as
// another molecule's audit.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError, type Draft } from '../../shared/api';
import { golden } from '../../shared/chem';
import * as api from './api';
import { AuditDrawer, type AuditDrawerProps } from './AuditDrawer';
import type { SelectedEngine } from './model';

vi.mock('./api', async (importOriginal) => ({ ...(await importOriginal<typeof api>()), fetchAudit: vi.fn(), postWhatIf: vi.fn() }));

const g = golden();
const engines: SelectedEngine[] = [
  { id: 'autodock-gpu', name: 'AutoDock-GPU', limits: g.limits, readsFile: 'pdbqt', protein: null },
  { id: 'gnina', name: 'GNINA', limits: null, readsFile: 'sdf', protein: null },
];

function setup(over: Partial<AuditDrawerProps> = {}) {
  const props: AuditDrawerProps = {
    planId: 'pln-1',
    ligand: 'benznidazole',
    onClose: vi.fn(),
    engines,
    bands: g.bands,
    mode: 'flexible',
    draft: { id: 'd', flexibility: {} } as unknown as Draft,
    patch: vi.fn(),
    canFreezeBond: true,
    expert: false,
    onDecide: vi.fn(),
    onOpenAssistant: vi.fn(),
    onOpenRules: vi.fn(),
    onGninaPdbqt: vi.fn(),
    understood: new Set(),
    onUnderstand: vi.fn(),
    ...over,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AuditDrawer {...props} />
    </QueryClientProvider>,
  );
  return props;
}

beforeEach(() => {
  vi.mocked(api.fetchAudit).mockReset();
  vi.mocked(api.postWhatIf).mockReset();
  vi.mocked(api.postWhatIf).mockRejectedValue(new Error('not asked in this test'));
});

describe('AuditDrawer', () => {
  it('draws nothing while no molecule is addressed', () => {
    setup({ ligand: null });
    expect(document.querySelector('[data-audit-drawer]')).toBeNull();
    expect(api.fetchAudit).not.toHaveBeenCalled();
  });

  it('reads the audit of the addressed molecule and shows its five tabs', async () => {
    vi.mocked(api.fetchAudit).mockResolvedValue(g.benznidazole);
    setup();
    expect(await screen.findByRole('tab', { name: 'Bonds' })).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'Audit of benznidazole' })).toBeTruthy();
    expect(api.fetchAudit).toHaveBeenCalledWith('pln-1', 'benznidazole', expect.anything());
    for (const tab of ['Bonds', 'Counts', 'Starting shape', 'Engines', 'File']) expect(screen.getByRole('tab', { name: tab })).toBeTruthy();
    expect(document.querySelector('[data-audit-free]')?.textContent).toBe('5 free bonds');
  });

  it('says a molecule that is not in this screen is not here, and shows no other molecule\'s audit (6.4)', async () => {
    vi.mocked(api.fetchAudit).mockRejectedValue(new AppError({ code: 'E_NOT_FOUND', status: 404, title: 'There is no audit for nobody.' }));
    setup({ ligand: 'nobody' });
    expect(await screen.findByText('That molecule is not in this screen.')).toBeTruthy();
    expect(document.querySelector('[data-audit-header]')).toBeNull();
  });

  it('offers a retry for any other failure, in the four parts of the error panel', async () => {
    vi.mocked(api.fetchAudit).mockRejectedValue(new AppError({ code: 'E_WORKER_UNAVAILABLE', status: 503, title: 'The molecules could not be audited', cause: 'The audit worker is not running.' }));
    setup();
    expect(await screen.findByText('The molecules could not be audited')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('freezes one bond as an edit of the molecule\'s own rules, with the input it refers to', async () => {
    vi.mocked(api.fetchAudit).mockResolvedValue(g.benznidazole);
    const props = setup();
    const row = await waitFor(() => {
      const r = document.querySelector('[data-bond-row="2-3"]');
      if (!r) throw new Error('not drawn yet');
      return r as HTMLElement;
    });
    fireEvent.click(within(row).getByRole('button', { name: /^Keep fixed/ }));
    const change = vi.mocked(props.patch).mock.calls[0]?.[0];
    expect(typeof change).toBe('function');
    const patch = (change as (d: Draft) => unknown)(props.draft as Draft);
    expect(patch).toEqual({ flexibility: { mode: 'custom', ligands: { benznidazole: { freeze: [{ kind: 'pair', ligand: 'benznidazole', a: 2, b: 3, input_sha: g.benznidazole.source.input_sha }] } } } });
  });

  it('turns a rule the panel offers into an option of the draft (amides rotate)', async () => {
    vi.mocked(api.fetchAudit).mockResolvedValue(g.benznidazole);
    const props = setup();
    const row = await waitFor(() => {
      const r = document.querySelector('[data-bond-row="2-12"]');
      if (!r) throw new Error('not drawn yet');
      return r as HTMLElement;
    });
    fireEvent.click(within(row).getByRole('button', { name: /^Let amides rotate/ }));
    expect(vi.mocked(props.patch).mock.calls[0]?.[0]).toEqual({ flexibility: { amides: 'flexible', mode: 'custom' } });
  });

  it('says so when the bond is held by a rule for the whole set, instead of changing nothing in silence', async () => {
    const frozenByRule = { ...g.benznidazole, bonds: g.benznidazole.bonds.map((b) => (b.a === 2 && b.b === 3 ? { ...b, state: 'frozen' as const, reason: 'user' as const } : b)) };
    vi.mocked(api.fetchAudit).mockResolvedValue(frozenByRule);
    const props = setup();
    const row = await waitFor(() => {
      const r = document.querySelector('[data-bond-row="2-3"]');
      if (!r) throw new Error('not drawn yet');
      return r as HTMLElement;
    });
    fireEvent.click(within(row).getByRole('button', { name: /^Let it move/ }));
    expect(props.patch).not.toHaveBeenCalled();
    expect(screen.getByText(/held by a rule for the whole set/)).toBeTruthy();
  });

  it('closes itself and takes the person to the Decision a blocking flag points at', async () => {
    vi.mocked(api.fetchAudit).mockResolvedValue(g.peptide15mer);
    const props = setup({ ligand: 'peptide-15mer' });
    fireEvent.click(await screen.findByRole('button', { name: 'Decide under Needs you' }));
    expect(props.onClose).toHaveBeenCalled();
    expect(props.onDecide).toHaveBeenCalledWith('dec-over-limit');
  });

  it('remembers what was read per molecule, and hands the flag key back with the molecule\'s name', async () => {
    vi.mocked(api.fetchAudit).mockResolvedValue(g.peptide15mer);
    const props = setup({ ligand: 'peptide-15mer', understood: new Set(['peptide-15mer|HIGH_TORSIONS:']) });
    const card = await waitFor(() => {
      const c = document.querySelector('[data-flag="HIGH_TORSIONS"]');
      if (!c) throw new Error('not drawn yet');
      return c as HTMLElement;
    });
    expect(card.getAttribute('data-understood')).toBe('true');
    expect(props.onUnderstand).not.toHaveBeenCalled();
  });
});
