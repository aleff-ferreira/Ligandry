// PocketDiagram2D: 2D radial active-site pharmacophore diagram with non-hue line/glyph encoding (L12)
// and standalone vector SVG export resolved through themeColors (zero raw hex literals, HT02).
// @copy-sections: results.molecule   (the Flexibility page loads this module with the rest of shared/chem and not the whole results domain)
import { useMemo, useRef, useState } from 'react';
import { formatCount, formatDecimal } from '../lib';
import { copy } from '../messages';
import { Button, Tag, downloadPngElement, downloadSvgElement, resolveSvgTokens } from '../ui';

export { resolveSvgTokens };

export interface PocketContact {
  residue: string;
  atoms: string;
  distance_A: number;
  interaction?: string | null;
}

/**
 * The pose laid on its own best plane, and where each residue that touches it lies around it: what turns the radial schematic into a map of
 * the pocket. Every number is read from the files (the pose's coordinates and the receptor atom of each contact); nothing is drawn that they
 * do not give.
 */
export interface PocketGeometry {
  /** The heavy atoms of the pose in the plane, in angstroms, with the middle of the pose at the origin; y grows downwards. */
  atoms: ReadonlyArray<{ x: number; y: number; element: string }>;
  /** Pairs of indices into `atoms`, and the order of the bond (1, 2, 3, or 4 for aromatic). */
  bonds: ReadonlyArray<{ a: number; b: number; order: number }>;
  /** Per residue (keyed as the contacts name it): the atom of the pose it touches, and the direction in the plane, from the middle of the pose to its atom, in radians. */
  residues: Readonly<Record<string, { atom: number; angle: number }>>;
}

export interface PocketDiagram2DProps {
  ligandName: string;
  contacts: ReadonlyArray<PocketContact>;
  /** The pose and its pocket in the plane: the residues are placed round it where they are, and the pose is drawn as it is. Without it, a radial layout. */
  geometry?: PocketGeometry | null;
  conservedResidues?: ReadonlySet<string>;
  selectedResidue?: string | null;
  onSelectResidue?: (residue: string | null) => void;
  /** The residue in front of the person elsewhere (under the pointer in the 3D view or the table): drawn as the pointer on a node is. */
  previewResidue?: string | null;
  /** The pointer is on a residue of this map, or off them (null): the page tells the other views. */
  onPreviewResidue?: (residue: string | null) => void;
}

type InteractionKind =
  | 'metal_coordination'
  | 'salt_bridge'
  | 'hbond'
  | 'pi_stacking'
  | 'halogen_bond'
  | 'steric_clash'
  | 'hydrophobic'
  | 'proximity';

interface ResidueNode {
  residue: string;
  shortLabel: string;
  /** The closest contact of any kind: it places the node (closer residues sit nearer the ligand) and nothing else. */
  minDistance: number;
  /** The interaction drawn: the strongest kind this residue has. */
  interaction: InteractionKind;
  /** The distance of the closest contact OF THAT KIND: the number on the spoke and under the residue name. */
  distance: number;
  /** The closest steric clash of this residue, whether or not a stronger interaction is the one drawn; null when it has none. */
  clash: number | null;
  atomPairs: number;
  conserved: boolean;
  angle: number;
  x: number;
  y: number;
  /** Where the spoke begins: the atom of the pose the residue touches, when the pose is drawn; else the edge of the ligand's capsule. */
  anchor: { x: number; y: number } | null;
}

const MAX_DIAGRAM_RESIDUES = 14;
/** The rings of the graticule: the middle of the nodes' own ring in the layout round the pose. */
const RING_X = 178;
const RING_Y = 128;
const VIEW_W = 540;
const VIEW_H = 380;
const CENTER_X = 270;
const CENTER_Y = 190;
const LIGAND_RX = 52;
const LIGAND_RY = 22;
const NODE_RX = 34;
const NODE_RY = 18;

const INTERACTION_PRIORITY: Record<InteractionKind, number> = {
  metal_coordination: 8,
  salt_bridge: 7,
  hbond: 6,
  pi_stacking: 5,
  halogen_bond: 4,
  steric_clash: 3,
  hydrophobic: 2,
  proximity: 1,
};

