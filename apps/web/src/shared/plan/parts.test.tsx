import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { NoticeRow } from './NoticeRow';
import { Policy, policyAnswerLabel, policyAppliedText, policyClassLabel, POLICY_ANSWERS } from './Policy';
import { PriceTag, durationText } from './PriceTag';
import { WhyNot } from './WhyNot';
import { planFixtures as f } from './index';

describe('PriceTag (UX_SPEC 2.8: time, disk, GPU memory and risk, each with an evidence chip)', () => {
  it('says there is no estimate when nothing was measured, in the specified words', () => {
    render(<PriceTag basis="plan:abc" />);
    expect(screen.getByText('No estimate yet. The first batch will tell us.')).not.toBeNull();
  });

  it('prints time as the range the server sent, disk and GPU memory as sizes, and the Estimate chip that is always visible', () => {
    render(<PriceTag seconds={{ low: 1500, high: 1900 }} diskBytes={1288490189} vramBytes={2147483648} evidence="estimate" risk="scores may move 1 kcal/mol between seeds" basis="plan:abc" />);
    const tag = document.querySelector('[data-price-tag]') as HTMLElement;
    expect(within(tag).getByText(/^25 to 31\s+min$/)).not.toBeNull();
    expect(within(tag).getByText(/^1\.2\s+GB$/)).not.toBeNull();
    expect(within(tag).getByText(/^2\.0\s+GB$/)).not.toBeNull();
    expect(within(tag).getByText('scores may move 1 kcal/mol between seeds')).not.toBeNull();
    expect(within(tag).getAllByText('Estimate').length).toBeGreaterThan(0);
  });

  it('lets every number open its provenance, with the basis it came from', async () => {
    render(<PriceTag seconds={{ low: 300, high: 420 }} evidence="estimate" basis="plan:abc" />);
    await userEvent.click(screen.getByRole('button', { name: /5 to 7\u00a0min/ }));
    expect(await screen.findByText('Basis: plan:abc:seconds')).not.toBeNull();
  });

  it('collapses a range whose ends agree', () => {
    expect(durationText({ low: 41 * 60, high: 41 * 60 })).toBe('41\u00a0min');
    expect(durationText({ low: 28 * 60, high: 41 * 60 })).toBe('28 to 41\u00a0min');
  });
});

describe('WhyNot (UX_SPEC 2.8: a disabled control states its reason as text, linked by aria-describedby)', () => {
  it('prints the reason as visible text with its id, and a fix link when there is one', async () => {
    const onClick = vi.fn();
    render(
      <>
        <button type="button" disabled aria-describedby="why-vina">
          Use Vina-GPU
        </button>
        <WhyNot id="why-vina" reason="Vina-GPU needs OpenCL. This computer has none." fix={{ label: 'See why', onClick }} />
      </>,
    );
    const button = screen.getByRole('button', { name: 'Use Vina-GPU' });
    const reason = document.getElementById(button.getAttribute('aria-describedby') ?? '');
    expect(reason?.textContent).toBe('Vina-GPU needs OpenCL. This computer has none. See why');
    await userEvent.click(screen.getByRole('button', { name: 'See why' }));
    expect(onClick).toHaveBeenCalled();
  });
});

describe('NoticeRow (UX_SPEC 4.8)', () => {
  const notice = f.notice('ADG-LS-HEUR', 'blocker', 'Refinement-only local search is blocked while the automatic budget is on.', {
    cause: 'Steepest descent refines poses; it does not search.',
    raw: 'Warning: heuristics on',
    evidence: 'engine_docs',
    fixes: [{ id: 'budget', label: 'Switch the automatic budget off and set 2,500,000 evaluations', kind: 'apply', patch: [] }],
  });

  it('shows the severity as a shape and a word, the cause, the engine own words and the fix as a button', async () => {
    const onFix = vi.fn();
    render(<ul><NoticeRow notice={notice} onFix={onFix} /></ul>);
    expect(document.querySelector('[data-status="blocker"]')?.textContent).toContain('Blocked');
    expect(screen.getByText('Steepest descent refines poses; it does not search.')).not.toBeNull();
    expect(screen.getByText('Warning: heuristics on')).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Switch the automatic budget off and set 2,500,000 evaluations' }));
    expect(onFix).toHaveBeenCalledWith(expect.objectContaining({ id: 'budget' }));
  });

  it('offers a visible I understand for a heads-up and says how many items it stands for', async () => {
    const onAcknowledge = vi.fn();
    render(<ul><NoticeRow notice={f.notice('X-HIGH-TORSIONS', 'heads_up', '41 molecules have 16+ free bonds')} count={41} onAcknowledge={onAcknowledge} /></ul>);
    expect(screen.getByText('41 items')).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'I understand' }));
    expect(onAcknowledge).toHaveBeenCalled();
  });
});

describe('Policy (UX_SPEC 2.8)', () => {
  it('names the three classes a Policy may answer, and no other', () => {
    expect(Object.keys(POLICY_ANSWERS)).toEqual(['over_limit', 'supplied_pdbqt', 'engine_cannot_honour']);
    for (const forbidden of ['rigid_ack', 'hetero_group', 'msa_server', 'box_conflict', 'nonstandard_residue']) expect(Object.keys(POLICY_ANSWERS)).not.toContain(forbidden);
  });

  it('reads classes and answers through the catalogue', () => {
    expect(policyClassLabel('over_limit')).toBe("Molecules over an engine's limit");
    expect(policyAnswerLabel('over_limit', 'skip_and_list')).toBe('Skip them and list them');
  });

  it('prints a Policy that answered a Decision the way the Sentence does', () => {
    const decision = f.overLimitDecision();
    expect(policyAppliedText({ decision_id: decision.id, policy_name: 'Triage', option: 'skip_ad' }, [decision])).toBe("Molecules over an engine's limit: Skip 3 molecules for AutoDock-GPU (your policy ‘Triage’)");
  });

  it('shows one saved Policy with where it was used', () => {
    render(
      <ul>
        <Policy
          policy={{ id: 'p1', name: 'Triage', class: 'over_limit', answer: 'skip_and_list', created_at: '2026-10-13T12:00:00.000Z', description: 'For quick looks', used_by: [{ run_id: 'run1', name: 'First screen' }] }}
          onEdit={vi.fn()}
          onDelete={vi.fn()}
        />
      </ul>,
    );
    expect(screen.getByRole('heading', { name: 'Triage' })).not.toBeNull();
    expect(screen.getByText('Skip them and list them')).not.toBeNull();
    expect(screen.getByText(/Used in 1 screen/)).not.toBeNull();
    expect(screen.getByRole('link', { name: 'First screen' }).getAttribute('href')).toBe('/screens/run1');
    expect(screen.getByRole('button', { name: 'Delete the policy Triage' })).not.toBeNull();
  });
});
