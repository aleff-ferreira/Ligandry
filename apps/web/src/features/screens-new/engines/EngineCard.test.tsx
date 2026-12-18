import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizePresets, normalizeSchema } from '../../../shared/form';
import { planFixtures as f, unexplainedDisabledControls } from '../../../shared/plan';
import { useUiStore } from '../../../shared/shell';
import { TooltipProvider } from '../../../shared/ui';
import { EngineCard, type EngineCardProps } from './EngineCard';
import type { DraftEngine } from './engineModel';

// NEW.ENGINES, the engine card (UX_SPEC 4.4). Test titles name the acceptance criteria they prove.

// The fold of advanced settings remembers whether it was open for the session (4.4); a test must not inherit what another left open.
afterEach(() => window.sessionStorage.clear());

const adSchema = normalizeSchema(f.engineSchema('autodock-gpu'));
const adPresets = normalizePresets(f.AD_PRESETS);

function Harness(props: Partial<EngineCardProps> & { initial?: DraftEngine }) {
  const [entry, setEntry] = useState<DraftEngine | undefined>(props.initial ?? f.draftEngine('autodock-gpu'));
  return (
    <TooltipProvider>
      <EngineCard
        engine={f.engineDoc('autodock-gpu')}
        draftEngine={entry}
        planEngine={undefined}
        planCurrent={false}
        schema={adSchema}
        presets={adPresets}
        onEdit={(mutate) => setEntry((current) => mutate(current ?? f.draftEngine('autodock-gpu')))}
        onFix={vi.fn()}
        recommended
        {...props}
      />
    </TooltipProvider>
  );
}

