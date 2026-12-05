import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { NumberField, ResidueInput, SeedInput, TermHelp, TextField, parseResidues } from './inputs';

// A field that shows a number follows the value when it changes from outside (a Reset, an Undo, a fix), and leaves the typed text alone while the value does not.
// A development build renders every component twice (StrictMode): the field must not depend on anything written while rendering.

const field = (value: number | null, onChange = vi.fn()) => (
  <StrictMode>
    <NumberField label="Runs" value={value} onChange={onChange} decimals={0} />
  </StrictMode>
);
const input = () => screen.getByRole('textbox', { name: 'Runs' }) as HTMLInputElement;

describe('NumberField follows an outside change', () => {
  it('shows each new value the parent gives it, including a change back to a value it had before, when React renders twice', () => {
    const { rerender } = render(field(5));
    expect(input().value).toBe('5');
    rerender(field(9));
    expect(input().value).toBe('9');
    rerender(field(5));
    expect(input().value).toBe('5');
    rerender(field(null));
    expect(input().value).toBe('');
    rerender(field(1000));
    expect(input().value).toBe('1000');
  });

  it('keeps what is typed while the value does not change, and shows the value again when it does', async () => {
    const onChange = vi.fn();
    const { rerender } = render(field(5, onChange));
    await userEvent.clear(input());
    await userEvent.type(input(), '12');
    expect(onChange).toHaveBeenLastCalledWith(12);
    // The parent refused the value and kept 5 (an invalid value waits in the field): the typed text stays.
    rerender(field(5, onChange));
    expect(input().value).toBe('12');
    // An outside change (Reset to 50) is shown, replacing what was typed.
    rerender(field(50, onChange));
    expect(input().value).toBe('50');
  });

  it('clears its message about text that is not a number when the value changes from outside', async () => {
    const { rerender } = render(field(5));
    await userEvent.clear(input());
    await userEvent.type(input(), 'x');
    expect(screen.getByText('Enter a number')).not.toBeNull();
    rerender(field(7));
    expect(screen.queryByText('Enter a number')).toBeNull();
    expect(input().value).toBe('7');
  });
});

describe('SeedInput follows an outside change', () => {
  it('shows the seed the parent re-rolls to, when React renders twice', () => {
    const { rerender } = render(
      <StrictMode>
        <SeedInput value={8415} typed={false} onChange={vi.fn()} />
      </StrictMode>,
    );
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('8415');
    rerender(
      <StrictMode>
        <SeedInput value={123} typed onChange={vi.fn()} />
      </StrictMode>,
    );
    expect((screen.getByRole('textbox') as HTMLInputElement).value).toBe('123');
  });
});

describe('a glossary term beside a label', () => {
  it('adds a help button that explains the term in one plain sentence, only for a term the catalogue has', async () => {
    const { rerender } = render(<NumberField label="Padding" term="padding" value={4} onChange={vi.fn()} />);
    // The help card opens on hover and on focus (9.1), after a short delay.
    screen.getByRole('button', { name: 'Explain Padding' }).focus();
    expect(await screen.findByText(/Space added around the picked molecule or residues/)).not.toBeNull();
    rerender(<NumberField label="Padding" term="no_such_term" value={4} onChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: /^Explain/ })).toBeNull();
  });
});

// A parent that keeps the value the field hands it (what every page does), and can change it from outside (a Reset, an Undo, a fix).
function Echo({ initial, decimals, expose }: { initial: number | null; decimals: number; expose?: (set: (v: number | null) => void) => void }) {
  const [value, setValue] = useState<number | null>(initial);
  expose?.(setValue);
  return (
    <StrictMode>
      <NumberField label="Runs" value={value} onChange={setValue} decimals={decimals} />
    </StrictMode>
  );
}

describe('NumberField never rewrites what the person is typing', () => {
  it('keeps the digits typed beyond the decimals it shows, until the value changes from outside', async () => {
    let set: (v: number | null) => void = () => undefined;
    render(<Echo initial={4} decimals={1} expose={(f) => (set = f)} />);
    await userEvent.clear(input());
    await userEvent.type(input(), '12.25');
    // The field shows one decimal, the person typed two: their text stays under their fingers (the range check speaks to the value, not to a rewritten text).
    expect(input().value).toBe('12.25');
    // An outside change (a Reset) is shown at once, in the decimals the field shows.
    act(() => set(4));
    expect(input().value).toBe('4.0');
    // And the same value reached again from outside, after the person typed something else, is shown too (an Undo).
    await userEvent.clear(input());
    await userEvent.type(input(), '7');
    expect(input().value).toBe('7');
    act(() => set(4));
    expect(input().value).toBe('4.0');
    act(() => set(7));
    expect(input().value).toBe('7.0');
  });

  it('takes the text from the value when the person is not editing: a first render, a Reset, an Undo, with React rendering twice', () => {
    let set: (v: number | null) => void = () => undefined;
    render(<Echo initial={50} decimals={0} expose={(f) => (set = f)} />);
    expect(input().value).toBe('50');
    for (const v of [80, 50, 80, null, 80]) {
      act(() => set(v));
      expect(input().value).toBe(v === null ? '' : String(v));
    }
  });
});

