// Types shared by the viewer's shell (React, always loaded) and its WebGL layer (a lazy chunk). Types only: this module
// carries no code, so importing it from the shell never pulls the renderer in.

import type { RendererInfo } from './gl/info';
import type { SnapshotVariant } from './snapshot';

export type { RendererInfo, SnapshotVariant };

export type Vec3 = [number, number, number];

export type BoxHandleId = 'centre' | 'px' | 'nx' | 'py' | 'ny' | 'pz' | 'nz';

export interface ViewerBox {
  center: [number, number, number];
  size: [number, number, number];
}

/** A bond of the pose with the role the audit gave it. `a` and `b` are positions in the pose file's atom list, from 0. */
export interface RoleBond {
  a: number;
  b: number;
  state: 'free' | 'frozen' | 'cut';
  /** The audit's reason code; `user` marks a bond the person froze. */
  reason: string | null;
}

/**
 * The audit's plan for a pose's bonds, placed on the pose's own atoms by the server (API_CONTRACT 9.2 `bond_roles`). `atoms` is
 * the number of atoms of the file the indices count: a file of another size is not drawn on, whatever the indices say.
 */
export interface PoseRolesInput {
  atoms: number;
  bonds: RoleBond[];
}

/**
 * Colour the backbone by a number each residue carries in the B-factor column of the file (a CABS-flex model keeps the residue's fluctuation there): the quiet end
 * of the ramp for `min` and below, the loud end for `max` and above. The words (`label`, `unit`) are for the legend and the tooltip; the stage draws only the numbers.
 */
export interface ViewerColorBy {
  min: number;
  max: number;
  label: string;
  unit: string;
}

export interface ViewerPoseOverlay {
  /** An opaque key: what the viewer tells poses apart by, never what it says. */
  id: string;
  /** What the pose is called, in the legend and in every sentence about its atoms (the tooltip, the live region). */
  label: string;
  structureText: string;
  /** The engine that produced the pose (`autodock-gpu` or `ad`). Tints the ligand's carbons so two engines can be told apart (6.5). */
  engine?: string;
  tint?: "comparison" | "reference" | "peptide";
  /** The audit's bond roles for this pose; drawn only while the stage is asked to show them. */
  roles?: PoseRolesInput | null;
}

/**
 * One pair of the server's `contacts` document: an atom of the receptor and an atom of the pose that lie within the cutoff of each other,
 * and how far apart the server says they are. The viewer decides nothing about it: it shows where those two atoms are in the files it
 * holds, and only when the coordinates of those files give that very distance.
 */
export interface ViewerContact {
  /** The residue as the page keys it: `A:LEU399` (chain, name, number and insertion code), or without the chain when the file has none. */
  residue: string;
  /** The receptor atom's name in the file (`CD1`). */
  atom: string;
  /** The element of the pose's atom, and where the server counts it (the PDB form of the pose, which an SDF only matches by order). */
  ligandElement: string;
  ligandIndex: number;
  /** The server's name for the pose's atom (`O3`): the table says it, so the label says it, whatever the viewer calls the atom in the file it holds. */
  ligandAtom?: string;
  /** In angstroms, as the server prints it (two decimals). */
  distance: number;
}

/** The contacts of one pose, and the residue the page has in front of the person (a hover, or a pick in the table or the map). */
export interface ViewerContacts {
  /** The `id` of the `ViewerPoseOverlay` the pairs belong to. */
  pose: string;
  pairs: ViewerContact[];
  spot?: string | null;
}

/** What the stage should draw. The shell derives it from the ViewerShell props on every render. */
export interface StageInput {
  structureText: string | null;
  poses: ViewerPoseOverlay[];
  box: ViewerBox | null;
  /** The box can be edited (the page handed an `onBoxChange`): its handles are drawn and can be dragged. */
  editable: boolean;
  cube: boolean;
  /** Enable a receptor surface. Contact dots are the default. */
  surface: boolean;
  envelope?: boolean;
  probe?: boolean;
  activeHandle: BoxHandleId;
  /** What the measure tool measures between the picked atoms. */
  measure: MeasureMode;
  /** Draw the poses' bond roles (the audit's plan) on them. */
  showRoles: boolean;
  /** Colour the receptor's backbone by the file's B-factor column; null draws it in the chain tints. */
  colorBy?: ViewerColorBy | null;
  /** The contacts of the pose on show: drawn as fine dashed lines between the two atoms of each pair. */
  contacts?: ViewerContacts | null;
}

export type StageLifecycle = 'loading' | 'ready' | 'lost' | 'failed';

/** What the measure tool measures between the atoms the person picks (UX_SPEC 6.5). */
export type MeasureMode = 'distance' | 'angle';

