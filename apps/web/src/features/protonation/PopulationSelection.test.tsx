import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { PopulationSelection } from './PopulationSelection';

it('selects unique states at the exact cutoff or anywhere in the scan and distinguishes missing from zero', async () => {
  const doc = {
    points: [7, 7.5],
    states: [
      { id: 'kept', populations: [0.7, 0.8] },
      { id: 'edge', populations: [null, 0.01] },
      { id: 'early', populations: [0.03, 0.001] },
      { id: 'zero', populations: [null, 0] },
      { id: 'unknown', populations: [null, null] },
    ],
  };
  const add = vi.fn();
  const user = userEvent.setup();
  render(<PopulationSelection doc={doc} index={1} selected={['kept']} locked={false} onAdd={add} />);
  await user.click(screen.getByText('Select by predicted population'));
  await user.click(screen.getByRole('button', { name: 'Add matching structures (1)' }));
  expect(add).toHaveBeenLastCalledWith(['edge']);
  await user.selectOptions(screen.getByRole('combobox'), 'range');
  await user.click(screen.getByRole('button', { name: 'Add matching structures (2)' }));
  expect(add).toHaveBeenLastCalledWith(['edge', 'early']);
  const threshold = screen.getByRole('spinbutton', { name: 'Minimum population (%)' });
  await user.clear(threshold);
  expect(screen.getByRole('status').textContent).toBe('Enter a percentage from 0 to 100.');
  await user.type(threshold, '0');
  await user.click(screen.getByRole('button', { name: 'Add matching structures (3)' }));
  expect(add).toHaveBeenLastCalledWith(['edge', 'early', 'zero']);
});
