// The checklist of Choose and the plan of Review, as components (UX_SPEC 3.6): AC-SETUP.CHOOSE-02, AC-SETUP.CHOOSE-04 and
// AC-SETUP.REVIEW-02. They render what the server's plan says; nothing here computes a dependency or a limit.
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentDoc } from '../../shared/api';
import { EMPTY_SELECTION, toggleSelection, type InstallPlan, type SetupSelection } from '../../shared/system';
import { ToastProvider, TooltipProvider } from '../../shared/ui';
import { ChooseComponents } from './ChooseComponents';
import { ReviewPlan } from './ReviewPlan';
import { s08Choice, s08Selection } from './StateDetails';

const part = (over: Partial<ComponentDoc> & { id: string }): ComponentDoc =>
  ({
    name: over.id,
    title: over.id,
    description: '',
    why: `${over.id} does something`,
    group: 'engine',
    installed: false,
    state: 'not_installed',
    status: 'ok',
    reasons: [],
    remote_possible: false,
    requires: [],
    size_mb: 100,
    sizes: { download_bytes: 100 * 1024 ** 2, disk_bytes: 200 * 1024 ** 2, peak_bytes: 300 * 1024 ** 2, measured_here: null, evidence: 'estimate' },
    dependencies: [],
    dependants: [],
    ...over,
  }) as ComponentDoc;

const GNINA = part({ id: 'gnina', title: 'GNINA', dependencies: [{ id: 'cuda-dnn', when: [], unless: [], applies: true, because: 'GNINA cannot start without it' }] });
const LIBS = part({ id: 'cuda-dnn', title: 'GPU libraries (cuda-dnn)', group: 'runtime', dependants: ['gnina'] });
const UNAVAILABLE = part({ id: 'boltz2', title: 'Boltz-2', rating: { status: 'unavailable', notes: ['This computer has no NVIDIA graphics card.'], caveats: [], reason_codes: [] }, remote_possible: true });

/** The plan the server would answer for a selection: GNINA pulls its libraries in with it. */
function planFor(selection: Pick<SetupSelection, 'with' | 'without'>): InstallPlan {
  const ids = selection.with.includes('gnina') && !selection.without.includes('gnina') ? ['gnina', 'cuda-dnn'] : selection.with.filter((id) => !selection.without.includes(id));
  return {
    components: ids.map((id) => ({ id, title: id, status: 'planned', included_because: id === 'cuda-dnn' ? ['gnina'] : [], seconds: null })),
    totals: { evidence: 'estimate' },
  } as unknown as InstallPlan;
}

function Harness({ components }: { components: ComponentDoc[] }) {
  const [selection, setSelection] = useState<SetupSelection>(EMPTY_SELECTION);
  const [offer, setOffer] = useState<{ parent: string; children: string[] } | null>(null);
  const plan = planFor(selection);
  return (
    <ChooseComponents
      components={components}
      plan={plan}
      explicit={selection.with}
      offer={offer}
      onToggle={(id, on) => {
        if (!on) {
          const children = plan.components.filter((c) => c.included_because.length > 0 && c.included_because.every((b) => b === id)).map((c) => c.id);
          if (children.length > 0) setOffer({ parent: id, children });
        } else setOffer(null);
        setSelection((s) => ({ ...s, ...toggleSelection(s, id, on) }));
      }}
      onOffer={() => setOffer(null)}
    />
  );
}

const wrap = (node: ReactNode) => (
  <TooltipProvider>
    <ToastProvider>{node}</ToastProvider>
  </TooltipProvider>
);

describe('ChooseComponents', () => {
  it('AC-SETUP.CHOOSE-02 ticking GNINA ticks and labels the GPU libraries; unticking offers to remove them', () => {
    render(wrap(<Harness components={[GNINA, LIBS]} />));
    const libs = () => screen.getByRole('checkbox', { name: 'GPU libraries (cuda-dnn)' });
    expect(libs().getAttribute('aria-checked')).toBe('false');
    fireEvent.click(screen.getByRole('checkbox', { name: 'GNINA' }));
    expect(libs().getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Added because GNINA cannot start without it')).toBeTruthy();
    expect(libs().hasAttribute('disabled')).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: 'GNINA' }));
    expect(screen.getByText('Also remove the GPU libraries? Nothing else needs them.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Also remove' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Keep' })).toBeTruthy();
  });

  it('AC-SETUP.CHOOSE-04 every row shows two sizes, what to download and what it takes on disk', () => {
    const { container } = render(wrap(<Harness components={[GNINA, LIBS, UNAVAILABLE, part({ id: 'no-sizes', sizes: undefined, size_mb: 40 })]} />));
    const rows = container.querySelectorAll('[data-sizes]');
    expect(rows.length).toBe(4);
    for (const row of rows) expect(row.textContent).toMatch(/^Download .+, on disk .+$/);
  });

  it('greys a part the computer cannot run, with the reason as text and the way out for later', () => {
    const { container } = render(wrap(<Harness components={[UNAVAILABLE]} />));
    const row = container.querySelector('[data-component="boltz2"]') as HTMLElement;
    expect(within(row).getByRole('checkbox').hasAttribute('disabled')).toBe(true);
    expect(within(row).getByText('This computer has no NVIDIA graphics card.')).toBeTruthy();
    expect(within(row).getByText("Can't run on this computer")).toBeTruthy();
    expect(within(row).getByText('Use it on another computer later')).toBeTruthy();
  });
});

