import { describe, expect, it } from 'vitest';
import { AppError, asAppError, isChunkLoadError, toAppError } from './errors';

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

  // H6 (d): a file of the page that cannot be loaded (the tab is older than the install) is the browser's own words, and Chrome's, "Failed to fetch dynamically imported module",
  // start like a failed fetch: every caller of asAppError said "Ligandry is not responding" and sent the person to look for a server that was running.
  describe('a file of the page that could not be loaded', () => {
    const WORDS = [
      'Failed to fetch dynamically imported module: http://127.0.0.1:8000/assets/NewPocketPage-Dx3k9a.js',
      'error loading dynamically imported module: http://127.0.0.1:8000/assets/NewPocketPage-Dx3k9a.js',
      'Importing a module script failed.',
      'Unable to preload CSS for /assets/index-3f2a1b.css',
    ];

    it('is the stale-page error for every browser\'s words, never a network error', () => {
      for (const message of WORDS) {
        const e = asAppError(new TypeError(message));
        expect(e.code, message).toBe('E_STALE_PAGE');
        expect(e.isNetwork, message).toBe(false);
      }
    });

    it('says in the catalogue\'s words that the page is older than the install, and to reload it', () => {
      const e = asAppError(new TypeError(WORDS[0]));
      expect(e.cause_text).toBe('Ligandry could not load a file of this page. It was probably updated while this tab was open, and the file belongs to the version that was installed before.');
      expect(e.todo).toBe('Reload the page. It loads the version that is installed now.');
      expect(e.title).not.toMatch(/not responding/i);
      expect(e.raw).toBe(WORDS[0]);                                                  // what the browser said stays for "Copy details"
    });

    it('is told by its words alone, so a failed fetch of the API stays one and so does a bug', () => {
      expect(asAppError(new TypeError('Failed to fetch')).code).toBe('NETWORK');
      expect(asAppError(new TypeError("Cannot read properties of undefined (reading 'x')")).code).toBe('UNKNOWN');
      expect(isChunkLoadError(new TypeError(WORDS[1]))).toBe(true);
      expect(isChunkLoadError({ message: WORDS[2] })).toBe(true);
      expect(isChunkLoadError(new TypeError('Failed to fetch'))).toBe(false);
    });
  });
});

describe('toAppError and the fields a validation error names', () => {
  it('keeps each refused field with the request\'s own path, without the body the server puts in front', () => {
    const body = {
      detail: 'A peptide needs at least two residues.',
      error: { code: 'E_VALIDATION', severity: 'failure', title: 'A peptide needs at least two residues.', fixes: [], fields: [{ type: 'value_error', loc: ['body', 'peptide', 'sequence'], msg: 'too short', input: null }] },
    };
    const error = toAppError(422, body);
    expect(error.fields).toEqual([{ path: 'peptide.sequence', message: 'too short' }]);
  });

  it('has no fields when the server named none', () => {
    expect(toAppError(409, { error: { code: 'E_CONFLICT', severity: 'blocker', title: 't', fixes: [] } }).fields).toEqual([]);
    expect(toAppError(500, 'plain text').fields).toEqual([]);
  });
});
