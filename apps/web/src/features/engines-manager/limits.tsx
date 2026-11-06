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
  return fillNodes(copy('engines.manage.limits_line'), {
    torsions: <Figure figure={{ state: 'value', value: limits.max_torsions ?? 0, unit: copy('engines.manage.unit_free_bonds'), evidence: limits.evidence, basis }} basis={basis} kind="count" />,
    atoms: <Figure figure={{ state: 'value', value: limits.max_atoms ?? 0, unit: copy('engines.manage.unit_atoms'), evidence: limits.evidence, basis }} basis={basis} kind="count" />,
    date,
  });
}
