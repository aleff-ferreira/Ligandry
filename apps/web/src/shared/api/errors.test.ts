import { describe, expect, it } from 'vitest';
import { AppError, asAppError } from './errors';

describe('asAppError', () => {
  it('says the server did not respond only for what a failed fetch throws', () => {
    for (const message of ['Failed to fetch', 'NetworkError when attempting to fetch resource.', 'Load failed', 'Network request failed']) {
      expect(asAppError(new TypeError(message)).code, message).toBe('NETWORK');
    }
  });

  it('does not blame the network for a bug in a page', () => {
    const bug = asAppError(new TypeError("Cannot read properties of undefined (reading '0')"));
    expect(bug.code).toBe('UNKNOWN');
    expect(bug.cause_text).toContain("Cannot read properties of undefined (reading '0')");
    expect(asAppError(new Error('something else broke')).code).toBe('UNKNOWN');
    expect(asAppError('a string').code).toBe('UNKNOWN');
  });

  it('keeps an AppError as it is', () => {
    const e = new AppError({ code: 'PLAN_STALE', status: 409, severity: 'invalid', title: 't' });
    expect(asAppError(e)).toBe(e);
  });
});
