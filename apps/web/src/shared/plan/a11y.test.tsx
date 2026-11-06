import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { unexplainedDisabledControls } from './a11y';

// The check behind AC-NEW-04 must be able to fail, or every screen that passes it proves nothing.

describe('unexplainedDisabledControls', () => {
  it('names a disabled control that points at no text', () => {
    render(
      <div>
        <button disabled>Start</button>
        <input type="radio" disabled aria-label="Three" aria-describedby="missing" />
      </div>,
    );
    expect(unexplainedDisabledControls(document.body)).toEqual(['button "Start"', 'input "Three"']);
  });

  it('names a control that is announced as unavailable (aria-disabled) with no reason', () => {
    render(<button aria-disabled="true">Start screening</button>);
    expect(unexplainedDisabledControls(document.body)).toEqual(['button "Start screening"']);
  });

  it('accepts a disabled control whose aria-describedby points at visible text', () => {
    render(
      <div>
        <button disabled aria-describedby="why">
          Start
        </button>
        <p id="why">Choose a protein first.</p>
        <input type="checkbox" disabled aria-label="Use" aria-describedby="why other" />
        <p id="other">And a box.</p>
      </div>,
    );
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });

  it('ignores controls that are enabled', () => {
    render(<button>Start</button>);
    expect(unexplainedDisabledControls(document.body)).toEqual([]);
  });
});
