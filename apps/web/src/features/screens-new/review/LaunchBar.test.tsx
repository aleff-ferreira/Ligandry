import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { unexplainedDisabledControls } from '../../../shared/plan';
import { LaunchButton, REASONS_ID } from './LaunchBar';
import type { Launch, LaunchState } from './launch';

// The launch bar of NEW.REVIEW (UX_SPEC 4.6): five states, and in every one the button says why it cannot be pressed, in text.

const launch = (state: LaunchState, label: string): Launch => ({ state, label, reasons: [] });

describe('AC-NEW.REVIEW-01: the launch button is one button whose label names the consequence', () => {
  it('starts the screen when it is ready, and when some molecules will be skipped', async () => {
    const onStart = vi.fn();
    const { rerender } = render(<LaunchButton launch={launch('ready', 'Start screening 1,198 molecules')} onStart={onStart} onBlocked={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: 'Start screening 1,198 molecules' }));
    rerender(<LaunchButton launch={launch('ready_skips', 'Start screening 1,198 molecules (3 will be skipped for AutoDock-GPU)')} onStart={onStart} onBlocked={vi.fn()} />);
    await userEvent.click(screen.getByRole('button', { name: /3 will be skipped for AutoDock-GPU/ }));
    expect(onStart).toHaveBeenCalledTimes(2);
  });
});

describe('AC-NEW-04: in every state the launch button that cannot be pressed says why, in text', () => {
  it('blocked: announced as unavailable, still focusable, pressing it goes to the first thing that blocks Start, and the reasons beside it describe it', async () => {
    const onStart = vi.fn();
    const onBlocked = vi.fn();
    render(
      <>
        <LaunchButton launch={launch('blocked', 'Start blocked: 1 decision to make')} onStart={onStart} onBlocked={onBlocked} />
        <ul id={REASONS_ID}>
          <li>1 decision to make</li>
        </ul>
      </>,
    );
    const button = screen.getByRole('button', { name: 'Start blocked: 1 decision to make' }) as HTMLButtonElement;
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.disabled).toBe(false);
    expect(button.getAttribute('aria-describedby')).toBe(REASONS_ID);
    button.focus();
    expect(document.activeElement).toBe(button);
    await userEvent.keyboard('{Enter}');
    expect(onBlocked).toHaveBeenCalledTimes(1);
    expect(onStart).not.toHaveBeenCalled();
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });

  it('blocked, with no reasons list beside it, is found by the check (the check can fail)', () => {
    render(<LaunchButton launch={launch('blocked', 'Start blocked: 1 decision to make')} onStart={vi.fn()} onBlocked={vi.fn()} />);
    expect(unexplainedDisabledControls(document.body)).toEqual(['button "Start blocked: 1 decision to make"']);
  });

  it.each<[LaunchState, string, string]>([
    ['computing', 'Checking the plan...', 'The plan is being checked again after your last change.'],
    ['stale', 'The plan changed. Read what changed first', 'Read what changed below, then confirm it.'],
    ['starting', 'Starting...', 'Ligandry is starting the screen.'],
  ])('%s: disabled, with the reason next to the button', (state, label, reason) => {
    render(<LaunchButton launch={launch(state, label)} onStart={vi.fn()} onBlocked={vi.fn()} />);
    const button = screen.getByRole('button', { name: label }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const why = document.getElementById(button.getAttribute('aria-describedby') ?? '');
    expect(why?.textContent).toBe(reason);
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });
});
