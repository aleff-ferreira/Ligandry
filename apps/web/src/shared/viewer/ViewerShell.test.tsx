// Tests for ViewerShell: the honest WebGL 2 fallback (UX_SPEC 4.2), PDB coordinate parsing, keyboard box nudging with
// screen-reader announcements (AC-NEW.POCKET-03), and how the always-loaded shell drives the lazy WebGL controller.
// jsdom has no WebGL, so the controller is replaced by a recorder: what is checked is the contract between the two.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ViewerShell, nudgeBox, parseStructureText } from './index';
import type { GlViewerOptions, SceneInfo, StageInput } from './types';

const mocks = vi.hoisted(() => ({
  created: [] as { options: GlViewerOptions; viewer: Record<string, ReturnType<typeof vi.fn>> }[],
  failToCreate: false,
}));

vi.mock('./webgl-viewer', () => ({
  createGlViewer: (options: GlViewerOptions) => {
    if (mocks.failToCreate) throw new Error('viewer: WebGL 2 is not available');
    const viewer = {
      update: vi.fn(),
      resetView: vi.fn(),
      focus: vi.fn(),
      zoomBy: vi.fn(),
      snapshot: vi.fn(async () => null),
      clearSelection: vi.fn(() => false),
      look: vi.fn(() => true),
      refreshTheme: vi.fn(),
      dispose: vi.fn(),
    };
    mocks.created.push({ options, viewer });
    return viewer;
  },
}));

const SAMPLE_PDB = [
  'ATOM      1  CA  ALA A   1      10.000  12.000  14.000  1.00 20.00           C',
  'ATOM      2  CA  GLY A   2      13.800  12.200  14.100  1.00 20.00           C',
  'HETATM    3  C1  FAD A 500      15.000  15.000  15.000  1.00 20.00           C',
].join('\n');
const POSE = 'HETATM    1  C1  LIG L   1       1.000   2.000   3.000  1.00  0.00           C';
const BOX = { center: [12, 12, 14] as [number, number, number], size: [20, 20, 20] as [number, number, number] };

const lastInput = (): StageInput => {
  const calls = mocks.created.at(-1)!.viewer.update!.mock.calls;
  return calls.at(-1)![0] as StageInput;
};
const controller = async () => {
  await waitFor(() => expect(mocks.created.length).toBeGreaterThan(0));
  return mocks.created.at(-1)!;
};

beforeEach(() => {
  mocks.created.length = 0;
  mocks.failToCreate = false;
});

describe('parseStructureText', () => {
  it('extracts protein C-alpha chains and non-water hetero atoms', () => {
    const parsed = parseStructureText(SAMPLE_PDB);
    expect(parsed.chainCount).toBe(1);
    expect(parsed.atomCount).toBe(3);
    expect(parsed.hetero).toHaveLength(1);
  });
});

describe('nudgeBox', () => {
  it('moves centre or grows a face handle while respecting cube lock', () => {
    const start = { center: [10, 20, 30] as [number, number, number], size: [24, 24, 24] as [number, number, number] };
    expect(nudgeBox(start, 'centre', 0, 0.5)).toEqual({ center: [10.5, 20, 30], size: [24, 24, 24] });
    expect(nudgeBox(start, 'px', 0, 2, true)).toEqual({ center: [11, 20, 30], size: [26, 26, 26] });
  });
});

