// F177: the energy terms of a molecule are the terms of one pose. The route answers for AutoDock-GPU's best pose unless `pose_id` (and `engine`) name another one.
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { keys } from './keys';
import { energyQuery } from './queries';

afterEach(() => vi.unstubAllGlobals());

const answer = (doc: unknown) => vi.fn(async (_url: string) => new Response(JSON.stringify(doc), { status: 200 }));

describe('energyQuery', () => {
  it('asks for the best pose when no pose is named, as before', async () => {
    const fetch = answer({ available: true, terms: {} });
    vi.stubGlobal('fetch', fetch);
    await new QueryClient().fetchQuery(energyQuery('r1', 'lig a'));
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/runs/r1/results/lig%20a/energy');
  });

  it('asks for the pose on show, with its engine, and keeps each pose\'s answer under a key of its own', async () => {
    const fetch = answer({ available: true, pose_id: 'p2', run: 7, terms: {} });
    vi.stubGlobal('fetch', fetch);
    const client = new QueryClient();
    await client.fetchQuery(energyQuery('r1', 'lig', { poseId: '0a4f68abf24f860e-7', engine: 'autodock-gpu' }));
    expect(fetch.mock.calls[0]?.[0]).toBe('/api/runs/r1/results/lig/energy?engine=autodock-gpu&pose_id=0a4f68abf24f860e-7');
    await client.fetchQuery(energyQuery('r1', 'lig', { poseId: '0a4f68abf24f860e-2', engine: 'autodock-gpu' }));
    await client.fetchQuery(energyQuery('r1', 'lig'));
    expect(fetch).toHaveBeenCalledTimes(3);
    const keysHeld = client.getQueryCache().getAll().map((q) => JSON.stringify(q.queryKey));
    expect(new Set(keysHeld).size).toBe(3);
    // The molecule's best-pose key is a prefix of its poses' keys, so one invalidation reaches them all.
    const base = keys.energy('r1', 'lig');
    expect(keys.energy('r1', 'lig', 'p', 'autodock-gpu').slice(0, base.length)).toEqual([...base]);
  });
});
