// The Flexibility tab of the molecule page (UX_SPEC 6.4: "the drawer content (5.6) in place"). The molecule document never carries the audit, it names the
// route that does (`urls.flex`, API_CONTRACT 7.13), so the tab asks for it when it is opened (Radix mounts a tab's content only while it is on show): the
// route measures the frozen bonds over the molecule's poses. What it answers is printed as the drawer prints it, read-only on a finished screen.
import { useQuery } from '@tanstack/react-query';
import { asAppError, resultFlexQuery, type FlexAudit } from '../../shared/api';
import { engineName, FlexAuditPanel } from '../../shared/chem';
import { formatCount } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { Button, ErrorPanel, Skeleton } from '../../shared/ui';

/**
 * Whether the document is a real audit. A molecule that came as a PDBQT was never audited: the route still answers 200, with the engines' counts, but with
 * empty `counts` and `bonds` and none of the preparation's fields, which the panel reads.
 */
export function isAudited(audit: Partial<FlexAudit>): boolean {
  return (
    typeof audit.counts?.free === 'number' &&
    Boolean(audit.penalty_kcal && audit.options && audit.prep && audit.file && audit.limits && audit.engines && audit.source)
  );
}

/** What is known about a molecule with no audit: the free-bond count each engine reported, and which engines report none. */
function Unaudited({ audit }: { audit: FlexAudit }) {
  const reported = Object.entries(audit.engine_confirmed ?? {});
  return (
    <section className="space-y-3 panel p-5" data-flex-unaudited={audit.ligand}>
      <h2 className="text-base font-[600] text-ink">{copy('ui.molecule_page.audit')}</h2>
      <p className="text-sm text-ink-2">{copy('results.molecule.flex_unaudited')}</p>
      {reported.length > 0 ? (
        <ul className="m-0 grid list-none gap-1 p-0 text-sm text-ink">
          {reported.map(([engine, count]) => (
            <li key={engine} data-confirmed={engine}>
              {count.value === null
                ? copy('flex.badge.not_reported', { engine: engineName(engine) })
                : `${engineName(engine)}: ${copy('flex.badge.engine_confirmed', { n: formatCount(count.value) })}${count.basis === 'estimated' ? ` (${copy('flex.badge.estimated')})` : ''}`}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function FlexTab({ id, ligand }: { id: string; ligand: string }) {
  const audit = useQuery(resultFlexQuery(id, ligand));
  if (audit.isPending) return <Skeleton lines={4} label={copy('ui.state.loading')} />;
  if (audit.error || !audit.data) {
    return (
      <ErrorPanel
        error={asAppError(audit.error)}
        actions={
          <Button variant="primary" size="sm" onClick={() => void audit.refetch()}>
            {copy('ui.action.try_again')}
          </Button>
        }
      />
    );
  }
  return isAudited(audit.data) ? (
    <section className="space-y-3 panel p-5" data-flex-audit={audit.data.ligand}>
      <FlexAuditPanel audit={audit.data} readOnly />
    </section>
  ) : (
    <Unaudited audit={audit.data} />
  );
}