function normalizeInteraction(raw?: string | null): InteractionKind {
  switch (raw) {
    case 'metal_coordination':
    case 'salt_bridge':
    case 'hbond':
    case 'pi_stacking':
    case 'halogen_bond':
    case 'steric_clash':
    case 'hydrophobic':
      return raw;
    default:
      return 'proximity';
  }
}

function interactionLabel(kind: InteractionKind): string {
  switch (kind) {
    case 'metal_coordination':
      return copy('results.molecule.interaction.metal_coordination');
    case 'hbond':
      return copy('results.molecule.interaction.hbond');
    case 'salt_bridge':
      return copy('results.molecule.interaction.salt_bridge');
    case 'pi_stacking':
      return copy('results.molecule.interaction.pi_stacking');
    case 'halogen_bond':
      return copy('results.molecule.interaction.halogen_bond');
    case 'steric_clash':
      return copy('results.molecule.interaction.steric_clash');
    case 'hydrophobic':
      return copy('results.molecule.interaction.hydrophobic');
    default:
      return copy('results.molecule.interaction.proximity');
  }
}

function interactionStroke(kind: InteractionKind): {
  stroke: string;
  dash?: string;
  width: number;
} {
  switch (kind) {
    case 'metal_coordination':
      return { stroke: 'var(--ink-1)', width: 2.8 };
    // Neutral ink, not an engine colour: a contact of a pocket residue is not an engine's (8.1). The kinds differ by their dash and their glyph, never by hue alone (L12).
    case 'hbond':
      return { stroke: 'var(--ink-2)', dash: '6 3.5', width: 2.1 };
    case 'salt_bridge':
      return { stroke: 'var(--ink-2)', dash: '8 3 2 3', width: 2.4 };
    case 'pi_stacking':
      return { stroke: 'var(--ink-2)', dash: '2.5 3.5', width: 2.2 };
    case 'halogen_bond':
      return { stroke: 'var(--ok)', dash: '10 4', width: 2.0 };
    case 'steric_clash':
      return { stroke: 'var(--crit)', dash: '3 2', width: 2.4 };
    case 'hydrophobic':
      return { stroke: 'var(--ink-3)', dash: '2 5', width: 1.2 };
    default:
      return { stroke: 'var(--line-2)', width: 1.3 };
  }
}

function roundCoord(n: number): number {
  return Math.round(n * 100) / 100;
}

function formatResidueShort(residue: string): string {
  const parts = residue.trim().split(/\s+/);
  if (parts.length >= 3) {
    return `${parts[0]} ${parts[2]} (${parts[1]})`;
  }
  return residue.slice(0, 14);
}

export interface PocketLayout {
  /** The residues drawn, at most MAX_DIAGRAM_RESIDUES. */
  nodes: ResidueNode[];
  /** How many residues the contacts name: more than `nodes.length` when the diagram had to cut. */
  total: number;
}

/**
 * One node per residue. The spoke is drawn in the style of the strongest interaction the residue has and labelled with the distance of the closest
 * contact of that kind (not of any kind: a proximity contact at 2.4 A is not an H-bond at 2.4 A). A steric clash is kept apart, so a clash behind a
 * stronger interaction is still drawn. When the pocket has more residues than the diagram holds, conserved residues stay, then the strongest
 * interactions, then the closest; `total` says how many there were so the figure can state that it cut.
 */
