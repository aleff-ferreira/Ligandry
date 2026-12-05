import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdvancedPanel, ErrorSummary, PreviewStrip, SettingMeta, SettingRow, clearFieldErrors, useFieldErrors, useReportFieldError } from './index';
import { TooltipProvider } from './overlays';

// The settings pattern (docs/design/controls/CONTROLS_NOTES.md; UX_SPEC 4.4, 4.7): a default with its unit, a Changed marker, Reset, Compare, the fold of
// advanced settings that never hides a change, the error summary and the live cost line.

afterEach(() => {
  clearFieldErrors();
  window.sessionStorage.clear();
});

const wrap = (ui: React.ReactElement) => render(<TooltipProvider>{ui}</TooltipProvider>);

describe('SettingMeta', () => {
  it('states the default with its unit and where it comes from, and offers nothing while the value is the default', () => {
    wrap(<SettingMeta defaultText="50 runs" defaultWhy="Balanced preset" changed={false} onReset={vi.fn()} compare={<p>body</p>} />);
    const meta = document.querySelector('[data-setting-meta]') as HTMLElement;
    expect(meta.getAttribute('data-changed')).toBe('false');
    expect(within(meta).getByText('50 runs')).not.toBeNull();
    expect(within(meta).getByText('Balanced preset')).not.toBeNull();
    expect(within(meta).queryByText('Changed')).toBeNull();
    expect(screen.queryByRole('button', { name: /Reset/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Compare' })).toBeNull();
  });

  it('marks a changed value, resets it with a button that names what it resets, and compares it', async () => {
    const onReset = vi.fn();
    wrap(<SettingMeta defaultText="50 runs" changed onReset={onReset} resetLabel="Reset Search repetitions to its default" resetTo="Reset to 50 runs" compare={<p>the two values</p>} compareLabel="Search repetitions" />);
    expect(screen.getByText('Changed')).not.toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Reset Search repetitions to its default' }));
    expect(onReset).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByRole('button', { name: 'Compare' }));
    expect(screen.getByText('the two values')).not.toBeNull();
  });

  it('renders nothing when there is neither a default to state nor a change to mark', () => {
    const { container } = wrap(<SettingMeta changed={false} />);
    expect(container.querySelector('[data-setting-meta]')).toBeNull();
  });
});

describe('SettingMeta, when the default cannot be shown', () => {
  it('says why Reset is not there, in words, and shows no default: it never guesses one', () => {
    wrap(<SettingMeta changed={false} unavailableReason="Reset waits: Ligandry has not sent its defaults yet." resetLabel="Reset Padding to its default" />);
    const meta = document.querySelector('[data-setting-meta]') as HTMLElement;
    expect(meta.hasAttribute('data-defaults-unavailable')).toBe(true);
    expect(meta.querySelector('[data-setting-default]')).toBeNull();
    const reset = screen.getByRole('button', { name: 'Reset Padding to its default' }) as HTMLButtonElement;
    // A disabled control is never silent (2.8): its reason is printed beside it.
    expect(reset.disabled || reset.getAttribute('aria-disabled') === 'true').toBe(true);
    expect(screen.getByText('Reset waits: Ligandry has not sent its defaults yet.')).not.toBeNull();
  });

  it('prints the default when there is one, even if a reason for its absence was given', () => {
    wrap(<SettingMeta defaultText="4.0 Å" changed={false} unavailableReason="never shown" />);
    expect(screen.getByText('4.0 Å')).not.toBeNull();
    expect(screen.queryByText('never shown')).toBeNull();
  });
});

describe('SettingMeta, the pieces a row can add', () => {
  it('offers the server\'s own sentence about where the default comes from, on request', async () => {
    wrap(<SettingMeta defaultText="0.375 Å" changed={false} defaultBasis="ligandry/pocket.py DEFAULT_SPACING" />);
    expect(screen.queryByText('ligandry/pocket.py DEFAULT_SPACING')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Where this default comes from' }));
    expect(screen.getByText('ligandry/pocket.py DEFAULT_SPACING')).not.toBeNull();
  });

  it('lets a row that already carries its own marker turn the Changed chip off, and still offers Reset', () => {
    wrap(<SettingMeta defaultText="Frozen" changed showChanged={false} onReset={vi.fn()} />);
    expect(screen.queryByText('Changed')).toBeNull();
    expect(screen.getByRole('button', { name: 'Reset' })).not.toBeNull();
  });

  it('puts the previous value back with Restore, for a setting the draft\'s Undo does not reach', async () => {
    const onClick = vi.fn();
    wrap(<SettingMeta defaultText="7.4" changed={false} restore={{ label: 'Restore 7.4', onClick }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Restore 7.4' }));
    expect(onClick).toHaveBeenCalledOnce();
  });

  it('shows a Restore even when the value is at its default and no default is printed', () => {
    wrap(<SettingMeta changed={false} restore={{ label: 'Restore 12', onClick: vi.fn() }} />);
    expect(document.querySelector('[data-setting-meta]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Restore 12' })).not.toBeNull();
  });
});

describe('SettingRow', () => {
  it('resets with Alt+Backspace anywhere in the row, only while the value differs from the default', async () => {
    const onReset = vi.fn();
    const { rerender } = wrap(
      <SettingRow id="nrun" defaultText="50 runs" changed onReset={onReset}>
        <input aria-label="runs" />
      </SettingRow>,
    );
    await userEvent.click(screen.getByLabelText('runs'));
    await userEvent.keyboard('{Alt>}{Backspace}{/Alt}');
    expect(onReset).toHaveBeenCalledOnce();
    // A plain Backspace edits the text and resets nothing.
    await userEvent.keyboard('{Backspace}');
    expect(onReset).toHaveBeenCalledOnce();
    rerender(
      <TooltipProvider>
        <SettingRow id="nrun" defaultText="50 runs" changed={false} onReset={onReset}>
          <input aria-label="runs" />
        </SettingRow>
      </TooltipProvider>,
    );
    await userEvent.click(screen.getByLabelText('runs'));
    await userEvent.keyboard('{Alt>}{Backspace}{/Alt}');
    expect(onReset).toHaveBeenCalledOnce();
  });
});

describe('AdvancedPanel', () => {
  const changed = [{ id: 'nrun', label: 'Search repetitions (runs)', from: '50 runs', to: '80 runs', onReset: vi.fn() }];

  it('counts what changed in its title and lists it, with a Reset, while it is shut: a change is never hidden', async () => {
    wrap(
      <AdvancedPanel persistKey="t:1" title="Fine-tuning" changed={changed}>
        <p>the rows</p>
      </AdvancedPanel>,
    );
    expect(screen.getByText('1 changed')).not.toBeNull();
    const list = document.querySelector('[data-advanced-changed]') as HTMLElement;
    expect(within(list).getByText('Search repetitions (runs):')).not.toBeNull();
    await userEvent.click(within(list).getByRole('button', { name: 'Reset Search repetitions (runs) to its default' }));
    expect(changed[0]?.onReset).toHaveBeenCalledOnce();
  });

  it('hides the list when it is open, because the rows themselves show the change, and remembers being open for the session', async () => {
    const first = wrap(
      <AdvancedPanel persistKey="t:2" title="Fine-tuning" changed={changed}>
        <p>the rows</p>
      </AdvancedPanel>,
    );
    await userEvent.click(screen.getByText('Fine-tuning'));
    expect(document.querySelector('[data-advanced-changed]')).toBeNull();
    expect(window.sessionStorage.getItem('ligandry.advanced.t:2')).toBe('1');
    first.unmount();
    wrap(
      <AdvancedPanel persistKey="t:2" title="Fine-tuning">
        <p>the rows</p>
      </AdvancedPanel>,
    );
    expect((document.querySelector('details') as HTMLDetailsElement).open).toBe(true);
  });

  it('opens on a first visit when asked to (the Workbench layout), and then remembers what the person did', async () => {
    wrap(
      <AdvancedPanel persistKey="t:4" title="Fine-tuning" defaultOpen>
        <p>the rows</p>
      </AdvancedPanel>,
    );
    expect((document.querySelector('details') as HTMLDetailsElement).open).toBe(true);
    await userEvent.click(screen.getByText('Fine-tuning'));
    expect(window.sessionStorage.getItem('ligandry.advanced.t:4')).toBe('0');
  });

  it('offers a search only above the number of rows where finding one by eye stops being easy', async () => {
    const onQuery = vi.fn();
    const { rerender } = wrap(
      <AdvancedPanel persistKey="t:3" title="Fine-tuning" rowCount={6} query="" onQuery={onQuery}>
        <p>the rows</p>
      </AdvancedPanel>,
    );
    expect(document.querySelector('[data-advanced-search]')).toBeNull();
    rerender(
      <TooltipProvider>
        <AdvancedPanel persistKey="t:3" title="Fine-tuning" rowCount={7} query="" onQuery={onQuery}>
          <p>the rows</p>
        </AdvancedPanel>
      </TooltipProvider>,
    );
    await userEvent.type(screen.getByLabelText('Search these settings'), 'x');
    expect(onQuery).toHaveBeenLastCalledWith('x');
  });
});

describe('field errors and the error summary', () => {
  function Field({ message }: { message: string | null }) {
    useReportFieldError(message ? { id: 'f1', label: 'Padding', message, fieldId: 'pad' } : null);
    return <input id="pad" aria-label="pad" />;
  }
  function Summary() {
    return <ErrorSummary errors={useFieldErrors()} />;
  }

  it('opens the fold a field sits in before it focuses the field', async () => {
    render(
      <>
        <Summary />
        <details data-testid="fold">
          <summary>Fine-tuning</summary>
          <Field message="must be at most 20 Å." />
        </details>
      </>,
    );
    expect((screen.getByTestId('fold') as HTMLDetailsElement).open).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Padding: must be at most 20 Å.' }));
    expect((screen.getByTestId('fold') as HTMLDetailsElement).open).toBe(true);
    expect(document.activeElement).toBe(screen.getByLabelText('pad'));
  });

  it('lists every invalid field, links to it, and forgets it when it is valid again or leaves the page', async () => {
    const { rerender, unmount } = render(
      <>
        <Summary />
        <Field message="must be at most 20 Å." />
      </>,
    );
    const summary = screen.getByRole('status');
    expect(within(summary).getByText('1 setting needs a fix')).not.toBeNull();
    await userEvent.click(within(summary).getByRole('button', { name: 'Padding: must be at most 20 Å.' }));
    expect(document.activeElement).toBe(screen.getByLabelText('pad'));
    rerender(
      <>
        <Summary />
        <Field message={null} />
      </>,
    );
    expect(screen.queryByRole('status')).toBeNull();
    rerender(
      <>
        <Summary />
        <Field message="again" />
      </>,
    );
    expect(screen.getByRole('status')).not.toBeNull();
    unmount();
    act(() => undefined);
    const after = render(<Summary />);
    expect(after.container.querySelector('[data-error-summary]')).toBeNull();
  });

  it('lists one line per field when two problems are registered for it, the later one, and the earlier again once the later is gone (F251)', () => {
    function TwoProblems({ text }: { text: boolean }) {
      useReportFieldError({ id: 'pad', label: 'Padding', message: 'must be at most 20 Å.', fieldId: 'pad' });
      useReportFieldError(text ? { id: 'pad:text', label: 'Padding', message: 'Enter a number', fieldId: 'pad' } : null);
      return <input id="pad" aria-label="pad" />;
    }
    const { rerender } = render(
      <>
        <Summary />
        <TwoProblems text={false} />
      </>,
    );
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Padding: must be at most 20 Å.']);
    rerender(
      <>
        <Summary />
        <TwoProblems text />
      </>,
    );
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Padding: Enter a number']);
    expect(within(screen.getByRole('status')).getByText('1 setting needs a fix')).not.toBeNull();
    rerender(
      <>
        <Summary />
        <TwoProblems text={false} />
      </>,
    );
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Padding: must be at most 20 Å.']);
  });
});

describe('PreviewStrip', () => {
  it('prints each figure under its legend, dims them while the server recomputes, and keeps the evidence chip', () => {
    render(<PreviewStrip label="What these settings cost" items={[{ key: 'time', legend: 'Time', value: 'about 14 min' }, { key: 'disk', legend: 'Disk', value: '1.2 GB', secondary: true }]} updating updatingText="Updating the estimate..." evidence="estimate" announcement="The estimate is now about 14 min." />);
    const strip = screen.getByRole('region', { name: 'What these settings cost' });
    expect(strip.getAttribute('data-updating')).toBe('true');
    expect(within(strip).getByText('about 14 min')).not.toBeNull();
    expect(within(strip).getByText('Estimate')).not.toBeNull();
    expect(strip.querySelector('[data-preview-announce]')?.textContent).toBe('The estimate is now about 14 min.');
  });

  it('says why there is nothing to show instead of an empty line', () => {
    render(<PreviewStrip label="What these settings cost" items={[]} message="Choose molecules and an engine to see what this will cost." />);
    expect(screen.getByText('Choose molecules and an engine to see what this will cost.')).not.toBeNull();
  });
});
