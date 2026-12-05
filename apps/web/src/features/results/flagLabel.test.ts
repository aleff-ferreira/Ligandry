import { describe, expect, it } from 'vitest';
import { flagLabel } from './flagLabel';

describe('flagLabel (F329)', () => {
  it('has words for the flags a result row can carry, none of them the bare code', () => {
    const codes = ['SUPPLIED_FILE_UNAUDITED', 'RIGID_BODY', 'ENGINE_DISAGREES', 'FROZEN_MOVED', 'OVER_LIMIT', 'PREP_FAILED', 'ADG-NA-TZ-CAPTURE'];
    for (const code of codes) {
      const label = flagLabel(code);
      expect(label, code).toBeTruthy();
      expect(label).not.toBe(code);
    }
    expect(flagLabel('ADG-NA-TZ-CAPTURE')).toBe('NA atom on a zinc pseudo-atom');
  });

  it('leaves a code it has no words for to be shown as the code', () => {
    expect(flagLabel('SOMETHING_NEW')).toBeNull();
  });
});
