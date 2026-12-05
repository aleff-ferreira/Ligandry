// One WebGL context per viewer, and every context given back when its viewer leaves the page (F222). Here the stage is the real
// stage and the controller the real controller; only the renderer (the GPU) is replaced, and the canvas is given a counted fake
// context, so what is checked is the bookkeeping of the whole chain: mount, unmount, the probe that asks whether WebGL 2 exists.
// A browser that evicts the oldest of sixteen live contexts is not reproducible here; the count is the cause of that, not the symptom.
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { demoReceptorPdb } from './fixtures';
import { ViewerShell } from './index';

const contexts = vi.hoisted(() => ({
  created: 0,
  released: 0,
  /** How many times a canvas was asked for a context, answered or not. */
  asked: 0,
  /** The browser cannot make a context now (the GPU process is restarting, say). */
  refuse: false,
}));

vi.mock('./gl/renderer', () => ({
  Renderer: class {
    maxTargetSize = 4096;
    setPart(): void {}
    setDots(): void {}
    appendDots(): void {}
    draw(): void {}
    renderToPixels(): Uint8Array {
      return new Uint8Array(0);
    }
    dispose(): void {}
  },
}));

const PDB = demoReceptorPdb();

beforeEach(() => {
  contexts.created = 0;
  contexts.released = 0;
  contexts.asked = 0;
  contexts.refuse = false;
  const made = new WeakMap<HTMLCanvasElement, object>();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, kind: string) {
    if (kind !== 'webgl2') return null;
    contexts.asked += 1;
    if (contexts.refuse) return null;
    let gl = made.get(this);
    if (!gl) {
      contexts.created += 1;
      gl = {
        getExtension: (name: string) =>
          name === 'WEBGL_lose_context'
            ? {
                loseContext: () => {
                  contexts.released += 1;
                },
              }
            : null,
        getParameter: () => '',
        isContextLost: () => false,
      };
      made.set(this, gl);
    }
    return gl;
  } as never);
});

describe('the stage and its context', () => {
  it('gives the context back every time the viewer leaves the page, however often it comes and goes', async () => {
    for (let i = 1; i <= 4; i += 1) {
      const { unmount } = render(<ViewerShell webgl2Available structureText={PDB} />);
      await waitFor(() => expect(contexts.created).toBe(i));
      unmount();
      expect(contexts.released, `after ${i} mounts`).toBe(i);
    }
  });

  it('makes no context at all for a viewer that left before its renderer had loaded, and so gives none back', async () => {
    const { unmount } = render(<ViewerShell webgl2Available structureText={PDB} />);
    unmount();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(contexts.created).toBe(0);
    expect(contexts.released).toBe(0);
  });
});

describe('detectWebGL2', () => {
  const fresh = async () => {
    vi.resetModules();
    return (await import('./ViewerShell')).detectWebGL2;
  };

  it('gives back the context it asked for to find out, and keeps its answer when it is yes', async () => {
    vi.stubGlobal('WebGL2RenderingContext', class {});
    const detectWebGL2 = await fresh();
    expect(detectWebGL2()).toBe(true);
    expect(contexts.created).toBe(1);
    expect(contexts.released, 'the probe context is not left to the collector').toBe(1);
    expect(detectWebGL2()).toBe(true);
    expect(contexts.created, 'a yes is kept: no second probe').toBe(1);
    vi.unstubAllGlobals();
  });

  it('does not keep a no: a context that could not be made once may be made later, so the question is asked again (F223)', async () => {
    vi.stubGlobal('WebGL2RenderingContext', class {});
    const detectWebGL2 = await fresh();
    contexts.refuse = true;
    expect(detectWebGL2()).toBe(false);
    expect(detectWebGL2()).toBe(false);
    expect(contexts.asked, 'each question is asked of the browser').toBe(2);
    contexts.refuse = false;
    expect(detectWebGL2(), 'the browser can make one now').toBe(true);
    vi.unstubAllGlobals();
  });
});

describe('a viewer that cannot ask a browser without WebGL 2 on every render (F223)', () => {
  it('asks once for each mount, not at every render, and asks again at the next mount', async () => {
    vi.stubGlobal('WebGL2RenderingContext', class {});
    vi.resetModules();
    const { ViewerShell: Fresh } = await import('./index');
    contexts.refuse = true;
    const { rerender, unmount } = render(<Fresh structureText={PDB} />);
    expect(screen.getByText(/3D view needs WebGL 2/)).toBeTruthy();
    rerender(<Fresh structureText={PDB} loading />);
    rerender(<Fresh structureText={PDB} />);
    expect(contexts.asked, 'three renders, one question').toBe(1);
    unmount();
    contexts.refuse = false;
    render(<Fresh structureText={PDB} />);
    await waitFor(() => expect(contexts.created).toBeGreaterThan(0));
    expect(screen.queryByText(/3D view needs WebGL 2/)).toBeNull();
    vi.unstubAllGlobals();
  });
});