export function buildPocket(
  contacts: ReadonlyArray<PocketContact>,
  conservedResidues?: ReadonlySet<string>,
  geometry?: PocketGeometry | null,
): PocketLayout {
  const grouped = new Map<string, { minDistance: number; atomPairs: number; closest: Map<InteractionKind, number> }>();
  for (const c of contacts) {
    const res = c.residue.trim();
    if (!res) continue;
    const kind = normalizeInteraction(c.interaction);
    const group = grouped.get(res) ?? { minDistance: c.distance_A, atomPairs: 0, closest: new Map<InteractionKind, number>() };
    group.minDistance = Math.min(group.minDistance, c.distance_A);
    group.atomPairs += 1;
    group.closest.set(kind, Math.min(group.closest.get(kind) ?? Number.POSITIVE_INFINITY, c.distance_A));
    grouped.set(res, group);
  }

  const residues = [...grouped.entries()].map(([residue, group]) => {
    let interaction: InteractionKind = 'proximity';
    let strongest = -1;
    for (const kind of group.closest.keys()) {
      if (INTERACTION_PRIORITY[kind] > strongest) {
        strongest = INTERACTION_PRIORITY[kind];
        interaction = kind;
      }
    }
    return {
      residue,
      minDistance: group.minDistance,
      atomPairs: group.atomPairs,
      interaction,
      distance: group.closest.get(interaction) ?? group.minDistance,
      clash: group.closest.get('steric_clash') ?? null,
    };
  });

  const sorted = residues
    .sort((a, b) => {
      const consA = conservedResidues?.has(a.residue) ? 1 : 0;
      const consB = conservedResidues?.has(b.residue) ? 1 : 0;
      if (consA !== consB) return consB - consA;
      if (a.interaction !== b.interaction) return INTERACTION_PRIORITY[b.interaction] - INTERACTION_PRIORITY[a.interaction];
      if (a.distance !== b.distance) return a.distance - b.distance;
      return a.residue.localeCompare(b.residue);
    })
    .slice(0, MAX_DIAGRAM_RESIDUES);

  const shown = sorted.length;
  // With the pose in the plane, a residue lies where it is round the pose, as far as the other residues leave room for it.
  const found = geometry && geometry.atoms.length > 0 && sorted.every((r) => geometry.residues[r.residue]) ? geometry : null;
  const spreadAngles = found ? spread(sorted.map((r) => found.residues[r.residue]!.angle), Math.min(0.5, (2 * Math.PI * 0.92) / Math.max(1, shown))) : null;
  const skeleton = found ? skeletonFrame(found) : null;
  const nodes = sorted.map((info, idx): ResidueNode => {
    const distOffset = Math.min(28, Math.max(0, (info.minDistance - 2.5) * 14));
    const around = found && spreadAngles && skeleton;
    const radiusX = around ? 178 + distOffset * 0.45 : 148 + distOffset;
    const radiusY = around ? 128 + distOffset * 0.3 : 118 + distOffset * 0.72;
    const x0 = CENTER_X + Math.cos(around ? spreadAngles[idx]! : -Math.PI / 2 + (idx * 2 * Math.PI) / Math.max(1, shown)) * radiusX;
    const y0 = CENTER_Y + Math.sin(around ? spreadAngles[idx]! : -Math.PI / 2 + (idx * 2 * Math.PI) / Math.max(1, shown)) * radiusY;
    const anchor = around ? skeleton.at(found.residues[info.residue]!.atom) : null;
    const angle = anchor ? Math.atan2(y0 - anchor.y, x0 - anchor.x) : -Math.PI / 2 + (idx * 2 * Math.PI) / Math.max(1, shown);
    return {
      residue: info.residue,
      shortLabel: formatResidueShort(info.residue),
      minDistance: info.minDistance,
      interaction: info.interaction,
      distance: info.distance,
      clash: info.clash,
      atomPairs: info.atomPairs,
      conserved: conservedResidues?.has(info.residue) ?? false,
      angle,
      x: roundCoord(x0),
      y: roundCoord(y0),
      anchor,
    };
  });
  return { nodes, total: residues.length };
}

/**
 * Directions round a point, kept in their order round it and moved apart until no two are nearer than `gap` radians: residues that touch
 * the pose from the same side would otherwise be drawn on top of each other. Nothing crosses another; each moves as little as it can.
 */
export function spread(angles: ReadonlyArray<number>, gap: number): number[] {
  const n = angles.length;
  if (n < 2) return [...angles];
  const turn = 2 * Math.PI;
  const wrap = (a: number) => ((a % turn) + turn) % turn;
  const order = angles.map((a, i) => [wrap(a), i] as const).sort((p, q) => p[0] - q[0]);
  const at = order.map(([a]) => a);
  const need = Math.min(gap, turn / n);
  for (let pass = 0; pass < 120; pass += 1) {
    let moved = false;
    for (let i = 0; i < n; i += 1) {
      const j = (i + 1) % n;
      const between = j === 0 ? at[0]! + turn - at[i]! : at[j]! - at[i]!;
      if (between < need - 1e-9) {
        const push = (need - between) / 2;
        at[i] = at[i]! - push;
        at[j] = at[j]! + push;
        moved = true;
      }
    }
    if (!moved) break;
  }
  const out = new Array<number>(n);
  order.forEach(([, i], k) => {
    out[i] = at[k]!;
  });
  return out;
}

