// F260: the computer fingerprint line of the Record page reads both shapes a sealed Record can hold.
import { describe, expect, it } from 'vitest';
import { hostLine } from './host';

describe('hostLine', () => {
  it('prints the GPU of a Record sealed before the fingerprint was fixed (objects in gpus, a null driver) without [object Object]', () => {
    // environment.host of runs 1f596185a97f, 568ca62b98de and e52c8e5ebe95 on the owner's machine.
    const line = hostLine({
      arch: 'x86_64',
      distro: 'ubuntu',
      distro_version: 'ubuntu',
      driver: null,
      gpus: [{ index: 0, name: 'NVIDIA GeForce RTX 5070 Laptop GPU', memory_mb: 8151, driver: '592.02', compute_cap: '12.0' }],
    } as never);
    expect(line).not.toContain('[object Object]');
    expect(line).toBe('x86_64 · ubuntu · NVIDIA GeForce RTX 5070 Laptop GPU · driver 592.02');
  });

  it('prints the fingerprint of a current Record: names in gpus, the version, the driver', () => {
    expect(hostLine({ arch: 'x86_64', distro_version: '24.04', gpus: ['RTX 5070'], driver: '592.02' })).toBe('x86_64 · 24.04 · RTX 5070 · driver 592.02');
  });

  it('prefers the driver the Record states and lists every GPU once by name', () => {
    const line = hostLine({
      arch: 'x86_64',
      distro_version: '22.04',
      driver: '550.54',
      gpus: [{ name: 'RTX 3090', driver: '535.1' }, 'RTX 5090'],
    });
    expect(line).toBe('x86_64 · 22.04 · RTX 3090 · RTX 5090 · driver 550.54');
  });

  it('says what it has for a computer without a GPU, a version or a driver', () => {
    expect(hostLine({ arch: 'aarch64', gpus: [] })).toBe('aarch64');
    expect(hostLine({ arch: 'x86_64', distro: 'ubuntu', gpus: null })).toBe('x86_64 · ubuntu');
    expect(hostLine({})).toBe('');
  });
});