// F239: a decimal comma (0,375 in Brazil, Germany, France) used to lose its comma and become a number a thousand times larger, with no message.
describe('NumberField and a comma in the number', () => {
  const setup = (props: Partial<Parameters<typeof NumberField>[0]> = {}) => {
    const onChange = vi.fn();
    render(<NumberField label="Spacing" value={null} onChange={onChange} decimals={3} {...props} />);
    return { onChange, box: screen.getByRole('textbox', { name: 'Spacing' }) as HTMLInputElement };
  };

  it('reads a decimal comma as the decimal mark: 0,375 is 0.375, and says how it was read', async () => {
    const { onChange, box } = setup();
    await userEvent.type(box, '0,375');
    expect(onChange).toHaveBeenLastCalledWith(0.375);
    expect(onChange).not.toHaveBeenCalledWith(375);
    expect(box.value).toBe('0,375');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Read as 0.375')).not.toBeNull();
  });

  it.each([
    ['2,5', 2.5],
    ['1,5', 1.5],
    ['12,34', 12.34],
    ['-0,5', -0.5],
  ])('reads %s as %s, not as the digits glued together', async (text, expected) => {
    const { onChange } = setup();
    await userEvent.type(screen.getByRole('textbox', { name: 'Spacing' }), text);
    expect(onChange).toHaveBeenLastCalledWith(expected);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('refuses a comma that could be a decimal mark or a thousands separator, names both readings and writes neither', async () => {
    const { onChange } = setup();
    await userEvent.type(screen.getByRole('textbox', { name: 'Spacing' }), '1,234');
    expect(screen.getByRole('alert').textContent).toBe('“1,234” could be 1.234 or 1234. Write 1.234 with a point, or 1234 with no separator.');
    expect(onChange).not.toHaveBeenCalledWith(1234);
    expect(onChange).not.toHaveBeenCalledWith(1.234);
    expect(screen.queryByText(/^Read as/)).toBeNull();
  });

  it('refuses a pasted 12,345 as a whole: nothing is written', async () => {
    const { onChange, box } = setup();
    box.focus();
    await userEvent.paste('12,345');
    expect(screen.getByRole('alert').textContent).toContain('could be 12.345 or 12345');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('reads a thousands separator only in exact groups, and says how it was read', async () => {
    const { onChange, box } = setup({ decimals: 0 });
    box.focus();
    await userEvent.paste('1,234,567');
    expect(onChange).toHaveBeenLastCalledWith(1234567);
    expect(screen.getByText('Read as 1234567')).not.toBeNull();
    await userEvent.clear(box);
    await userEvent.paste('1.234,5');
    expect(onChange).toHaveBeenLastCalledWith(1234.5);
  });

  it('says only that it is not a number when the commas fit no reading', async () => {
    const { onChange } = setup();
    await userEvent.type(screen.getByRole('textbox', { name: 'Spacing' }), '1,2,3');
    expect(screen.getByRole('alert').textContent).toBe('Enter a number');
    expect(onChange).toHaveBeenLastCalledWith(1.2);
  });

  it('takes a point at the end while the person is still typing: 5. is 5, and 2.25 arrives as typed', async () => {
    const { onChange, box } = setup();
    await userEvent.type(box, '2.');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(onChange).toHaveBeenLastCalledWith(2);
    await userEvent.type(box, '25');
    expect(onChange).toHaveBeenLastCalledWith(2.25);
    expect(box.value).toBe('2.25');
  });

  it('keeps the comma the person typed while the field echoes the value back, and shows the value in the interface notation when it changes from outside', async () => {
    let set: (v: number | null) => void = () => undefined;
    render(<Echo initial={null} decimals={3} expose={(f) => (set = f)} />);
    await userEvent.type(input(), '0,375');
    expect(input().value).toBe('0,375');
    act(() => set(0.5));
    expect(input().value).toBe('0.500');
    expect(screen.queryByText(/^Read as/)).toBeNull();
  });
});

// F245: the steppers added a binary float to a decimal one, so 0.7 + 0.1 became 0.7999999999999999 in the draft, the record and the engine file while the
// field showed 0.8; and an empty field started from 0 whatever the scale of the data.
describe('NumberField steppers', () => {
  const press = async (name: 'Increase' | 'Decrease', props: Partial<Parameters<typeof NumberField>[0]>) => {
    const onChange = vi.fn();
    render(<NumberField label="Value" value={0} onChange={onChange} {...props} />);
    await userEvent.click(screen.getByRole('button', { name }));
    return onChange;
  };

  it.each([
    [0.7, 0.1, 'Increase', 0.8],
    [0.3, 0.1, 'Decrease', 0.2],
    [0.2, 0.1, 'Increase', 0.3],
    [1.1, 0.1, 'Increase', 1.2],
    [0.375, 0.375, 'Increase', 0.75],
    [4.35, 0.05, 'Increase', 4.4],
    [0.6, 0.2, 'Decrease', 0.4],
    [-8.1, 0.1, 'Increase', -8],
    [5, 1, 'Increase', 6],
    [100, 25, 'Decrease', 75],
  ] as const)('writes the exact decimal: %s %s %s is %s, not a float with a tail', async (value, step, name, expected) => {
    const onChange = await press(name, { value, step });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]?.[0]).toBe(expected);
  });

  it('keeps the decimals the value already has when they are more than the step has', async () => {
    const onChange = await press('Increase', { value: 0.123456, step: 0.1, decimals: 6 });
    expect(onChange.mock.calls[0]?.[0]).toBe(0.223456);
  });

  it('does not write minus zero', async () => {
    const onChange = await press('Increase', { value: -0.1, step: 0.1 });
    expect(Object.is(onChange.mock.calls[0]?.[0], 0)).toBe(true);
  });

  it('stops at the bounds', async () => {
    expect((await press('Increase', { value: 0.95, step: 0.1, max: 1 })).mock.calls[0]?.[0]).toBe(1);
    cleanup();
    expect((await press('Decrease', { value: 0.05, step: 0.1, min: 0 })).mock.calls[0]?.[0]).toBe(0);
  });

  it('starts an empty field at the origin it is given, else at its minimum, else at zero', async () => {
    expect((await press('Increase', { value: null, step: 0.5, origin: -8.2 })).mock.calls[0]?.[0]).toBe(-7.7);
    cleanup();
    expect((await press('Decrease', { value: null, step: 0.5, origin: -8.2 })).mock.calls[0]?.[0]).toBe(-8.7);
    cleanup();
    expect((await press('Increase', { value: null, step: 0.5, min: 3 })).mock.calls[0]?.[0]).toBe(3.5);
    cleanup();
    expect((await press('Increase', { value: null, step: 0.5 })).mock.calls[0]?.[0]).toBe(0.5);
  });

  it('starts from the value when there is one, whatever the origin', async () => {
    expect((await press('Increase', { value: 2, step: 0.5, origin: -8.2 })).mock.calls[0]?.[0]).toBe(2.5);
  });
});

// F249: the Pocket step turns a residue list into a box. The browser only checks the syntax, and its check was stricter than the server's, so "Suggest box"
// stayed disabled, with a wrong message, for lists the server takes. The grammar is that of ligandry/pocket.py (`_RES_REF`): an optional chain of one or
// two characters, an optional three-letter residue name, a number, an optional range end and an optional insertion code.
describe('parseResidues mirrors the server grammar', () => {
  it.each([
    'A:461',
    'A:461, B:466',
    'A:10-20',
    '455',
    '12-20',
    'AA:12',
    'a:12',
    'A:ALA461',
    'ALA461',
    'A:461A',
    'A:-5',
    'A:-5--3',
    'A:12;B:3A',
    'A:461 B:466',
    'A:461,\nB:466',
  ])('accepts %j', (text) => {
    const { bad, tokens } = parseResidues(text);
    expect(bad).toBeNull();
    expect(tokens.length).toBeGreaterThan(0);
  });

  it('splits on commas, semicolons and spaces, and keeps each token as the server will read it', () => {
    expect(parseResidues('A:461, B:466;A:10-20  455').tokens).toEqual(['A:461', 'B:466', 'A:10-20', '455']);
    expect(parseResidues('').tokens).toEqual([]);
    expect(parseResidues('  ').bad).toBeNull();
  });

  it.each([
    ['A:', 'A:'],
    [':12', ':12'],
    ['A', 'A'],
    ['A 12', 'A'],
    ['ALA', 'ALA'],
    ['ala461', 'ala461'],
    ['A:461a', 'A:461a'],
    ['A:ABCD461', 'A:ABCD461'],
    ['AAA:12', 'AAA:12'],
    ['A:12-', 'A:12-'],
    ['A:--5', 'A:--5'],
    ['A:12:13', 'A:12:13'],
    ['A:461, x', 'x'],
    ['A:1.5', 'A:1.5'],
  ])('refuses %j and names %j', (text, token) => {
    expect(parseResidues(text).bad).toBe(token);
  });

  it('a ResidueInput says nothing about a range or a chain-less number, and names the first token it cannot read', () => {
    const { rerender } = render(<ResidueInput value="A:10-20, 455" onChange={vi.fn()} />);
    expect(screen.queryByRole('alert')).toBeNull();
    rerender(<ResidueInput value="A:461, banana" onChange={vi.fn()} />);
    expect(screen.getByRole('alert').textContent).toBe('“banana” is not a residue: write chain:number, like A:461 or A:10-20');
    expect(screen.getByText('Chain and residue number, like A:461, B:466, or a range like A:10-20')).not.toBeNull();
  });
});

describe('TermHelp', () => {
  it('draws nothing for a term the glossary does not hold, or for none', () => {
    const { container, rerender } = render(<TermHelp term="no_such_term" />);
    expect(container.innerHTML).toBe('');
    rerender(<TermHelp term={undefined} />);
    expect(container.innerHTML).toBe('');
  });

  it('is a button beside a label, never inside it, that opens the glossary\'s sentence on focus', async () => {
    render(
      <div>
        <h3>Amide bonds</h3>
        <TermHelp term="amide" />
      </div>,
    );
    const help = screen.getByRole('button', { name: /^Explain/ });
    expect(help.closest('h3')).toBeNull();
    help.focus();
    expect(await screen.findByText(/planar|peptide|amide/i)).not.toBeNull();
  });

  it('is not repeated by a control whose label is hidden (the slider under its number field)', () => {
    render(
      <div>
        <NumberField label="Padding" term="padding" value={4} onChange={vi.fn()} />
        <NumberField label="Padding" term="padding" labelHidden value={4} onChange={vi.fn()} />
      </div>,
    );
    expect(screen.getAllByRole('button', { name: 'Explain Padding' })).toHaveLength(1);
  });
});

// A control whose backend is not in this version stays disabled with its reason beside it (UX_SPEC 0.6, 2.8 Why-not); every input says so the same way.
describe('a field with a reason it cannot be edited', () => {
  it('is disabled, prints the reason under the field and links it, and typing changes nothing', async () => {
    const onChange = vi.fn();
    render(<TextField label="GitHub downloads" value="https://mirror.example" onChange={onChange} disabledReason="This version does not use it yet." />);
    const box = screen.getByRole('textbox', { name: 'GitHub downloads' }) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    const why = screen.getByText('This version does not use it yet.');
    expect(box.getAttribute('aria-describedby')).toContain(why.id);
    await userEvent.type(box, 'x');
    expect(onChange).not.toHaveBeenCalled();
    expect(box.value).toBe('https://mirror.example');
  });

  it('says it once for a number field too: the field and its two steppers are disabled and described by that one sentence', () => {
    render(<NumberField label="Threads" value={8} onChange={vi.fn()} decimals={0} disabledReason="This version does not use it yet." />);
    expect((screen.getByRole('textbox', { name: 'Threads' }) as HTMLInputElement).disabled).toBe(true);
    const why = screen.getAllByText('This version does not use it yet.');
    expect(why).toHaveLength(1);
    for (const name of ['Decrease', 'Increase']) {
      const step = screen.getByRole('button', { name }) as HTMLButtonElement;
      expect(step.disabled).toBe(true);
      expect(step.getAttribute('aria-describedby')).toBe(why[0]?.id);
    }
  });

  it('is an ordinary field when it has no reason', async () => {
    const onChange = vi.fn();
    render(<TextField label="Proxy" value="" onChange={onChange} />);
    const box = screen.getByRole('textbox', { name: 'Proxy' }) as HTMLInputElement;
    expect(box.disabled).toBe(false);
    await userEvent.type(box, 'x');
    expect(onChange).toHaveBeenCalled();
  });
});