/** What the scene is made of, as words: the text twin of the canvas (UX_SPEC 6.5 Accessibility). */
export interface SceneInfo {
  chains: number;
  residues: number;
  atoms: number;
  hydrogensHidden: number;
  waters: number;
  poseCount: number;
  cofactors: string[];
  /** The residues drawn as sticks, nearest first, as `ALA 12 A`. */
  pocketResidues: string[];
  pocketResidueCount: number;
  /** More residues qualified than were drawn (the nearest ones are kept). */
  pocketCapped: boolean;
  pocketCap: number;
  hasBox: boolean;
  /**
   * Whether the poses' files state bond orders (so double and triple bonds are drawn as such) or not (every bond is drawn
   * single). Null when no pose is shown.
   */
  poseBondOrders: 'stated' | 'single' | null;
  /**
   * The bond roles drawn on the shown poses, counted by role; null when none are drawn (not asked for, or no pose has any).
   * `mismatch` counts poses whose file has another number of atoms than the roles were made for: nothing is drawn on those.
   */
  roles: { free: number; frozen: number; user: number; cut: number; mismatch: number } | null;
  /** A protein that came with a pose (a model's own, induced-fit), drawn as a dashed trace; null when no pose carries one. */
  inducedBackbone: { chains: number; residues: number } | null;
}

export interface PickInfo {
  /** `atom` for an atom drawn as a ball; `residue` for a point on the backbone. */
  kind: 'atom' | 'residue';
  element: string;
  atom: string;
  residue: string;
  chain: string;
  /** The file gave the residue no chain: `chain` is then the letter the reader lends it, which the page's names for residues do not carry. */
  blankChain?: boolean;
  seq: number;
  xyz: Vec3;
  /** The number the backbone is coloured by at this residue (a residue pick on a coloured receptor), else null. */
  value?: number | null;
  /**
   * The id of the pose the atom belongs to, when it is a ligand atom. An opaque key (the server's hash and the pose number), not a
   * name: a sentence says the pose by its label (`poseNames`), which the controller looks up when it writes the sentence.
   */
  pose: string | null;
}

export interface SurfaceProgress {
  state: 'idle' | 'working' | 'done' | 'unavailable';
  /** Actual grid spacing in angstroms, only on a completed probe surface, and that of the finer grid around the pocket. */
  spacing?: number;
  fine?: number;
  /** 0 to 1 while working. */
  fraction: number;
}

/** The DOM the stage draws into. The shell renders it; the controller only moves and fills it (no React state per frame). */
export interface StageElements {
  host: HTMLElement;
  /** Where the scene's colours are published as custom properties, so the legend's swatches are the colours drawn. */
  swatchRoot: HTMLElement;
  canvas: HTMLCanvasElement;
  handles: Record<BoxHandleId, HTMLElement>;
  scaleBar: HTMLElement;
  scaleLabel: HTMLElement;
  triad: Record<'x' | 'y' | 'z', { line: SVGLineElement; label: SVGTextElement }>;
  hud: HTMLElement;
  tooltip: HTMLElement;
  /** The label that rides on the contact of the residue in front: its atoms and its distance. */
  contact?: HTMLElement;
}

export interface StageHooks {
  /** A drag of the box ended: one undoable edit. */
  onBoxCommit: (next: ViewerBox) => void;
  /** The box as it is dragged (so the page can show its numbers live), and `null` when the drag ends or is cancelled. */
  onBoxPreview?: (next: ViewerBox | null) => void;
  onHandleSelect: (handle: BoxHandleId) => void;
  onLifecycle: (state: StageLifecycle) => void;
  onInfo: (info: SceneInfo) => void;
  onSurface: (progress: SurfaceProgress) => void;
  /** A sentence for the live region (a pick, a measurement). */
  onAnnounce: (text: string) => void;
  /** What the browser says it draws with, once the context exists (and again if it is restored). */
  onRenderer?: (info: RendererInfo) => void;
  /** The pointer is over an atom of a residue of the receptor (its key as the contacts name it), or over none. */
  onResidueHover?: (residue: string | null) => void;
  /** An atom of a residue of the receptor was picked, or the empty space was (null). */
  onResidueClick?: (residue: string | null) => void;
}

export interface GlViewer {
  update: (input: StageInput) => void;
  resetView: () => void;
  focus: (target: 'pocket' | 'protein') => void;
  zoomBy: (factor: number) => void;
  /** A PNG of the view in the chosen variant, or null when the context is lost or the image cannot be made. */
  snapshot: (variant?: SnapshotVariant) => Promise<Blob | null>;
  /**
   * Turns the camera to the contact of a residue: its nearest pair, across the view, with as little in front of it as can be had
   * for as little turning as can be had. False when the residue has no contact that is drawn.
   */
  look: (residue: string) => boolean;
  /** Clears the picked atoms and the keyboard cursor. Returns whether there was anything to clear. */
  clearSelection: () => boolean;
  /** Re-reads the theme (the custom properties the scene is coloured from). */
  refreshTheme: () => void;
  dispose: () => void;
}

export interface GlViewerOptions {
  elements: StageElements;
  hooks: StageHooks;
}
