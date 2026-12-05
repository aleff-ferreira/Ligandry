// An engine the token table of 8.3 has no accent colour for (cellgemma) is still named and abbreviated properly, in the neutral ink the chip
// uses for an engine it does not know; an engine nobody knows keeps its id; the five keep their tokens.
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { engineStyle } from '../charts';
import { engineName } from '../chem';
import { EngineChip, engineDisplayName, engineKey } from './index';

describe('an engine without an accent token', () => {
  it('prints the name and the monogram of CellGemma and sets no engine accent', () => {
    const { container } = render(<EngineChip engine="cellgemma" full />);
    const chip = container.querySelector('[data-engine]') as HTMLElement;
    expect(chip.getAttribute('data-engine')).toBe('cellgemma');
    expect(chip.textContent).toContain('CG');
    expect(chip.textContent).toContain('CellGemma');
    expect(chip.style.getPropertyValue('--engine-accent')).toBe('');
    expect(engineKey('cellgemma')).toBeNull();
  });

  it('names it in sentences and charts the same way, and leaves unknown ids as they are', () => {
    expect(engineDisplayName('cellgemma')).toBe('CellGemma');
    expect(engineDisplayName('zz-test')).toBeNull();
    expect(engineName('cellgemma')).toBe('CellGemma');
    expect(engineName('zz-test')).toBe('zz-test');
    expect(engineStyle('cellgemma')).toMatchObject({ key: null, name: 'CellGemma', shape: 'circle', color: 'var(--ink-2)' });
    expect(engineStyle('zz-test').name).toBe('zz-test');
  });

  it('keeps the token name, monogram and accent of the five engines', () => {
    const { container } = render(<EngineChip engine="boltz2" full />);
    const chip = container.querySelector('[data-engine]') as HTMLElement;
    expect(chip.getAttribute('data-engine')).toBe('b2');
    expect(chip.textContent).toContain('B2');
    expect(chip.textContent).toContain('Boltz-2');
    expect(chip.style.getPropertyValue('--engine-accent')).toBe('var(--eng-b2)');
  });
});
