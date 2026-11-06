// The calls NEW.FLEX makes (API_CONTRACT 7.4 to 7.7): a ledger row is read as the contract defines it, a field the server left
// out is unknown and never a zero (U2), and an audit that answers 202 is waited for.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.fn();
vi.mock('../../shared/api', () => ({
  api: { GET: (...a: unknown[]) => get(...a), POST: vi.fn() },
  keys: { planLigands: (id: string, page: unknown) => ['plan', id, 'ligands', page] },
  unwrap: (r: { data?: unknown; error?: unknown }) => {
    if (r.error !== undefined) throw new Error('error');
    return r.data;
  },
}));

const { fetchAudit, flattenLedger, readRow } = await import('./api');

beforeEach(() => {
  get.mockReset();
  vi.useFakeTimers();
});

describe('readRow', () => {
  it('reads a field the server left out as unknown, never as a count of zero', () => {
    const r = readRow({ name: 'x' });
    expect(r.free).toBeNull();
    expect(r.atoms).toBeNull();
    expect(r.rdkit_strict).toBeNull();
    expect(r.frozen).toBeNull();
    expect(r.flags).toEqual([]);
    expect(r.engines).toEqual({});
    expect(r.prep).toEqual({ seconds: null, ok: null, error: null });
    expect(r.safe_name).toBe('x');
  });
  it('keeps what the server sent, including a real zero', () => {
    const r = readRow({ name: 'x', free: 0, flags: ['HIGH_TORSIONS'], prep: { seconds: 1, ok: false, error: 'e' } });
    expect(r.free).toBe(0);
    expect(r.flags).toEqual(['HIGH_TORSIONS']);
    expect(r.prep.ok).toBe(false);
  });
  it('flattens pages in order', () => {
    expect(flattenLedger({ pages: [{ rows: [{ name: 'a' }, { name: 'b' }] }, { rows: [{ name: 'c' }] }], pageParams: [] } as never).map((r) => r.name)).toEqual(['a', 'b', 'c']);
    expect(flattenLedger(undefined)).toEqual([]);
  });
});

describe('fetchAudit', () => {
  const audit = { schema: 1, ligand: 'x' };
  it('returns the audit when the server has it', async () => {
    get.mockResolvedValueOnce({ data: audit, response: { status: 200 } });
    await expect(fetchAudit('p', 'x')).resolves.toBe(audit);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('waits for the job when the server answers 202, then asks again (7.5)', async () => {
    get
      .mockResolvedValueOnce({ data: { job_id: 'j1', status: 'running' }, response: { status: 202 } })
      .mockResolvedValueOnce({ data: { status: 'running' }, response: { status: 200 } })
      .mockResolvedValueOnce({ data: { status: 'finished' }, response: { status: 200 } })
      .mockResolvedValueOnce({ data: audit, response: { status: 200 } });
    const result = fetchAudit('p', 'x');
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(1_500);
    await expect(result).resolves.toBe(audit);
    expect(get.mock.calls.map((c) => c[0])).toEqual(['/api/plan/{id}/ligands/{name}/audit', '/api/jobs/{id}', '/api/jobs/{id}', '/api/plan/{id}/ligands/{name}/audit']);
  });

  it('says why when the job failed, instead of returning something', async () => {
    get.mockResolvedValueOnce({ data: { job_id: 'j1', status: 'running' }, response: { status: 202 } }).mockResolvedValueOnce({ data: { status: 'failed', error: { title: 'RDKit could not embed this molecule' } }, response: { status: 200 } });
    const result = fetchAudit('p', 'x');
    const assertion = expect(result).rejects.toThrow('RDKit could not embed this molecule');
    await vi.advanceTimersByTimeAsync(1_500);
    await assertion;
  });
});