describe('ViewerShell without WebGL 2', () => {
  it('renders the honest fallback sentence and still allows keyboard box nudging', async () => {
    const user = userEvent.setup();
    const onBoxChange = vi.fn();
    render(<ViewerShell webgl2Available={false} structureText={SAMPLE_PDB} box={{ center: [58.99, 58.47, 49.19], size: [30, 26.25, 26.25] }} spacing={0.375} onBoxChange={onBoxChange} />);
    expect(screen.getByText(/3D view needs WebGL 2/)).toBeTruthy();
    expect(document.querySelector('canvas')).toBeNull();
    const handle = screen.getByRole('button', { name: 'Centre' });
    handle.focus();
    await user.keyboard('{ArrowRight}');
    expect(onBoxChange).toHaveBeenCalledWith({ center: [59.49, 58.47, 49.19], size: [30, 26.25, 26.25] });
    // No renderer is ever asked for.
    expect(mocks.created).toHaveLength(0);
  });

  it('announces the new size after a nudge, with the grid points on the long axis', async () => {
    const user = userEvent.setup();
    render(<ViewerShell webgl2Available={false} box={BOX} spacing={0.5} onBoxChange={vi.fn()} />);
    screen.getByRole('button', { name: 'Centre' }).focus();
    await user.keyboard('{ArrowUp}');
    await waitFor(() => expect(document.querySelector('[data-live-region="polite"]')?.textContent).toBe('Box now 20.0 by 20.0 by 20.0 angstrom, 41 points on the long axis'));
  });

  it('keeps the text summary the spec promises: what the file holds, the box and the poses, in words, where the canvas would have been (F223)', () => {
    render(<ViewerShell webgl2Available={false} structureText={SAMPLE_PDB} box={BOX} poses={[{ id: 'p1', label: 'pose 1', structureText: POSE, engine: 'gnina' }]} />);
    const summary = document.querySelector('[data-viewer-summary]');
    expect(summary, 'the summary is on the page').not.toBeNull();
    expect(summary!.textContent).toBe('1 chain, 3 atoms. Box 20.0 × 20.0 × 20.0 Å. Docked ligand: pose 1.');
    expect(screen.getByText(/3D view needs WebGL 2/)).toBeTruthy();
    expect(document.querySelector('[data-viewer-fallback]')!.getAttribute('role')).toBeNull();
  });

  // N011: the light reader of this module counted every ATOM and HETATM record (waters, the alternate positions of an atom, the atoms of later models) and only the
  // chains that have a C-alpha, so the summary of the same file said other numbers than the view does when it can draw (stats of the viewer's own reader).
  it('N011: counts the atoms and the chains of the file the way the view does: no water, one position of an atom, the first model, every protein chain', () => {
    const file = [
      'MODEL        1',
      SAMPLE_PDB,
      'HETATM    4  O   HOH A 600      20.000  20.000  20.000  1.00 20.00           O',
      'HETATM    5  O   HOH A 601      21.000  20.000  20.000  1.00 20.00           O',
      'ATOM      6  N  AVAL A   3      14.000  12.000  14.000  1.00 20.00           N',
      'ATOM      7  N  BVAL A   3      14.100  12.000  14.000  1.00 20.00           N',
      'ATOM      8  C1  LIG B   1       1.000   2.000   3.000  1.00  0.00           C',
      'ENDMDL',
      'MODEL        2',
      'ATOM      1  CA  ALA A   1      10.500  12.000  14.000  1.00 20.00           C',
      'ENDMDL',
    ].join('\n');
    render(<ViewerShell webgl2Available={false} structureText={file} />);
    // atoms 1, 2, 3, 6 and 8 (the water, the B position and the second model are not counted); chains A and B (B has no C-alpha, and is a chain)
    expect(document.querySelector('[data-viewer-summary]')!.textContent).toBe('2 chains, 5 atoms.');
  });

  it('says what a molecule alone holds, and says nothing when there is nothing to say', () => {
    const { rerender } = render(<ViewerShell webgl2Available={false} structureText={POSE} />);
    expect(document.querySelector('[data-viewer-summary]')!.textContent).toBe('1 atom in the file.');
    rerender(<ViewerShell webgl2Available={false} />);
    expect(document.querySelector('[data-viewer-summary]')).toBeNull();
    expect(screen.getByText(/3D view needs WebGL 2/)).toBeTruthy();
  });
});

describe('the grid points the box announcement states (F221)', () => {
  // The run builds an even number of intervals (AutoGrid wants even counts) and a map holds one point more than that: 31.0 A at
  // 0.375 A is 84 intervals, 85 points. The announcement used to round the edge over the spacing and add one: 84.
  it.each([
    { shown: '31.0', edge: 31, points: 85 },
    { shown: '26.3', edge: 26.3, points: 73 },
    { shown: '20.0', edge: 20, points: 55 },
    { shown: '30.0', edge: 30, points: 81 },
    { shown: '22.5', edge: 22.5, points: 61 },
    { shown: '31.5', edge: 31.5, points: 85 },
  ])('says an edge of $shown A is $points grid points on the long axis at 0.375 A', async ({ shown, edge, points }) => {
    const user = userEvent.setup();
    render(<ViewerShell webgl2Available={false} box={{ center: [0, 0, 0], size: [edge, 12, 12] }} spacing={0.375} onBoxChange={vi.fn()} />);
    screen.getByRole('button', { name: 'Centre' }).focus();
    await user.keyboard('{ArrowUp}');
    await waitFor(() => expect(document.querySelector('[data-live-region="polite"]')?.textContent).toBe(`Box now ${shown} by 12.0 by 12.0 angstrom, ${points} points on the long axis`));
  });
});

describe('a request for the camera to go to a contact', () => {
  const asked = { residue: 'A:ZN100', nonce: 1 };

  it('is made once, to the view that was there when it came', async () => {
    const view = render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} />);
    const first = await controller();
    await waitFor(() => expect(first.viewer.update).toHaveBeenCalled());
    view.rerender(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} look={asked} />);
    await waitFor(() => expect(first.viewer.look).toHaveBeenCalledWith('A:ZN100'));
    expect(first.viewer.look).toHaveBeenCalledTimes(1);
  });

  it('is made to a view that was not up yet when it came, as soon as it is', async () => {
    const view = render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} />);
    view.rerender(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} look={asked} />);
    const made = await controller();
    await waitFor(() => expect(made.viewer.look).toHaveBeenCalledWith('A:ZN100'));
  });

  it('is not made again to a view mounted after it: the page keeps its last request, and that was made to another view', async () => {
    const view = render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} look={asked} />);
    const first = await controller();
    await waitFor(() => expect(first.viewer.update).toHaveBeenCalled());
    view.unmount();
    mocks.created.length = 0;
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} look={asked} />);
    const second = await controller();
    await waitFor(() => expect(second.viewer.update).toHaveBeenCalled());
    expect(second.viewer.look).not.toHaveBeenCalled();
  });
});

