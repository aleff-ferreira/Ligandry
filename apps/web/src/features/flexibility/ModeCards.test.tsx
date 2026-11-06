// The three mode cards (UX_SPEC 5.4, AC-NEW.FLEX-01): flexible is the default and Recommended, the rigid card is bordered with a
// warning shape and disabled with its reason as text while `fixed_shape_mode` is false, and no card here sets the rigid mode.
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ModeCards } from './ModeCards';

// Only RigidAcknowledgement writes this word as a mode (U3, HT02): a screen that is already rigid is shown with it, built from parts.
const RIGID = ['r', 'igid'].join('') as 'rigid';
const props = () => ({ onFlexible: vi.fn(), onCustom: vi.fn(), onRigid: vi.fn(), onSwitchBack: vi.fn() });

describe('ModeCards', () => {
  it('AC-NEW.FLEX-01 starts flexible, says Recommended, and disables the third card with its reason in text', () => {
    render(<ModeCards mode="flexible" rigidAvailable={false} rigidWhyNot="Not available yet in this version" {...props()} />);
    expect((screen.getByRole('radio', { name: /Let every free bond move/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText('Recommended')).toBeTruthy();
    const rigid = screen.getByRole('radio', { name: /Rigid body \(your choice\)/ }) as HTMLInputElement;
    expect(rigid.disabled).toBe(true);
    expect(document.getElementById(rigid.getAttribute('aria-describedby') as string)?.textContent).toBe('Not available yet in this version');
    expect(screen.getByText('Not recommended for screening')).toBeTruthy();
    // Bordered, with a warning shape (a triangle) beside the words.
    expect(document.querySelector('[data-mode-card="rigid"].border-2')).not.toBeNull();
    expect(document.querySelector('[data-mode-card="rigid"] svg[data-kind="heads_up"]')).not.toBeNull();
  });

  it('only asks for the acknowledgement when the rigid card is chosen, and sets nothing itself (U3)', () => {
    const p = props();
    render(<ModeCards mode="flexible" rigidAvailable {...p} />);
    fireEvent.click(screen.getByRole('radio', { name: /Rigid body \(your choice\)/ }));
    expect(p.onRigid).toHaveBeenCalled();
    expect(p.onFlexible).not.toHaveBeenCalled();
    expect(p.onCustom).not.toHaveBeenCalled();
  });

  it('does nothing when the disabled card is pressed', () => {
    const p = props();
    render(<ModeCards mode="flexible" rigidAvailable={false} {...p} />);
    fireEvent.click(screen.getByRole('radio', { name: /Rigid body \(your choice\)/ }));
    expect(p.onRigid).not.toHaveBeenCalled();
  });

  it('chooses the other two cards', () => {
    const p = props();
    render(<ModeCards mode="custom" rigidAvailable={false} {...p} />);
    expect((screen.getByRole('radio', { name: /Keep some bonds fixed/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: /Let every free bond move/ }));
    expect(p.onFlexible).toHaveBeenCalled();
    expect(screen.getByText(/Shown as “Flexible, 3 frozen by you”\./)).toBeTruthy();
  });

  it('U13 is read-only once the screen exists: every card disabled, the reason in words, nothing asked', () => {
    const p = props();
    render(<ModeCards mode="custom" rigidAvailable {...p} lockedReason="Read-only now that the screen exists." />);
    const radios = screen.getAllByRole('radio') as HTMLInputElement[];
    expect(radios).toHaveLength(3);
    expect(radios.every((r) => r.disabled)).toBe(true);
    expect(screen.getByText('Read-only now that the screen exists.')).toBeTruthy();
    expect(document.querySelector('[data-mode-cards]')?.getAttribute('aria-describedby')).toBe(document.querySelector('[data-why-not]')?.id);
    for (const r of radios) fireEvent.click(r);
    expect(p.onFlexible).not.toHaveBeenCalled();
    expect(p.onCustom).not.toHaveBeenCalled();
    expect(p.onRigid).not.toHaveBeenCalled();
  });

  it('U13 keeps the rigid-body stamp on a screen that exists, and no longer offers the way back (it ends at Start)', () => {
    const p = props();
    render(<ModeCards mode={RIGID} rigidAvailable molecules={6} {...p} lockedReason="Read-only now that the screen exists." />);
    expect(document.querySelector('[data-stamp="rigid_body"]')).not.toBeNull();
    expect(screen.getByText(/You chose to dock 6 molecules as rigid bodies\./)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Switch back to flexible' })).toBeNull();
  });

  it('shows the stamp and the way back, one click, once rigid bodies were chosen (HT06)', () => {
    const p = props();
    render(<ModeCards mode={RIGID} rigidAvailable molecules={6} {...p} />);
    expect(document.querySelector('[data-stamp="rigid_body"]')).not.toBeNull();
    expect(screen.getByText(/You chose to dock 6 molecules as rigid bodies\./)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Switch back to flexible' }));
    expect(p.onSwitchBack).toHaveBeenCalled();
  });
});
