// One snapshot per device. Never move an explicit choice because newer readings arrived.
export interface Device {
  index: number;
  name: string;
  memory_mib: number;
  free_mib: number;
  load: number;
  temperature: number;
  state: 'ready' | 'busy' | 'leased' | 'cooling' | 'capacity';
  revision: string | null;
}

export interface Station {
  id: string;
  online: boolean;
  checked: number | null;
  engines: string[];
  cpu_threads?: number;
  ram_mib?: number;
  available_mib?: number;
  scratch_free_gib?: number;
  gpus: Device[];
}

export interface Inventory {
  nodes: Station[];
  minimum_mib: Record<string, number>;
  as_of: number;
}

export type Mode = 'auto' | 'fit' | 'free' | 'manual';
export interface Choice {
  target: string;
  mode: Mode;
}
export const automatic: Choice = { target: 'auto', mode: 'auto' };

export type Condition = Device['state'] | 'missing' | 'small' | 'unverified' | 'memory';

export function stationLabel(id: string): string {
  return id.slice(0, 1).toUpperCase() + id.slice(1);
}

export function gpuLabel(name: string): string {
  return name.replace(/^(NVIDIA\s+)?(GeForce\s+)?/i, '');
}

function condition(device: Device, minimum: number, supported: boolean): Condition {
  if (!supported) return 'missing';
  if (!device.revision) return 'unverified';
  if (device.memory_mib < minimum) return 'small';
  if (device.state !== 'ready') return device.state;
  return device.free_mib < minimum ? 'memory' : 'ready';
}

function ordinal(a: { device: Device; target: string }, b: { device: Device; target: string }) {
  return a.device.load - b.device.load || a.device.temperature - b.device.temperature || a.target.localeCompare(b.target);
}

/** The floor is the largest sequential stage, never the sum. These are admission limits, not forecasts.
 * Both shortcuts take a snapshot and pin the resulting GPU; only Automatic or a station can reschedule batches. */
export function assessPlacement(inventory: Inventory | undefined, engines: readonly string[], choice: Choice, readyOnly: boolean) {
  const minimum = Math.max(0, ...engines.map((name) => inventory?.minimum_mib[name] ?? 0));
  const nodes = (inventory?.nodes ?? []).map((node) => {
    const supported = node.online && engines.every((name) => node.engines.includes(name));
    const cards = node.gpus.map((device) => {
      const state = condition(device, minimum, supported);
      const compatible = state === 'ready' || (!readyOnly && ['busy', 'cooling', 'leased', 'memory', 'capacity'].includes(state));
      const target = node.id + ':' + device.index + '@' + (device.revision ?? '');
      return { node, device, state, compatible, target };
    });
    return { node, supported, cards, compatible: cards.some((card) => card.compatible), ready: cards.some((card) => card.state === 'ready') };
  });
  const cards = nodes.flatMap((node) => node.cards);
  const ready = cards.filter((card) => card.state === 'ready');
  const fit = [...ready].sort((a, b) => a.device.memory_mib - b.device.memory_mib || ordinal(a, b))[0];
  const free = [...ready].sort((a, b) => b.device.free_mib - a.device.free_mib || ordinal(a, b))[0];
  const card = cards.find((row) => row.target === choice.target);
  const station = nodes.find(({ node }) => node.id === choice.target);
  const pinned = choice.target !== 'auto';
  const blocked = pinned && !(card?.compatible || station?.compatible);
  const waiting = pinned && !blocked && !(card?.state === 'ready' || station?.ready);
  return { nodes, minimum, ready: ready.length, total: cards.length, fit, free, card, station, blocked, waiting };
}
