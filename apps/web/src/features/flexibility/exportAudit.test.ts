// Export audit (UX_SPEC 5.5, U10, U5): the ledger as the server sent it, with the stamp, the limits with their source and date,
// the `Not sampled` text and every flag, paged until the end, and stoppable.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Plan } from '../../shared/api';
import * as api from './api';
import { collectAudit } from './exportAudit';

vi.mock('./api', async (importOriginal) => ({ ...(await importOriginal<typeof api>()), fetchLedgerPage: vi.fn() }));

const row = (name: string, flags: string[] = []) => ({ name, safe_name: name, flags });
const page = (rows: unknown[], total: number, next: string | null) => ({ rows, total, total_is_estimate: false, next_cursor: next, applied: { sort: '', filter: '', q: '' } });
const plan = (stamp: 'rigid_body' | null = null) =>
  ({ plan_id: 'pln-1', plan_hash: 'ph', flexibility: { stamp, mode: 'flexible', headline_plain: '3 molecules: all free to bend.', options: { amides: 'frozen' }, limits: { adg: { max_torsions: 12, source: 'probe', checked_at: '2026-10-13T09:00:00.000Z' } }, audit: { status: 'complete', method: 'full', audited: 3, of: 3 } } }) as unknown as Plan;

beforeEach(() => {
  vi.mocked(api.fetchLedgerPage).mockReset();
});

describe('collectAudit', () => {
  it('pages through the whole ledger and keeps every flag of every molecule (I13)', async () => {
    vi.mocked(api.fetchLedgerPage)
      .mockResolvedValueOnce(page([row('a', ['HIGH_TORSIONS']), row('b')], 3, 'c1') as never)
      .mockResolvedValueOnce(page([row('c', ['OVER_LIMIT'])], 3, null) as never);
    const progress: [number, number][] = [];
    const doc = await collectAudit(plan(), new Set(), (d, t) => progress.push([d, t]), new AbortController().signal, () => new Date('2026-11-06T10:00:00.000Z'));
    expect(doc.ligands.map((l) => l.name)).toEqual(['a', 'b', 'c']);
    expect(doc.ligands[0]?.flags).toEqual(['HIGH_TORSIONS']);
    expect(progress).toEqual([[2, 3], [3, 3]]);
    expect(vi.mocked(api.fetchLedgerPage).mock.calls[1]?.[2]).toBe('c1');
    expect(doc).toMatchObject({ kind: 'ligandry.flex.audit', plan_id: 'pln-1', plan_hash: 'ph', exported_at: '2026-11-06T10:00:00.000Z', selection: null, mode: 'flexible', stamp: null });
  });

  it('carries the stamp of a rigid-body choice, the limits with their source and date, and the text of what is not sampled (U10, U12, FX-15)', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('a')], 1, null) as never);
    const doc = await collectAudit(plan('rigid_body'), new Set(), () => undefined, new AbortController().signal);
    expect(doc.stamp).toBe('rigid_body');
    expect(doc.limits).toMatchObject({ adg: { source: 'probe', checked_at: '2026-10-13T09:00:00.000Z' } });
    expect(doc.not_sampled.startsWith('What these engines do not explore.')).toBe(true);
    expect(doc.audit).toMatchObject({ method: 'full' });
    expect(doc.headline).toBe('3 molecules: all free to bend.');
  });

  it('exports only the molecules that were selected, and says which', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('a'), row('b'), row('c')], 3, null) as never);
    const doc = await collectAudit(plan(), new Set(['b']), () => undefined, new AbortController().signal);
    expect(doc.ligands.map((l) => l.name)).toEqual(['b']);
    expect(doc.selection).toEqual(['b']);
  });

  it('asks for the biggest page the contract allows and for the whole set, whatever filter the person had on', async () => {
    vi.mocked(api.fetchLedgerPage).mockResolvedValue(page([row('a')], 1, null) as never);
    await collectAudit(plan(), new Set(), () => undefined, new AbortController().signal);
    expect(vi.mocked(api.fetchLedgerPage).mock.calls[0]).toEqual(['pln-1', { status: 'all', q: '', sort: '', filter: '' }, undefined, expect.anything(), 1000]);
  });

  it('stops when the person stops it', async () => {
    const controller = new AbortController();
    vi.mocked(api.fetchLedgerPage).mockImplementation(async () => {
      controller.abort();
      throw new DOMException('aborted', 'AbortError');
    });
    await expect(collectAudit(plan(), new Set(), () => undefined, controller.signal)).rejects.toThrow();
  });
});
