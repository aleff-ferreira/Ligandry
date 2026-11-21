// PocketDiagram2D: 2D radial active-site pharmacophore diagram with non-hue line/glyph encoding (L12)
// and standalone vector SVG export resolved through themeColors (zero raw hex literals, HT02).
import { useMemo, useRef } from 'react';
import { formatCount, formatDecimal } from '../lib';
import { copy } from '../messages';
import { themeColors } from '../theme';
import { Button, Tag } from '../ui';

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
  minDistance: number;
  interaction: InteractionKind;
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
    case 'hbond':
      return { stroke: 'var(--eng-gn)', dash: '6 3.5', width: 2.1 };
    case 'salt_bridge':
      return { stroke: 'var(--eng-ad)', dash: '8 3 2 3', width: 2.4 };
    case 'pi_stacking':
      return { stroke: 'var(--eng-vg)', dash: '2.5 3.5', width: 2.2 };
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

export function buildPocketNodes(
  contacts: ReadonlyArray<PocketContact>,
  conservedResidues?: ReadonlySet<string>,
): ResidueNode[] {
  const grouped = new Map<
    string,
    { minDistance: number; interaction: InteractionKind; atomPairs: number }
  >();
  for (const c of contacts) {
    const res = c.residue.trim();
    if (!res) continue;
    const kind = normalizeInteraction(c.interaction);
    const prev = grouped.get(res);
    if (!prev) {
      grouped.set(res, {
        minDistance: c.distance_A,
        interaction: kind,
        atomPairs: 1,
      });
    } else {
      const nextDist = Math.min(prev.minDistance, c.distance_A);
      const nextKind =
        INTERACTION_PRIORITY[kind] > INTERACTION_PRIORITY[prev.interaction]
          ? kind
          : prev.interaction;
      grouped.set(res, {
        minDistance: nextDist,
        interaction: nextKind,
        atomPairs: prev.atomPairs + 1,
      });
    }
  }

  const sorted = [...grouped.entries()]
    .sort((a, b) => {
      const consA = conservedResidues?.has(a[0]) ? 1 : 0;
      const consB = conservedResidues?.has(b[0]) ? 1 : 0;
      if (consA !== consB) return consB - consA;
      if (a[1].minDistance !== b[1].minDistance) {
        return a[1].minDistance - b[1].minDistance;
      }
      return a[0].localeCompare(b[0]);
    })
    .slice(0, MAX_DIAGRAM_RESIDUES);

  const total = sorted.length;
  return sorted.map(([residue, info], idx) => {
    const angle = -Math.PI / 2 + (idx * 2 * Math.PI) / Math.max(1, total);
    const distOffset = Math.min(28, Math.max(0, (info.minDistance - 2.5) * 14));
    const radiusX = 148 + distOffset;
    const radiusY = 118 + distOffset * 0.72;
    return {
      residue,
      shortLabel: formatResidueShort(residue),
      minDistance: info.minDistance,
      interaction: info.interaction,
      atomPairs: info.atomPairs,
      conserved: conservedResidues?.has(residue) ?? false,
      angle,
      x: roundCoord(CENTER_X + Math.cos(angle) * radiusX),
      y: roundCoord(CENTER_Y + Math.sin(angle) * radiusY),
    };
  });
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

/** Resolve CSS custom properties into print-ready light theme palette values for standalone SVG export. */
export function resolveSvgTokens(svgMarkup: string): string {
  const palette = themeColors.light as Record<string, string>;
  return svgMarkup.replace(/var\(--([a-z0-9-]+)\)/gi, (_match, key: string) => {
    return palette[key] ?? palette['ink-1'] ?? 'currentColor';
  });
}

export function PocketDiagram2D({
  ligandName,
  contacts,
  conservedResidues,
  selectedResidue = null,
  onSelectResidue,
}: PocketDiagram2DProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const nodes = useMemo(
    () => buildPocketNodes(contacts, conservedResidues),
    [contacts, conservedResidues],
  );

  if (nodes.length === 0) return null;

  const directionalCount = nodes.filter(
    (n) => n.interaction !== 'hydrophobic' && n.interaction !== 'proximity',
  ).length;
  const hasConserved = nodes.some((n) => n.conserved);
  const summary = copy('results.molecule.diagram_summary', {
    ligand: ligandName,
    count: formatCount(nodes.length),
    directional: formatCount(directionalCount),
  });
  const truncatedLigand =
    ligandName.length > 14 ? `${ligandName.slice(0, 13)}…` : ligandName;

  const handleDownloadSvg = () => {
    if (!svgRef.current || typeof XMLSerializer === 'undefined') return;
    const raw = new XMLSerializer().serializeToString(svgRef.current);
    const resolved = resolveSvgTokens(raw);
    const blob = new Blob([resolved], {
      type: 'image/svg+xml;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${ligandName}-pocket-2d.svg`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const presentKinds = Array.from(new Set(nodes.map((n) => n.interaction)));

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
        <Button size="sm" variant="secondary" onClick={handleDownloadSvg}>
          {copy('results.molecule.diagram_export_svg')}
        </Button>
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
            const isSelected = selectedResidue === node.residue;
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
                    {`${formatDecimal(node.minDistance, 2)} Å`}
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
            const isSelected = selectedResidue === node.residue;
            const dimmed = selectedResidue !== null && !isSelected;
            return (
              <g
                key={`node-${node.residue}`}
                opacity={dimmed ? 0.35 : 1}
                data-diagram-residue={node.residue}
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
                  {`${formatDecimal(node.minDistance, 2)} Å`}
                </text>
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
                variant={active ? 'primary' : 'ghost'}
                onClick={() => onSelectResidue(active ? null : node.residue)}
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
