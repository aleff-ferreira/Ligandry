// The Doctor's browser row: the status and the words follow what was measured.
import { describe, expect, it } from 'vitest';
import { browserRow, formatMs, SLOW_FRAME_MS } from './browserRow';

const GPU = 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Laptop GPU Direct3D11 vs_5_0 ps_5_0, D3D11)';
const SOFT = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)';
const report = (extra: Partial<Parameters<typeof browserRow>[0]> = {}) => ({ webgl2: true, renderer: GPU, software: false, atoms: 3615, frames: 30, medianMs: 3.4, ...extra });

describe('formatMs', () => {
  it('keeps a decimal under ten milliseconds and rounds above', () => {
    expect(formatMs(3.4)).toBe('3.4');
    expect(formatMs(9.96)).toBe('10.0');
    expect(formatMs(144.6)).toBe('145');
  });
});

describe('browserRow', () => {
  it('passes a GPU with the time and the renderer in words', () => {
    const row = browserRow(report());
    expect(row).toMatchObject({ id: 'browser-3d', group: 'browser', status: 'ok', title: '3D view in this browser', evidence: 'measured_here' });
    expect(row.detail).toBe(`Works, 3.4 ms per frame on ${GPU}.`);
    expect(row.measured).toMatchObject({ renderer: GPU, software: false, median_ms_per_frame: 3.4, frames: 30, atoms: 3615 });
    expect(row.how_we_know).toBe('Drew 3,615 atoms for 30 frames on a canvas that is not shown, timing each frame. The renderer name is the browser\'s own.');
  });

  it('notes software drawing, with the time and what to do', () => {
    const row = browserRow(report({ renderer: SOFT, software: true, medianMs: 144.7 }));
    expect(row.status).toBe('note');
    expect(row.detail).toBe('Works, but this browser draws in software (about 145 ms per frame). Turn on hardware acceleration in the browser settings.');
  });

  it('says it when the browser does not name its renderer, and does not call that software', () => {
    const row = browserRow(report({ renderer: '', medianMs: 6 }));
    expect(row.status).toBe('ok');
    expect(row.detail).toBe('Works, 6.0 ms per frame (this browser does not say what it draws with).');
    expect(row.measured).toMatchObject({ renderer: null });
  });

  it('notes a slow frame even when the renderer is hidden or a GPU', () => {
    expect(browserRow(report({ medianMs: SLOW_FRAME_MS })).status).toBe('note');
    expect(browserRow(report({ medianMs: SLOW_FRAME_MS - 1 })).status).toBe('ok');
    expect(browserRow(report({ medianMs: 90 })).detail).toContain('Works, but slowly: 90 ms per frame on ANGLE');
    expect(browserRow(report({ renderer: '', medianMs: 90 })).detail).toContain('(this browser does not say what it draws with)');
  });

  it('asks for attention when WebGL 2 is not there, in the words of the viewer', () => {
    const row = browserRow({ webgl2: false, renderer: '', software: false, atoms: 0, frames: 0, medianMs: null });
    expect(row.status).toBe('fix');
    expect(row.detail).toBe('WebGL 2 is not available. The 3D view shows its numeric twin instead.');
  });

  it('says why when the test drawing could not run', () => {
    const row = browserRow({ webgl2: true, renderer: GPU, software: false, atoms: 0, frames: 0, medianMs: null, reason: 'viewer: shader did not compile' });
    expect(row.status).toBe('note');
    expect(row.detail).toBe('The test drawing could not run: viewer: shader did not compile.');
  });
});