describe('ViewerShell with WebGL 2', () => {
  it('shows a labelled canvas and a keyboard region, and asks the controller to draw what the props say', async () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} onBoxChange={vi.fn()} />);
    expect(screen.getByRole('img', { name: '3D structure view' })).toBeTruthy();
    expect(screen.getByRole('region', { name: /3D view of the structure/ })).toBeTruthy();
    const { viewer } = await controller();
    await waitFor(() => expect(viewer.update).toHaveBeenCalled());
    expect(lastInput()).toMatchObject({ structureText: SAMPLE_PDB, box: BOX, editable: true, cube: false, surface: false, activeHandle: 'centre' });
  });

  it('updates the controller when what is shown changes, and not when only the identity of the props does', async () => {
    const { rerender } = render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} />);
    const { viewer } = await controller();
    await waitFor(() => expect(viewer.update).toHaveBeenCalledTimes(1));
    rerender(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={{ center: [...BOX.center], size: [...BOX.size] }} />);
    expect(viewer.update).toHaveBeenCalledTimes(1);
    rerender(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={{ center: [13, 12, 14], size: [20, 20, 20] }} />);
    await waitFor(() => expect(viewer.update).toHaveBeenCalledTimes(2));
    expect(lastInput().box?.center).toEqual([13, 12, 14]);
    rerender(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} poses={[{ id: 'p1', label: 'pose 1', structureText: POSE, engine: 'gnina' }]} />);
    await waitFor(() => expect(viewer.update).toHaveBeenCalledTimes(3));
    expect(lastInput().poses[0]).toMatchObject({ id: 'p1', engine: 'gnina' });
  });

  it('frees the renderer when it leaves the page', async () => {
    const { unmount } = render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    const { viewer } = await controller();
    unmount();
    expect(viewer.dispose).toHaveBeenCalledTimes(1);
  });

  it('turns a drag of the box in 3D into one edit with the box setter, and says the new size', async () => {
    const onBoxChange = vi.fn();
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} onBoxChange={onBoxChange} />);
    const { options } = await controller();
    const next = { center: [13, 12, 14] as [number, number, number], size: [22, 20, 20] as [number, number, number] };
    act(() => options.hooks.onBoxCommit(next));
    expect(onBoxChange).toHaveBeenCalledTimes(1);
    expect(onBoxChange).toHaveBeenCalledWith(next);
    await waitFor(() => expect(document.querySelector('[data-live-region="polite"]')?.textContent).toBe('Box now 22.0 by 20.0 by 20.0 angstrom'));
  });

  it('shows the box to the page while a handle is held (a live preview) without making an edit, and clears it at release', async () => {
    const onBoxChange = vi.fn();
    const onBoxPreview = vi.fn();
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} onBoxChange={onBoxChange} onBoxPreview={onBoxPreview} />);
    const { options } = await controller();
    const held = { center: [13, 12, 14] as [number, number, number], size: [21, 20, 20] as [number, number, number] };
    act(() => options.hooks.onBoxPreview?.(held));
    expect(onBoxPreview).toHaveBeenLastCalledWith(held);
    expect(onBoxChange, 'a preview is not an edit').not.toHaveBeenCalled();
    act(() => options.hooks.onBoxPreview?.(null));
    expect(onBoxPreview).toHaveBeenLastCalledWith(null);
  });

  it('selects a handle in the buttons when it is picked in 3D, and tells the controller which handle the buttons chose', async () => {
    const user = userEvent.setup();
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} onBoxChange={vi.fn()} />);
    const { options, viewer } = await controller();
    act(() => options.hooks.onHandleSelect('px'));
    expect(screen.getByRole('button', { name: '+X face' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Centre' }).getAttribute('aria-pressed')).toBe('false');
    await user.click(screen.getByRole('button', { name: '-Z face' }));
    await waitFor(() => expect(lastInput().activeHandle).toBe('nz'));
    expect(viewer.update).toHaveBeenCalled();
  });

  it('does not offer to drag a box the page cannot edit', async () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} />);
    await controller();
    expect(lastInput().editable).toBe(false);
    expect(screen.queryByRole('button', { name: '+X face' })).toBeNull();
  });

  // The stage failing to start is not the browser lacking WebGL 2 (the chunk may not have loaded, the context may have failed once):
  // the person is not told the browser "does not offer it", and is given a way to try again (F223). These two used to expect the
  // no-WebGL 2 sentence, which is untrue of a failure.
  it('says the view could not be started, not that WebGL 2 is missing, when the context cannot be made', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mocks.failToCreate = true;
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    await waitFor(() => expect(screen.getByText(/The 3D view could not be started/)).toBeTruthy());
    expect(logged, 'the cause is not swallowed').toHaveBeenCalled();
    // It appears after the page is up, so a screen reader is told; the no-WebGL sentence is there from the first paint and is not.
    expect(document.querySelector('[data-viewer-fallback]')!.getAttribute('role')).toBe('status');
    expect(screen.queryByText(/needs WebGL 2/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
    expect(document.querySelector('canvas')).toBeNull();
  });

  it('says the same when the controller reports a failure, and keeps the text summary under it', async () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} />);
    const { options } = await controller();
    act(() => options.hooks.onLifecycle('failed'));
    expect(screen.getByText(/The 3D view could not be started/)).toBeTruthy();
    expect(screen.queryByText(/needs WebGL 2/)).toBeNull();
    expect(document.querySelector('[data-viewer-summary]')!.textContent).toBe('1 chain, 3 atoms. Box 20.0 × 20.0 × 20.0 Å.');
    expect(document.querySelector('canvas')).toBeNull();
  });

  it('starts the stage again when the person asks, where the first start failed, and drops the sentence', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const user = userEvent.setup();
    mocks.failToCreate = true;
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    const retry = await screen.findByRole('button', { name: 'Try again' });
    mocks.failToCreate = false; // whatever stopped it has passed
    await user.click(retry);
    await controller();
    expect(screen.queryByText(/could not be started/)).toBeNull();
    expect(document.querySelector('canvas')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    await waitFor(() => expect(lastInput().structureText).toBe(SAMPLE_PDB));
  });

  it('says it could not be started again, with the same way to try, when the second start fails too', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const user = userEvent.setup();
    mocks.failToCreate = true;
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByText(/The 3D view could not be started/)).toBeTruthy());
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy();
  });

  it('covers a lost context with the same sentence and takes it away when the context is back', async () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    const { options } = await controller();
    act(() => options.hooks.onLifecycle('lost'));
    const cover = document.querySelector('[data-viewer-fallback]')!;
    expect(cover.textContent).toContain('3D view needs WebGL 2');
    expect(cover.textContent).toContain('restoring');
    expect(document.querySelector('canvas')).not.toBeNull();
    act(() => options.hooks.onLifecycle('ready'));
    expect(document.querySelector('[data-viewer-fallback]')).toBeNull();
  });

  it('drives the camera from the buttons under the canvas', async () => {
    const user = userEvent.setup();
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} />);
    const { viewer } = await controller();
    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(viewer.resetView).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Focus pocket' }));
    expect(viewer.focus).toHaveBeenCalledWith('pocket');
    await user.click(screen.getByRole('button', { name: 'Whole protein' }));
    expect(viewer.focus).toHaveBeenCalledWith('protein');
    await user.click(screen.getByRole('button', { name: 'Zoom in' }));
    expect(viewer.zoomBy).toHaveBeenLastCalledWith(0.8);
    await user.click(screen.getByRole('button', { name: 'Zoom out' }));
    expect(viewer.zoomBy).toHaveBeenLastCalledWith(1.25);
  });

  it('offers no pocket to focus on when there is no box and no pose', async () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    await controller();
    expect(screen.queryByRole('button', { name: 'Focus pocket' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Whole protein' })).toBeTruthy();
  });

  it('toggles the surface and says whether it is on', async () => {
    const user = userEvent.setup();
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    await controller();
    const toggle = screen.getByRole('button', { name: 'Surface' });
    expect(toggle.getAttribute('aria-pressed')).toBe('false');
    await user.click(toggle);
    await waitFor(() => expect(lastInput().surface).toBe(true));
    expect(screen.getByRole('button', { name: 'Surface' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('starts with the surface on when the page asks for the surface view', async () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} viewValue="surface" viewOptions={[{ value: 'cartoon', label: 'Cartoon' }, { value: 'surface', label: 'Surface' }]} onViewChange={vi.fn()} />);
    await controller();
    await waitFor(() => expect(lastInput().surface).toBe(true));
  });

  it('undoes and redoes from the keyboard anywhere in the viewer, when there is something to undo or redo', async () => {
    const user = userEvent.setup();
    const onUndo = vi.fn();
    const onRedo = vi.fn();
    const { rerender } = render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} onBoxChange={vi.fn()} onUndo={onUndo} onRedo={onRedo} canUndo canRedo={false} />);
    await controller();
    screen.getByRole('button', { name: 'Centre' }).focus();
    await user.keyboard('{Control>}z{/Control}');
    expect(onUndo).toHaveBeenCalledTimes(1);
    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
    expect(onRedo).not.toHaveBeenCalled();
    rerender(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} onBoxChange={vi.fn()} onUndo={onUndo} onRedo={onRedo} canUndo canRedo />);
    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
    expect(onRedo).toHaveBeenCalledTimes(1);
  });

  it('opens the list of keys with a question mark and closes it with Escape', async () => {
    const user = userEvent.setup();
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} onBoxChange={vi.fn()} />);
    await controller();
    const region = screen.getByRole('region', { name: /3D view of the structure/ });
    region.focus();
    await user.keyboard('?');
    const help = screen.getByRole('group', { name: 'Keys for the 3D view' });
    expect(within(help).getByText(/Arrow keys: rotate/)).toBeTruthy();
    expect(within(help).getByText(/Drag a handle on the box/)).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Keys for the 3D view' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(document.activeElement).not.toBe(region);
  });

  it('describes the scene in words, from what the controller reports', async () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} poses={[{ id: 'p1', label: 'pose 1', structureText: POSE, engine: 'gnina' }]} />);
    const { options } = await controller();
    const info: SceneInfo = {
      chains: 2,
      residues: 982,
      atoms: 14938,
      hydrogensHidden: 7464,
      waters: 0,
      poseCount: 1,
      cofactors: ['FAD', 'NDP'],
      pocketResidues: ['TYR 110 B', 'MET 113 B'],
      pocketResidueCount: 9,
      pocketCapped: false,
      pocketCap: 400,
      hasBox: false,
      poseBondOrders: null,
      roles: null,
      inducedBackbone: null,
    };
    act(() => options.hooks.onInfo(info));
    const summary = document.querySelector('[data-viewer-summary]')!;
    expect(summary.textContent).toContain('2 chains, 14,938 atoms. 7,464 hydrogens are in the file and are not drawn.');
    // Two of the nine are named; the rest are counted, not claimed.
    expect(summary.textContent).toContain('Sticks show the 9 residues within 4.5 Å of the ligand, nearest first: TYR 110 B, MET 113 B and 7 more.');
    const legend = document.querySelector('[data-viewer-legend]')!;
    expect(legend.textContent).toContain('Protein backbone');
    expect(legend.textContent).toContain('Cofactors: FAD and NDP');
    expect(legend.textContent).toContain('Docked ligand: pose 1');
    // The pose carries its engine: the legend uses the engine chip of the rest of the product.
    expect(legend.querySelector('[data-engine="gn"]')).not.toBeNull();
    expect(screen.getByRole('region', { name: /3D view of the structure/ }).getAttribute('aria-describedby')).toContain(summary.id);
  });

  it('says in the legend and the caption when a pose brings its own protein trace, and says nothing otherwise', async () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} poses={[{ id: 'p1', label: 'pose 1', structureText: POSE, engine: 'boltz2' }]} />);
    const { options } = await controller();
    const info = (inducedBackbone: SceneInfo['inducedBackbone']): SceneInfo => ({ chains: 1, residues: 3, atoms: 41, hydrogensHidden: 0, waters: 0, poseCount: 1, cofactors: [], pocketResidues: [], pocketResidueCount: 0, pocketCapped: false, pocketCap: 400, hasBox: false, poseBondOrders: null, roles: null, inducedBackbone });
    act(() => options.hooks.onInfo(info(null)));
    expect(document.querySelector('[data-induced-backbone]')).toBeNull();
    act(() => options.hooks.onInfo(info({ chains: 1, residues: 212 })));
    expect(document.querySelector('[data-viewer-legend] [data-induced-backbone]')).not.toBeNull();
    expect(document.querySelector('[data-viewer-legend]')!.textContent).toContain('Predicted protein trace');
    expect(document.querySelector('[data-viewer-summary]')!.textContent).toContain('The dashed trace is the protein as the model predicted it together with the molecule. It is not the receptor file.');
  });

  it('says one chain and leaves out the hydrogens it has none of', async () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    const { options } = await controller();
    act(() => options.hooks.onInfo({ chains: 1, residues: 3, atoms: 41, hydrogensHidden: 0, waters: 0, poseCount: 0, cofactors: [], pocketResidues: [], pocketResidueCount: 0, pocketCapped: false, pocketCap: 400, hasBox: false, poseBondOrders: null, roles: null, inducedBackbone: null }));
    expect(document.querySelector('[data-viewer-summary]')!.textContent).toBe('1 chain, 41 atoms.');
  });

  it('says so when more residues qualified than are drawn', async () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} box={BOX} />);
    const { options } = await controller();
    act(() =>
      options.hooks.onInfo({ chains: 1, residues: 10, atoms: 80, hydrogensHidden: 0, waters: 0, poseCount: 0, cofactors: [], pocketResidues: ['ALA 1 A'], pocketResidueCount: 612, pocketCapped: true, pocketCap: 400, hasBox: true, poseBondOrders: null, roles: null, inducedBackbone: null }),
    );
    expect(document.querySelector('[data-viewer-summary]')!.textContent).toContain('Showing the nearest 400 of 612 residues as sticks.');
  });

  it('keeps the canvas while a new structure loads, with a note, and shows words when there is nothing yet', async () => {
    const { rerender } = render(<ViewerShell webgl2Available loading />);
    expect(screen.getByText('Loading structure coordinates...')).toBeTruthy();
    expect(document.querySelector('canvas')).toBeNull();
    rerender(<ViewerShell webgl2Available loading structureText={SAMPLE_PDB} />);
    await controller();
    expect(screen.getByText('Loading the structure...')).toBeTruthy();
    expect(document.querySelector('canvas')).not.toBeNull();
    rerender(<ViewerShell webgl2Available />);
    expect(screen.getByText('Structure coordinates will appear here once loaded.')).toBeTruthy();
  });

  it('keeps its stage, and the context behind it, while a structure is fetched again in place of the old one (F222)', async () => {
    const { rerender } = render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    const { viewer } = await controller();
    // The page asked for another structure (the Original and As prepared switch of the target report): the old text is gone, the
    // new one is not here yet. A stage that went and came back would make a new canvas and a new WebGL context each time.
    rerender(<ViewerShell webgl2Available loading />);
    expect(document.querySelector('canvas')).not.toBeNull();
    expect(screen.getByText('Loading the structure...')).toBeTruthy();
    rerender(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    expect(mocks.created).toHaveLength(1);
    expect(viewer.dispose).not.toHaveBeenCalled();
    // Nothing came after all: the stage goes, with the words for a view that has nothing to show.
    rerender(<ViewerShell webgl2Available loading />);
    rerender(<ViewerShell webgl2Available />);
    expect(document.querySelector('canvas')).toBeNull();
    expect(viewer.dispose).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Structure coordinates will appear here once loaded.')).toBeTruthy();
  });
});


