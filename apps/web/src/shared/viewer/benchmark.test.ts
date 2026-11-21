// The Doctor's drawing test: the procedure, against a stubbed context and a fake clock.
import { describe, expect, it, vi } from 'vitest';
import { measureViewer, median, type BenchmarkDeps } from './benchmark';
import { demoLigandPdb, syntheticProteinPdb } from './fixtures';
import { parseStructure } from './structure';

const RENDERER = 0x9246;
const stubContext = (renderer: string | null, lose = vi.fn()) =>
  ({
    getExtension: (name: string) => {
      if (name === 'WEBGL_debug_renderer_info') return renderer === null ? null : { UNMASKED_RENDERER_WEBGL: RENDERER, UNMASKED_VENDOR_WEBGL: 0x9245 };
      if (name === 'WEBGL_lose_context') return { loseContext: lose };
      return null;
    },
    getParameter: (p: number) => (p === RENDERER ? renderer : 'x'),
  }) as unknown as WebGL2RenderingContext;

/** Deps with a fake clock: each drawn frame costs the next number of `costs`, in milliseconds. */
function fakeDeps(renderer: string | null, costs: number[], extra: Partial<BenchmarkDeps> = {}) {
  let clock = 0;
  let next = 0;
  const lose = vi.fn();
  const dispose = vi.fn();
  const drawn: number[] = [];
  const deps: BenchmarkDeps = {
    createContext: () => stubContext(renderer, lose),
    makeDrawer: () => ({
      atoms: 3615,
      draw: (index) => {
        drawn.push(index);
        clock += costs[Math.min(next, costs.length - 1)]!;
        next += 1;
      },
      dispose,
    }),
    now: () => clock,
    settle: () => undefined,
    yieldToBrowser: async () => undefined,
    ...extra,
  };
  return { deps, lose, dispose, drawn };
}

describe('median', () => {
  it('takes the middle value, or the mean of the two middle ones', () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([7])).toBe(7);
  });
});

describe('measureViewer', () => {
  it('times thirty frames after a warm-up and reports the median on the named renderer', async () => {
    // Three slow warm-up frames, then thirty at 3.4 ms with two outliers the median ignores.
    const costs = [40, 30, 20, ...Array.from({ length: 30 }, (_, i) => (i === 7 ? 90 : i === 19 ? 70 : 3.4))];
    const { deps, drawn } = fakeDeps('ANGLE (NVIDIA, NVIDIA GeForce RTX 5070, D3D11)', costs);
    const report = await measureViewer(deps);
    expect(drawn).toHaveLength(33);
    // The fake clock adds floating-point milliseconds, so the median is compared to a hair.
    expect(report).toMatchObject({ webgl2: true, renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070, D3D11)', software: false, atoms: 3615, frames: 30 });
    expect(report.medianMs).toBeCloseTo(3.4, 9);
  });

  it('says software when the renderer name says so, and reports what it measured', async () => {
    const { deps } = fakeDeps('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)', [145], {});
    const report = await measureViewer(deps, { budgetMs: 60_000 });
    expect(report.software).toBe(true);
    expect(report.medianMs).toBeCloseTo(145, 9);
    expect(report.frames).toBe(30);
  });

  it('stops timing after its budget once it has enough frames for a median', async () => {
    const { deps, drawn } = fakeDeps('SwiftShader', [2000]);
    const report = await measureViewer(deps, { budgetMs: 8000, minFrames: 8, warmup: 3 });
    expect(report.frames).toBeGreaterThanOrEqual(8);
    expect(report.frames).toBeLessThan(30);
    expect(drawn.length).toBe(3 + report.frames);
  });

  it('claims nothing about a renderer the browser does not name', async () => {
    const report = await measureViewer(fakeDeps(null, [5]).deps);
    expect(report.renderer).toBe('');
    expect(report.software).toBe(false);
    expect(report.medianMs).toBe(5);
  });

  it('says WebGL 2 is not there when no context can be made, and draws nothing', async () => {
    const makeDrawer = vi.fn();
    const report = await measureViewer({ ...fakeDeps(null, [1]).deps, createContext: () => null, makeDrawer });
    expect(report).toEqual({ webgl2: false, renderer: '', software: false, atoms: 0, frames: 0, medianMs: null });
    expect(makeDrawer).not.toHaveBeenCalled();
  });

  it('reports why when the drawing fails, and still gives back the context and the buffers', async () => {
    const { deps, lose } = fakeDeps('GPU', [1], {
      makeDrawer: () => {
        throw new Error('viewer: shader did not compile');
      },
    });
    const report = await measureViewer(deps);
    expect(report.webgl2).toBe(true);
    expect(report.medianMs).toBeNull();
    expect(report.reason).toBe('viewer: shader did not compile');
    expect(lose).toHaveBeenCalledTimes(1);
  });

  it('frees the drawer and the context after a good run', async () => {
    const { deps, lose, dispose } = fakeDeps('GPU', [1]);
    await measureViewer(deps);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(lose).toHaveBeenCalledTimes(1);
  });

  it('waits for the GPU after every frame, so the time is the frame and not only the call', async () => {
    const settle = vi.fn();
    const { deps } = fakeDeps('GPU', [1], { settle });
    await measureViewer(deps, { frames: 5, warmup: 2, minFrames: 99 });
    expect(settle).toHaveBeenCalledTimes(7);
  });
});

describe('the test scene', () => {
  it('has a few thousand atoms, and the ligand sits among them', () => {
    const protein = parseStructure(syntheticProteinPdb());
    expect(protein.count).toBe(3600);
    expect(protein.stats.chains).toEqual(['A']);
    const centre = protein.bounds!.center;
    const ligand = parseStructure(demoLigandPdb([centre[0], centre[1], centre[2]]));
    expect(ligand.count).toBe(15);
    expect(Math.hypot(ligand.bounds!.center[0] - centre[0], ligand.bounds!.center[1] - centre[1], ligand.bounds!.center[2] - centre[2])).toBeLessThan(3);
  });
});
