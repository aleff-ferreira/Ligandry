import { describe, expect, it, vi } from 'vitest';
import { applyEffects, effectsFromAddress, type EffectsEnv } from './effects';
import { paintsInSoftware } from './effectsDetect';

function setup(over: Partial<EffectsEnv> & { kept?: string } = {}) {
  const root = document.createElement('html');
  const store = new Map<string, string>();
  if (over.kept) store.set('ligandry.effects', over.kept);
  const later: (() => void)[] = [];
  const env: EffectsEnv = {
    root,
    search: '',
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v) },
    idle: (work) => void later.push(work),
    detect: () => Promise.resolve(null),
    ...over,
  };
  return { env, root, store, later, flush: async () => { later.splice(0).forEach((w) => w()); await Promise.resolve(); await Promise.resolve(); } };
}

describe('the tier of the surfaces', () => {
  it('reads the address for a visit: full or light, and nothing else', () => {
    expect(effectsFromAddress('?effects=light')).toBe('light');
    expect(effectsFromAddress('?a=1&effects=full')).toBe('full');
    expect(effectsFromAddress('?effects=dark')).toBeNull();
    expect(effectsFromAddress('')).toBeNull();
  });

  it('puts the address first, and neither looks nor keeps anything', async () => {
    const detect = vi.fn(() => Promise.resolve(true));
    const s = setup({ search: '?effects=full', detect, kept: 'light' });
    applyEffects(s.env);
    expect(s.root.getAttribute('data-effects')).toBeNull();
    await s.flush();
    expect(detect).not.toHaveBeenCalled();
    expect(s.store.get('ligandry.effects')).toBe('light');
  });

  it('starts full, finds software when the page is idle, keeps it, and draws the next visit light from the first picture', async () => {
    const first = setup({ detect: () => Promise.resolve(true) });
    applyEffects(first.env);
    expect(first.root.getAttribute('data-effects')).toBeNull();
    await first.flush();
    expect(first.root.getAttribute('data-effects')).toBe('light');
    expect(first.store.get('ligandry.effects')).toBe('light');

    const next = setup({ kept: first.store.get('ligandry.effects') });
    applyEffects(next.env);
    expect(next.root.getAttribute('data-effects')).toBe('light');
  });

  it('goes back to full when a visit finds a GPU after one that found software', async () => {
    const s = setup({ kept: 'light', detect: () => Promise.resolve(false) });
    applyEffects(s.env);
    expect(s.root.getAttribute('data-effects')).toBe('light');
    await s.flush();
    expect(s.root.getAttribute('data-effects')).toBeNull();
    expect(s.store.get('ligandry.effects')).toBe('full');
  });

  it('writes the light tier on <html> and takes it off again for the full one: the full bench has no word of its own', async () => {
    const s = setup({ kept: 'light', detect: () => Promise.resolve(false) });
    s.root.setAttribute('data-effects', 'light');
    applyEffects(s.env);
    await s.flush();
    expect(s.root.hasAttribute('data-effects')).toBe(false);
    const asked = setup({ search: '?effects=full' });
    asked.root.setAttribute('data-effects', 'light');
    applyEffects(asked.env);
    expect(asked.root.hasAttribute('data-effects')).toBe(false);
  });

  it('claims nothing from a browser that says nothing', async () => {
    const s = setup({ kept: 'light', detect: () => Promise.resolve(null) });
    applyEffects(s.env);
    await s.flush();
    expect(s.root.getAttribute('data-effects')).toBe('light');
    const none = setup({ detect: () => Promise.resolve(null) });
    applyEffects(none.env);
    await none.flush();
    expect(none.root.getAttribute('data-effects')).toBeNull();
    expect(none.store.size).toBe(0);
  });

  it('draws the page when the browser keeps nothing or the look fails', async () => {
    const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    const s = setup({ storage: throwing, detect: () => Promise.resolve(true) });
    expect(() => applyEffects(s.env)).not.toThrow();
    await s.flush();
    expect(s.root.getAttribute('data-effects')).toBe('light');
    const nothing = setup({ storage: null, detect: () => Promise.reject(new Error('no chunk')) });
    applyEffects(nothing.env);
    await nothing.flush();
    expect(nothing.root.getAttribute('data-effects')).toBeNull();
  });
});

function context(name: string | null) {
  const lose = vi.fn();
  return {
    lose,
    gl: {
      getExtension: (extension: string) => {
        if (extension === 'WEBGL_lose_context') return { loseContext: lose };
        if (extension === 'WEBGL_debug_renderer_info' && name !== null) return { UNMASKED_RENDERER_WEBGL: 1, UNMASKED_VENDOR_WEBGL: 2 };
        return null;
      },
      getParameter: (p: number) => (p === 1 ? name : 'Vendor'),
    },
  };
}

describe('the look at the renderer', () => {
  it('says software for a name that says so, and gives the context back', () => {
    const c = context('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)');
    expect(paintsInSoftware(() => c.gl)).toBe(true);
    expect(c.lose).toHaveBeenCalledTimes(1);
  });

  it('says not software for a GPU', () => {
    expect(paintsInSoftware(() => context('ANGLE (NVIDIA, NVIDIA GeForce RTX 5070 Direct3D11 vs_5_0 ps_5_0, D3D11)').gl)).toBe(false);
    expect(paintsInSoftware(() => context('ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)').gl)).toBe(false);
  });

  it('says nothing when there is no context or the name is hidden', () => {
    expect(paintsInSoftware(() => null)).toBeNull();
    expect(paintsInSoftware(() => context(null).gl)).toBeNull();
    expect(paintsInSoftware(() => context('WebKit WebGL').gl)).toBeNull();
  });
});