const SKELETON_W = 230;
const SKELETON_H = 150;
const SKELETON_SCALE = 30;

/** Where the pose's atoms are drawn: the plane in angstroms scaled to fit the middle of the map, at most `SKELETON_SCALE` pixels to the angstrom. */
export function skeletonFrame(geometry: PocketGeometry): { scale: number; at: (atom: number) => { x: number; y: number } } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const a of geometry.atoms) {
    minX = Math.min(minX, a.x);
    maxX = Math.max(maxX, a.x);
    minY = Math.min(minY, a.y);
    maxY = Math.max(maxY, a.y);
  }
  const scale = Math.min(SKELETON_SCALE, SKELETON_W / Math.max(1e-6, maxX - minX), SKELETON_H / Math.max(1e-6, maxY - minY));
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  return { scale, at: (atom) => ({ x: roundCoord(CENTER_X + (geometry.atoms[atom]!.x - midX) * scale), y: roundCoord(CENTER_Y - 8 + (geometry.atoms[atom]!.y - midY) * scale) }) };
}

export function buildPocketNodes(
  contacts: ReadonlyArray<PocketContact>,
  conservedResidues?: ReadonlySet<string>,
): ResidueNode[] {
  return buildPocket(contacts, conservedResidues).nodes;
}

function MidpointGlyph({
  kind,
  x,
  y,
}: {
  kind: InteractionKind;
  x: number;
  y: number;
}) {
  const style = interactionStroke(kind);
  switch (kind) {
    case 'metal_coordination':
      // A solid line (no dash) ending in a ring around a dot: the metal ion held by the donor, readable without colour.
      return (
        <g data-diagram-glyph="metal_coordination">
          <circle cx={x} cy={y} r={5.4} fill="var(--bg-1)" stroke={style.stroke} strokeWidth={1.8} />
          <circle cx={x} cy={y} r={2.2} fill={style.stroke} />
        </g>
      );
    case 'hbond':
      return (
        <circle
          cx={x}
          cy={y}
          r={4.2}
          fill="var(--bg-1)"
          stroke={style.stroke}
          strokeWidth={1.8}
        />
      );
    case 'salt_bridge':
      return (
        <polygon
          points={`${roundCoord(x)},${roundCoord(y - 5.2)} ${roundCoord(x + 5.2)},${roundCoord(y)} ${roundCoord(x)},${roundCoord(y + 5.2)} ${roundCoord(x - 5.2)},${roundCoord(y)}`}
          fill="var(--bg-1)"
          stroke={style.stroke}
          strokeWidth={1.8}
        />
      );
    case 'pi_stacking':
      return (
        <g>
          <rect
            x={roundCoord(x - 5)}
            y={roundCoord(y - 4)}
            width={10}
            height={8}
            rx={2}
            fill="var(--bg-1)"
          />
          <line
            x1={roundCoord(x - 3.5)}
            y1={roundCoord(y - 2)}
            x2={roundCoord(x + 3.5)}
            y2={roundCoord(y - 2)}
            stroke={style.stroke}
            strokeWidth={1.8}
          />
          <line
            x1={roundCoord(x - 3.5)}
            y1={roundCoord(y + 2)}
            x2={roundCoord(x + 3.5)}
            y2={roundCoord(y + 2)}
            stroke={style.stroke}
            strokeWidth={1.8}
          />
        </g>
      );
    case 'halogen_bond':
      return (
        <polygon
          points={`${roundCoord(x)},${roundCoord(y - 5)} ${roundCoord(x + 4.8)},${roundCoord(y + 4)} ${roundCoord(x - 4.8)},${roundCoord(y + 4)}`}
          fill="var(--bg-1)"
          stroke={style.stroke}
          strokeWidth={1.8}
        />
      );
    case 'steric_clash':
      return (
        <g>
          <circle cx={x} cy={y} r={5} fill="var(--bg-1)" />
          <path
            d={`M ${roundCoord(x - 3.5)} ${roundCoord(y - 3.5)} L ${roundCoord(x + 3.5)} ${roundCoord(y + 3.5)} M ${roundCoord(x - 3.5)} ${roundCoord(y + 3.5)} L ${roundCoord(x + 3.5)} ${roundCoord(y - 3.5)}`}
            stroke={style.stroke}
            strokeWidth={1.8}
            strokeLinecap="round"
          />
        </g>
      );
    default:
      return null;
  }
}

