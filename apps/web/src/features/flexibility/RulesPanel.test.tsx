// The rules for the whole set (UX_SPEC 5.4, U6): collapsed by default with the number of changed rules in the header, every row
// shows what changing it would do to THIS set (from the server), and the controls are never inside Advanced: only the Expert
// rows wait for the Expert switch.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RulesPanel, type RulesPanelProps } from './RulesPanel';
import * as api from './api';

vi.mock('./api', async (importOriginal) => ({ ...(await importOriginal<typeof api>()), postRulePreview: vi.fn() }));

const preview = (over: Record<string, unknown> = {}) => ({ error: null, free_delta: { total: 8, by_molecule_min: 0, by_molecule_max: 8 }, matches: { bonds: 8, molecules: 3 }, noop_molecules: 0, over_limit_change: { 'autodock-gpu': { before: 1, after: 4 } }, sample: [], seconds: 0.1, valid_smarts: true, ...over });

function setup(over: Partial<RulesPanelProps> = {}) {
  const props: RulesPanelProps = {
    planId: 'pln-1',
    options: {},
    effective: { amides: 'frozen', macrocycles: 'open', polar_h_rotors: 'flexible', symmetric_tops: 'flexible', esters: 'flexible', ring_opening: null } as never,
    changed: [],
    expert: false,
    perBond: 0.5,
    showAromaticCut: false,
    open: true,
    onOpenChange: vi.fn(),
    onSet: vi.fn(),
    onAddPattern: vi.fn(),
    onRemovePattern: vi.fn(),
    onReset: vi.fn(),
    ...over,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RulesPanel {...props} />
    </QueryClientProvider>,
  );
  return props;
}

beforeEach(() => {
  vi.mocked(api.postRulePreview).mockReset();
  vi.mocked(api.postRulePreview).mockResolvedValue(preview() as never);
});

