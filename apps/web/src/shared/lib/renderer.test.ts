// Reading the renderer string and calling it software only when its name says so.
import { describe, expect, it } from 'vitest';
import { isSoftwareRenderer, readRendererInfo } from './renderer';

const stub = (renderer: string | null, vendor = 'Google Inc.') => ({
  RENDERER: 0x1f01,
  VENDOR: 0x1f00,
  getExtension: (name: string) => (name === 'WEBGL_debug_renderer_info' && renderer !== null ? { UNMASKED_RENDERER_WEBGL: 0x9246, UNMASKED_VENDOR_WEBGL: 0x9245 } : null),
  getParameter: (p: number) => (p === 0x9246 ? renderer : p === 0x9245 ? vendor : 'x'),
});

describe('isSoftwareRenderer', () => {
  it('knows the software rasterisers by name', () => {
    expect(isSoftwareRenderer('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)')).toBe(true);
    expect(isSoftwareRenderer('ANGLE (Mesa, llvmpipe (LLVM 15.0.7, 256 bits), OpenGL 4.5)')).toBe(true);
    expect(isSoftwareRenderer('Microsoft Basic Render Driver')).toBe(true);
    expect(isSoftwareRenderer('Software Rasterizer')).toBe(true);
    expect(isSoftwareRenderer('ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0)')).toBe(true);
  });
  it('does not call a GPU software', () => {
    expect(isSoftwareRenderer('ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Laptop GPU Direct3D11 vs_5_0 ps_5_0, D3D11)')).toBe(false);
    expect(isSoftwareRenderer('Apple M3 Pro')).toBe(false);
    expect(isSoftwareRenderer('Mesa Intel(R) UHD Graphics 620 (KBL GT2)')).toBe(false);
    expect(isSoftwareRenderer('')).toBe(false);
  });
});

describe('readRendererInfo', () => {
  it('reads the unmasked renderer and says whether it is software', () => {
    const info = readRendererInfo(stub('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)'));
    expect(info.software).toBe(true);
    expect(info.renderer).toContain('SwiftShader');
    expect(info.vendor).toBe('Google Inc.');
  });
  it('says a GPU is not software', () => {
    expect(readRendererInfo(stub('ANGLE (NVIDIA, NVIDIA GeForce RTX 5070, D3D11)')).software).toBe(false);
  });
  it('claims nothing when the browser hides the renderer', () => {
    expect(readRendererInfo(stub(null))).toEqual({ renderer: '', vendor: '', software: false });
    expect(readRendererInfo(stub('WebKit WebGL'))).toEqual({ renderer: '', vendor: 'Google Inc.', software: false });
  });
  it('survives a context that throws', () => {
    const throwing = { RENDERER: 1, VENDOR: 2, getExtension: () => { throw new Error('lost'); }, getParameter: () => '' };
    expect(readRendererInfo(throwing)).toEqual({ renderer: '', vendor: '', software: false });
  });
});
