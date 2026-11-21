import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { planFixtures as f, unexplainedDisabledControls } from '../plan';
import { ManagedList, SchemaForm } from './SchemaForm';
import { defaultValues, normalizePresets, normalizeSchema } from './schema';

// The schema-driven form (UX_SPEC 10.7, 4.4): one control anatomy, generated from the schema and its x-ligandry annotations.

const schema = normalizeSchema(f.engineSchema('autodock-gpu'));

describe('normalizeSchema', () => {
  it('reads the annotations beside each property, the groups in their order, the presets and the managed list', () => {
    const nrun = schema.fields.find((x) => x.key === 'nrun');
    expect(nrun).toMatchObject({ label: 'Search repetitions (runs)', unit: 'runs', level: 'basic', group: 'Search effort', minimum: 1, maximum: 1000, engineDefault: 20, kind: 'number', annotated: true });
    expect(nrun?.recommended).toEqual({ min: 20, max: 100 });
    expect(schema.groups.map((g) => g.title)).toEqual(['Search effort', 'Reproducibility', 'Hardware', 'Results']);
    expect(schema.presets.map((p) => p.id)).toEqual(['fast_triage', 'balanced', 'max_accuracy']);
    expect(schema.managed).toEqual(['gbest']);
  });

  it('reads the older wrapper of the fake API, with its plain list of group titles and its own preset names', () => {
    const older = normalizeSchema({
      engine: 'autodock-gpu',
      schema: { type: 'object', properties: { nrun: { type: 'integer', default: 10, 'x-ligandry': { label: 'Search repetitions', help: 'h', level: 'basic', group: 'Search effort', recommended: { min: 10, max: 50 }, engine_default: 20 } } } },
      'x-ligandry': { groups: ['Search effort', 'Scoring'], presets: [{ id: 'fast', name: 'Fast triage', values: { nrun: 10 }, seconds_per_ligand: { low: 0.25, high: 0.6 }, evidence: 'measured_here' }] },
    });
    expect(older.fields[0]?.recommended).toEqual({ min: 10, max: 50 });
    expect(older.groups.map((g) => g.title)).toEqual(['Search effort', 'Scoring']);
    expect(older.presets[0]).toMatchObject({ id: 'fast', title: 'Fast triage', perLigandS: { low: 0.25, high: 0.6 } });
  });

  it('shows a property without annotations only to Expert controls', () => {
    const s = normalizeSchema({ type: 'object', properties: { mystery: { type: 'string' } } });
    expect(s.fields[0]).toMatchObject({ annotated: false, level: 'expert' });
  });

  it('ignores a preset that is only an id', () => {
    expect(normalizePresets(['fast', 'balanced'])).toEqual([]);
  });

  it('takes the defaults of the schema for the expressions', () => {
    expect(defaultValues(schema)).toMatchObject({ nrun: 20, heuristics: true, lsmet: 'ad' });
  });
});

