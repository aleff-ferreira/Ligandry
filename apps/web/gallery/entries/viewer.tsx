// The 3D viewer (UX_SPEC 4.2, 6.5; owner W5): the search-box editor with its six face handles and centre handle, a docked
// pose over a receptor, a pose whose file states its bond orders, the control for the audit's bond roles (enabled, on, and off
// with the reason in words; the roles in these cells are invented to show each shape), the loading and empty states, and the honest no-WebGL-2 fallback. The structures are built in code (shared/viewer/fixtures), so
// the cells never wait for the network; the canvas draws in the pinned Chromium on SwiftShader, which is why the line about
// software drawing is in every cell that has a canvas: that is what this browser says it does.
import { useState } from 'react';
import { copy } from '../../src/shared/messages';
import { DEMO_BOX, ViewerShell, demoLigandPdb, demoLigandSdf, demoReceptorPdb, type ViewerBox } from '../../src/shared/viewer';
import type { GalleryEntry } from '../registry';

const RECEPTOR = demoReceptorPdb();
const LIGAND = demoLigandPdb();
const LIGAND_SDF = demoLigandSdf();
// Invented to show the four shapes on the demo molecule (a nitro group on a ring with a nitrile): not the audit of any molecule.
const DEMO_ROLES = {
  atoms: 15,
  bonds: [
    { a: 3, b: 8, state: 'free' as const, reason: 'skeleton' },
    { a: 0, b: 6, state: 'frozen' as const, reason: 'user' },
    { a: 8, b: 9, state: 'frozen' as const, reason: 'amide' },
    { a: 1, b: 2, state: 'cut' as const, reason: 'cut' },
  ],
};

function PocketDemo() {
  const [box, setBox] = useState<ViewerBox>(DEMO_BOX);
  const [past, setPast] = useState<ViewerBox[]>([]);
  const [future, setFuture] = useState<ViewerBox[]>([]);
  return (
    <ViewerShell
      className="w-full"
      webgl2Available
      structureText={RECEPTOR}
      box={box}
      spacing={0.375}
      onBoxChange={(next) => {
        setPast((p) => [...p.slice(-29), box]);
        setFuture([]);
        setBox(next);
      }}
      canUndo={past.length > 0}
      canRedo={future.length > 0}
      onUndo={() => {
        const previous = past[past.length - 1];
        if (!previous) return;
        setPast(past.slice(0, -1));
        setFuture([box, ...future]);
        setBox(previous);
      }}
      onRedo={() => {
        const [next, ...rest] = future;
        if (!next) return;
        setFuture(rest);
        setPast([...past, box]);
        setBox(next);
      }}
    />
  );
}

export const viewer: GalleryEntry[] = [
  {
    id: 'ViewerShell',
    group: 'Data',
    owner: 'W5',
    notes:
      'WebGL 2 stage (a lazy chunk) with a numeric twin: the box has six face handles and a centre handle, dragged or nudged by key; the pose is tinted by its engine; units are always in view; the toolbar measures a distance or an angle, saves four kinds of image, copies the link and goes full screen where the browser allows it; a pose file that states bond orders is drawn with them and the caption says so; the moved-bonds control is off with its reason in words until the server can map the audit onto the pose; without WebGL 2 the exact sentence and the numeric panel remain.',
    states: [
      { name: 'pocket', node: <PocketDemo /> },
      { name: 'pose', node: <ViewerShell className="w-full" webgl2Available structureText={RECEPTOR} poses={[{ id: 'pose-1', label: 'pose 1', structureText: LIGAND, engine: 'gnina' }]} /> },
      { name: 'pose-bond-orders', node: <ViewerShell className="w-full" webgl2Available structureText={RECEPTOR} poses={[{ id: 'pose-1', label: 'pose 1', structureText: LIGAND_SDF, engine: 'gnina' }]} /> },
      {
        name: 'roles-available',
        node: <ViewerShell className="w-full" webgl2Available structureText={RECEPTOR} poses={[{ id: 'pose-1', label: 'pose 1', structureText: LIGAND_SDF, engine: 'autodock-gpu', roles: DEMO_ROLES }]} movedBonds={{ state: 'available' }} />,
      },
      {
        name: 'roles-on',
        node: <ViewerShell className="w-full" webgl2Available rolesInitiallyOn structureText={RECEPTOR} poses={[{ id: 'pose-1', label: 'pose 1', structureText: LIGAND_SDF, engine: 'autodock-gpu', roles: DEMO_ROLES }]} movedBonds={{ state: 'available', ambiguous: 2 }} />,
      },
      {
        name: 'moved-bonds-unavailable',
        node: <ViewerShell className="w-full" webgl2Available structureText={RECEPTOR} poses={[{ id: 'pose-1', label: 'pose 1', structureText: LIGAND_SDF, engine: 'gnina' }]} movedBonds={{ state: 'unavailable', reason: copy('results.pose_roles.engine_chose.text', { engine: 'GNINA' }) }} />,
      },
      { name: 'loading', node: <ViewerShell className="w-full" webgl2Available loading /> },
      { name: 'empty', node: <ViewerShell className="w-full" webgl2Available /> },
      { name: 'no-webgl2', node: <ViewerShell className="w-full" webgl2Available={false} structureText={RECEPTOR} box={DEMO_BOX} onBoxChange={() => undefined} /> },
    ],
  },
];