describe('ViewerShell tools (measure, images, link, full screen, renderer, bond orders, moved bonds)', () => {
  const infoWith = (extra: Partial<SceneInfo> = {}): SceneInfo => ({
    chains: 1,
    residues: 10,
    atoms: 80,
    hydrogensHidden: 0,
    waters: 0,
    poseCount: 1,
    cofactors: [],
    pocketResidues: [],
    pocketResidueCount: 0,
    pocketCapped: false,
    pocketCap: 400,
    hasBox: false,
    poseBondOrders: null,
    roles: null,
    inducedBackbone: null,
    ...extra,
  });

  it('chooses what the measure tool measures, and clears it', async () => {
    const user = userEvent.setup();
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} poses={[{ id: 'p1', label: 'pose 1', structureText: POSE }]} />);
    const { viewer } = await controller();
    await waitFor(() => expect(lastInput().measure).toBe('distance'));
    await user.click(screen.getByRole('button', { name: 'Measure' }));
    const panel = screen.getByRole('group', { name: 'Measure' });
    expect(within(panel).getByText(/Pick two atoms/)).toBeTruthy();
    await user.click(within(panel).getByRole('radio', { name: 'Angle' }));
    await waitFor(() => expect(lastInput().measure).toBe('angle'));
    expect(within(screen.getByRole('group', { name: 'Measure' })).getByText(/Pick three atoms: the angle is measured at the second/)).toBeTruthy();
    await user.click(within(panel).getByRole('button', { name: 'Clear' }));
    expect(viewer.clearSelection).toHaveBeenCalledTimes(1);
  });

  it('lets Escape do one thing at a time: close the panel, then clear the picks, then leave the view', async () => {
    const user = userEvent.setup();
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    const { viewer } = await controller();
    const region = screen.getByRole('region', { name: /3D view of the structure/ });
    const measure = screen.getByRole('button', { name: 'Measure' });
    await user.click(measure);
    expect(screen.getByRole('group', { name: 'Measure' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('group', { name: 'Measure' })).toBeNull();
    expect(document.activeElement).toBe(measure);
    // Something is picked: Escape clears it and keeps the focus.
    region.focus();
    viewer.clearSelection!.mockReturnValueOnce(true);
    await user.keyboard('{Escape}');
    expect(viewer.clearSelection).toHaveBeenCalled();
    expect(document.activeElement).toBe(region);
    // Nothing is picked: Escape leaves the view.
    await user.keyboard('{Escape}');
    expect(document.activeElement).not.toBe(region);
  });

  it('lists the keys of the atom walk in the key list', async () => {
    const user = userEvent.setup();
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    await controller();
    screen.getByRole('region', { name: /3D view of the structure/ }).focus();
    await user.keyboard('?');
    const help = screen.getByRole('group', { name: 'Keys for the 3D view' });
    expect(within(help).getByText(/\[ and \]: step to the previous or next atom/)).toBeTruthy();
    expect(within(help).getByText(/Enter or M: add the ringed atom to the measurement/)).toBeTruthy();
  });

  it('offers four images, makes the one chosen and saves it under its own name', async () => {
    const user = userEvent.setup();
    const saved: { href: string; download: string }[] = [];
    const create = vi.fn(() => 'blob:test');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: create, revokeObjectURL: vi.fn() }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push({ href: this.href, download: this.download });
    });
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    const { viewer } = await controller();
    viewer.snapshot!.mockResolvedValue(new Blob(['png'], { type: 'image/png' }));
    await user.click(screen.getByRole('button', { name: 'Save image' }));
    const menu = screen.getByRole('group', { name: 'Image to save' });
    expect(within(menu).getAllByRole('button').map((b) => b.getAttribute('data-snapshot'))).toEqual(['theme', 'transparent', 'white', 'publication']);
    await user.click(within(menu).getByRole('button', { name: /Publication/ }));
    await waitFor(() => expect(viewer.snapshot).toHaveBeenCalledWith('publication'));
    await waitFor(() => expect(saved.map((f) => f.download)).toEqual(['ligandry-3d-view-publication.png']));
    await waitFor(() => expect(document.querySelector('[data-live-region="polite"]')?.textContent).toBe('Image saved.'));
    vi.unstubAllGlobals();
  });

  it('says so when an image cannot be made', async () => {
    const user = userEvent.setup();
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    await controller();
    await user.click(screen.getByRole('button', { name: 'Save image' }));
    await user.click(screen.getByRole('button', { name: /Transparent background/ }));
    await waitFor(() => expect(document.querySelector('[data-live-region="polite"]')?.textContent).toBe('The image could not be made in this browser.'));
  });

  it('says so, and stops saying it is preparing, when making the image fails outright (F220)', async () => {
    const user = userEvent.setup();
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    const { viewer } = await controller();
    // The live region outlives a test: what an earlier one said must not pass for what this one says.
    const live = () => document.querySelector('[data-live-region="polite"]');
    if (live()) live()!.textContent = '';
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // A GPU that cannot allocate the target makes the controller's snapshot reject (or a controller other than ours: the shell does not trust it to answer null).
    viewer.snapshot!.mockRejectedValue(new Error('viewer: the image target is not complete'));
    await user.click(screen.getByRole('button', { name: 'Save image' }));
    await user.click(screen.getByRole('button', { name: /Publication/ }));
    await waitFor(() => expect(live()?.textContent).toBe('The image could not be made in this browser.'));
    expect(screen.queryByText('Preparing the image...')).toBeNull();
    expect(logged).toHaveBeenCalled();
  });

  it('copies the link of the page, says the camera is not in it, and announces it', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    await controller();
    const button = screen.getByRole('button', { name: 'Copy link to this page (the camera is not included)' });
    await user.click(button);
    expect(writeText).toHaveBeenCalledWith(window.location.href);
    await waitFor(() => expect(document.querySelector('[data-live-region="polite"]')?.textContent).toBe('Link copied'));
  });

  it('says when the link could not be copied', async () => {
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) }, configurable: true });
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    await controller();
    await user.click(screen.getByRole('button', { name: /Copy link/ }));
    await waitFor(() => expect(document.querySelector('[data-live-region="polite"]')?.textContent).toBe('The link could not be copied. Copy it from the address bar.'));
  });

  it('has no full screen button where the Fullscreen API is absent, and a pressed one where it works', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    await controller();
    expect(screen.queryByRole('button', { name: 'Full screen' })).toBeNull();
    unmount();

    const request = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(document, 'fullscreenEnabled', { value: true, configurable: true });
    Object.defineProperty(HTMLElement.prototype, 'requestFullscreen', { value: request, configurable: true });
    let current: Element | null = null;
    Object.defineProperty(document, 'fullscreenElement', { get: () => current, configurable: true });
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    await controller();
    const button = screen.getByRole('button', { name: 'Full screen' });
    expect(button.getAttribute('aria-pressed')).toBe('false');
    await user.click(button);
    expect(request).toHaveBeenCalledTimes(1);
    // The browser enters full screen on the frame; the button follows the document.
    current = document.querySelector('[data-viewer-frame]');
    act(() => {
      document.dispatchEvent(new Event('fullscreenchange'));
    });
    expect(screen.getByRole('button', { name: 'Full screen' }).getAttribute('aria-pressed')).toBe('true');
    // Cleanup: the frame leaves full screen when the viewer goes.
    current = null;
    Reflect.deleteProperty(document, 'fullscreenEnabled');
    Reflect.deleteProperty(HTMLElement.prototype, 'requestFullscreen');
    Reflect.deleteProperty(document, 'fullscreenElement');
  });

  it('prints one calm line when the browser draws in software, with the renderer on request, and nothing for a GPU', async () => {
    const user = userEvent.setup();
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    const { options } = await controller();
    act(() => options.hooks.onRenderer?.({ renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 5070, D3D11)', vendor: 'Google Inc.', software: false }));
    expect(document.querySelector('[data-viewer-software]')).toBeNull();
    act(() => options.hooks.onRenderer?.({ renderer: 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device), SwiftShader driver)', vendor: 'Google Inc.', software: true }));
    const note = document.querySelector('[data-viewer-software]')!;
    expect(note.textContent).toContain('This browser draws 3D in software, so moving the view can be slow. Turn on hardware acceleration in the browser settings.');
    await user.click(within(note as HTMLElement).getByText('Which renderer?'));
    expect(within(note as HTMLElement).getByText(/SwiftShader driver/)).toBeTruthy();
  });

  it('claims software only when the name says so: an unnamed renderer prints nothing', async () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    const { options } = await controller();
    act(() => options.hooks.onRenderer?.({ renderer: '', vendor: '', software: false }));
    expect(document.querySelector('[data-viewer-software]')).toBeNull();
  });

  it('says whether the pose file states bond orders, so the drawing is not mistaken for chemistry it does not hold', async () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} poses={[{ id: 'p1', label: 'pose 1', structureText: POSE }]} />);
    const { options } = await controller();
    act(() => options.hooks.onInfo(infoWith({ poseBondOrders: 'stated' })));
    expect(document.querySelector('[data-viewer-orders="stated"]')?.textContent).toContain('Double and triple bonds are drawn as two and three parallel sticks');
    act(() => options.hooks.onInfo(infoWith({ poseBondOrders: 'single' })));
    expect(document.querySelector('[data-viewer-orders="single"]')?.textContent).toContain('states no bond orders, so every bond is drawn as a single stick');
    act(() => options.hooks.onInfo(infoWith({ poseBondOrders: null })));
    expect(document.querySelector('[data-viewer-orders]')).toBeNull();
  });

  it('shows the bond-roles control disabled with its reason in words when the page cannot place the audit on the pose', async () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} poses={[{ id: 'p1', label: 'pose 1', structureText: POSE }]} movedBonds={{ state: 'unavailable', reason: 'GNINA chose its own turning bonds.' }} />);
    await controller();
    const button = screen.getByRole('button', { name: 'Free and frozen bonds' });
    expect(button.hasAttribute('disabled')).toBe(true);
    const why = button.getAttribute('aria-describedby');
    expect(why && document.getElementById(why)?.textContent).toContain('GNINA chose its own turning bonds.');
    expect(lastInput().showRoles).toBe(false);
  });

  it('offers no bond-roles control to a page that did not ask for one', async () => {
    render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} />);
    await controller();
    expect(screen.queryByRole('button', { name: 'Free and frozen bonds' })).toBeNull();
  });

  describe('the bond roles', () => {
    const ROLES = {
      atoms: 1,
      bonds: [
        { a: 0, b: 1, state: 'free' as const, reason: 'skeleton' },
        { a: 1, b: 2, state: 'free' as const, reason: 'skeleton' },
        { a: 2, b: 3, state: 'frozen' as const, reason: 'amide' },
        { a: 3, b: 4, state: 'frozen' as const, reason: 'user' },
        { a: 4, b: 5, state: 'cut' as const, reason: 'cut' },
      ],
    };
    const shell = (movedBonds: React.ComponentProps<typeof ViewerShell>['movedBonds'] = { state: 'available', ambiguous: 0 }) => (
      <ViewerShell webgl2Available structureText={SAMPLE_PDB} poses={[{ id: 'p1', label: 'pose 1', structureText: POSE, roles: ROLES }]} movedBonds={movedBonds} />
    );

    it('is off until asked for: a pressed toggle, the roles handed to the stage only while it is on, and a sentence for the screen reader each way', async () => {
      const user = userEvent.setup();
      render(shell());
      await controller();
      const button = screen.getByRole('button', { name: 'Free and frozen bonds' });
      expect(button.getAttribute('aria-pressed')).toBe('false');
      expect(lastInput().showRoles).toBe(false);
      expect(lastInput().poses[0]!.roles).toEqual(ROLES);                                    // the stage decides whether to draw them
      await user.click(button);
      expect(button.getAttribute('aria-pressed')).toBe('true');
      await waitFor(() => expect(lastInput().showRoles).toBe(true));
      const live = () => document.querySelector('[data-live-region="polite"]')?.textContent;
      await waitFor(() => expect(live()).toBe('Bond roles shown. Marked on the pose from the audit: 2 free bonds, 1 frozen bond, 1 bond fixed by you and 1 cut bond.'));
      await user.click(button);
      expect(button.getAttribute('aria-pressed')).toBe('false');
      await waitFor(() => expect(lastInput().showRoles).toBe(false));
      await waitFor(() => expect(live()).toBe('Bond roles hidden.'));
    });

    it('prints a key whose every role is a shape and a sentence, the caption twin and the honest note, once the stage reports what it drew', async () => {
      const user = userEvent.setup();
      render(shell({ state: 'available', ambiguous: 2 }));
      const { options } = await controller();
      await user.click(screen.getByRole('button', { name: 'Free and frozen bonds' }));
      expect(document.querySelector('[data-viewer-role-key]')).toBeNull();                    // nothing is claimed before the stage says it drew them
      act(() => options.hooks.onInfo(infoWith({ roles: { free: 2, frozen: 1, user: 1, cut: 1, mismatch: 0 } })));
      const key = document.querySelector('[data-viewer-role-key]')!;
      expect([...key.querySelectorAll('[data-role]')].map((li) => li.getAttribute('data-role'))).toEqual(['free', 'frozen', 'user', 'cut']);
      expect(key.textContent).toContain('Free bond: a thick sleeve with a collar');
      expect(key.textContent).toContain('Fixed by you: the cross-bar with a dot');
      expect(key.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(4);                // a glyph for each, hidden from the reader: the words say it
      const roles = document.querySelector('[data-viewer-roles]')!;
      expect(roles.textContent).toContain('It is not measured on this pose.');
      expect(roles.textContent).toContain('Bonds that cannot twist (double, aromatic, ring) are not marked.');
      expect(document.querySelector('[data-viewer-roles-ambiguous]')?.textContent).toBe('2 bonds could not be told from identical ones, so they are not marked.');
      expect(document.querySelector('[data-viewer-summary]')!.textContent).toContain('Marked on the pose from the audit: 2 free bonds, 1 frozen bond, 1 bond fixed by you and 1 cut bond.');
    });

    it('names only the roles that occur, and says one bond in the singular', async () => {
      const user = userEvent.setup();
      render(shell());
      const { options } = await controller();
      await user.click(screen.getByRole('button', { name: 'Free and frozen bonds' }));
      act(() => options.hooks.onInfo(infoWith({ roles: { free: 1, frozen: 0, user: 0, cut: 0, mismatch: 0 } })));
      expect([...document.querySelectorAll('[data-viewer-role-key] [data-role]')].map((li) => li.getAttribute('data-role'))).toEqual(['free']);
      expect(document.querySelector('[data-viewer-summary]')!.textContent).toContain('Marked on the pose from the audit: 1 free bond.');
      expect(document.querySelector('[data-viewer-roles-ambiguous]')).toBeNull();
    });

    it('says nothing and prints no empty key when the stage reports that no role could be drawn', async () => {
      const user = userEvent.setup();
      render(shell());
      const { options } = await controller();
      await user.click(screen.getByRole('button', { name: 'Free and frozen bonds' }));
      act(() => options.hooks.onInfo(infoWith({ roles: { free: 0, frozen: 0, user: 0, cut: 0, mismatch: 0 } })));
      expect(document.querySelector('[data-viewer-roles]')).toBeNull();
      expect(document.querySelector('[data-viewer-summary]')!.textContent).not.toContain('Marked on the pose');
    });

    it('draws nothing and says so when the stage reports a file of another size than the roles were made for', async () => {
      const user = userEvent.setup();
      render(shell());
      const { options } = await controller();
      await user.click(screen.getByRole('button', { name: 'Free and frozen bonds' }));
      act(() => options.hooks.onInfo(infoWith({ roles: { free: 0, frozen: 0, user: 0, cut: 0, mismatch: 1 } })));
      expect(document.querySelector('[data-viewer-role-key]')).toBeNull();
      expect(document.querySelector('[data-viewer-roles-mismatch]')?.textContent).toBe("The audit's bonds were made for another file than the one shown, so none are drawn.");
    });

    it('keeps the control disabled, with a calm sentence, while the page has no roles for the pose yet', async () => {
      render(<ViewerShell webgl2Available structureText={SAMPLE_PDB} poses={[{ id: 'p1', label: 'pose 1', structureText: POSE, roles: null }]} movedBonds={{ state: 'available' }} />);
      await controller();
      const button = screen.getByRole('button', { name: 'Free and frozen bonds' });
      expect(button.hasAttribute('disabled')).toBe(true);
      const why = button.getAttribute('aria-describedby');
      expect(why && document.getElementById(why)?.textContent).toContain('Looking up which bonds the audit left free.');
    });
  });
});