describe('SchemaForm: the one anatomy of a control', () => {
  const values = { nrun: 50, heuristics: true, lsmet: 'ad', nev: 2500000 };

  it('shows the label, one sentence of help that is always visible, the unit, the hard limits and the recommended band beside the engine default', () => {
    render(<SchemaForm idPrefix="t" schema={schema} values={values} onChange={vi.fn()} />);
    expect(screen.getByRole('textbox', { name: 'Search repetitions (runs)' })).not.toBeNull();
    expect(screen.getByText('How many independent searches are run for each molecule; each ends in one pose.')).not.toBeNull();
    expect(screen.getAllByText('runs', { selector: '.unit' }).length).toBeGreaterThan(0);
    expect(screen.getByText('At least 1 · At most 1000')).not.toBeNull();
    expect(screen.getByText(/recommended 20 to 100 · engine default: 20/)).not.toBeNull();
    expect(screen.getByRole('slider', { name: 'Search repetitions (runs)' })).not.toBeNull();
  });

  it('puts only the basic parameters up front; the advanced ones are one fold away, counted', () => {
    render(<SchemaForm idPrefix="t" schema={schema} values={values} onChange={vi.fn()} />);
    const fold = screen.getByText('More settings').closest('details') as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(within(fold).getByText('Local-search method')).not.toBeNull();
    expect(screen.queryByText('Save the best pose file')).toBeNull();
  });

  it('leaves the seed, the device and the managed parameters to their own places', () => {
    render(<SchemaForm idPrefix="t" schema={schema} values={values} onChange={vi.fn()} />);
    expect(screen.queryByText('Random seed')).toBeNull();
    expect(screen.queryByText('Graphics card')).toBeNull();
    expect(screen.queryByText('Save the best pose file')).toBeNull();
  });

  it('shows a field only while its visible_if holds', () => {
    const { rerender } = render(<SchemaForm idPrefix="t" schema={schema} values={{ ...values, heuristics: true }} onChange={vi.fn()} />);
    expect(screen.queryByText('Hard evaluation limit')).toBeNull();
    rerender(<SchemaForm idPrefix="t" schema={schema} values={{ ...values, heuristics: false }} onChange={vi.fn()} />);
    expect(screen.getByText('Hard evaluation limit')).not.toBeNull();
  });

  it('changes a value through the number field and through the switch', async () => {
    const onChange = vi.fn();
    render(<SchemaForm idPrefix="t" schema={schema} values={values} onChange={onChange} />);
    const field = screen.getByRole('textbox', { name: 'Search repetitions (runs)' });
    await userEvent.clear(field);
    await userEvent.type(field, '80');
    expect(onChange).toHaveBeenLastCalledWith('nrun', 80);
    await userEvent.click(screen.getByRole('switch', { name: 'Automatic search budget' }));
    expect(onChange).toHaveBeenLastCalledWith('heuristics', false);
  });

  it('offers Reset to the engine default only where the value differs, and writes that default', async () => {
    const onChange = vi.fn();
    render(<SchemaForm idPrefix="t" schema={schema} values={{ ...values, nrun: 50 }} onChange={onChange} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reset Search repetitions (runs) to the engine default' }));
    expect(onChange).toHaveBeenCalledWith('nrun', 20);
    expect(screen.queryByRole('button', { name: 'Reset Automatic search budget to the engine default' })).toBeNull();
  });

  it('marks what the person changed and what the Plan set', () => {
    render(<SchemaForm idPrefix="t" schema={schema} values={values} chosen={new Set(['nrun'])} provenance={{ heuristics: 'managed' }} onChange={vi.fn()} />);
    expect(screen.getByText('chosen by you')).not.toBeNull();
    expect(screen.getByText('managed')).not.toBeNull();
  });

  it('prints the warnings of the rules a parameter takes part in, under its control, with the fix as a button', async () => {
    const onFix = vi.fn();
    const rule = f.notice('ADG-RUNS-LOW', 'heads_up', 'Fewer than 50 runs with molecules of 10+ free bonds.');
    const fix = { id: 'budget', label: 'Raise it to 50', kind: 'apply' as const, patch: [] };
    render(<SchemaForm idPrefix="t" schema={schema} values={values} notices={[{ ...rule, fixes: [fix] }]} onChange={vi.fn()} onFix={onFix} />);
    const warning = document.querySelector('[data-rule="ADG-RUNS-LOW"]') as HTMLElement;
    expect(warning.textContent).toContain('Fewer than 50 runs with molecules of 10+ free bonds.');
    expect(warning.textContent).toContain('ADG-RUNS-LOW');
    await userEvent.click(within(warning).getByRole('button', { name: 'Raise it to 50' }));
    expect(onFix).toHaveBeenCalledWith(fix);
  });

  it('shows the parameters without annotations, and the expert level, only with Expert controls on', () => {
    const odd = normalizeSchema({ type: 'object', properties: { mystery: { type: 'string', 'x-ligandry': undefined } } });
    const { rerender } = render(<SchemaForm idPrefix="t" schema={odd} values={{}} onChange={vi.fn()} />);
    expect(screen.getByText('There is nothing to set for this engine.')).not.toBeNull();
    rerender(<SchemaForm idPrefix="t" schema={odd} values={{}} onChange={vi.fn()} expert />);
    expect(screen.getByText('Expert settings')).not.toBeNull();
  });

  it('draws a parameter the adapter does not honour as a fact with its reason, not as a control that cannot be used', () => {
    const s = normalizeSchema({ type: 'object', properties: { variant: { type: 'string', enum: ['a', 'b'], default: 'a', 'x-ligandry': { label: 'Algorithm', help: 'Which program.', level: 'basic', group: 'Algorithm', honoured: false, kind: 'choice', engine_default: 'a' } } } });
    render(<SchemaForm idPrefix="t" schema={s} values={{ variant: 'a' }} onChange={vi.fn()} />);
    expect(screen.queryByRole('combobox')).toBeNull();
    const fact = document.querySelector('[data-not-used]') as HTMLElement;
    expect(fact.textContent).toContain('Algorithm');
    expect(within(fact).getByText('This value is shown but not used yet.')).not.toBeNull();
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });
});

describe('ManagedList', () => {
  it('lists what Ligandry sets, read-only, with where each value came from', () => {
    render(<ManagedList entries={[{ key: 'gbest', label: 'Save the best pose file', value: true }, { key: '_batch', label: 'Molecules per batch', value: 50, why: 'a batch lasts about 2 to 5 minutes' }]} />);
    expect(screen.getByText('Save the best pose file')).not.toBeNull();
    expect(screen.getByText('a batch lasts about 2 to 5 minutes')).not.toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});

describe('SchemaForm: the settings pattern (4.4, 4.7, 4.8)', () => {
  const values = { nrun: 50, heuristics: true, lsmet: 'ad', nev: 2500000 };
  const presetBaseline = (field: { key: string }) => (field.key === 'nrun' ? { value: 50, source: 'preset' as const, presetTitle: 'Balanced' } : undefined);

  it('shows the default beside every parameter, with its unit and where it comes from, and a Changed marker only when the value differs', () => {
    const { rerender } = render(<SchemaForm idPrefix="t" schema={schema} values={values} onChange={vi.fn()} baselineOf={(field) => presetBaseline(field) ?? (field.key === 'heuristics' ? { value: true, source: 'engine' } : undefined)} />);
    const row = document.querySelector('[data-field="nrun"]') as HTMLElement;
    expect(row.getAttribute('data-changed')).toBe('false');
    expect(row.querySelector('[data-setting-default]')?.textContent?.replace(/\s/g, ' ')).toContain('50 runs');
    expect(within(row).getByText('Balanced preset')).not.toBeNull();
    expect(within(row).queryByText('Changed')).toBeNull();
    rerender(<SchemaForm idPrefix="t" schema={schema} values={{ ...values, nrun: 80 }} onChange={vi.fn()} baselineOf={presetBaseline} />);
    expect((document.querySelector('[data-field="nrun"]') as HTMLElement).getAttribute('data-changed')).toBe('true');
    expect(within(document.querySelector('[data-field="nrun"]') as HTMLElement).getByText('Changed')).not.toBeNull();
  });

  it('resets through onReset when the page gives one (it removes the value the person set), and names the preset it returns to', async () => {
    const onReset = vi.fn();
    const onChange = vi.fn();
    render(<SchemaForm idPrefix="t" schema={schema} values={{ ...values, nrun: 80 }} onChange={onChange} onReset={onReset} baselineOf={presetBaseline} />);
    await userEvent.click(screen.getByRole('button', { name: 'Reset Search repetitions (runs) to the Balanced preset' }));
    expect(onReset).toHaveBeenCalledWith('nrun');
    expect(onChange).not.toHaveBeenCalled();
  });

  it('resets with Alt+Backspace from inside the field', async () => {
    const onReset = vi.fn();
    render(<SchemaForm idPrefix="t" schema={schema} values={{ ...values, nrun: 80 }} onChange={vi.fn()} onReset={onReset} baselineOf={presetBaseline} />);
    await userEvent.click(screen.getByRole('textbox', { name: 'Search repetitions (runs)' }));
    await userEvent.keyboard('{Alt>}{Backspace}{/Alt}');
    expect(onReset).toHaveBeenCalledWith('nrun');
  });

  it('offers Compare only for a changed parameter, and only when the page gives a body for it', async () => {
    const renderCompare = vi.fn((_field: unknown, view: { yoursText: string; defaultText: string }) => <p>{`${view.defaultText} against ${view.yoursText}`}</p>);
    const { rerender } = render(<SchemaForm idPrefix="t" schema={schema} values={values} onChange={vi.fn()} baselineOf={presetBaseline} renderCompare={renderCompare} />);
    expect(screen.queryByRole('button', { name: 'Compare' })).toBeNull();
    rerender(<SchemaForm idPrefix="t" schema={schema} values={{ ...values, nrun: 80 }} onChange={vi.fn()} baselineOf={presetBaseline} renderCompare={renderCompare} />);
    await userEvent.click(screen.getByRole('button', { name: 'Compare' }));
    expect(screen.getByText(/50 runs against 80 runs/)).not.toBeNull();
  });

  it('checks a typed number at once: it says what is wrong beside the field, offers the fix, and does not write the invalid value', async () => {
    const onChange = vi.fn();
    render(<SchemaForm idPrefix="t" schema={schema} values={values} onChange={onChange} />);
    const field = screen.getByRole('textbox', { name: 'Search repetitions (runs)' });
    await userEvent.clear(field);
    onChange.mockClear();
    await userEvent.type(field, '5000');
    expect(onChange).not.toHaveBeenCalledWith('nrun', 5000);
    expect(field.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getAllByText(/must be at most 1000\s*runs\./).length).toBeGreaterThan(0);
    await userEvent.click(screen.getByRole('button', { name: /^Use 1000/ }));
    expect(onChange).toHaveBeenLastCalledWith('nrun', 1000);
  });

  it('restores the last good value when the typed one is abandoned', async () => {
    const onChange = vi.fn();
    render(<SchemaForm idPrefix="t" schema={schema} values={values} onChange={onChange} />);
    const field = screen.getByRole('textbox', { name: 'Search repetitions (runs)' });
    await userEvent.clear(field);
    await userEvent.type(field, '0');
    await userEvent.click(screen.getByRole('button', { name: /^Restore 50/ }));
    expect((screen.getByRole('textbox', { name: 'Search repetitions (runs)' }) as HTMLInputElement).value).toBe('50');
    expect(screen.queryByRole('button', { name: /^Restore/ })).toBeNull();
    expect(onChange).not.toHaveBeenCalledWith('nrun', 0);
  });

  it('keeps only the parameters that match a search, and opens the fold that holds them; says so when none matches', () => {
    const { rerender } = render(<SchemaForm idPrefix="t" schema={schema} values={values} onChange={vi.fn()} query="local" />);
    expect(screen.queryByRole('textbox', { name: 'Search repetitions (runs)' })).toBeNull();
    const fold = screen.getByText('Local-search method').closest('details') as HTMLDetailsElement;
    expect(fold.open).toBe(true);
    rerender(<SchemaForm idPrefix="t" schema={schema} values={values} onChange={vi.fn()} query="zzz" />);
    expect(screen.getByText('No setting matches “zzz”.')).not.toBeNull();
  });
});

describe('SchemaForm: a label that is a term of the glossary explains itself', () => {
  it('puts a help button beside the label of a parameter whose key is a glossary term, and none beside one that is not', async () => {
    render(<SchemaForm idPrefix="gloss" schema={schema} values={defaultValues(schema)} onChange={vi.fn()} />);
    // `nrun` is in the glossary (A.5): one plain sentence, opened on focus.
    const help = screen.getByRole('button', { name: 'Explain Search repetitions (runs)' });
    help.focus();
    expect(await screen.findByText(/repeats its search/i)).not.toBeNull();
    // The seed is drawn elsewhere and a managed value has no row; a key the glossary does not hold has no button.
    const unknown = normalizeSchema({ type: 'object', properties: { mystery: { type: 'integer', 'x-ligandry': { label: 'Mystery', help: 'h', level: 'basic', group: 'G' } } } });
    render(<SchemaForm idPrefix="mystery" schema={unknown} values={{ mystery: 1 }} onChange={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Explain Mystery' })).toBeNull();
  });
});
