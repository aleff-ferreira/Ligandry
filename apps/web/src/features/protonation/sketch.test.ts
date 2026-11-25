import { expect, it, vi } from 'vitest';
import { emptyDrawing, fitDrawing, observeDrawing, readDrawing, type Ketcher } from './sketch';

function fixture() {
  const graph = {
    atoms: new Map([[0, { charge: 0 }], [1, { charge: 1 }]]),
    bonds: { size: 1 },
    findConnectedComponents: () => [{ size: 2 }],
  };
  let changed = () => {};
  const api = {
    editor: {
      struct: () => graph,
      subscribe: (_: string, cb: () => void) => { changed = cb; return cb; },
      unsubscribe: vi.fn(),
    },
    containsReaction: () => false,
    getMolfile: vi.fn(async () => 'title\nM  V30 BEGIN CTAB\nM  END\n'),
    getSmiles: vi.fn(async () => 'C[NH3+]'),
  };
  return { api, ketcher: api as unknown as Ketcher, graph, change: () => changed() };
}

it('preserves the charged MOL and keeps the readable preview separate', async () => {
  const { api, ketcher } = fixture();
  const snapshot = await readDrawing(ketcher);
  expect(snapshot).toMatchObject({ atoms: 2, bonds: 1, charge: 1, fragments: 1, smiles: 'C[NH3+]' });
  expect(api.getMolfile).toHaveBeenCalledWith('v3000');
  api.getSmiles.mockResolvedValue(snapshot.mol);
  expect((await readDrawing(ketcher)).smiles).toBe('');
});

it('serializes Indigo conversions and discards stale results after an edit and a clear', async () => {
  const { api, ketcher, graph, change } = fixture();
  let resolveMol!: (value: string) => void;
  api.getMolfile.mockImplementationOnce(() => new Promise<string>((finish) => { resolveMol = finish; }));
  const publish = vi.fn(), pending = vi.fn(), fail = vi.fn();
  const watch = observeDrawing(ketcher, pending, publish, fail);
  watch.refresh();
  await Promise.resolve();
  expect(api.getSmiles).not.toHaveBeenCalled();
  change();
  graph.atoms.clear();
  change();
  resolveMol('M  END');
  await vi.waitFor(() => expect(publish).toHaveBeenCalledWith(emptyDrawing));
  expect(publish).toHaveBeenCalledTimes(1);
  expect(pending).toHaveBeenCalledTimes(3);
  expect(fail).not.toHaveBeenCalled();
  watch.stop();
  expect(api.editor.unsubscribe).toHaveBeenCalledOnce();
});

it('rejects reactions and incomplete exports before a calculation can use them', async () => {
  const { api, ketcher } = fixture();
  api.getMolfile.mockResolvedValue('');
  await expect(readDrawing(ketcher)).rejects.toThrow('export');
  api.containsReaction = () => true;
  await expect(readDrawing(ketcher)).rejects.toThrow('reaction');
});

it('fits atom labels inside a narrow canvas without overriding the fitted zoom', () => {
  let zoom = 1;
  const api = { editor: { zoom: (value = zoom) => (zoom = value) } } as unknown as Ketcher;
  const box = (left: number, right: number) => ({
    getBoundingClientRect: () => ({ left, right, width: right - left, top: 70, bottom: 90, height: 20 }),
  });
  const canvas = {
    getBoundingClientRect: () => ({ width: 300, height: 340 }),
    querySelectorAll: () => [box(-15, 10), box(292, 315)],
  };
  const frame = { contentDocument: { querySelector: () => canvas } } as unknown as HTMLIFrameElement;
  expect(fitDrawing(api, frame)).toBeCloseTo(0.8);
});