const PLAN = {
  plan_hash: 'h',
  prefix: '~/.ligandry',
  components: [{ id: 'a', title: 'AutoDock-GPU', why: 'Docks molecules on your GPU.', index: 0, status: 'planned', included_because: [], download_bytes: 1.6 * 1024 ** 3, disk_bytes: 2, peak_bytes: 3, seconds: null, evidence: 'estimate', hardware_bound: null, smoke_test: { id: 's', title: 't' }, steps: [] }],
  totals: { download_bytes: 1.6 * 1024 ** 3, disk_bytes: 1.8 * 1024 ** 3, peak_bytes: 2 * 1024 ** 3, seconds: { low: 300, high: 600 }, evidence: 'estimate', parts: 1 },
  hosts: [{ host: 'github.com', purpose: 'The program files', components: ['a'] }],
  will_not_touch: ['system files', 'Never uses sudo.'],
  sites_offline: false,
  excluded: [],
  disk: { required_bytes: 1, margin_pct: 15, by_mount: [{ path: '~/.ligandry', required_bytes: 2 * 1024 ** 3, free_bytes: 444 * 1024 ** 3, ok: true }], options: [] },
} as unknown as InstallPlan;

describe('ReviewPlan', () => {
  it('AC-SETUP.REVIEW-02 shows Sites contacted and Will not touch whatever the plan holds', () => {
    for (const plan of [PLAN, { ...PLAN, hosts: [], sites_offline: true, will_not_touch: [] } as InstallPlan]) {
      const { container, unmount } = render(wrap(<ReviewPlan plan={plan} options={EMPTY_SELECTION.options} onOptions={() => undefined} wsl={false} />));
      expect(container.querySelector('[data-sites]')).not.toBeNull();
      expect(container.querySelector('[data-will-not-touch]')).not.toBeNull();
      expect(screen.getByRole('heading', { name: 'Sites contacted' })).toBeTruthy();
      expect(screen.getByRole('heading', { name: 'Will not touch' })).toBeTruthy();
      unmount();
    }
  });
  it('says none for an offline bundle and lists each host with its purpose on click', () => {
    const offline = { ...PLAN, hosts: [], sites_offline: true } as InstallPlan;
    const { unmount } = render(wrap(<ReviewPlan plan={offline} options={EMPTY_SELECTION.options} onOptions={() => undefined} wsl={false} />));
    expect(screen.getByText('none (offline bundle)')).toBeTruthy();
    unmount();
    render(wrap(<ReviewPlan plan={PLAN} options={EMPTY_SELECTION.options} onOptions={() => undefined} wsl={false} />));
    fireEvent.click(screen.getByRole('button', { name: 'Why each' }));
    expect(screen.getByText(/The program files/)).toBeTruthy();
  });
  it('F254 reads the time of a step and of the whole plan as the {low, high} range the server sends', () => {
    const step = { index: 0, count: 1, type: 'github_release', title: 'Download AutoDock-GPU', why: 'The program itself.', applies: true, skipped_reason: null, download_bytes: 1, disk_bytes: 2, seconds: { low: 125, high: 1022 }, evidence: 'estimate', indeterminate: false, phases: [], command: null, hosts: [], resumable: true };
    const plan = { ...PLAN, components: [{ ...PLAN.components[0], seconds: { low: 125, high: 1022 }, steps: [step] }], totals: { ...PLAN.totals, seconds: { low: 125, high: 1022 } } } as unknown as InstallPlan;
    render(wrap(<ReviewPlan plan={plan} options={EMPTY_SELECTION.options} onOptions={() => undefined} wsl={false} />));
    fireEvent.click(screen.getByRole('button', { name: /steps/i }));
    const expected = '2 min 5 s to 17 min';                                           // the page text: the testing library reads a no-break space as a space
    expect(screen.getAllByText(expected).length).toBeGreaterThanOrEqual(2);           // the step's line and the total in the summary
    expect(screen.queryByText(/^0 to 0/)).toBeNull();
  });
  it('hides the app-menu box on WSL and reports the two boxes the person changes', () => {
    const onOptions = vi.fn();
    const { rerender } = render(wrap(<ReviewPlan plan={PLAN} options={EMPTY_SELECTION.options} onOptions={onOptions} wsl={false} />));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Add Ligandry to the app menu' }));
    expect(onOptions).toHaveBeenCalledWith({ app_menu: true });
    rerender(wrap(<ReviewPlan plan={PLAN} options={EMPTY_SELECTION.options} onOptions={onOptions} wsl />));
    expect(screen.queryByRole('checkbox', { name: 'Add Ligandry to the app menu' })).toBeNull();
    expect(screen.getByRole('checkbox', { name: 'Add a ligandry command in ~/.local/bin (a link; nothing else)' }).getAttribute('aria-checked')).toBe('true');
  });
});

describe('the three ways out of no GPU (S08)', () => {
  it('map the choice to the plan request and back', () => {
    expect(s08Selection('example')).toEqual({ profile: 'example_only', with: [] });
    expect(s08Selection('cpu')).toEqual({ profile: 'starter', with: ['autodock-gpu'] });
    expect(s08Selection('prepare')).toEqual({ profile: 'starter', with: [] });
    for (const choice of ['prepare', 'cpu', 'example'] as const) expect(s08Choice(s08Selection(choice))).toBe(choice);
    expect(s08Choice({ profile: null, with: [] })).toBe('prepare');
  });
});
