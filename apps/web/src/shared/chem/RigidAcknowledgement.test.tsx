// RigidAcknowledgement (UX_SPEC 5.4, FX-2, U3): the final copy, the safe button as the default, the dangerous button held
// back until the box is ticked and saying why, and a record that only this component can produce.
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { RigidAcknowledgement } from './RigidAcknowledgement';

function open(props: Partial<React.ComponentProps<typeof RigidAcknowledgement>> = {}) {
  const onAcknowledge = vi.fn();
  const onOpenChange = vi.fn();
  render(<RigidAcknowledgement open onOpenChange={onOpenChange} molecules={6} onAcknowledge={onAcknowledge} {...props} />);
  return { onAcknowledge, onOpenChange };
}

describe('RigidAcknowledgement', () => {
  it('asks the question and says what rigid means, in the owner\'s own terms (final copy of 5.4)', () => {
    open();
    expect(screen.getByRole('dialog', { name: 'Dock 6 molecules as rigid bodies?' })).toBeTruthy();
    expect(screen.getByText(/Each molecule will be docked as one fixed piece, in the shape it has in the starting 3D\./)).toBeTruthy();
    expect(screen.getByText(/AutoDock's torsional term will be 0/)).toBeTruthy();
    expect(screen.getByText(/the tag “Rigid body \(your choice\)”/)).toBeTruthy();
    expect(screen.getByText('This suits fragments and molecules you have already placed. For flexible molecules it answers a different, easier question.')).toBeTruthy();
    expect(screen.getByLabelText('Reason (saved with the screen, optional)')).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'I understand that scores from this screen are not comparable with flexible screens.' })).toBeTruthy();
  });

  it('puts the focus on the safe button, so Enter can never confirm a rigid body', async () => {
    const { onAcknowledge } = open();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep bonds free (recommended)' })));
    expect(onAcknowledge).not.toHaveBeenCalled();
  });

  it('keeps the dangerous button disabled until the box is ticked, and says why in text', async () => {
    const user = userEvent.setup();
    const { onAcknowledge } = open();
    const confirm = screen.getByRole('button', { name: 'Dock 6 molecules as rigid bodies' });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Tick the box above to confirm you understand.')).toBeTruthy();
    await user.click(confirm);
    expect(onAcknowledge).not.toHaveBeenCalled();
    await user.click(screen.getByRole('checkbox'));
    expect((screen.getByRole('button', { name: 'Dock 6 molecules as rigid bodies' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('records the acknowledgement {ack, at, molecules, text_version, reason} and the patch only after the box and the click', async () => {
    const user = userEvent.setup();
    const { onAcknowledge, onOpenChange } = open();
    await user.type(screen.getByLabelText('Reason (saved with the screen, optional)'), '  fragments already placed  ');
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Dock 6 molecules as rigid bodies' }));
    expect(onAcknowledge).toHaveBeenCalledTimes(1);
    const result = onAcknowledge.mock.calls[0]![0];
    expect(result.ack).toEqual({ ack: 'user', at: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/), molecules: 6, text_version: '1', reason: 'fragments already placed' });
    expect(result.patch).toEqual({ mode: result.patch.mode, ack: result.ack });
    expect(result.patch.mode).toBe(['r', 'igid'].join(''));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('records no reason as null, not as an empty string', async () => {
    const user = userEvent.setup();
    const { onAcknowledge } = open();
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Dock 6 molecules as rigid bodies' }));
    expect(onAcknowledge.mock.calls[0]![0].ack.reason).toBeNull();
  });

  it('closes with Escape and with the safe button, and sets nothing', async () => {
    const user = userEvent.setup();
    const { onAcknowledge, onOpenChange } = open();
    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
    onOpenChange.mockClear();
    await user.click(screen.getByRole('button', { name: 'Keep bonds free (recommended)' }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onAcknowledge).not.toHaveBeenCalled();
  });

  it('speaks of one molecule in the singular and names it for a per-molecule choice', async () => {
    const user = userEvent.setup();
    const { onAcknowledge } = open({ molecules: 1, scope: { kind: 'molecule', name: 'adamantane' } });
    expect(screen.getByRole('dialog', { name: 'Dock 1 molecule as a rigid body?' })).toBeTruthy();
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Dock 1 molecule as a rigid body' }));
    const patch = onAcknowledge.mock.calls[0]![0].patch;
    expect(patch.mode).toBeUndefined();
    expect(Object.keys(patch.ligands)).toEqual(['adamantane']);
  });

  it('forgets a tick when it is closed and opened again', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<RigidAcknowledgement open onOpenChange={() => undefined} molecules={2} onAcknowledge={() => undefined} />);
    await user.click(screen.getByRole('checkbox'));
    rerender(<RigidAcknowledgement open={false} onOpenChange={() => undefined} molecules={2} onAcknowledge={() => undefined} />);
    rerender(<RigidAcknowledgement open onOpenChange={() => undefined} molecules={2} onAcknowledge={() => undefined} />);
    expect((screen.getByRole('checkbox') as HTMLElement).getAttribute('aria-checked')).toBe('false');
  });
});