describe('RulesPanel', () => {
  it('is collapsed until asked, and the header counts the rules that are changed', () => {
    const props = setup({ open: false, changed: ['amides', 'esters', 'polar_h_rotors'] });
    expect(screen.getByRole('button', { name: /Rules for the whole set/ }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByText('Rules: 3 changed')).toBeTruthy();
    expect(document.querySelector('[data-rules-body]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Rules for the whole set/ }));
    expect(props.onOpenChange).toHaveBeenCalledWith(true);
  });

  it('says every rule is at its default when none is changed', () => {
    setup({ open: false, changed: [] });
    expect(screen.getByText('Rules: all at their defaults')).toBeTruthy();
  });

  it('U6 shows the five flexibility rules in the open, never inside an Advanced group, and the Expert rows only when asked', () => {
    setup();
    for (const option of ['amides', 'macrocycles', 'polar_h_rotors', 'symmetric_tops', 'esters']) expect(document.querySelector(`[data-rule-row="${option}"]`)).not.toBeNull();
    // The rules are in the open: no fold, no group named Advanced; the only mention is where the Expert switch lives.
    expect(document.querySelector('[data-rules-body] details')).toBeNull();
    expect(screen.queryByRole('group', { name: /Advanced/ })).toBeNull();
    expect(document.querySelector('[data-rule-row="pattern"]')).toBeNull();
    expect(document.querySelector('[data-rule-row="ring_opening"]')).toBeNull();
    expect(screen.getByText('More rules appear when Expert controls are on (Settings, Advanced).')).toBeTruthy();
  });

  it('U13 holds every rule once the screen exists, says why once in words, and offers no Reset or Remove', () => {
    const reason = 'Read-only now that the screen exists.';
    const props = setup({ expert: true, showAromaticCut: true, changed: ['amides'], options: { amides: 'flexible', freeze: [{ kind: 'smarts', smarts: '[O]-[H]', indices: [0, 1], scope: 'set', ligand: null, label: null }] } as never, disabledReason: reason });
    const body = document.querySelector('[data-rules-body]') as HTMLElement;
    expect(within(body).getAllByText(reason).length).toBeGreaterThanOrEqual(1);
    // Every segment of every rule is disabled, the Expert and the aromatic-cut rows included.
    const segments = within(body).getAllByRole('radio');
    expect(segments.length).toBeGreaterThanOrEqual(13);
    expect(segments.every((s) => s.hasAttribute('disabled'))).toBe(true);
    expect((screen.getByRole('textbox') as HTMLInputElement).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: /^Remove/ })).toBeNull();
    // The change stays visible as a fact (what was chosen), without the link that would undo it.
    expect(document.querySelector('[data-rule-row="amides"] [data-provenance="chosen"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: /Reset/ })).toBeNull();
    const reset = document.querySelector('[data-rules-reset]') as HTMLButtonElement;
    expect(reset.disabled).toBe(true);
    fireEvent.click(segments[0] as HTMLElement);
    fireEvent.click(reset);
    expect(props.onSet).not.toHaveBeenCalled();
    expect(props.onReset).not.toHaveBeenCalled();
  });

  it('shows the Expert rows when Expert controls are on', () => {
    setup({ expert: true });
    expect(document.querySelector('[data-rule-row="pattern"]')).not.toBeNull();
    expect(document.querySelector('[data-rule-row="ring_opening"]')).not.toBeNull();
  });

  it('states each rule in the final copy, with the coefficient from the description', () => {
    setup();
    expect(screen.getByText('Amide bonds are planar in reality. Letting them rotate adds free bonds (8 for a 9-residue peptide) and makes the search harder. Use only to explore ring-closing or rotamer questions.')).toBeTruthy();
    expect(screen.getByText(/each costs search effort and 0\.5 kcal\/mol in AutoDock scoring\./)).toBeTruthy();
    expect(screen.getByText('Turning a symmetric group changes nothing, but it counts as a free bond.')).toBeTruthy();
    expect(screen.getAllByText(/Honoured by/).length).toBe(5);
  });

  it('asks the server what the other value would do to this set, and prints its answer', async () => {
    setup();
    const row = document.querySelector('[data-rule-row="amides"]') as HTMLElement;
    await waitFor(() => expect(within(row).getByText(/Releasing: \+8 free bonds across 3 molecules\./)).toBeTruthy());
    expect(within(row).getByText(/3 molecules move over the limit of AutoDock-GPU\./)).toBeTruthy();
    expect(api.postRulePreview).toHaveBeenCalledWith('pln-1', { kind: 'option', option: 'amides', value: 'flexible' }, expect.anything());
    expect(api.postRulePreview).toHaveBeenCalledWith('pln-1', { kind: 'option', option: 'polar_h_rotors', value: 'frozen' }, expect.anything());
  });

  it('says when the effect could not be worked out, instead of leaving a blank', async () => {
    vi.mocked(api.postRulePreview).mockRejectedValue(new Error('the worker is busy'));
    setup();
    await waitFor(() => expect(screen.getAllByText(/The effect could not be worked out: the worker is busy/).length).toBeGreaterThan(0));
  });

  it('hands a choice to the page and writes nothing itself', () => {
    const props = setup();
    fireEvent.click(within(document.querySelector('[data-rule-row="amides"]') as HTMLElement).getByRole('radio', { name: 'Rotate' }));
    expect(props.onSet).toHaveBeenCalledWith('amides', 'flexible');
  });

  it('marks a rule the person changed and puts it back with Reset', () => {
    const props = setup({ options: { amides: 'flexible' }, changed: ['amides'] });
    const row = document.querySelector('[data-rule-row="amides"]') as HTMLElement;
    fireEvent.click(within(row).getByRole('button', { name: 'Reset' }));
    expect(props.onSet).toHaveBeenCalledWith('amides', null);
    fireEvent.click(screen.getByRole('button', { name: 'Set every rule back to its default' }));
    expect(props.onReset).toHaveBeenCalled();
  });

  it('offers the aromatic cut only where its flag exists, or where it is already on', () => {
    setup();
    expect(document.querySelector('[data-rule-row="macrocycle_allow_aromatic_cut"]')).toBeNull();
    cleanup();
    setup({ showAromaticCut: true });
    expect(document.querySelector('[data-rule-row="macrocycle_allow_aromatic_cut"]')).not.toBeNull();
  });

  it('shows FREEZE_NOOP before a pattern that matches nothing is applied, and keeps Apply disabled with its reason', async () => {
    vi.mocked(api.postRulePreview).mockImplementation(async (_id, rule) => (('kind' in rule && rule.kind === 'smarts' ? preview({ matches: { bonds: 0, molecules: 0 }, free_delta: { total: 0, by_molecule_min: 0, by_molecule_max: 0 }, over_limit_change: {} }) : preview()) as never));
    const props = setup({ expert: true });
    fireEvent.change(screen.getByLabelText('SMARTS pattern for the bonds to freeze'), { target: { value: '[#99]' } });
    await waitFor(() => expect(screen.getByText(/matches nothing: FREEZE_NOOP/)).toBeTruthy(), { timeout: 3000 });
    const apply = screen.getByRole('button', { name: 'Freeze matching bonds' }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(screen.getByText('Type a pattern that matches at least one bond.')).toBeTruthy();
    expect(props.onAddPattern).not.toHaveBeenCalled();
  });

  it('applies a pattern that matches, with its live count', async () => {
    const props = setup({ expert: true });
    fireEvent.change(screen.getByLabelText('SMARTS pattern for the bonds to freeze'), { target: { value: '[O]-[H]' } });
    await waitFor(() => expect(screen.getByText('matches 8 bonds in 3 molecules')).toBeTruthy(), { timeout: 3000 });
    fireEvent.click(screen.getByRole('button', { name: 'Freeze matching bonds' }));
    expect(props.onAddPattern).toHaveBeenCalledWith(expect.objectContaining({ kind: 'smarts', smarts: '[O]-[H]', scope: 'set' }));
  });

  it('says why a pattern is not valid, in the server\'s words', async () => {
    vi.mocked(api.postRulePreview).mockResolvedValue(preview({ valid_smarts: false, error: 'unbalanced parenthesis' }) as never);
    setup({ expert: true });
    fireEvent.change(screen.getByLabelText('SMARTS pattern for the bonds to freeze'), { target: { value: '(' } });
    await waitFor(() => expect(screen.getByText('This pattern is not valid: unbalanced parenthesis')).toBeTruthy(), { timeout: 3000 });
  });

  it('chooses ring opening from six or five atoms as the contract allows, or off', () => {
    const props = setup({ expert: true });
    const row = document.querySelector('[data-rule-row="ring_opening"]') as HTMLElement;
    fireEvent.click(within(row).getByRole('radio', { name: 'From 5 atoms' }));
    expect(props.onSet).toHaveBeenCalledWith('ring_opening', { min_ring_size: 5 });
    cleanup();
    const again = setup({ expert: true, options: { ring_opening: { min_ring_size: 6 } } });
    fireEvent.click(within(document.querySelector('[data-rule-row="ring_opening"]') as HTMLElement).getByRole('radio', { name: 'Off' }));
    expect(again.onSet).toHaveBeenCalledWith('ring_opening', null);
  });
});
