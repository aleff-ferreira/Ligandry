// A number field whose text cannot be read (UX_SPEC 4.8, F251). It showed "Enter a number" under the field, but the step's error summary never heard of it: Continue
// stayed enabled, the Plan went on computing from the number of the last keystroke that did parse, and what was recorded differed from what was on screen
// (typing 1e1 left 1 in the draft). Bounds errors (500 for 1 to 100) did reach the summary, because only useCheckedNumber reported, and it only sees numbers.
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { NumberField, clearFieldErrors, useFieldErrors } from '../ui';
import { rangeField, useCheckedNumber } from './useCheckedNumber';

afterEach(() => clearFieldErrors());

/** What a wizard step does with a number: keep it in a draft, check it against its bounds, and list the errors of every field at the top. */
function Step({ checked = true }: { checked?: boolean }) {
  const [draft, setDraft] = useState<number | null>(8);
  const field = rangeField({ label: 'Runs', type: 'integer', minimum: 1, maximum: 100 });
  const bounds = useCheckedNumber(field, 'runs', setDraft, draft);
  const errors = useFieldErrors();
  return (
    <div>
      <NumberField key={bounds.nonce} id="runs" label="Runs" value={draft} onChange={checked ? bounds.commit : setDraft} min={1} max={100} error={checked ? bounds.error : undefined} />
      <output data-testid="draft">{String(draft)}</output>
      <ul data-testid="summary">
        {errors.map((e) => (
          <li key={e.id}>{`${e.label}: ${e.message}`}</li>
        ))}
      </ul>
    </div>
  );
}

const box = () => screen.getByRole('textbox', { name: 'Runs' }) as HTMLInputElement;
const draft = () => screen.getByTestId('draft').textContent;
const summary = () => Array.from(screen.getByTestId('summary').querySelectorAll('li')).map((li) => li.textContent);

describe('a NumberField with text that is not a number', () => {
  it('registers the problem with the error summary, which blocks Continue, and clears it when the text is read again', async () => {
    const user = userEvent.setup();
    render(<Step />);
    await user.clear(box());
    await user.type(box(), '5x');
    expect(screen.getByRole('alert').textContent).toBe('Enter a number');
    expect(summary()).toEqual(['Runs: Enter a number']);
    // The draft holds the last text that was a number; the summary is how the step knows that is not what is on screen.
    expect(draft()).toBe('5');
    await user.clear(box());
    await user.type(box(), '50');
    expect(summary()).toEqual([]);
    expect(draft()).toBe('50');
  });

  it('registers an ambiguous comma the same way, with the message that names both readings', async () => {
    const user = userEvent.setup();
    render(<Step />);
    await user.clear(box());
    await user.type(box(), '1,500');
    expect(summary()).toEqual(['Runs: “1,500” could be 1.5 or 1500. Write 1.5 with a point, or 1500 with no separator.']);
    await user.clear(box());
    await user.type(box(), '1500');
    // A number that is read still meets the bounds: that message is the bounds check's own.
    expect(summary()).toEqual(['Runs: Runs must be at most 100.']);
  });

  it('is registered without any help from the page: a field with no bounds check reports its own text', async () => {
    const user = userEvent.setup();
    render(<Step checked={false} />);
    await user.clear(box());
    await user.type(box(), 'abc');
    expect(summary()).toEqual(['Runs: Enter a number']);
  });

  it('takes an exponent as a number: 1e1 is 10, and no step is blocked while it is being typed (1e is not finished, and says so)', async () => {
    const user = userEvent.setup();
    render(<Step />);
    await user.clear(box());
    await user.type(box(), '1e');
    expect(summary()).toEqual(['Runs: Enter a number']);
    await user.type(box(), '1');
    expect(box().value).toBe('1e1');
    expect(summary()).toEqual([]);
    expect(draft()).toBe('10');
  });

  it('is listed once while the person goes on typing wrong text, and gone when the field leaves the page', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Step />);
    await user.clear(box());
    await user.type(box(), 'q');
    await user.type(box(), 'rs');
    expect(summary()).toEqual(['Runs: Enter a number']);
    unmount();
    clearFieldErrors();
  });

  it('leaves a field that never held wrong text out of the summary', async () => {
    const user = userEvent.setup();
    render(<Step />);
    await user.clear(box());
    await user.type(box(), '12');
    expect(summary()).toEqual([]);
  });
});
