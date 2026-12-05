// The probed limits of an engine, as the server measured them and with the date of the measurement (UX_SPEC 7.1,
// AC-ENGINES-02). Each number is a Figure that opens its provenance; a limit nobody measured says so, never a guess (L2).
import { formatAbsolute, formatRelative } from '../../shared/lib';
import { copy } from '../../shared/messages';
import type { EngineDoc } from '../../shared/api';
import { fillNodes } from '../../shared/system';
import { Figure } from '../../shared/ui';

export function limitBasis(engine: EngineDoc): string {
  return `engine:${engine.id}:limits:${engine.limits?.source ?? 'unknown'}`;
}

export function limitsLine(engine: EngineDoc) {
  const limits = engine.limits;
  if (!limits || (limits.max_torsions === null && limits.max_atoms === null)) return copy('engines.card.limits_none');
  const basis = limitBasis(engine);
  const date = limits.checked_at ? (
    <time dateTime={limits.checked_at} title={formatAbsolute(limits.checked_at)}>
      {formatRelative(limits.checked_at)}
    </time>
  ) : (
    copy('engines.manage.limits_undated')
  );
  // A limit nobody knows is not zero: Boltz-2 has no free-bond limit (it generates the molecule), and its card said "0 free bonds" for it.
  const figure = (value: number, unit: string) => <Figure figure={{ state: 'value', value, unit, evidence: limits.evidence, basis }} basis={basis} kind="count" />;
  const torsions = limits.max_torsions === null ? null : figure(limits.max_torsions, copy('engines.manage.unit_free_bonds'));
  const atoms = limits.max_atoms === null ? null : figure(limits.max_atoms, copy('engines.manage.unit_atoms'));
  if (torsions && atoms) return fillNodes(copy('engines.manage.limits_line'), { torsions, atoms, date });
  return fillNodes(torsions ? copy('engines.manage.limits_line_no_atoms') : copy('engines.manage.limits_line_no_bonds'), { torsions, atoms, date });
}
