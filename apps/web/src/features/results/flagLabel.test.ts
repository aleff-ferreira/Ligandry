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
    // The same words as the flag's own button (NaTzCaptureFlag), whose popover says what the capture means.
    expect(flagLabel('ADG-NA-TZ-CAPTURE')).toBe('NA-TZ capture');
  });

  it('leaves a code it has no words for to be shown as the code', () => {
    expect(flagLabel('SOMETHING_NEW')).toBeNull();
  });
});