function HydrophobicArc({ node }: { node: ResidueNode }) {
  // Curved spoked eyelash arc on the ligand-facing side of a hydrophobic residue node
  const inwardAngle = node.angle + Math.PI;
  const arcRadius = 26;
  const span = 0.62;
  const a1 = inwardAngle - span;
  const a2 = inwardAngle + span;
  const x1 = roundCoord(node.x + Math.cos(a1) * arcRadius);
  const y1 = roundCoord(node.y + Math.sin(a1) * arcRadius);
  const x2 = roundCoord(node.x + Math.cos(a2) * arcRadius);
  const y2 = roundCoord(node.y + Math.sin(a2) * arcRadius);
  const ticks = [-0.45, -0.22, 0, 0.22, 0.45].map((offset, i) => {
    const a = inwardAngle + offset;
    const sx = roundCoord(node.x + Math.cos(a) * arcRadius);
    const sy = roundCoord(node.y + Math.sin(a) * arcRadius);
    const ex = roundCoord(node.x + Math.cos(a) * (arcRadius + 5.5));
    const ey = roundCoord(node.y + Math.sin(a) * (arcRadius + 5.5));
    return (
      <line
        key={i}
        x1={sx}
        y1={sy}
        x2={ex}
        y2={ey}
        stroke="var(--ink-3)"
        strokeWidth={1.4}
        strokeLinecap="round"
      />
    );
  });
  return (
    <g data-hydrophobic-arc={node.residue}>
      <path
        d={`M ${x1} ${y1} A ${arcRadius} ${arcRadius} 0 0 1 ${x2} ${y2}`}
        fill="none"
        stroke="var(--ink-3)"
        strokeWidth={1.5}
        strokeLinecap="round"
      />
      {ticks}
    </g>
  );
}

/** The pose as a structural formula: bonds as lines (two for a double bond, three for a triple, a dashed second line for an aromatic one), heteroatoms by symbol. */
function LigandSkeleton({ geometry, name, ligandName }: { geometry: PocketGeometry; name: string; ligandName: string }) {
  const frame = skeletonFrame(geometry);
  const at = (i: number) => frame.at(i);
  const hetero = geometry.atoms.map((a, i) => ({ a, i })).filter(({ a }) => a.element !== 'C');
  const bottom = Math.max(...geometry.atoms.map((_, i) => at(i).y)) + 30;
  return (
    <g data-diagram-ligand={ligandName}>
      {geometry.bonds.map((bond, k) => {
        const p = at(bond.a);
        const q = at(bond.b);
        const length = Math.hypot(q.x - p.x, q.y - p.y) || 1;
        const nx = (-(q.y - p.y) / length) * 2.6;
        const ny = ((q.x - p.x) / length) * 2.6;
        const lines =
          bond.order === 2 ? [-1, 1] : bond.order === 3 ? [-1.6, 0, 1.6] : bond.order === 4 ? [0, 1.7] : [0];
        return (
          <g key={k} stroke="var(--ink-1)" strokeWidth={1.7} strokeLinecap="round">
            {lines.map((o, m) => (
              <line
                key={m}
                x1={roundCoord(p.x + nx * o)}
                y1={roundCoord(p.y + ny * o)}
                x2={roundCoord(q.x + nx * o)}
                y2={roundCoord(q.y + ny * o)}
                strokeDasharray={bond.order === 4 && m === 1 ? '3.2 2.6' : undefined}
              />
            ))}
          </g>
        );
      })}
      {hetero.map(({ a, i }) => {
        const p = at(i);
        return (
          <g key={i}>
            <circle cx={p.x} cy={p.y} r={7.5} fill="var(--bg-inset)" />
            <text x={p.x} y={roundCoord(p.y + 3.8)} textAnchor="middle" fontSize={11} fontWeight={600} fill="var(--ink-1)" className="font-mono">
              {a.element}
            </text>
          </g>
        );
      })}
      <text x={CENTER_X} y={roundCoord(bottom)} textAnchor="middle" fontSize={12} fontWeight={600} fill="var(--ink-2)">
        {name}
      </text>
    </g>
  );
}

