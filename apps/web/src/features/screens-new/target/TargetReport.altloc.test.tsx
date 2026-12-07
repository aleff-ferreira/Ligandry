// F229: the Target step on a structure with alternate positions, built from a real server document (the same one for every test here): the person
// sees how many atoms are affected, can choose the conformer, and the control follows the policy the server holds.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { planFixtures as f } from '../../../shared/plan';
import { TooltipProvider } from '../../../shared/ui';
import { TargetReport } from './TargetReport';
import { normalizeReceptor } from './model';

function mount(overrides: Record<string, unknown> = {}, onPatchChoices = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <TooltipProvider>
        <TargetReport receptor={normalizeReceptor(f.receptorDoc(overrides))} onPatchChoices={onPatchChoices} onPrepare={vi.fn()} preparing={false} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const field = view.container.querySelector('[data-plan-field="target:altloc"]') as HTMLElement;
  return { ...view, field, onPatchChoices };
}

describe('TargetReport: alternate positions (UX_SPEC 4.1)', () => {
  it('offers the choice for a structure that has alternate positions, and never says there are none', () => {
    const { field } = mount();
    const select = screen.getByLabelText('Alternate positions') as HTMLSelectElement;
    expect(select.tagName).toBe('SELECT');
    expect(select.value).toBe('highest_occupancy');
    expect([...select.options].map((o) => o.textContent)).toEqual(['Highest occupancy (A when equal)', 'Conformer A', 'Conformer B']);
    expect(field.textContent).toContain('2 atoms have alternate positions');
    expect(field.textContent).not.toContain('None.');
  });

  it('writes the choice as a receptor choice: PATCH {altloc: "B"}', () => {
    const { onPatchChoices } = mount();
    fireEvent.change(screen.getByLabelText('Alternate positions'), { target: { value: 'B' } });
    expect(onPatchChoices).toHaveBeenCalledWith({ altloc: 'B' });
  });

  it('shows the policy the server holds, in words, not its code', () => {
    const { field } = mount({ altlocs: { atoms: 2, policy: 'B', near_pocket: null, labels: ['A', 'B'] } });
    expect((screen.getByLabelText('Alternate positions') as HTMLSelectElement).value).toBe('B');
    expect(field.textContent).toContain('Choice: Conformer B.');
    expect(field.textContent).not.toContain('highest_occupancy');
  });

  it('says the default in words too', () => {
    const { field } = mount();
    expect(field.textContent).toContain('Choice: Highest occupancy (A when equal).');
  });

  it('offers every position that is in the file, not only A and B', () => {
    mount({ altlocs: { atoms: 5, policy: 'highest_occupancy', near_pocket: null, labels: ['A', 'B', 'C'] } });
    const select = screen.getByLabelText('Alternate positions') as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(['highest_occupancy', 'A', 'B', 'C']);
    expect(select.options[3]?.textContent).toBe('Conformer C');
  });

  it('says there are none, and offers no control, for a structure without alternate positions', () => {
    const { field } = mount({ altlocs: { atoms: 0, policy: 'highest_occupancy', near_pocket: null, labels: [] } });
    expect(screen.queryByLabelText('Alternate positions')).toBeNull();
    expect(field.textContent).toContain('None.');
  });
});
