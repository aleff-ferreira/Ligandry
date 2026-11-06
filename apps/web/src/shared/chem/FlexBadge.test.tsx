// FlexBadge (UX_SPEC 5.10, FX-9): the labels of 5.10, a shape beside every word, the qualifier of a count an engine does
// not report (U11) and the flags that never leave (U5).
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FlexBadge } from './FlexBadge';
import { summaries } from './fixtures';

const SUMMARIES = summaries();

describe('FlexBadge', () => {
  it.each([
    ['flexible', '14 free bonds'],
    ['custom', '3 frozen by you'],
    ['rigid', 'Rigid body (your choice)'],
    ['chemistry_rigid', 'No bond can rotate'],
    ['engine_decides', 'The engine decides'],
    ['supplied', 'Prepared elsewhere'],
  ])('says %s in the words of 5.10', (key, label) => {
    const { container } = render(<FlexBadge summary={SUMMARIES[key]!} />);
    expect(screen.getByText(label)).toBeTruthy();
    // A shape beside the word (L12): the mark is an svg, hidden from assistive technology, never the only carrier.
    expect(container.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(container.querySelector(`[data-flex-badge="${SUMMARIES[key]!.mode}"]`)).not.toBeNull();
  });

  it('says one bond in the singular', () => {
    render(<FlexBadge summary={{ ...SUMMARIES.flexible!, free: 1 }} />);
    expect(screen.getByText('1 free bond')).toBeTruthy();
  });

  it('borders the rigid body label like the stamp and never prints a free count beside it', () => {
    const { container } = render(<FlexBadge summary={SUMMARIES.rigid!} />);
    expect(container.querySelector('.border-2')).not.toBeNull();
    expect(screen.queryByText(/free bond/)).toBeNull();
  });

  it('labels the count of an engine that does not report it as estimated, never as confirmed (U11)', () => {
    render(<FlexBadge summary={SUMMARIES.estimated!} />);
    expect(screen.getByText('estimated')).toBeTruthy();
    expect(screen.queryByText(/engine confirmed/)).toBeNull();
  });

  it('says what the engine confirmed, and which engine does not report', () => {
    const { rerender } = render(<FlexBadge summary={SUMMARIES.flexible!} />);
    expect(screen.getByText('engine confirmed 14')).toBeTruthy();
    rerender(<FlexBadge summary={{ ...SUMMARIES.flexible!, basis: 'n/a', engine_confirmed: null }} engine="GNINA" />);
    expect(screen.getByText('GNINA does not report this')).toBeTruthy();
  });

  it('names the engine that keeps a large ring fixed', () => {
    render(<FlexBadge summary={SUMMARIES.flexible!} ringFixedIn={['GNINA']} />);
    expect(screen.getByText('Large ring fixed in GNINA')).toBeTruthy();
  });

  it('keeps every flag on the badge (U5)', () => {
    render(<FlexBadge summary={SUMMARIES.custom!} />);
    expect(screen.getByText('FREEZE_NOOP')).toBeTruthy();
  });

  it('never turns an unknown count into zero (U2)', () => {
    render(<FlexBadge summary={{ ...SUMMARIES.flexible!, free: null, engine_confirmed: null }} />);
    expect(screen.getByText('Free bonds: not known yet')).toBeTruthy();
    expect(screen.queryByText(/^0 free bonds/)).toBeNull();
  });
});
