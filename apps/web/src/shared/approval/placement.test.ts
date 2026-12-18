import { describe, expect, it } from 'vitest';
import { assessPlacement, automatic, gpuLabel, type Device, type Inventory } from './placement';

const gpu = (index: number, total: number, free: number, patch?: Partial<Device>): Device => ({
  index, name: 'NVIDIA GeForce RTX 4090', memory_mib: total, free_mib: free, load: 0, temperature: 30, state: 'ready', revision: '1234567890abcdef', ...patch,
});
const fleet = (...gpus: Device[]): Inventory => ({
  nodes: [{ id: 'station', checked: 1, online: true, engines: ['large', 'small'], gpus }],
  minimum_mib: { small: 512, large: 19456 }, as_of: 1,
});
const selected = { mode: 'manual', target: 'station:1@1234567890abcdef' } as const;

describe('GPU placement', () => {
  it('distinguishes smallest suitable card from largest free memory and respects the highest sequential floor', () => {
    const data = fleet(gpu(0, 24576, 23000), gpu(1, 12282, 11000), gpu(2, 49152, 40000, { state: 'busy' }));
    const small = assessPlacement(data, ['small'], automatic, false);
    expect(small.fit?.device.index).toBe(1);
    expect(small.free?.device.index).toBe(0);
    const mixed = assessPlacement(data, ['large', 'small'], selected, false);
    expect(mixed.minimum).toBe(19456);
    expect(mixed.fit?.device.index).toBe(0);
    expect(mixed.card?.state).toBe('small');
    expect(mixed.blocked).toBe(true);
    expect(gpuLabel(data.nodes[0]!.gpus[0]!.name)).toBe('RTX 4090');
  });

  it('skips stale, too hot or full devices and uses lower load then temperature to break ties', () => {
    const data = fleet(gpu(0, 8192, 8000, { revision: null }), gpu(1, 8192, 8000, { state: 'cooling' }),
      gpu(2, 8192, 8000, { load: 5 }), gpu(3, 8192, 8000, { temperature: 38 }), gpu(4, 8192, 8000), gpu(5, 8192, 256));
    const choice = assessPlacement(data, ['small'], selected, false);
    expect(choice.ready).toBe(3);
    expect(choice.fit?.device.index).toBe(4);
    expect(choice.free?.device.index).toBe(4);
    expect(choice.waiting).toBe(true);
    expect(choice.card?.device.index).toBe(1);
    expect(assessPlacement(data, ['small'], selected, true).blocked).toBe(true);
    expect(assessPlacement(data, ['small'], { ...selected, target: 'station' }, true).blocked).toBe(false);
  });

  it('blocks a pin if inventory expires, a device is reordered or an engine is missing', () => {
    const data = fleet(gpu(1, 24576, 23000));
    expect(assessPlacement(data, ['unknown'], selected, false).blocked).toBe(true);
    expect(assessPlacement(data, [], selected, false).blocked).toBe(false);
    data.nodes[0]!.gpus[0]!.revision = 'fedcba0987654321';
    expect(assessPlacement(data, [], selected, false).blocked).toBe(true);
    expect(assessPlacement(undefined, [], selected, false).blocked).toBe(true);
    expect(assessPlacement(undefined, [], automatic, false).blocked).toBe(false);
    data.nodes[0]!.online = false;
    expect(assessPlacement(data, [], { mode: 'manual', target: 'station' }, false).blocked).toBe(true);
  });
});