describe('AC-NEW.ENGINES-01: a preset shows its values; editing one turns the chip to Custom with a diff', () => {
  it('lists every value a preset sets when asked "What does Balanced set?"', async () => {
    render(<Harness />);
    const fold = screen.getByText('What does Balanced set?').closest('details') as HTMLDetailsElement;
    await userEvent.click(screen.getByText('What does Balanced set?'));
    expect(fold.open).toBe(true);
    expect(within(fold).getByText('Balanced sets 1 value.')).not.toBeNull();
    expect(within(fold).getByText('Search repetitions (runs)')).not.toBeNull();
    // The catalogue's own sentence about the grouping by free bonds, which the preset expands into buckets.
    expect(within(fold).getByText(/Balanced uses 20 runs for rigid-ish molecules and 50 to 100 for floppy ones/)).not.toBeNull();
  });

  it('turns the chip to Custom and prints the difference as soon as a value changes, then back to the preset when it is chosen again', async () => {
    render(<Harness />);
    const balanced = screen.getByRole('radio', { name: 'Balanced' }) as HTMLInputElement;
    const custom = screen.getByRole('radio', { name: 'Custom' }) as HTMLInputElement;
    expect(balanced.checked).toBe(true);
    expect(custom.checked).toBe(false);
    expect(document.querySelector('[data-custom-diff]')).toBeNull();

    await userEvent.click(screen.getByText('Fine-tuning'));
    const field = screen.getByRole('textbox', { name: 'Search repetitions (runs)' });
    await userEvent.clear(field);
    await userEvent.type(field, '80');

    expect((screen.getByRole('radio', { name: 'Custom' }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole('radio', { name: 'Balanced' }) as HTMLInputElement).checked).toBe(false);
    const diff = document.querySelector('[data-custom-diff]') as HTMLElement;
    expect(within(diff).getByText('Custom: 1 value differs from Balanced.')).not.toBeNull();
    const row = diff.querySelector('[data-diff-key="nrun"]') as HTMLElement;
    expect(row.textContent).toContain('Search repetitions (runs):');
    expect(row.textContent).toContain('50');
    expect(row.textContent).toContain('80');

    await userEvent.click(screen.getByRole('radio', { name: 'Balanced' }));
    expect(document.querySelector('[data-custom-diff]')).toBeNull();
    expect((screen.getByRole('radio', { name: 'Balanced' }) as HTMLInputElement).checked).toBe(true);
  });

  it('keeps every value as it is and opens Fine-tuning when Custom is chosen on purpose', async () => {
    render(<Harness />);
    const fold = () => screen.getByText('Fine-tuning').closest('details') as HTMLDetailsElement;
    expect(fold().open).toBe(false);
    await userEvent.click(screen.getByRole('radio', { name: 'Custom' }));
    expect((screen.getByRole('radio', { name: 'Custom' }) as HTMLInputElement).checked).toBe(true);
    expect(fold().open).toBe(true);
    expect((screen.getByRole('textbox', { name: 'Search repetitions (runs)' }) as HTMLInputElement).value).toBe('50');
    const autoBudget = screen.getByRole('switch', { name: /^Automatic search budget/ }) as HTMLInputElement;
    expect(autoBudget.getAttribute('aria-checked')).toBe('true');
    await userEvent.click(autoBudget);
    expect(screen.getByRole('textbox', { name: 'Hard evaluation limit' })).not.toBeNull();
  });
});

describe('explicit choices when a self-test is unavailable or out of date', () => {
  it('can switch Vina-GPU on without implying a self-test or verification', async () => {
    const engine = f.engineDoc('vina-gpu', { installed: true, state: 'check_again', usable: true, has_selftest: false, health: f.engineDoc('gnina').health });
    render(<Harness engine={engine} recommended={false} initial={f.draftEngine('vina-gpu', { use: false })} schema={null} presets={[]} />);
    const use = screen.getByRole('checkbox', { name: 'Use this engine' }) as HTMLButtonElement;
    expect(use.getAttribute('aria-checked')).toBe('false');
    expect(use.disabled).toBe(false);
    await userEvent.click(use);
    expect(use.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('No self-test')).not.toBeNull();
    const note = document.querySelector('[data-not-verified]')?.textContent;
    expect(note).toContain('no benchmark');
    expect(note).not.toContain('not been run');
    expect(screen.queryByText('Recommended for this computer')).toBeNull();
    expect(document.querySelector('[data-engine-unavailable]')).toBeNull();
  });

  it('keeps a stale check visible when the engine is selected before creating a draft', async () => {
    const engine = f.engineDoc('gnina', { state: 'check_again', selftest_stale: true });
    render(<Harness engine={engine} recommended={false} initial={f.draftEngine('gnina')} noDraft />);
    const use = screen.getByRole('checkbox', { name: 'Use this engine' }) as HTMLButtonElement;
    expect(use.getAttribute('aria-checked')).toBe('false');
    await userEvent.click(use);
    expect(use.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Check again')).not.toBeNull();
    expect(screen.queryByText('No self-test')).toBeNull();
  });
});

describe('AC-NEW.ENGINES-03: Vina-GPU, Boltz-2 and DynamicBind show Not verified and no time estimate', () => {
  it.each(['vina-gpu', 'boltz2', 'dynamicbind'] as const)('%s says Not verified and prints no time', (id) => {
    const engine = f.engineDoc(id);
    render(<Harness engine={engine} draftEngine={undefined} schema={null} presets={[]} />);
    const card = document.querySelector(`[data-engine-card="${id}"]`) as HTMLElement;
    expect(card.getAttribute('data-engine-verified')).toBe('false');
    expect(within(card).getAllByText('Not verified').length).toBeGreaterThan(0);
    expect(within(card).getByText('No measured timing estimate for this engine.')).not.toBeNull();
    expect(card.querySelector('[data-engine-speed]')).toBeNull();
    expect(card.querySelector('[data-price-tag]')).toBeNull();
  });

  it('prints no time even when a measurement is attached to an engine that was never verified', () => {
    const engine = f.engineDoc('gnina', { verified: false });
    render(<Harness engine={engine} draftEngine={f.draftEngine('gnina')} schema={null} presets={[]} planEngine={f.planEngine('gnina')} planCurrent />);
    const card = document.querySelector('[data-engine-card="gnina"]') as HTMLElement;
    expect(card.querySelector('[data-engine-speed]')).toBeNull();
    expect(card.querySelector('[data-price-tag]')).toBeNull();
    expect(within(card).getByText('No measured timing estimate for this engine.')).not.toBeNull();
  });

  it('prints the speed with its evidence chip for a verified engine', () => {
    render(<Harness />);
    const speed = document.querySelector('[data-engine-speed]') as HTMLElement;
    expect(speed.textContent).toContain('Speed here:');
    expect(within(speed).getByText('Measured here')).not.toBeNull();
  });
});

describe('the card reads every fact from the description (L2, AC-NEW.ENGINES-02, AC-NEW-01)', () => {
  it('prints the limits it was given, with their date, and nothing else', () => {
    const engine = f.engineDoc('autodock-gpu', { limits: { max_torsions: 40, max_atoms: 200, max_atom_types: 14, max_grid_points: 255, max_edge_A: null, source: 'probe', engine_version: '1.6.0', checked_at: '2026-10-13T11:04:00.000Z', evidence: 'measured_here' } });
    render(<Harness engine={engine} />);
    const line = document.querySelector('[data-engine-limits]') as HTMLElement;
    expect(line.textContent).toMatch(/Limits:\s*40\D+free bonds,\s*200\D+atoms/);
    expect(line.textContent).not.toContain('57');
    expect(line.textContent).not.toContain('256');
  });

  it('says the limits are not probed when the description has none, instead of guessing', () => {
    render(<Harness engine={f.engineDoc('gnina')} schema={null} presets={[]} draftEngine={f.draftEngine('gnina')} />);
    expect(screen.getByText('Limits: not probed yet')).not.toBeNull();
  });

  it('takes the labels and the help of the controls from the schema, whatever they are', async () => {
    const odd = normalizeSchema({ type: 'object', properties: { zz: { type: 'integer', default: 3, minimum: 1, maximum: 9, 'x-ligandry': { label: 'A label only this schema has', help: 'A sentence only this schema has.', unit: 'zigs', level: 'basic', group: 'Search effort', engine_default: 3, kind: 'number' } } } });
    render(<Harness schema={odd} presets={[]} />);
    await userEvent.click(screen.getByText('Fine-tuning'));
    expect(screen.getByRole('textbox', { name: 'A label only this schema has' })).not.toBeNull();
    expect(screen.getByText('A sentence only this schema has.')).not.toBeNull();
  });

  it('holds no engine limit, parameter label or preset name in its own code (AC-NEW.ENGINES-02, HT02)', () => {
    const dir = __dirname;
    const files = readdirSync(dir).filter((n) => /\.(ts|tsx)$/.test(n) && !/\.test\./.test(n));
    expect(files.length).toBeGreaterThan(3);
    const forbidden = [/\b57\b/, /\b256\b/, 'Search repetitions', 'Fast triage', 'Balanced', 'Max accuracy', 'AutoDock-GPU', 'GNINA', 'Vina-GPU', 'Boltz-2', 'DynamicBind', "'nrun'", "'lsmet'", "'heuristics'"];
    for (const name of files) {
      // Comments may name an engine; the code may not.
      const code = readFileSync(join(dir, name), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/([^:])\/\/.*$/gm, '$1');
      for (const pattern of forbidden) {
        const found = typeof pattern === 'string' ? code.includes(pattern) : pattern.test(code);
        expect(found, `${name} contains ${String(pattern)}`).toBe(false);
      }
    }
  });
});

describe('the states of a card', () => {
  it('offers to install an engine that is not installed, as a link to its page, and gives no checkbox', () => {
    render(<Harness engine={f.engineDoc('vina-gpu')} draftEngine={undefined} schema={null} presets={[]} recommended={false} />);
    const link = screen.getByRole('link', { name: 'Install this engine' });
    expect(link.getAttribute('href')).toBe('/engines/vina-gpu');
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByText('Vina-GPU is not installed, so it cannot be used yet.')).not.toBeNull();
  });

  it('explains an engine the computer cannot run, from the block the server named', () => {
    const engine = f.engineDoc('vina-gpu', { blocked: { code: 'VG-NO-OPENCL', reason: 'Vina-GPU needs OpenCL. This computer has none.' } });
    render(<Harness engine={engine} draftEngine={undefined} schema={null} presets={[]} recommended={false} />);
    const why = document.querySelector('[data-why-not]') as HTMLElement;
    expect(why.textContent).toContain('Vina-GPU needs OpenCL. This computer has none.');
    expect(within(why).getByRole('link', { name: 'See why' }).getAttribute('href')).toBe('/engines/vina-gpu');
  });

  it('says Installed but not working, with the reason and a Repair link, for an engine that is installed but unhealthy', () => {
    const engine = f.engineDoc('gnina', { state: 'needs_repair', installed: true, health: { ok: false, message: 'Missing library libcudnn.so.9.', missing_libs: ['libcudnn.so.9'], version: null } });
    render(<Harness engine={engine} draftEngine={f.draftEngine('gnina')} schema={null} presets={[]} />);
    expect(screen.getByText('Installed but not working: Missing library libcudnn.so.9.')).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Repair' }).getAttribute('href')).toBe('/engines/gnina');
  });

  it('marks a ready engine as recommended for this computer, and uses it only when the box is ticked', async () => {
    render(<Harness initial={f.draftEngine('autodock-gpu', { use: false })} />);
    expect(screen.getByText('Recommended for this computer')).not.toBeNull();
    expect(screen.getByText('This engine is not used in this screen.')).not.toBeNull();
    expect(screen.queryByText('Effort')).toBeNull();
    await userEvent.click(screen.getByRole('checkbox', { name: 'Use this engine' }));
    expect(screen.getByText('Effort')).not.toBeNull();
  });

  it('puts a blocker at the top of the card with its one-click fix, even while Fine-tuning is closed (AC-NEW.ENGINES-04)', async () => {
    const onFix = vi.fn();
    const fix = { id: 'budget', label: 'Switch the automatic budget off and set 2,500,000 evaluations', kind: 'apply' as const, patch: [{ op: 'replace' as const, path: '/engines/0/params/heuristics', value: false }] };
    const rule = f.notice('ADG-LS-HEUR', 'blocker', 'Refinement-only local search is blocked while the automatic budget is on.', { fixes: [fix], evidence: 'engine_docs' });
    render(<Harness planEngine={f.planEngine('autodock-gpu', { rules: [rule] })} planCurrent onFix={onFix} />);
    const blockers = document.querySelector('[data-engine-blockers]') as HTMLElement;
    expect(blockers).not.toBeNull();
    expect((screen.getByText('Fine-tuning').closest('details') as HTMLDetailsElement).open).toBe(false);
    await userEvent.click(within(blockers).getByRole('button', { name: 'Switch the automatic budget off and set 2,500,000 evaluations' }));
    expect(onFix).toHaveBeenCalledWith(fix);
  });

  it('shows the exact command and how the device is numbered for this engine, in a popover with a copy button', async () => {
    render(<Harness planEngine={f.planEngine('autodock-gpu')} planCurrent />);
    await userEvent.click(screen.getByRole('button', { name: 'Show command' }));
    const pop = await screen.findByRole('dialog', { name: 'Show command' });
    expect(within(pop).getByText(/autodock_gpu_128wi --ffile maps\/tr\.maps\.fld/)).not.toBeNull();
    expect(within(pop).getByText('Graphics card RTX 5070 Laptop is passed to AutoDock-GPU as device 1. AutoDock-GPU counts devices from 1.')).not.toBeNull();
    expect(within(pop).getByRole('button', { name: /Copy/ })).not.toBeNull();
  });

  it('lists what Ligandry sets, read-only, with the batch rule', async () => {
    render(<Harness planEngine={f.planEngine('autodock-gpu')} planCurrent />);
    await userEvent.click(screen.getByText('Ligandry sets these (managed)'));
    const managed = document.querySelector('[data-managed-list]') as HTMLElement;
    expect(within(managed).getByText('Random seed')).not.toBeNull();
    expect(within(managed).getByText('a batch lasts about 2 to 5 minutes')).not.toBeNull();
    expect(within(managed).queryByRole('textbox')).toBeNull();
  });

  it('draws the grouping by free bonds the Plan made, with the counts', async () => {
    render(<Harness planEngine={f.planEngine('autodock-gpu')} planCurrent />);
    await userEvent.click(screen.getByText('What does Balanced set?'));
    const table = document.querySelector('[data-buckets]') as HTMLElement;
    const rows = within(table).getAllByRole('row').slice(1);
    const cells = rows.map((r) => Array.from(r.children).map((c) => c.textContent));
    expect(cells).toEqual([
      ['Up to 8', '900', '20', ''],
      ['Up to 15', '257', '50', ''],
      ['All others', '41', '100', ''],
    ]);
  });
});

describe('AC-NEW-04: every disabled control of a card says why, in text', () => {
  const blocked = { code: 'AD-NO-DEVICE', reason: 'AutoDock-GPU needs a graphics card, and none is available.' };
  const cases: [string, Parameters<typeof Harness>[0]][] = [
    ['an engine that is not installed', { engine: f.engineDoc('vina-gpu'), draftEngine: undefined, schema: null, presets: [], recommended: false }],
    ['an engine the computer cannot run', { engine: f.engineDoc('vina-gpu', { blocked }), draftEngine: undefined, schema: null, presets: [], recommended: false }],
    ['an engine that is installed but not working', { engine: f.engineDoc('gnina', { state: 'needs_repair', installed: true, health: { ok: false, message: 'Missing library libcudnn.so.9.', missing_libs: ['libcudnn.so.9'], version: null } }), draftEngine: f.draftEngine('gnina'), schema: null, presets: [] }],
    ['a ready engine that is not used', { initial: f.draftEngine('autodock-gpu', { use: false }) }],
    ['a ready engine that is used', {}],
  ];
  it.each(cases)('%s', (_name, props) => {
    render(<Harness {...props} />);
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });

  it('shows a ready engine the server blocks with its checkbox disabled and the server reason beside it', () => {
    const blocked = { code: 'AD-NO-DEVICE', reason: 'AutoDock-GPU needs a graphics card, and none is available.' };
    render(<Harness engine={f.engineDoc('autodock-gpu', { blocked })} initial={f.draftEngine('autodock-gpu', { use: false })} />);
    const use = screen.getByRole('checkbox', { name: 'Use this engine' }) as HTMLButtonElement;
    expect(use.disabled).toBe(true);
    expect(screen.getByText('AutoDock-GPU needs a graphics card, and none is available.')).not.toBeNull();
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });
});

describe('the settings pattern on a card (4.4, 4.7)', () => {
  const changed = f.draftEngine('autodock-gpu', { params: { nrun: 80 } });

  it('shows the default of a value with its unit and its source, and marks a value that differs, with Reset and Compare', async () => {
    render(<Harness initial={changed} />);
    await userEvent.click(screen.getByText('Fine-tuning'));
    const row = document.querySelector('[data-field="nrun"]') as HTMLElement;
    expect(row.getAttribute('data-changed')).toBe('true');
    expect(row.querySelector('[data-setting-default]')?.textContent?.replace(/\s/g, ' ')).toContain('50 runs');
    expect(within(row).getByText('Balanced preset')).not.toBeNull();
    expect(within(row).getByText('Changed')).not.toBeNull();
    expect(within(row).getByRole('button', { name: 'Compare' })).not.toBeNull();
    // A value at its default carries the default line and nothing else.
    const unchanged = document.querySelector('[data-field="heuristics"]') as HTMLElement;
    expect(unchanged.getAttribute('data-changed')).toBe('false');
    expect(within(unchanged).queryByText('Changed')).toBeNull();
  });

  it('never hides a change while the fold of advanced settings is shut: it counts it and lists it, with its own Reset', async () => {
    render(<Harness initial={changed} />);
    const panel = document.querySelector('[data-advanced="engines:autodock-gpu"]') as HTMLElement;
    expect(within(panel).getByText('1 changed')).not.toBeNull();
    const list = panel.querySelector('[data-advanced-changed]') as HTMLElement;
    expect(list.textContent).toContain('Search repetitions (runs)');
    expect(list.textContent?.replace(/\s/g, ' ')).toContain('80 runs');
    await userEvent.click(within(list).getByRole('button', { name: 'Reset Search repetitions (runs) to its default' }));
    // The reset removed the value the person set: the card follows the preset again, and the list is gone.
    expect(panel.querySelector('[data-advanced-changed]')).toBeNull();
    expect((screen.getByRole('radio', { name: 'Balanced' }) as HTMLInputElement).checked).toBe(true);
  });

  it('records each settings edit with a label that says what it was and what it became, so Undo can take it back', async () => {
    const onEdit = vi.fn();
    render(<Harness onEdit={onEdit} />);
    await userEvent.click(screen.getByText('Fine-tuning'));
    const field = screen.getByRole('textbox', { name: 'Search repetitions (runs)' });
    await userEvent.clear(field);
    onEdit.mockClear();
    await userEvent.type(field, '8');
    const meta = onEdit.mock.calls.at(-1)?.[1] as { setting: string; step: string; label: string };
    expect(meta).toMatchObject({ setting: 'engines:autodock-gpu:nrun', step: 'engines' });
    expect(meta.label.replace(/\s/g, ' ')).toBe('Search repetitions (runs): 50 runs to 8 runs');
  });

  it('resets with Alt+Backspace from inside the value', async () => {
    render(<Harness initial={changed} />);
    await userEvent.click(screen.getByText('Fine-tuning'));
    await userEvent.click(screen.getByRole('textbox', { name: 'Search repetitions (runs)' }));
    await userEvent.keyboard('{Alt>}{Backspace}{/Alt}');
    expect((screen.getByRole('textbox', { name: 'Search repetitions (runs)' }) as HTMLInputElement).value).toBe('50');
  });

  it('keeps the fold shut on a first visit in Guided, opens it in the Workbench layout, and remembers what the person did', () => {
    const fold = () => document.querySelector('[data-advanced="engines:autodock-gpu"] details') as HTMLDetailsElement;
    const first = render(<Harness />);
    expect(fold().open).toBe(false);
    first.unmount();
    useUiStore.getState().setAppearance({ layout: 'workbench' });
    try {
      const second = render(<Harness />);
      expect(fold().open).toBe(true);
      second.unmount();
      // Once the person has shut or opened it, that is what the next visit shows, in either layout.
      window.sessionStorage.setItem('ligandry.advanced.engines:autodock-gpu', '0');
      render(<Harness />);
      expect(fold().open).toBe(false);
    } finally {
      useUiStore.getState().setAppearance({ layout: 'guided' });
    }
  });
});
