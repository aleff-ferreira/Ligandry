import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Sentence } from './Sentence';
import { planFixtures as f } from './index';

// The Sentence (UX_SPEC 2.8): golden text, the underline that carries the clause status, and the words that repeat it.

describe('Sentence', () => {
  it('prints the specification example as one sentence, word for word', () => {
    render(<Sentence tokens={f.sentenceTokens()} />);
    const text = document.querySelector('[data-sentence]')?.textContent ?? '';
    // The slots add their status in words for assistive technology; the sentence itself is what the server wrote.
    const spoken = text.replace(/default|chosen by you|a Decision is open/g, '');
    expect(spoken).toBe('Docking 1,198 molecules (all free to bend: median 7 free bonds, longest 31) into the pocket of chains A and B of tr.pdb (30.0 × 26.3 × 26.3 Å at 58.99, 58.47, 49.19) with AutoDock-GPU (Balanced) and GNINA (re-scoring). The protein is held rigid. Seed 8415.');
  });

  it('links only the slots, and gives each its status as underline and as words', () => {
    render(<Sentence tokens={f.sentenceTokens()} />);
    const links = screen.getAllByRole('link');
    expect(links.map((l) => l.getAttribute('data-slot-status'))).toEqual(['default', 'chosen', 'chosen', 'chosen', 'default']);
    expect(links[0]?.className).toContain('decoration-dotted');
    expect(links[1]?.className).toContain('decoration-solid');
    // The accessible description repeats the status in words.
    const first = links[0] as HTMLElement;
    const described = document.getElementById(first.getAttribute('aria-describedby') ?? '');
    expect(described?.textContent).toBe('default');
    const second = links[1] as HTMLElement;
    expect(document.getElementById(second.getAttribute('aria-describedby') ?? '')?.textContent).toBe('chosen by you');
  });

  it('draws an open Decision as a wavy underline with a triangle and says so in words', () => {
    const tokens = [
      { text: 'Docking ', status: null, ref: null },
      { text: '3 molecules', status: 'decision' as const, ref: { step: 'flexibility' as const, field: 'over_limit' } },
      { text: '.', status: null, ref: null },
    ];
    render(<Sentence tokens={tokens} />);
    const link = screen.getByRole('link');
    expect(link.className).toContain('decoration-wavy');
    expect(link.querySelector('svg')).not.toBeNull();
    expect(document.getElementById(link.getAttribute('aria-describedby') ?? '')?.textContent).toBe('a Decision is open');
  });

  it('sends a clicked slot to the page, with its step and field, instead of following the link', async () => {
    const onSlot = vi.fn();
    render(<Sentence tokens={f.sentenceTokens()} onSlot={onSlot} />);
    await userEvent.click(screen.getByRole('link', { name: /AutoDock-GPU \(Balanced\)/ }));
    expect(onSlot).toHaveBeenCalledWith({ step: 'engines', field: 'autodock-gpu' });
  });

  it('is reachable by keyboard: a slot is a link with an href to its step', () => {
    render(<Sentence tokens={f.sentenceTokens()} />);
    expect(screen.getByRole('link', { name: /tr\.pdb/ }).getAttribute('href')).toBe('/screens/new/target#receptor');
  });

  it('shows Updating on the slots of the steps being recomputed, and only on those', () => {
    render(<Sentence tokens={f.sentenceTokens()} updating={['engines']} />);
    const engineSlots = document.querySelectorAll('[data-slot-step="engines"]');
    expect(engineSlots.length).toBe(3);
    for (const slot of engineSlots) {
      expect(slot.getAttribute('aria-busy')).toBe('true');
      expect(within(slot as HTMLElement).getByText('Updating')).not.toBeNull();
    }
    expect(document.querySelector('[data-slot-step="molecules"]')?.getAttribute('aria-busy')).toBeNull();
  });
});
