// FlexHeadline (UX_SPEC 5.5, 2.8): the server's sentence, clauses styled by status and said in words, zero rigid bodies
// and zero open decisions said in words, the stamp for a rigid-body choice.
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FlexHeadline } from './FlexHeadline';
import type { SentenceToken } from './types';

const TOKENS: SentenceToken[] = [
  { text: '6 molecules', status: 'default', ref: { step: 'molecules', field: 'count' } },
  { text: ': all free to bend (median 5 free bonds, longest 6). 0 rigid bodies. ', status: null, ref: null },
  { text: '3 need your decision', status: 'decision', ref: { step: 'flexibility', field: 'decisions' } },
  { text: '.', status: null, ref: null },
];

describe('FlexHeadline', () => {
  it('prints the server sentence, with the status of each clause in words', () => {
    render(<FlexHeadline tokens={TOKENS} />);
    const p = document.querySelector('[data-headline-text]')!;
    expect(p.textContent).toContain('all free to bend (median 5 free bonds, longest 6). 0 rigid bodies.');
    expect(screen.getByText(/\(default\)/)).toBeTruthy();
    expect(screen.getByText(/\(a decision is open\)/)).toBeTruthy();
  });

  it('turns a slot into a button that goes to its control', () => {
    const onSlot = vi.fn();
    render(<FlexHeadline tokens={TOKENS} onSlot={onSlot} />);
    fireEvent.click(screen.getByRole('button', { name: /3 need your decision/ }));
    expect(onSlot).toHaveBeenCalledWith({ step: 'flexibility', field: 'decisions' });
  });

  it('marks an open decision with a shape as well as the wavy underline', () => {
    const { container } = render(<FlexHeadline tokens={TOKENS} />);
    expect(container.querySelector('[data-status="decision"] svg[data-kind="decision"]')).not.toBeNull();
  });

  it('shows the stamp only for a rigid-body choice', () => {
    const { container, rerender } = render(<FlexHeadline tokens={TOKENS} />);
    expect(container.querySelector('[data-stamp="rigid_body"]')).toBeNull();
    rerender(<FlexHeadline tokens={TOKENS} stamp />);
    expect(container.querySelector('[data-stamp="rigid_body"]')).not.toBeNull();
  });

  it('states the protein and the starting shape from what the plan carries', () => {
    render(<FlexHeadline tokens={TOKENS} protein={['The protein is held rigid.', 'The protein is held rigid.']} shape={{ kind: 'rebuild_all', seed: 42 }} />);
    const facts = document.querySelector('[data-headline-facts]')!;
    expect(facts.textContent).toContain('Protein: The protein is held rigid.');
    expect(facts.textContent).toContain('Starting shape: built by Ligandry for every molecule with seed 42');
    expect(facts.textContent?.match(/held rigid/g)).toHaveLength(1);
  });

  it('says Updating while a new plan is computed, instead of presenting a stale number as final', () => {
    render(<FlexHeadline tokens={TOKENS} updating />);
    expect(screen.getByText('Updating')).toBeTruthy();
    expect(document.querySelector('[data-flex-headline]')!.getAttribute('aria-busy')).toBe('true');
  });
});
