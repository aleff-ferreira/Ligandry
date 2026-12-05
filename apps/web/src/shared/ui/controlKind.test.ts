// The word a control carries (see controlKind.ts).
import { describe, expect, it } from 'vitest';
import { controlKindWord } from './controlKind';

describe('controlKindWord', () => {
  it('says binder and non-binder in words, whichever spelling of the second the server or the fake API used', () => {
    expect(controlKindWord('binder')).toBe('binder');
    expect(controlKindWord('nonbinder')).toBe('non-binder');
    expect(controlKindWord('non_binder')).toBe('non-binder');
  });

  it('shows a value it does not know as written instead of calling it a binder', () => {
    expect(controlKindWord('reference')).toBe('reference');
  });
});
