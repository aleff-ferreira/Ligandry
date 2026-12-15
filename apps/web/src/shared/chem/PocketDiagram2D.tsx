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

export interface PocketDiagram2DProps {
  ligandName: string;
  contacts: ReadonlyArray<PocketContact>;
  conservedResidues?: ReadonlySet<string>;
  selectedResidue?: string | null;
  onSelectResidue?: (residue: string | null) => void;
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
}

const MAX_DIAGRAM_RESIDUES = 14;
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
  const nodes = sorted.map((info, idx) => {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / Math.max(1, shown);
    const distOffset = Math.min(28, Math.max(0, (info.minDistance - 2.5) * 14));
    const radiusX = 148 + distOffset;
    const radiusY = 118 + distOffset * 0.72;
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
      x: roundCoord(CENTER_X + Math.cos(angle) * radiusX),
      y: roundCoord(CENTER_Y + Math.sin(angle) * radiusY),
    };
  });
  return { nodes, total: residues.length };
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

export function PocketDiagram2D({
  ligandName,
  contacts,
  conservedResidues,
  selectedResidue = null,
  onSelectResidue,
}: PocketDiagram2DProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const { nodes, total } = useMemo(
    () => buildPocket(contacts, conservedResidues),
    [contacts, conservedResidues],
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
            {copy('results.molecule.diagram_subtitle')}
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

      <div className="flex justify-center overflow-x-auto rounded-2 border border-line bg-surface-2 p-3">
        <svg
          ref={svgRef}
          xmlns="http://www.w3.org/2000/svg"
          viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
          className="h-auto w-full max-w-[560px]"
          role="img"
          aria-label={summary}
        >
          <rect
            x={0}
            y={0}
            width={VIEW_W}
            height={VIEW_H}
            rx={8}
            fill="var(--bg-2)"
          />

          {/* Interaction spokes & hydrophobic arcs */}
          {nodes.map((node) => {
            const isSelected = (preview ?? selectedResidue) === node.residue;
            const dimmed = selectedResidue !== null && !isSelected;
            const style = interactionStroke(node.interaction);
            const sx = roundCoord(CENTER_X + Math.cos(node.angle) * LIGAND_RX);
            const sy = roundCoord(CENTER_Y + Math.sin(node.angle) * LIGAND_RY);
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
                opacity={dimmed ? 0.28 : 1}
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

          {/* Central ligand capsule */}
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

          {/* Radial active-site residue nodes */}
          {nodes.map((node) => {
            const isSelected = (preview ?? selectedResidue) === node.residue;
            const dimmed = selectedResidue !== null && !isSelected;
            return (
              <g
                key={`node-${node.residue}`}
                opacity={dimmed ? 0.35 : 1}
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
