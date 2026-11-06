// The engine status cells of 5.5 and 5.8: one cell per selected engine in words (`ok`, `needs you`, `ring fixed in GNINA`,
// `the engine decides`), which file each engine reads, and the GNINA file switch of FX-16. The numbers are the plan's
// (`per_engine`); this component counts nothing.
import { formatCount } from '../../shared/lib';
import { copy, copyCode, hasCopy } from '../../shared/messages';
import type { Plan } from '../../shared/api';
import { engineName } from '../../shared/chem';
import { planField } from '../../shared/plan';
import { EngineChip, Switch, cn } from '../../shared/ui';
import type { SelectedEngine } from './model';

type PerEngine = NonNullable<Plan['flexibility']['per_engine']>[string];

export interface GninaFile {
  /** The file GNINA will read, from the plan: `pdbqt` or `sdf`. */
  effective: 'pdbqt' | 'sdf';
  /** Why, in the server's words. */
  reason: string | null;
  /** The person chose the PDBQT (so the switch can be turned off); otherwise the plan chose it from the settings. */
  chosen: boolean;
}

export interface EnginesPanelProps {
  engines: readonly SelectedEngine[];
  perEngine: Plan['flexibility']['per_engine'] | undefined;
  /** Null when GNINA is not among the selected engines. */
  gnina: GninaFile | null;
  onGninaPdbqt: (on: boolean) => void;
  /** Why the switch cannot be changed now, in words (the feature is off, or the screen exists). */
  disabledReason?: string;
  updating?: boolean;
}

function summaryParts(c: PerEngine, engine: string): string[] {
  const out: string[] = [];
  if (c.ok > 0) out.push(copy('flex.engines.summary.ok', { count: formatCount(c.ok) }));
  if (c.caution > 0) out.push(copy('flex.engines.summary.caution', { count: formatCount(c.caution) }));
  if (c.needs_you > 0) out.push(copy('flex.engines.summary.needs_you', { count: c.needs_you }));
  if (c.changed > 0) out.push(copy('flex.engines.summary.changed', { count: c.changed, engine: engineName(engine) }));
  if (c.engine_decides > 0) out.push(copy('flex.engines.summary.engine_decides'));
  if (c.skipped > 0) out.push(copy('flex.engines.summary.skipped', { count: formatCount(c.skipped) }));
  if (c.blocked > 0) out.push(copy('flex.engines.summary.blocked', { count: formatCount(c.blocked) }));
  return out.length > 0 ? out : [copy('flex.engines.summary.ok', { count: formatCount(0) })];
}

function readsSentence(file: string, name: string): string {
  const id = `flex.engines.reads.${file}`;
  return hasCopy(id) ? copyCode('flex', 'engines.reads', file, { engine: name }) : '';
}

export function EnginesPanel({ engines, perEngine, gnina, onGninaPdbqt, disabledReason, updating = false }: EnginesPanelProps) {
  return (
    <section className="space-y-3 rounded-3 border border-line-2 bg-surface-1 p-5" data-engines-panel="" aria-busy={updating || undefined} {...planField('flexibility', 'engines')}>
      <h2 className="text-md font-[600] text-ink">{copy('flex.engines.title')}</h2>
      <ul className="m-0 grid list-none gap-3 p-0">
        {engines.map((e) => {
          const counts = perEngine?.[e.id];
          return (
            <li key={e.id} className="space-y-1 border-t border-line pt-3 first:border-0 first:pt-0" data-engine-cell={e.id}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <EngineChip engine={e.id} full />
                <span className="text-sm text-ink" data-engine-summary="">
                  {counts ? summaryParts(counts, e.id).join(' · ') : copy('flex.engines.summary.none')}
                </span>
                {counts?.estimated ? <span className="rounded-1 border border-dashed border-line-2 px-1.5 text-xs text-ink-2">{copy('flex.engines.summary.estimated')}</span> : null}
              </div>
              {e.readsFile ? <p className="text-sm text-ink-2" data-reads-file={e.readsFile}>{readsSentence(e.readsFile, e.name)}</p> : null}
            </li>
          );
        })}
      </ul>
      {gnina ? (
        <div className={cn('border-t border-line pt-3')} {...planField('flexibility', 'gnina_input')} data-gnina-switch="">
          <Switch
            label={copy('flex.gnina.switch')}
            help={copy('flex.gnina.switch_help')}
            checked={gnina.effective === 'pdbqt'}
            onChange={onGninaPdbqt}
            disabledReason={disabledReason ?? (gnina.effective === 'pdbqt' && !gnina.chosen ? copy('flex.gnina.switch_why_on', { reason: gnina.reason ?? '' }) : undefined)}
          />
        </div>
      ) : null}
    </section>
  );
}
