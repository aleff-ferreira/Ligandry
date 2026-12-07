// F229: the receptor document as the server sends it (API_CONTRACT 5.2). The fixture is a real response of a live server (receptorFixture.ts), so a reader
// that follows another shape fails here instead of in front of a person.
import { describe, expect, it } from 'vitest';
import { normalizeReceptor } from './receptor';
import { receptorDoc } from './receptorFixture';

describe('normalizeReceptor: alternate positions', () => {
  it('reads the document the server sends: {atoms, policy, near_pocket, labels}', () => {
    const doc = receptorDoc();
    // The fixture really is what the server sends: 2 atoms with alternate positions, the server's own default, the labels in the file.
    expect(doc.altlocs).toEqual({ atoms: 2, policy: 'highest_occupancy', near_pocket: null, labels: ['A', 'B'] });
    const n = normalizeReceptor(doc);
    expect(n.altlocCount).toBe(2);
    expect(n.altlocChoice).toBe('highest_occupancy');
    expect(n.altlocLabels).toEqual(['A', 'B']);
  });

  it('follows the policy the server answers with after a choice (PATCH {altloc: "B"})', () => {
    const n = normalizeReceptor(receptorDoc({ altlocs: { atoms: 2, policy: 'B', near_pocket: null, labels: ['A', 'B'] }, choices: { ...(receptorDoc() as unknown as { choices: object }).choices, altloc: 'B' } }));
    expect(n.altlocCount).toBe(2);
    expect(n.altlocChoice).toBe('B');
  });

  it('keeps a position that is neither A nor B: the server accepts any label that is in the file', () => {
    const n = normalizeReceptor(receptorDoc({ altlocs: { atoms: 5, policy: 'C', near_pocket: null, labels: ['A', 'B', 'C'] } }));
    expect(n.altlocChoice).toBe('C');
    expect(n.altlocLabels).toEqual(['A', 'B', 'C']);
  });

  it('falls back to the stored choice when the policy is not in the document', () => {
    const n = normalizeReceptor(receptorDoc({ altlocs: { atoms: 2, labels: ['A', 'B'] }, choices: { ...(receptorDoc() as unknown as { choices: object }).choices, altloc: 'B' } }));
    expect(n.altlocChoice).toBe('B');
  });

  it('says there are none for a file without alternate positions', () => {
    const n = normalizeReceptor(receptorDoc({ altlocs: { atoms: 0, policy: 'highest_occupancy', near_pocket: null, labels: [] } }));
    expect(n.altlocCount).toBe(0);
    expect(n.altlocLabels).toEqual([]);
    expect(n.altlocChoice).toBe('highest_occupancy');
  });

  it('still reads the shapes of the fake API: a list of the atoms, and {count, choice}', () => {
    expect(normalizeReceptor(receptorDoc({ altlocs: [{ atom: 1 }, { atom: 2 }, { atom: 3 }] })).altlocCount).toBe(3);
    const counted = normalizeReceptor(receptorDoc({ altlocs: { count: 4, choice: 'A' } }));
    expect(counted.altlocCount).toBe(4);
    expect(counted.altlocChoice).toBe('A');
  });
});
