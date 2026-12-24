// Shared 3D structure and search-box viewer (UX_SPEC 4.1, 4.2, 6.5; owner W5).
// Checks WebGL 2 honestly: when unavailable (or when the context cannot be made), prints the exact fallback message and
// keeps keyboard box nudging and every numeric path completely operable. Never uses engine accent colours for protein
// chains (neutral tints only, 4.1); a docked pose's carbons take the accent of the engine that made it (6.5).
//
// This file is the always-loaded part: the frame, the controls under the canvas, the legend and the text twin. The canvas,
// the camera and the renderer are `ViewerStage` and the lazy `webgl-viewer` chunk.
import { Focus, Maximize2, Redo2, RotateCcw, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { announce, formatCount, formatDecimal, formatList, gridPoints } from '../lib';
import { copy } from '../messages';
import { Button, EngineChip, IconButton, SegmentedControl, cn } from '../ui';
import { HANDLE_IDS, nudgeBox } from './box';
import { POCKET_CUTOFF } from './limits';
import { RAMP_STEPS } from './ramp';
import { parseStructure, type Structure } from './structure';
import { SNAPSHOT_FILE } from './snapshot';
import { countRoles, rolesKey, type RoleCounts } from './roles';
import type { BoxHandleId, RendererInfo, SceneInfo, SnapshotVariant, StageInput, StageLifecycle, SurfaceProgress, ViewerBox, ViewerColorBy, ViewerContacts, ViewerPoseOverlay } from './types';
import { ViewerStage, type ViewerStageHandle } from './ViewerStage';

export type { BoxHandleId, ViewerBox, ViewerContact, ViewerContacts, ViewerPoseOverlay } from './types';

/**
 * Whether the audit's bond roles can be drawn on the shown pose (UX_SPEC 5.10). A page may only say what it can prove: the audit
 * numbers its atoms by the prepared molecule and a pose file its own way, so the server matches the two molecules and sends each
 * bond as a pair of the pose's own atoms (`ViewerPoseOverlay.roles`). When it cannot, the page says why and the control is shown
 * disabled with that reason in words beside it. The roles are the plan for the molecule, never a measurement of the pose.
 */
export type MovedBondsInput =
  | { state: 'unavailable'; reason: string }
  | { state: 'available'; /** Bonds the server left out because an identical bond has another role. */ ambiguous?: number };
export { nudgeBox };

export interface ViewerShellProps {
  structureText?: string | null;
  loading?: boolean;
  box?: ViewerBox | null;
  cube?: boolean;
  spacing?: number;
  onBoxChange?: (next: ViewerBox) => void;
  /** The box while a handle is being dragged in 3D, `null` when the drag ends: lets the page show its numbers live. The edit itself is `onBoxChange`, once, at release. */
  onBoxPreview?: (next: ViewerBox | null) => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  viewOptions?: { value: string; label: string; disabledReason?: string }[];
  viewValue?: string;
  onViewChange?: (value: string) => void;
  poses?: ViewerPoseOverlay[];
  /** Colour the backbone by the B-factor column of the file (a CABS-flex model keeps each residue's fluctuation there); the legend shows the ramp. */
  colorBy?: ViewerColorBy | null;
  /** The contacts of the pose on show, and the residue in front: drawn as fine dashed lines between the atoms of each pair. */
  contacts?: ViewerContacts | null;
  /** The pointer is over an atom of a residue of the protein (its key as the contacts name it), or over none. */
  onResidueHover?: (residue: string | null) => void;
  /** An atom of a residue was picked in the view, or the empty space (null). */
  onResidueClick?: (residue: string | null) => void;
  /** Asks the camera to turn to the contact of a residue. A new `nonce` asks again, for the same residue too. */
  look?: { residue: string; nonce: number } | null;
  /** Whether the audit's bond roles can be drawn on the pose; absent when the page has no such thing to offer. */
  movedBonds?: MovedBondsInput;
  /** Start with the roles drawn (the control is on). Off by default: the plain pose is what a person opens first. */
  rolesInitiallyOn?: boolean;
  /** Override WebGL 2 detection in tests or gallery cells. */
  webgl2Available?: boolean;
  className?: string;
}

let knownYes = false;

/**
 * Whether this browser makes a WebGL 2 context. A yes is kept: it does not change in the life of a page. A no is not: a context
 * that could not be made once (the GPU process restarting, the browser short of contexts for a moment) may be made the next
 * time, and a page that remembered the no would offer no 3D view until it was reloaded. (The shell asks once for each mount.)
 */
export function detectWebGL2(): boolean {
  if (knownYes) return true;
  if (typeof document === 'undefined' || typeof WebGL2RenderingContext === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('webgl2');
    // The question is answered: the context made to ask it goes back at once, not when the collector gets to it (a browser
    // keeps about sixteen live contexts, and this one would count against the viewer's for as long as the page lives).
    ctx?.getExtension('WEBGL_lose_context')?.loseContext();
    knownYes = Boolean(ctx);
    return knownYes;
  } catch {
    return false;
  }
}

const HANDLE_LABEL: Record<BoxHandleId, () => string> = {
  centre: () => copy('ui.viewer.handle_centre'),
  px: () => copy('ui.viewer.handle_px'),
  nx: () => copy('ui.viewer.handle_nx'),
  py: () => copy('ui.viewer.handle_py'),
  ny: () => copy('ui.viewer.handle_ny'),
  pz: () => copy('ui.viewer.handle_pz'),
  nz: () => copy('ui.viewer.handle_nz'),
};

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** What the canvas shows, in words (UX_SPEC 6.5 Accessibility: everything in the canvas has a text twin). */
function describeScene(info: SceneInfo | null, fallback: { chains: number; atoms: number }, envelope: boolean, colorBy: ViewerColorBy | null = null): string {
  if (!info) {
    return fallback.atoms > 0 ? copy('ui.viewer.chains_summary', { chains: formatCount(fallback.chains), atoms: formatCount(fallback.atoms) }) : '';
  }
  const parts: string[] = [];
  if (info.chains > 0) {
    parts.push(copy('ui.viewer.summary', { count: info.chains, atoms: formatCount(info.atoms) }));
    if (info.hydrogensHidden > 0) parts.push(copy('ui.viewer.hydrogens_note', { hydrogens: formatCount(info.hydrogensHidden) }));
  } else if (info.atoms > 0) parts.push(copy('ui.viewer.summary_ligand', { atoms: formatCount(info.atoms) }));
  if (info.pocketResidueCount > 0) {
    // Only the nearest residues are named; the rest are counted, so the sentence never claims to list what it does not.
    const unnamed = info.pocketResidueCount - info.pocketResidues.length;
    const names = unnamed > 0 ? copy('ui.viewer.names_more', { names: info.pocketResidues.join(', '), more: formatCount(unnamed) }) : formatList(info.pocketResidues);
    const words = { count: formatCount(info.pocketResidueCount), cutoff: formatDecimal(POCKET_CUTOFF, 1), names };
    if (envelope) parts.push(info.poseCount > 0 ? copy('ui.viewer.envelope_ligand', words) : copy('ui.viewer.envelope_box', words));
    else parts.push(info.poseCount > 0 ? copy('ui.viewer.pocket_summary', words) : copy('ui.viewer.pocket_summary_box', words));
  }
  if (!envelope && info.pocketCapped) parts.push(copy('ui.viewer.sticks_capped', { cap: formatCount(info.pocketCap), count: formatCount(info.pocketResidueCount) }));
  if (info.poseCount > 1) parts.push(copy('ui.viewer.pose_count', { count: formatCount(info.poseCount) }));
  if (info.inducedBackbone) parts.push(copy('ui.viewer.induced_note'));
  if (colorBy && info.chains > 0) parts.push(copy('ui.viewer.colored_by', { label: colorBy.label, min: formatDecimal(colorBy.min, 1), max: formatDecimal(colorBy.max, 1), unit: colorBy.unit }));
  const roles = info.roles && info.roles.mismatch === 0 ? describeRoles(info.roles) : '';
  if (roles) parts.push(roles);
  return parts.join(' ');
}

/**
 * What the file holds, in words, for a view that draws nothing (the browser has no WebGL 2, or the stage did not start): the text
 * summary the spec promises there (UX_SPEC 6.5). It says only what the light reader of this module can know without a canvas: no
 * pocket, which needs the renderer's own reader.
 */
function describeFile(file: Structure, poses: ViewerPoseOverlay[], box: ViewerBox | null | undefined): string {
  const parts: string[] = [];
  const chains = file.stats.chains.length;
  if (chains > 0) parts.push(copy('ui.viewer.summary', { count: chains, atoms: formatCount(file.count) }));
  else if (file.count > 0) parts.push(copy('ui.viewer.atoms_only', { count: file.count, atoms: formatCount(file.count) }));
  if (box) parts.push(`${copy('ui.viewer.hud_box', { x: formatDecimal(box.size[0], 1), y: formatDecimal(box.size[1], 1), z: formatDecimal(box.size[2], 1) })}.`);
  const docked = poses.filter((pose) => !pose.tint || pose.tint === 'comparison');
  if (docked.length > 0) parts.push(`${copy('ui.viewer.legend_pose')}: ${formatList(docked.map((pose) => pose.label))}.`);
  return parts.join(' ');
}

/** The roles drawn, as one sentence: only the roles that occur are named, and nothing is said when none is drawn. */
function describeRoles(counts: RoleCounts): string {
  const parts: string[] = [];
  if (counts.free > 0) parts.push(copy('ui.viewer.roles_free', { count: formatCount(counts.free), n: counts.free }));
  if (counts.frozen > 0) parts.push(copy('ui.viewer.roles_frozen', { count: formatCount(counts.frozen), n: counts.frozen }));
  if (counts.user > 0) parts.push(copy('ui.viewer.roles_yours', { count: formatCount(counts.user), n: counts.user }));
  if (counts.cut > 0) parts.push(copy('ui.viewer.roles_cut', { count: formatCount(counts.cut), n: counts.cut }));
  return parts.length > 0 ? copy('ui.viewer.roles_summary', { parts: formatList(parts) }) : '';
}

/**
 * The key of the bond roles: each role is a shape as well as an ink (a sleeve with a barrel, a cross-bar, a dashed sleeve, a
 * cross-bar with a dot), so the key reads in forced colours and in greyscale. The words say the same thing (L12).
 */
function RoleKey({ counts }: { counts: RoleCounts }) {
  const shown: { key: string; label: string; ink: string; glyph: ReactNode }[] = [];
  if (counts.free > 0)
    shown.push({
      key: 'free',
      label: copy('ui.viewer.roles_key_free'),
      ink: 'text-[var(--bond-free)]',
      glyph: (
        <>
          <line x1="1" y1="7" x2="25" y2="7" stroke="currentColor" strokeWidth="4" strokeLinecap="round" />
          <rect x="10" y="1.5" width="5" height="11" rx="1.2" fill="currentColor" />
        </>
      ),
    });
  if (counts.frozen > 0)
    shown.push({
      key: 'frozen',
      label: copy('ui.viewer.roles_key_frozen'),
      ink: 'text-[var(--bond-frozen)]',
      glyph: (
        <>
          <line x1="1" y1="7" x2="25" y2="7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <line x1="13" y1="1.5" x2="13" y2="12.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </>
      ),
    });
  if (counts.user > 0)
    shown.push({
      key: 'user',
      label: copy('ui.viewer.roles_key_user'),
      ink: 'text-[var(--bond-user)]',
      glyph: (
        <>
          <line x1="1" y1="9" x2="25" y2="9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <line x1="13" y1="3.5" x2="13" y2="13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
          <circle cx="13" cy="2.6" r="2.2" fill="currentColor" />
        </>
      ),
    });
  if (counts.cut > 0)
    shown.push({
      key: 'cut',
      label: copy('ui.viewer.roles_key_cut'),
      ink: 'text-[var(--bond-cut)]',
      glyph: <line x1="1" y1="7" x2="25" y2="7" stroke="currentColor" strokeWidth="3.4" strokeDasharray="5 3.5" />,
    });
  return (
    <ul className="legend flex flex-wrap items-center gap-x-4 gap-y-1" data-viewer-role-key="" aria-label={copy('ui.viewer.roles_key_label')}>
      {shown.map((item) => (
        <li key={item.key} className="inline-flex items-center gap-1.5" data-role={item.key}>
          <svg width="26" height="14" viewBox="0 0 26 14" className={item.ink} aria-hidden="true" focusable="false">
            {item.glyph}
          </svg>
          {item.label}
        </li>
      ))}
    </ul>
  );
}

/** The stops of the ramp the backbone is drawn with, as the hard steps the stage uses: what the legend shows is what is drawn. */
const RAMP_GRADIENT = `linear-gradient(to right, ${Array.from({ length: RAMP_STEPS }, (_, k) => `var(--viewer-ramp-${k}) ${(k / RAMP_STEPS) * 100}% ${((k + 1) / RAMP_STEPS) * 100}%`).join(', ')})`;

function Legend({ info, hasBox, poses, envelope, probe, colorBy }: { envelope: boolean; probe: boolean; info: SceneInfo | null; hasBox: boolean; poses: ViewerPoseOverlay[]; colorBy: ViewerColorBy | null }) {
  const items: { key: string; node: ReactNode }[] = [];
  if (probe) {
    items.push({
      key: 'probe',
      node: (
        <>
          <span className="block size-2.5 rounded-pill bg-[var(--viewer-probe,var(--ink-3))] forced-color-adjust-none" aria-hidden="true" />
          {copy('ui.viewer.probe')}
        </>
      ),
    });
  } else if (info && info.chains > 0 && colorBy) {
    items.push({
      key: 'ramp',
      node: (
        <span className="inline-flex items-center gap-2" data-viewer-ramp="">
          <span>{colorBy.label}</span>
          <span className="num">{formatDecimal(colorBy.min, 1)}</span>
          <span className="block h-2 w-24 rounded-pill forced-color-adjust-none" style={{ backgroundImage: RAMP_GRADIENT }} aria-hidden="true" />
          <span className="num">
            {formatDecimal(colorBy.max, 1)} {colorBy.unit}
          </span>
        </span>
      ),
    });
  } else if (info && info.chains > 0) {
    items.push({
      key: 'protein',
      node: (
        <>
          <span className="block h-[3px] w-5 rounded-pill bg-[var(--viewer-protein,var(--ink-2))] forced-color-adjust-none" aria-hidden="true" />
          {envelope ? copy('ui.viewer.vdw') : copy('ui.viewer.legend_protein')}
        </>
      ),
    });
  }
  if (!probe && info && info.cofactors.length > 0) {
    items.push({
      key: 'cofactor',
      node: (
        <>
          <span className="block size-2.5 rounded-pill bg-[var(--viewer-cofactor,var(--ink-2))] forced-color-adjust-none" aria-hidden="true" />
          {copy('ui.viewer.legend_cofactor')}: {formatList(info.cofactors)}
        </>
      ),
    });
  }
  if (info?.inducedBackbone) {
    items.push({
      key: 'induced',
      node: (
        <>
          <span
            className="block h-[3px] w-5 forced-color-adjust-none"
            style={{ background: 'repeating-linear-gradient(to right, var(--viewer-induced, var(--ink-3)) 0 5px, transparent 5px 8px)' }}
            aria-hidden="true"
            data-induced-backbone=""
          />
          {copy('ui.viewer.legend_induced')}
        </>
      ),
    });
  }
  if (hasBox) {
    items.push({
      key: 'box',
      node: (
        <>
          <span className="block size-3 border border-dashed border-[var(--viewer-box,var(--ink-1))]" aria-hidden="true" />
          {copy('ui.viewer.legend_box')}
        </>
      ),
    });
  }
  poses.forEach((pose, ordinal) => {
    items.push({
      key: `pose-${pose.id}`,
      node: (
        <>
          {pose.engine && !pose.tint ? (
            <EngineChip engine={pose.engine} />
          ) : (
            <span
              className={cn('block size-2.5 rounded-pill border border-canvas forced-color-adjust-none',
                pose.tint === 'reference' && 'bg-[var(--viewer-pose-reference,var(--ink-2))]',
                pose.tint === 'peptide' && 'bg-[var(--viewer-peptide-reference,var(--ink-2))]',
                (pose.tint === 'comparison' || (!pose.tint && ordinal > 0)) && 'bg-[var(--viewer-pose-alt,var(--ink-2))]',
                !pose.tint && ordinal === 0 && 'bg-[var(--viewer-pose,var(--ink-1))]')}
              aria-hidden="true"
            />
          )}
          {pose.tint === 'reference' || pose.tint === 'peptide' ? pose.label : <>{copy('ui.viewer.legend_pose')}: {pose.label}</>}
        </>
      ),
    });
  });
  if (items.length === 0) return null;
  return (
    <ul className="legend flex flex-wrap items-center gap-x-4 gap-y-1" data-viewer-legend="">
      {items.map((item) => (
        <li key={item.key} className="inline-flex items-center gap-1.5">
          {item.node}
        </li>
      ))}
    </ul>
  );
}

export function ViewerShell({
  structureText,
  loading = false,
  box,
  cube = false,
  spacing,
  onBoxChange,
  onBoxPreview,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  viewOptions,
  viewValue,
  onViewChange,
  poses = [],
  colorBy = null,
  contacts = null,
  onResidueHover,
  onResidueClick,
  look = null,
  movedBonds,
  rolesInitiallyOn = false,
  webgl2Available,
  className,
}: ViewerShellProps) {
  // Asked once for each mount, and again when the person tries again after the stage failed to start, not at every render: a
  // browser that cannot make a context would be asked (and would complain) each time.
  const [attempt, setAttempt] = useState(0);
  const webgl2 = useMemo(() => webgl2Available ?? detectWebGL2(), [webgl2Available, attempt]);
  // The file is read with the reader of the 3D view itself (no water, one position of an atom, the first model), so the sentence about it says the same
  // numbers whether the view can draw or not (N011).
  const file = useMemo(() => parseStructure(structureText), [structureText]);
  const [activeHandle, setActiveHandle] = useState<BoxHandleId>('centre');
  const [lifecycle, setLifecycle] = useState<StageLifecycle>('loading');
  const [info, setInfo] = useState<SceneInfo | null>(null);
  const [renderer, setRenderer] = useState<RendererInfo | null>(null);
  const [surfaceKind, setSurfaceKind] = useState('dots');
  const [surfaceResult, setSurfaceResult] = useState<SurfaceProgress>({ state: 'idle', fraction: 0 });
  const [surfaceOn, setSurfaceOn] = useState(viewValue === 'surface');
  const [rolesOn, setRolesOn] = useState(rolesInitiallyOn);
  const stageRef = useRef<ViewerStageHandle>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const summaryId = useId();

  useEffect(() => {
    if (viewValue === 'surface') setSurfaceOn(true);
    else if (viewValue === 'cartoon') setSurfaceOn(false);
  }, [viewValue]);

  const announceBox = useCallback(
    (next: ViewerBox) => {
      const x = formatDecimal(next.size[0], 1);
      const y = formatDecimal(next.size[1], 1);
      const z = formatDecimal(next.size[2], 1);
      if (spacing && spacing > 0) {
        // The points of the grid the run will build (an even number of intervals, one more point than that), not of a rounded edge.
        const longEdge = Math.max(next.size[0], next.size[1], next.size[2]);
        const points = formatCount(gridPoints(longEdge, spacing));
        announce(copy('ui.viewer.box_announced', { x, y, z, points }));
      } else {
        announce(copy('ui.viewer.box_announced_plain', { x, y, z }));
      }
    },
    [spacing],
  );

  const onHandleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>) => {
      if (!box || !onBoxChange) return;
      const step = event.shiftKey ? 0.1 : event.altKey ? 2.0 : 0.5;
      let axis: 0 | 1 | 2 | null = null;
      let sign: 1 | -1 = 1;
      if (event.key === 'ArrowRight') {
        axis = 0;
        sign = 1;
      } else if (event.key === 'ArrowLeft') {
        axis = 0;
        sign = -1;
      } else if (event.key === 'ArrowUp') {
        axis = 1;
        sign = 1;
      } else if (event.key === 'ArrowDown') {
        axis = 1;
        sign = -1;
      } else if (event.key === 'PageUp') {
        axis = 2;
        sign = 1;
      } else if (event.key === 'PageDown') {
        axis = 2;
        sign = -1;
      }
      if (axis === null) return;
      event.preventDefault();
      const next = nudgeBox(box, activeHandle, axis, step * sign, cube);
      onBoxChange(next);
      announceBox(next);
    },
    [activeHandle, announceBox, box, cube, onBoxChange],
  );

  // A drag of a handle in 3D is one edit: the same setter as the keys, so one step of Undo takes it back.
  const onBoxCommit = useCallback(
    (next: ViewerBox) => {
      onBoxChange?.(next);
      announceBox(next);
    },
    [announceBox, onBoxChange],
  );

  // Ctrl+Z and Ctrl+Shift+Z anywhere in the viewer (UX_SPEC 4.2 keyboard).
  useEffect(() => {
    const section = sectionRef.current;
    if (!section) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey && onUndo && canUndo) {
        event.preventDefault();
        onUndo();
      } else if (((key === 'z' && event.shiftKey) || key === 'y') && onRedo && canRedo) {
        event.preventDefault();
        onRedo();
      }
    };
    section.addEventListener('keydown', onKey);
    return () => section.removeEventListener('keydown', onKey);
  }, [canRedo, canUndo, onRedo, onUndo]);

  // The stage is updated when what it shows changes, judged by content: the page may hand over a new array or object on
  // every render, and a 1 MB structure must not be re-read for that.
  const rolesAvailable = movedBonds?.state === 'available' && poses.some((p) => p.roles && p.roles.bonds.length > 0);
  const showRoles = rolesOn && rolesAvailable;
  const posesKey = poses.map((p) => `${p.id}\u0000${p.engine ?? ''}\u0000${p.structureText}\u0000${rolesKey(p.roles)}`).join('\u0001');
  const boxKey = box ? `${box.center.join(',')}|${box.size.join(',')}` : '';
  const editable = Boolean(onBoxChange);
  const stageInput = useMemo<Omit<StageInput, 'measure'>>(
    () => ({ structureText: structureText ?? null, poses, box: box ?? null, editable, cube, surface: surfaceOn, envelope: surfaceOn && surfaceKind === 'vdw', probe: surfaceOn && surfaceKind === 'probe', activeHandle, showRoles, colorBy, contacts }),
    // The ramp is judged by its numbers, not by the object: the page may hand over a new one at every render. The contacts are
    // the page's to keep still: they change when the pose or the residue in front does.
    [structureText, posesKey, boxKey, editable, cube, surfaceOn, surfaceKind, activeHandle, showRoles, colorBy?.min, colorBy?.max, colorBy?.label, colorBy?.unit, contacts],
  );

  const toggleRoles = useCallback(() => {
    const next = !rolesOn;
    setRolesOn(next);
    announce(next ? copy('ui.viewer.roles_on', { summary: describeRoles(countRoles(poses.flatMap((p) => p.roles?.bonds ?? []))) }) : copy('ui.viewer.roles_off'));
  }, [poses, rolesOn]);

  const hasScene = file.count > 0 || Boolean(box) || poses.length > 0;
  const failed = lifecycle === 'failed';
  // A stage that has been shown stays while the page fetches again what it shows (the old text is gone and the new one is not
  // here yet, as when the target report switches between the original and the prepared file). Going and coming back would make
  // a new canvas and a new WebGL context each time, and a browser keeps only about sixteen.
  const stageWasShown = useRef(false);
  const showStage = webgl2 && !failed && (hasScene || (loading && stageWasShown.current));
  useEffect(() => {
    stageWasShown.current = showStage;
  }, [showStage]);
  const envelope = surfaceOn && surfaceKind === 'vdw';
  const probe = surfaceOn && surfaceKind === 'probe';
  const probeSpacing = probe && surfaceResult.state === 'done' ? surfaceResult.spacing : undefined;
  const caption = describeScene(info, { chains: file.stats.chains.length, atoms: file.count }, envelope, probeSpacing ? null : colorBy);
  const focusable = Boolean(box) || poses.length > 0;
  // The stage was asked for and did not start (the renderer's chunk did not load, the context could not be made): that is not the
  // browser lacking WebGL 2, and the person can try again. Without WebGL 2 at all the view says so and keeps its text summary.
  const stageFailed = webgl2 && failed;
  const fileSummary = webgl2 && !failed ? '' : describeFile(file, poses, box);
  const retry = useCallback(() => {
    setInfo(null);
    setRenderer(null);
    setLifecycle('loading');
    setAttempt((n) => n + 1);
  }, []);

  return (
    <section ref={sectionRef} aria-label={copy('ui.viewer.label')} className={cn('space-y-3 panel p-4', className)} data-viewer="">
      {webgl2 && !failed ? (
        <div ref={frameRef} className="panel-well overflow-hidden [&:fullscreen]:flex [&:fullscreen]:h-full [&:fullscreen]:flex-col" data-viewer-frame="">
          {showStage ? (
            <ViewerStage
              ref={stageRef}
              input={stageInput}
              loading={loading}
              summaryId={summaryId}
              swatchRoot={frameRef}
              onBoxCommit={onBoxCommit}
              onBoxPreview={onBoxPreview}
              onHandleSelect={setActiveHandle}
              onLifecycle={setLifecycle}
              onInfo={setInfo}
              onSurfaceResult={setSurfaceResult}
              onAnnounce={announce}
              onSurfaceToggle={() => setSurfaceOn((on) => !on)}
              onResidueHover={onResidueHover}
              onResidueClick={onResidueClick}
              look={look}
              onSnapshot={(blob: Blob | null, variant: SnapshotVariant) => {
                if (blob) {
                  download(blob, SNAPSHOT_FILE[variant]);
                  announce(copy('ui.viewer.snapshot_saved'));
                } else announce(copy('ui.viewer.snapshot_failed'));
              }}
              onRenderer={setRenderer}
            />
          ) : loading ? (
            <div className="flex h-64 items-center justify-center p-4 text-sm text-ink-2">{copy('ui.viewer.loading')}</div>
          ) : (
            <div className="flex h-52 items-center justify-center p-4 text-sm text-ink-3">{copy('ui.viewer.empty')}</div>
          )}
          <div className="space-y-1.5 border-t border-line px-3 py-2">
            <Legend info={info} envelope={envelope} probe={Boolean(probeSpacing)} hasBox={Boolean(box)} poses={poses} colorBy={colorBy} />
            <p id={summaryId} className="text-xs text-ink-3" data-viewer-summary="">
              {caption}
            </p>
            {showRoles && info?.roles && info.roles.mismatch === 0 && info.roles.free + info.roles.frozen + info.roles.user + info.roles.cut > 0 ? (
              <div className="space-y-1" data-viewer-roles="">
                <RoleKey counts={info.roles} />
                <p className="text-xs text-ink-3">{copy('ui.viewer.roles_note')}</p>
                {movedBonds?.state === 'available' && (movedBonds.ambiguous ?? 0) > 0 ? (
                  <p className="text-xs text-ink-3" data-viewer-roles-ambiguous="">
                    {copy('ui.viewer.roles_ambiguous', { count: formatCount(movedBonds.ambiguous ?? 0), n: movedBonds.ambiguous })}
                  </p>
                ) : null}
              </div>
            ) : null}
            {showRoles && info?.roles && info.roles.mismatch > 0 ? (
              <p className="text-xs text-ink-2" data-viewer-roles-mismatch="">
                {copy('ui.viewer.roles_mismatch')}
              </p>
            ) : null}
            {info?.poseBondOrders ? (
              <p className="text-xs text-ink-3" data-viewer-orders={info.poseBondOrders}>
                {info.poseBondOrders === 'stated' ? copy('ui.viewer.orders_stated') : copy('ui.viewer.orders_none')}
              </p>
            ) : null}
            {renderer?.software ? (
              <div className="text-xs text-ink-2" data-viewer-software="">
                <p>{copy('ui.viewer.software_note')}</p>
                {renderer.renderer ? (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-ink-3 underline underline-offset-2">{copy('ui.viewer.renderer_show')}</summary>
                    <p className="mono mt-1 break-words text-ink-3" data-viewer-renderer="">
                      {copy('ui.viewer.renderer_is', { renderer: renderer.renderer })}
                    </p>
                  </details>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      ) : (
        <>
          {/* A failed start appears after the page is up: it is announced. Without WebGL 2 the sentence is there from the first paint. */}
          <div className="space-y-2 rounded-2 border border-dashed border-line-2 bg-inset p-4 text-sm text-ink-2" data-viewer-fallback="" role={stageFailed ? 'status' : undefined}>
            <p>{stageFailed ? copy('ui.viewer.failed') : copy('ui.viewer.no_webgl2')}</p>
            {stageFailed ? (
              <Button size="sm" onClick={retry}>
                {copy('ui.viewer.retry')}
              </Button>
            ) : null}
          </div>
          {fileSummary ? (
            <p id={summaryId} className="text-xs text-ink-3" data-viewer-summary="">
              {fileSummary}
            </p>
          ) : null}
        </>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {webgl2 && !failed ? (
            <div role="group" aria-label={copy('ui.viewer.focus_label')} className="flex flex-wrap items-center gap-2">
              <Button size="sm" icon={<RotateCcw size={14} />} onClick={() => stageRef.current?.resetView()}>
                {copy('ui.viewer.reset')}
              </Button>
              {focusable ? (
                <Button size="sm" icon={<Focus size={14} />} onClick={() => stageRef.current?.focus('pocket')}>
                  {copy('ui.viewer.focus_pocket')}
                </Button>
              ) : null}
              <Button size="sm" icon={<Maximize2 size={14} />} onClick={() => stageRef.current?.focus('protein')}>
                {copy('ui.viewer.focus_protein')}
              </Button>
              <IconButton label={copy('ui.viewer.zoom_out')} size="sm" onClick={() => stageRef.current?.zoomBy(1.25)}>
                <ZoomOut size={14} />
              </IconButton>
              <IconButton label={copy('ui.viewer.zoom_in')} size="sm" onClick={() => stageRef.current?.zoomBy(0.8)}>
                <ZoomIn size={14} />
              </IconButton>
            </div>
          ) : null}
          {webgl2 && !failed && movedBonds ? (
            <Button
              size="sm"
              pressed={showRoles}
              onClick={movedBonds.state === 'available' ? toggleRoles : undefined}
              disabledReason={movedBonds.state === 'available' ? (rolesAvailable ? undefined : copy('ui.viewer.roles_loading')) : movedBonds.reason}
              data-moved-bonds=""
            >
              {copy('ui.viewer.roles')}
            </Button>
          ) : null}
          {onUndo ? (
            <Button size="sm" icon={<Undo2 size={14} />} onClick={onUndo} disabledReason={canUndo ? undefined : copy('ui.viewer.nothing_to_undo')}>
              {copy('ui.viewer.undo')}
            </Button>
          ) : null}
          {onRedo ? (
            <Button size="sm" icon={<Redo2 size={14} />} onClick={onRedo} disabledReason={canRedo ? undefined : copy('ui.viewer.nothing_to_redo')}>
              {copy('ui.viewer.redo')}
            </Button>
          ) : null}
        </div>
        {surfaceOn && structureText ? (
          <SegmentedControl
            label={copy('ui.viewer.surface_mode')}
            size="sm"
            value={surfaceKind}
            onChange={setSurfaceKind}
            className="min-w-0 max-w-full [&_[role=radiogroup]]:max-w-full [&_[role=radio]]:h-auto [&_[role=radio]]:min-h-7 [&_[role=radio]]:px-2 [&_[role=radio]]:py-1"
            options={[
              { value: 'dots', label: copy('ui.viewer.contact_dots') },
              { value: 'vdw', label: copy('ui.viewer.vdw') },
              { value: 'probe', label: copy('ui.viewer.probe') },
            ]}
          />
        ) : null}
        {viewOptions && viewValue !== undefined && onViewChange ? (
          <SegmentedControl label={copy('ui.viewer.view_label')} size="sm" value={viewValue} onChange={onViewChange} options={viewOptions} />
        ) : null}
      </div>

      {probe && structureText && (probeSpacing || surfaceResult.state === 'unavailable') ? (
        <p role="status" className="text-xs text-ink-2" data-probe-grid={probeSpacing} data-probe-fine={surfaceResult.fine}>
          {!probeSpacing
            ? copy('ui.viewer.probe_unavailable')
            : surfaceResult.fine
              ? copy('ui.viewer.probe_note_fine', { spacing: formatDecimal(probeSpacing, 2), fine: formatDecimal(surfaceResult.fine, 2) })
              : copy('ui.viewer.probe_note', { spacing: formatDecimal(probeSpacing, 2) })}
        </p>
      ) : null}
      {surfaceOn && structureText && surfaceKind === 'vdw' ? <p className="text-xs text-ink-2">{copy('ui.viewer.vdw_note')}</p> : null}
      {box && onBoxChange ? (
        <div className="space-y-2 border-t border-line pt-3" data-box-nudge="">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-[500] text-ink-2">{copy('ui.viewer.handle_label')}</span>
            <span className="text-xs text-ink-3">{copy('ui.viewer.nudge_help')}</span>
          </div>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={copy('ui.viewer.handle_label')}>
            {HANDLE_IDS.map((id) => (
              <Button
                key={id}
                size="sm"
                variant={activeHandle === id ? 'primary' : 'secondary'}
                pressed={activeHandle === id}
                onClick={() => setActiveHandle(id)}
                onKeyDown={onHandleKeyDown}
                data-box-handle={id}
              >
                {HANDLE_LABEL[id]()}
              </Button>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
