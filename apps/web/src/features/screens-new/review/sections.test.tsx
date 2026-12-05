import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { defaultsQuery } from '../../../shared/api';
import { planFixtures as f, unexplainedDisabledControls } from '../../../shared/plan';
import { TooltipProvider } from '../../../shared/ui';
import { CostTable, EffectiveParameters, ExactCommands, HeadsUps, MethodsParagraph, Problems, ReadinessList, RemainderRadio, Reproducibility, TrustChecks, WhatStaysFixed, WhatWillHappen } from './sections';

// The sections of NEW.REVIEW (UX_SPEC 4.6). Test titles name the acceptance criteria they prove.

// The server's defaults (`GET /api/defaults`) are in the cache, as they are once the page has read them.
const client = () => {
  const c = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  c.setQueryData(defaultsQuery().queryKey, f.defaultsDoc());
  return c;
};
const wrap = (ui: React.ReactElement) => render(<QueryClientProvider client={client()}><TooltipProvider>{ui}</TooltipProvider></QueryClientProvider>);
const heads = (n: number) => Array.from({ length: n }, (_, i) => f.notice(`CAUSE-${i}`, 'heads_up', `Heads-up number ${i}`, { id: `h${i}`, group: `cause-${i}` }));

describe('AC-NEW.REVIEW-07: Heads-ups are grouped by cause; at most five show, with a count of the rest, and a blocker is never hidden', () => {
  it('shows five causes, then the count of the rest, and every one after pressing it', async () => {
    const plan = f.planDoc({ notices: heads(7) });
    wrap(<HeadsUps plan={plan} acknowledged={new Set()} onAcknowledge={vi.fn()} onFix={vi.fn()} />);
    expect(document.querySelectorAll('[data-notice]')).toHaveLength(5);
    await userEvent.click(screen.getByRole('button', { name: 'Show 2 more causes' }));
    expect(document.querySelectorAll('[data-notice]')).toHaveLength(7);
  });

  it('groups notices of one cause into one row with their count', () => {
    const notices = [0, 1, 2].map((i) => f.notice('X-HIGH-TORSIONS', 'heads_up', '41 molecules have 16+ free bonds', { id: `t${i}`, group: 'torsions' }));
    wrap(<HeadsUps plan={f.planDoc({ notices })} acknowledged={new Set()} onAcknowledge={vi.fn()} onFix={vi.fn()} />);
    expect(document.querySelectorAll('[data-notice]')).toHaveLength(1);
    expect(screen.getByText('3 items')).not.toBeNull();
  });

  it('keeps a blocker in its own list, above the heads-ups, however many heads-ups there are', () => {
    const blocker = f.notice('ADG-LS-HEUR', 'blocker', 'The blocker that must not be buried', { id: 'b1' });
    const plan = f.planDoc({ blockers: [blocker], notices: heads(9) });
    wrap(
      <>
        <Problems plan={plan} onFix={vi.fn()} />
        <HeadsUps plan={plan} acknowledged={new Set()} onAcknowledge={vi.fn()} onFix={vi.fn()} />
      </>,
    );
    const problems = document.querySelector('[data-problems]') as HTMLElement;
    expect(within(problems).getByText('The blocker that must not be buried')).not.toBeNull();
    expect(document.querySelectorAll('[data-heads-ups] [data-notice]')).toHaveLength(5);
    // The blocker comes first on the page.
    expect(problems.compareDocumentPosition(document.querySelector('[data-heads-ups]') as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('hides an acknowledged heads-up for this session only, and says it stays in the ledger and in every export (I13)', async () => {
    const onAcknowledge = vi.fn();
    const plan = f.planDoc({ notices: heads(2) });
    const { rerender } = wrap(<HeadsUps plan={plan} acknowledged={new Set()} onAcknowledge={onAcknowledge} onFix={vi.fn()} />);
    await userEvent.click(screen.getAllByRole('button', { name: 'I understand' })[0] as HTMLElement);
    expect(onAcknowledge).toHaveBeenCalledWith(expect.objectContaining({ id: 'h0' }));
    rerender(<TooltipProvider><HeadsUps plan={plan} acknowledged={new Set(['h0'])} onAcknowledge={onAcknowledge} onFix={vi.fn()} /></TooltipProvider>);
    expect(document.querySelectorAll('[data-notice]')).toHaveLength(1);
    expect(screen.getByText('1 heads-up is hidden for this session. It stays in the ledger and in every export.')).not.toBeNull();
  });

  // N039: "I understand" hid the card of a heads-up with the fixes it carried (the NA-TZ retype among them) and the line that says how many are hidden could not bring
  // them back. A person who pressed it by mistake, or who changed their mind, had no way to see the heads-up and its buttons again.
  it('offers to show the acknowledged heads-ups again, with their fixes, and tells the page', async () => {
    const onShowAcknowledged = vi.fn();
    const withFix = f.notice('ADG-NA-TZ', 'heads_up', 'Atoms typed NA sit near a zinc', {
      id: 'nz',
      group: 'na-tz',
      fixes: [{ id: 'retype_rule', label: 'Retype 2 nitrogens to N', kind: 'apply', patch: [{ op: 'add', path: '/molecules/retype_rule', value: 'recommended' }] }],
    });
    const plan = f.planDoc({ notices: [withFix, ...heads(1)] });
    const { rerender } = wrap(<HeadsUps plan={plan} acknowledged={new Set(['nz'])} onAcknowledge={vi.fn()} onFix={vi.fn()} onShowAcknowledged={onShowAcknowledged} />);
    expect(screen.queryByRole('button', { name: 'Retype 2 nitrogens to N' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Show them again' }));
    expect(onShowAcknowledged).toHaveBeenCalledTimes(1);
    rerender(<TooltipProvider><HeadsUps plan={plan} acknowledged={new Set()} onAcknowledge={vi.fn()} onFix={vi.fn()} onShowAcknowledged={onShowAcknowledged} /></TooltipProvider>);
    expect(screen.getByRole('button', { name: 'Retype 2 nitrogens to N' })).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Show them again' })).toBeNull();
  });

  it('keeps the line as it was where the page offers no way back', () => {
    wrap(<HeadsUps plan={f.planDoc({ notices: heads(2) })} acknowledged={new Set(['h0'])} onAcknowledge={vi.fn()} onFix={vi.fn()} />);
    expect(screen.getByText('1 heads-up is hidden for this session. It stays in the ledger and in every export.')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Show them again' })).toBeNull();
  });
});

describe('AC-NEW.REVIEW-06: a sampled audit asks what to do with the molecules not checked yet, with no preselection', () => {
  const sampled = (remaining: 'skip_and_list' | null = null) => {
    const base = f.planDoc();
    return f.planDoc({ flexibility: { ...base.flexibility, audit: { status: 'sampled', method: 'stratified_sample', audited: 500, of: 16212, seed: 7, remaining_policy: remaining, job_id: null, seconds: 31 } } });
  };

  it('prints the sample in the specified words and a radio group with nothing chosen', () => {
    wrap(<RemainderRadio plan={sampled()} value={null} onChange={vi.fn()} />);
    expect(screen.getByText('We checked a stratified sample of 500 of 16,212 molecules (seed 7). The rest are checked as they are prepared.')).not.toBeNull();
    const group = screen.getByRole('group', { name: "Molecules that turn out to exceed AutoDock-GPU's limit of 57 free bonds:" });
    const radios = within(group).getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((r) => r.closest('label')?.textContent)).toEqual(['skip them and list them', 'fail them visibly']);     // no screen waits for a Decision, so no third answer (F257)
    expect(radios.some((r) => r.checked)).toBe(false);
    expect(screen.getByText('Choose one of the two before you can start.')).not.toBeNull();
    // Nothing here is disabled: the radios are open, and the line says why Start waits (AC-NEW-04).
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
    expect(document.querySelectorAll('[disabled], [aria-disabled="true"]')).toHaveLength(0);
  });

  it('writes the answer it is given, and stops asking once one is chosen', async () => {
    const onChange = vi.fn();
    const { rerender } = wrap(<RemainderRadio plan={sampled()} value={null} onChange={onChange} />);
    await userEvent.click(screen.getByRole('radio', { name: 'fail them visibly' }));
    expect(onChange).toHaveBeenCalledWith('fail_visibly');
    rerender(<TooltipProvider><RemainderRadio plan={sampled()} value="fail_visibly" onChange={onChange} /></TooltipProvider>);
    expect(screen.queryByText('Choose one of the two before you can start.')).toBeNull();
  });

  it('says a named Policy answered it, and shows no radio, when one did', () => {
    const plan = { ...sampled('skip_and_list'), policies_applied: [{ decision_id: 'dec-remainder', policy_id: 'p1', policy_name: 'Triage', option: 'skip_and_list' }] };
    wrap(<RemainderRadio plan={plan} value={null} onChange={vi.fn()} />);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.getByText("Molecules that turn out to exceed an engine's limit are handled by your policy Triage.")).not.toBeNull();
  });

  it('draws nothing for a full audit', () => {
    wrap(<RemainderRadio plan={f.planDoc()} value={null} onChange={vi.fn()} />);
    expect(document.querySelector('[data-remainder]')).toBeNull();
  });
});

describe('AC-NEW.OVERVIEW-02: with nothing chosen, Review lists what is missing, with links', () => {
  it('lists the five steps as Not started, each a link to its step', () => {
    wrap(<ReadinessList plan={null} />);
    const items = Array.from(document.querySelectorAll('[data-readiness-item]'));
    expect(items.map((i) => i.getAttribute('data-readiness-item'))).toEqual(['target', 'pocket', 'molecules', 'engines', 'flexibility']);
    for (const item of items) expect(within(item as HTMLElement).getByText('Not started')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Pocket' }).getAttribute('href')).toBe('/screens/new/pocket');
  });

  it('prints the Plan readiness lines, with a shape and a word for each, and links the steps', () => {
    const plan = f.planDoc({ readiness: { ...f.planDoc().readiness, molecules: { status: 'missing', text: 'No molecules yet' }, engines: { status: 'needs_you', text: 'Choose an alignment' } } });
    wrap(<ReadinessList plan={plan} />);
    expect(document.querySelectorAll('[data-readiness-item]')).toHaveLength(8);
    const molecules = document.querySelector('[data-readiness-item="molecules"]') as HTMLElement;
    expect(within(molecules).getByText('Missing')).not.toBeNull();
    expect(within(molecules).getByText('No molecules yet')).not.toBeNull();
    expect(within(document.querySelector('[data-readiness-item="engines"]') as HTMLElement).getByText('Needs you')).not.toBeNull();
    expect(screen.queryByRole('link', { name: 'Disk' })).toBeNull();
  });
});

describe('the other sections render what the Plan holds', () => {
  const plan = f.planDoc();

  it('What will happen: the steps with their time and evidence, the reuse note, the total and the device', () => {
    wrap(<WhatWillHappen plan={plan} />);
    const steps = document.querySelectorAll('[data-what-will-happen] ol > li');
    expect(steps).toHaveLength(6);
    expect(steps[1]?.textContent).toContain('maps for this protein and box exist: reused');
    expect(document.querySelector('[data-totals]')?.textContent).toContain('Total');
    expect(screen.getByText('Uses RTX 5070 Laptop.')).not.toBeNull();
    expect(screen.getByText('Maps for this protein and box exist: reused.')).not.toBeNull();
  });

  it('What stays fixed: the protein, what was removed, the box and the one Sentence about the molecules', () => {
    wrap(<WhatStaysFixed plan={plan} />);
    const fixed = document.querySelector('[data-what-stays-fixed]') as HTMLElement;
    expect(fixed.textContent).toContain('The protein is held rigid, as one structure.');
    expect(fixed.textContent).toContain('Removed: FAD and NDP');
    expect(fixed.textContent).toContain('30.00 × 26.25 × 26.25');
    expect(fixed.textContent).toContain('are free to bend: median 7 free bonds, longest 31.');
  });

  // N008: a Plan whose box carries no `points` is said in the grid AutoGrid builds (31 A at 0.375 A: 84 intervals, 85 points), not rounded over the spacing (84 points).
  it('What stays fixed: says the grid AutoGrid builds for a box the Plan gave no points for', () => {
    const noPoints = f.planDoc({ box: { ...plan.box!, size: [31, 31, 31], points: undefined as never } });
    wrap(<WhatStaysFixed plan={noPoints} />);
    const text = (document.querySelector('[data-what-stays-fixed]') as HTMLElement).textContent!.replace(/\s/g, ' ');
    expect(text).toContain('84 × 84 × 84 intervals = 85 × 85 × 85 points at 0.375 Å');
  });

  it('shows the RIGID BODY (your choice) stamp when the Plan carries it, and never otherwise', () => {
    const rigid = f.planDoc({ flexibility: { ...plan.flexibility, stamp: 'rigid_body' } });
    wrap(<WhatStaysFixed plan={rigid} />);
    expect(screen.getByText('RIGID BODY (your choice)')).not.toBeNull();
  });

  it('Cost: one row per engine in use, with its molecules, batches and time', () => {
    wrap(<CostTable plan={plan} />);
    const row = document.querySelector('[data-cost-engine="autodock-gpu"]') as HTMLElement;
    expect(Array.from(row.children).map((c) => c.textContent?.replace(/\s+/g, ' '))).toEqual(['AutoDock-GPU', '1,198', '24', '25 to 31 min']);
    expect(screen.getByText(/Preparing the molecules:/)).not.toBeNull();
  });

  it('Reproducibility: software versions, limits with their date, fingerprints and seeds', () => {
    wrap(<Reproducibility plan={plan} />);
    const dl = document.querySelector('[data-reproducibility]') as HTMLElement;
    expect(dl.textContent).toContain('meeko 0.8.0');
    expect(dl.textContent).toContain('57 free bonds, 256 atoms');
    expect(dl.textContent).toContain('c0ffee');
    expect(dl.textContent).toContain('8415');
  });

  it('Reproducibility: an engine version the server keys `engine:<id>` is shown under the engine\'s name, never under the key', () => {
    const keyed = f.planDoc({ reproducibility: { ...plan.reproducibility, versions: { meeko: '0.8.0', 'engine:autodock-gpu': '1.6.0', 'engine:gnina': 'unknown' } } });
    wrap(<Reproducibility plan={keyed} />);
    const text = (document.querySelector('[data-reproducibility]') as HTMLElement).textContent ?? '';
    expect(text).toContain('meeko 0.8.0, AutoDock-GPU 1.6.0, GNINA unknown');
    expect(text).not.toContain('engine:');
  });

  it('Trust checks: three optional checks; one that cannot run says why', async () => {
    const patch = vi.fn();
    const noRedock = f.planDoc({ trust_checks: { ...plan.trust_checks, redock: { available: false, seconds: null, reason: 'The target has no reference molecule.' }, controls: 0 } });
    wrap(<TrustChecks plan={noRedock} draft={f.draftDoc()} patch={patch} />);
    const redock = screen.getByRole('checkbox', { name: 'Re-dock the reference molecule first' }) as HTMLButtonElement;
    expect(redock.disabled).toBe(true);
    expect(screen.getByText('The target has no reference molecule.')).not.toBeNull();
    expect(screen.getByText('No controls were added in the Molecules step.')).not.toBeNull();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Random pilot of 50 (seed 7)' }));
    // The edit is a recorded settings edit (Undo takes it back): the second argument names the setting and what Undo says.
    expect(patch).toHaveBeenCalledWith({ trust_checks: { pilot: { n: 50, seed: 7 } } }, expect.objectContaining({ setting: 'review:pilot', step: 'review' }));
  });

  it('AC-NEW-04: each trust check that cannot run is disabled with its reason next to it, and the ones that can run are not', () => {
    const none = f.planDoc({ trust_checks: { redock: { available: false, seconds: null, reason: 'The target has no reference molecule.' }, controls: 0, pilot: null } });
    const { unmount } = wrap(<TrustChecks plan={none} draft={f.draftDoc()} patch={vi.fn()} />);
    const boxes = screen.getAllByRole('checkbox') as HTMLInputElement[];
    expect(boxes.map((b) => b.disabled)).toEqual([true, true, true]);
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
    unmount();
    wrap(<TrustChecks plan={plan} draft={f.draftDoc()} patch={vi.fn()} />);
    expect((screen.getAllByRole('checkbox') as HTMLInputElement[]).map((b) => b.disabled)).toEqual([false, false, false]);
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });

  it('Show exact commands, every effective parameter and the Methods paragraph, each a fold', async () => {
    wrap(
      <>
        <ExactCommands plan={plan} />
        <EffectiveParameters plan={plan} />
        <MethodsParagraph plan={plan} />
      </>,
    );
    expect(document.querySelectorAll('details')).toHaveLength(3);
    await userEvent.click(screen.getByText('Show exact commands'));
    expect(screen.getByLabelText('Command for AutoDock-GPU').textContent).toContain('autodock_gpu_128wi --ffile maps/tr.maps.fld');
    await userEvent.click(screen.getByText('Show every effective parameter'));
    const nrun = document.querySelector('[data-param="nrun"]') as HTMLElement;
    expect(nrun.textContent).toContain('Search repetitions (runs)');
    expect(nrun.textContent).toContain('50');
    expect(nrun.textContent).toContain('preset');
    expect(document.querySelector('[data-param="seed"]')?.textContent).toContain('set by Ligandry, read-only');
    expect(screen.getByText(/Molecules were prepared with Meeko 0\.8\.0/)).not.toBeNull();
  });
});
