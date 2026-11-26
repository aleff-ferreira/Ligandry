import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DecisionCard } from './DecisionCard';
import type { Decision } from './decisionTypes';

// The kept-zinc Decision of ligandry/plan/decisions.py (`metal_model`), as the server sends it when AutoDock-GPU is the second engine of a draft
// and the box holds a zinc that the engine would score as a plain ion. The card is the generic one: nothing is preselected, the safe answer is
// recommended, and choosing "leave the engine out" patches the draft by the engine's index.
const metalModel = (overrides: Partial<Decision> = {}): Decision => ({
  id: 'metal_model:autodock-gpu',
  kind: 'metal_model',
  question:
    '2 zinc ions lie in or within 3 Å of the box, and AutoDock-GPU would score them as a plain ion. The zinc model made for AutoDock (AutoDock4Zn: TZ pseudo-atoms on the zinc, with their own maps) is not part of this preparation. To use it, supply a PDBQT that has the TZ atoms on the Target step and its maps on the Engines step. What should happen?',
  required: true,
  options: [
    {
      id: 'leave_engine_out',
      label: 'Leave AutoDock-GPU out of this screen',
      consequence: 'Nothing is scored with a zinc model that is missing. The other engines in the plan still run.',
      recommended: true,
      patch: [{ op: 'replace', path: '/engines/1/use', value: false }],
      needs_ack: false,
      policy_answerable: false,
    },
    {
      id: 'dock_plain_ion',
      label: 'Dock with AutoDock-GPU anyway, with the zinc as a plain ion',
      consequence: 'Poses near the zinc are scored by charge alone: no coordination geometry, and almost no cost for carbon atoms touching it.',
      recommended: false,
      patch: [{ op: 'add', path: '/decisions/metal_model:autodock-gpu', value: { option: 'dock_plain_ion' } }],
      needs_ack: false,
      policy_answerable: false,
    },
  ],
  affects: { ligands: 0, engines: ['autodock-gpu'], ligand_names: null },
  step: 'engines',
  answered_by: null,
  ...overrides,
});

describe('the kept-zinc Decision', () => {
  it('asks the question as a group of two radios with nothing chosen, and recommends the safe answer without choosing it', () => {
    render(<DecisionCard decision={metalModel()} onAnswer={vi.fn()} engineName={() => 'AutoDock-GPU'} />);
    const group = screen.getByRole('group', { name: /2 zinc ions lie in or within 3 Å of the box/ });
    expect(group.tagName).toBe('FIELDSET');
    const radios = screen.getAllByRole('radio') as HTMLInputElement[];
    expect(radios).toHaveLength(2);
    expect(radios.some((r) => r.checked)).toBe(false);
    expect(screen.getByText('Recommended')).not.toBeNull();
    expect(screen.getByRole('button', { name: /Use this: Leave AutoDock-GPU out of this screen/ })).not.toBeNull();
  });

  it('answers with the option the person chose, whose patch switches the engine off by its index in the draft', async () => {
    const onAnswer = vi.fn();
    render(<DecisionCard decision={metalModel()} onAnswer={onAnswer} />);
    await userEvent.click(screen.getByRole('radio', { name: /Leave AutoDock-GPU out of this screen/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Apply: Leave AutoDock-GPU out of this screen' }));
    expect(onAnswer).toHaveBeenCalledTimes(1);
    expect(onAnswer.mock.calls[0]?.[1].patch).toEqual([{ op: 'replace', path: '/engines/1/use', value: false }]);
  });

  it('offers no Policy for it and no acknowledgement, because neither can answer it', () => {
    render(<DecisionCard decision={metalModel()} onAnswer={vi.fn()} policiesHref="/settings/policies" />);
    expect(screen.queryByText(/policy/i)).toBeNull();
    expect(metalModel().options.some((o) => o.needs_ack || o.policy_answerable)).toBe(false);
  });

  it('stays visible once answered, with the option the person gave', () => {
    const answered = metalModel({ answered_by: { option: 'dock_plain_ion', at: '2026-11-26T09:00:00Z', policy: null, reason: null } });
    render(<DecisionCard decision={answered} onAnswer={vi.fn()} />);
    expect(screen.getByText('Dock with AutoDock-GPU anyway, with the zinc as a plain ion')).not.toBeNull();
  });
});