export function PocketDiagram2D({
  ligandName,
  contacts,
  geometry,
  conservedResidues,
  selectedResidue = null,
  onSelectResidue,
  previewResidue,
  onPreviewResidue,
}: PocketDiagram2DProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [ownPreview, setOwnPreview] = useState<string | null>(null);
  // The pointer on a node of this map, or on the residue in another view: one preview, whoever has it.
  const preview = previewResidue !== undefined ? previewResidue : ownPreview;
  const setPreview = (residue: string | null) => {
    setOwnPreview(residue);
    onPreviewResidue?.(residue);
  };
  const { nodes, total } = useMemo(
    () => buildPocket(contacts, conservedResidues, geometry),
    [contacts, conservedResidues, geometry],
  );

  if (nodes.length === 0) return null;

  const directionalCount = nodes.filter(
    (n) => n.interaction !== 'hydrophobic' && n.interaction !== 'proximity',
  ).length;
  const hasConserved = nodes.some((n) => n.conserved);
  // A figure that had to cut says so, in its accessible name and in words under it (the residue count must never understate the pocket).
  const cut = total > nodes.length;
  const summaryParams = {
    ligand: ligandName,
    count: formatCount(nodes.length),
    total: formatCount(total),
    directional: formatCount(directionalCount),
  };
  const summary = cut ? copy('results.molecule.diagram_summary_partial', summaryParams) : copy('results.molecule.diagram_summary', summaryParams);
  const truncatedLigand =
    ligandName.length > 14 ? `${ligandName.slice(0, 13)}…` : ligandName;
  // The pose is drawn as it lies when every residue of the map has a place round it; otherwise, the capsule and the radial layout.
  const drawSkeleton = nodes.every((n) => n.anchor !== null);

  const handleDownloadSvg = () => {
    downloadSvgElement(svgRef.current, `${ligandName}-pocket-2d.svg`);
  };

  const handleDownloadPng = () => {
    downloadPngElement(svgRef.current, `${ligandName}-pocket-2d.png`);
  };

  // A steric clash behind a stronger interaction is drawn as its own marker, so the legend names the kind too.
  const presentKinds = Array.from(new Set<InteractionKind>([...nodes.map((n) => n.interaction), ...nodes.filter((n) => n.clash !== null).map(() => 'steric_clash' as const)]));

  return (
    <section
      className="space-y-4 rounded-3 border border-line-2 bg-surface-1 p-5"
      data-pocket-diagram-2d=""
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-[600] text-ink">
            {copy('results.molecule.diagram_title')}
          </h2>
          <p className="text-xs text-ink-3">
            {drawSkeleton ? copy('results.molecule.diagram_subtitle_plane') : copy('results.molecule.diagram_subtitle')}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={handleDownloadSvg}>
            {copy('results.molecule.diagram_export_svg')}
          </Button>
          <Button size="sm" variant="secondary" onClick={handleDownloadPng}>
            {copy('results.molecule.diagram_export_png')}
          </Button>
        </div>
      </div>

      <div className="panel-well flex justify-center overflow-x-auto p-3">
        <svg
          ref={svgRef}
          xmlns="http://www.w3.org/2000/svg"
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          className="h-auto w-full max-w-[560px]"
          role="img"
          aria-label={summary}
        >
          {/* The ground of a saved picture. On the page the well it lies in is the ground. */}
          <rect
            x={0}
            y={0}
            width={VIEW_W}
            height={VIEW_H}
            rx={8}
            fill="var(--bg-inset)"
            data-map-ground=""
          />
          {/* The graticule: two rings and a cross, the scale of the reading. */}
          <g aria-hidden="true" fill="none" stroke="var(--grid-minor)" strokeWidth={1} data-diagram-graticule="">
            <ellipse cx={CENTER_X} cy={CENTER_Y} rx={RING_X} ry={RING_Y} />
            <ellipse cx={CENTER_X} cy={CENTER_Y} rx={RING_X * 0.55} ry={RING_Y * 0.55} />
            <line x1={CENTER_X - RING_X - 18} y1={CENTER_Y} x2={CENTER_X + RING_X + 18} y2={CENTER_Y} />
            <line x1={CENTER_X} y1={CENTER_Y - RING_Y - 18} x2={CENTER_X} y2={CENTER_Y + RING_Y + 18} />
          </g>
          {drawSkeleton && geometry ? <LigandSkeleton geometry={geometry} name={truncatedLigand} ligandName={ligandName} /> : null}

          {/* Interaction spokes & hydrophobic arcs */}
          {nodes.map((node) => {
            const isSelected = (preview ?? selectedResidue) === node.residue;
            const dimmed = selectedResidue !== null && !isSelected;
            const style = interactionStroke(node.interaction);
            const sx = node.anchor ? node.anchor.x : roundCoord(CENTER_X + Math.cos(node.angle) * LIGAND_RX);
            const sy = node.anchor ? node.anchor.y : roundCoord(CENTER_Y + Math.sin(node.angle) * LIGAND_RY);
            const ex = roundCoord(
              node.x - Math.cos(node.angle) * (NODE_RX + 2),
            );
            const ey = roundCoord(
              node.y - Math.sin(node.angle) * (NODE_RY + 2),
            );
            const mx = roundCoord((sx + ex) / 2);
            const my = roundCoord((sy + ey) / 2);

            return (
              <g
                key={`spoke-${node.residue}`}
                opacity={dimmed ? 0.3 : 1}
                data-diagram-spoke={node.residue}
              >
                <line
                  x1={sx}
                  y1={sy}
                  x2={ex}
                  y2={ey}
                  stroke={style.stroke}
                  strokeWidth={isSelected ? style.width + 0.8 : style.width}
                  strokeDasharray={style.dash}
                  strokeLinecap="round"
                />
                {node.interaction === 'hydrophobic' ? (
                  <HydrophobicArc node={node} />
                ) : (
                  <MidpointGlyph kind={node.interaction} x={mx} y={my} />
                )}
                {node.interaction !== 'hydrophobic' &&
                node.interaction !== 'proximity' ? (
                  <text
                    x={mx}
                    y={roundCoord(my - 8)}
                    textAnchor="middle"
                    fontSize={10}
                    fill="var(--ink-2)"
                  >
                    {`${formatDecimal(node.distance, 2)} Å`}
                  </text>
                ) : null}
              </g>
            );
          })}

          {/* Central ligand capsule, where the pose is not drawn */}
          {drawSkeleton ? null : (
          <g data-diagram-ligand={ligandName}>
            <rect
              x={CENTER_X - LIGAND_RX}
              y={CENTER_Y - LIGAND_RY}
              width={LIGAND_RX * 2}
              height={LIGAND_RY * 2}
              rx={LIGAND_RY}
              fill="var(--bg-1)"
              stroke="var(--ink-1)"
              strokeWidth={1.8}
            />
            <text
              x={CENTER_X}
              y={CENTER_Y + 4}
              textAnchor="middle"
              fontSize={12}
              fontWeight={600}
              fill="var(--ink-1)"
            >
              {truncatedLigand}
            </text>
          </g>
          )}

          {/* The atom of the pose that the residue in front touches */}
          {nodes.map((node) =>
            node.anchor && (preview ?? selectedResidue) === node.residue ? (
              <circle key={`anchor-${node.residue}`} cx={node.anchor.x} cy={node.anchor.y} r={7} fill="none" stroke="var(--ink-1)" strokeWidth={1.8} data-diagram-anchor={node.residue} />
            ) : null,
          )}

          {/* Radial active-site residue nodes */}
          {nodes.map((node) => {
            const isSelected = (preview ?? selectedResidue) === node.residue;
            const dimmed = selectedResidue !== null && !isSelected;
            return (
              <g
                key={`node-${node.residue}`}
                opacity={dimmed ? 0.5 : 1}
                data-diagram-residue={node.residue}
                data-active={isSelected}
                style={{ cursor: onSelectResidue ? 'pointer' : undefined }}
                onPointerEnter={() => setPreview(node.residue)}
                onPointerLeave={() => setPreview(null)}
                onClick={() => {
                  setPreview(null);
                  onSelectResidue?.(node.residue === selectedResidue ? null : node.residue);
                }}
              >
                {node.conserved ? (
                  <ellipse
                    cx={node.x}
                    cy={node.y}
                    rx={NODE_RX + 4}
                    ry={NODE_RY + 4}
                    fill="none"
                    stroke="var(--ok)"
                    strokeWidth={1.4}
                    strokeDasharray="4 2.5"
                  />
                ) : null}
                <ellipse
                  cx={node.x}
                  cy={node.y}
                  rx={NODE_RX}
                  ry={NODE_RY}
                  fill={isSelected ? 'var(--bg-3)' : 'var(--bg-1)'}
                  stroke={isSelected ? 'var(--ink-1)' : 'var(--line-2)'}
                  strokeWidth={isSelected ? 2.2 : 1.3}
                />
                <text
                  x={node.x}
                  y={roundCoord(node.y - 1)}
                  textAnchor="middle"
                  fontSize={10.5}
                  fontWeight={600}
                  fill="var(--ink-1)"
                >
                  {node.shortLabel}
                </text>
                <text
                  x={node.x}
                  y={roundCoord(node.y + 10.5)}
                  textAnchor="middle"
                  fontSize={9.5}
                  fill="var(--ink-3)"
                >
                  {`${formatDecimal(node.distance, 2)} Å`}
                </text>
                {node.clash !== null && node.interaction !== 'steric_clash' ? (
                  // A clash behind a stronger interaction: the same cross as the clash spoke, on the node, with its own distance.
                  <g data-diagram-clash={node.residue}>
                    <title>{`${interactionLabel('steric_clash')}: ${formatDecimal(node.clash, 2)} Å`}</title>
                    <circle
                      cx={roundCoord(node.x + NODE_RX - 3)}
                      cy={roundCoord(node.y - NODE_RY + 2)}
                      r={6}
                      fill="var(--bg-1)"
                      stroke="var(--crit)"
                      strokeWidth={1.4}
                    />
                    <path
                      d={`M ${roundCoord(node.x + NODE_RX - 6)} ${roundCoord(node.y - NODE_RY - 1)} L ${roundCoord(node.x + NODE_RX)} ${roundCoord(node.y - NODE_RY + 5)} M ${roundCoord(node.x + NODE_RX - 6)} ${roundCoord(node.y - NODE_RY + 5)} L ${roundCoord(node.x + NODE_RX)} ${roundCoord(node.y - NODE_RY - 1)}`}
                      stroke="var(--crit)"
                      strokeWidth={1.6}
                      strokeLinecap="round"
                    />
                  </g>
                ) : null}
              </g>
            );
          })}
        </svg>
      </div>

      {/* Legend & accessible keyboard residue filter controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {presentKinds.map((k) => (
            <Tag
              key={k}
              tone={
                k === 'hydrophobic' || k === 'proximity' ? 'neutral' : 'strong'
              }
            >
              {interactionLabel(k)}
            </Tag>
          ))}
          {hasConserved ? (
            <span className="text-ink-3">
              {copy('results.molecule.diagram_conserved_legend')}
            </span>
          ) : null}
        </div>
      </div>
      {cut ? (
        <p className="text-xs text-ink-3" data-diagram-truncated="">
          {copy('results.molecule.diagram_truncated', { count: formatCount(nodes.length), total: formatCount(total) })}
        </p>
      ) : null}

      {onSelectResidue ? (
        <div
          className="flex flex-wrap items-center gap-1.5"
          data-diagram-filters=""
        >
          <Button
            size="sm"
            variant={selectedResidue === null ? 'primary' : 'secondary'}
            onClick={() => onSelectResidue(null)}
          >
            {copy('results.molecule.diagram_all_residues')}
          </Button>
          {nodes.map((node) => {
            const active = selectedResidue === node.residue;
            return (
              <Button
                key={node.residue}
                size="sm"
                pressed={active}
                onFocus={() => setPreview(node.residue)}
                onBlur={() => setPreview(null)}
                variant={active ? 'primary' : 'ghost'}
                onClick={() => {
                  setPreview(null);
                  onSelectResidue(active ? null : node.residue);
                }}
              >
                {node.shortLabel}
              </Button>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}
