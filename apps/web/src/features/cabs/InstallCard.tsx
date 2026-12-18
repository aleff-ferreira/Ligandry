// What the pages show in place of a workflow when CABS-flex cannot run here: why, in the server's own words, and the way to install it. The card is driven by
// `GET /api/cabs/capabilities` (`reason` and `fixes`), so a component that is installed but does not load says that instead of offering to install it again.
// @copy-sections: results.cabs
import { Download, PackageOpen } from 'lucide-react';
import type { CabsCapabilities, ServerFix } from '../../shared/api';
import { copy } from '../../shared/messages';
import { useFixRunner } from '../../shared/shell';
import { Button, Legend, Tag } from '../../shared/ui';

export function InstallCard({ capabilities }: { capabilities: CabsCapabilities }) {
  const run = useFixRunner();
  const broken = capabilities.installed && !capabilities.ready;
  const fixes = capabilities.hosted ? [] : (capabilities.fixes as ServerFix[]);
  const title = broken ? copy('results.cabs.install.title_broken') : copy('results.cabs.install.title_missing');
  return (
    <section aria-labelledby="cabs-install-title" className="panel relative overflow-hidden p-5 md:p-6" data-cabs-install={broken ? 'broken' : 'missing'}>
      <div className="flex flex-col gap-5 md:flex-row md:items-start">
        <span className="grid size-12 shrink-0 place-items-center rounded-3 border border-line-2 bg-surface-2 text-ink-2" aria-hidden="true">
          <PackageOpen size={22} />
        </span>
        <div className="min-w-0 flex-1 space-y-3">
          <div className="space-y-1">
            <Legend as="p">{copy('results.cabs.install.legend')}</Legend>
            <h2 id="cabs-install-title" className="font-display text-xl font-medium tracking-[-0.01em] text-ink">
              {title}
            </h2>
          </div>
          <p className="max-w-[62ch] text-sm text-ink-2">{copy('results.cabs.install.lead')}</p>
          {capabilities.reason ? (
            <div className="rounded-2 border border-line bg-surface-2 px-3 py-2 text-sm" data-cabs-reason={capabilities.reason.code}>
              <p className="font-[500] text-ink">{capabilities.reason.title}</p>
              {capabilities.reason.cause ? <p className="mt-0.5 whitespace-pre-line text-ink-2">{capabilities.reason.cause}</p> : null}
            </div>
          ) : null}
          <ul className="flex flex-wrap gap-1.5" aria-label={copy('results.cabs.install.facts_label')}>
            <li>
              <Tag>{copy('results.cabs.install.fact_cpu')}</Tag>
            </li>
            <li>
              <Tag>{copy('results.cabs.install.fact_offline')}</Tag>
            </li>
            <li>
              <Tag>{copy('results.cabs.install.fact_folder')}</Tag>
            </li>
          </ul>
          {capabilities.hosted ? (
            <p className="text-sm text-ink-2" data-cabs-hosted-note="">
              {copy('results.cabs.install.hosted')}
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {fixes.map((fix, i) => (
                <Button key={fix.id} variant={i === 0 ? 'primary' : 'secondary'} icon={i === 0 ? <Download size={16} /> : undefined} onClick={() => run({ id: fix.id, label: fix.label, kind: fix.kind as never, component: fix.component ?? undefined, to: fix.to ?? undefined } as never)} data-fix={fix.id}>
                  {fix.label}
                </Button>
              ))}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
