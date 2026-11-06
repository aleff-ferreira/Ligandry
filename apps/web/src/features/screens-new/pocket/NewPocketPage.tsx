// NEW.POCKET (UX_SPEC 4.2, route /screens/new/pocket): select a saved pocket or specify search box centre and size.
// Owner: W5, milestone M2.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { NEW_WIZARD_STEPS } from '../../../entities/plan';
import { receptorQuery } from '../../../shared/api';
import { formatDecimal } from '../../../shared/lib';
import { copy, copyCode } from '../../../shared/messages';
import { useBreadcrumb } from '../../../shared/shell';
import { Button, NumberField, Stepper } from '../../../shared/ui';

export function NewPocketPage() {
  useBreadcrumb([{ label: copy('ui.screens.title'), href: '/screens' }, { label: copy('ui.new_wizard.step.pocket') }]);
  const target = useQuery(receptorQuery('tgt-tr'));
  const pocket = target.data?.pockets?.[0] as
    | (NonNullable<typeof target.data>['pockets'][number] & { center?: number[]; size?: number[] })
    | undefined;
  const center = pocket?.center ?? pocket?.box?.center;
  const size = pocket?.size ?? pocket?.box?.size;

  const [cx, setCx] = useState<number | null>(center?.[0] ?? 58.99);
  const [cy, setCy] = useState<number | null>(center?.[1] ?? 58.47);
  const [cz, setCz] = useState<number | null>(center?.[2] ?? 49.19);
  const [sx, setSx] = useState<number | null>(size?.[0] ?? 30);
  const [sy, setSy] = useState<number | null>(size?.[1] ?? 26.25);
  const [sz, setSz] = useState<number | null>(size?.[2] ?? 26.25);

  const steps = NEW_WIZARD_STEPS.map((s) => ({
    id: s.id,
    label: copyCode('ui', 'new_wizard.step', s.id),
    href: s.href,
    status: (s.id === 'pocket' ? 'current' : 'todo') as 'current' | 'todo',
  }));

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6" data-new-pocket="">
      <span className="sr-only">NEW.POCKET</span>
      <Stepper label={copy('ui.new_wizard.stepper_label')} steps={steps} current="pocket" />

      <h1 className="text-xl font-[600] text-ink">{copy('ui.new_wizard.pocket.title')}</h1>

      {pocket && center && size ? (
        <section className="rounded-3 border border-line-2 bg-surface-1 p-4 text-sm">
          <p className="font-[600] text-ink">{pocket.name}</p>
          <p className="num mt-1 text-ink-2">
            ({center.map((v: number) => formatDecimal(v, 2)).join(', ')}) · {size.map((v: number) => formatDecimal(v, 2)).join(' × ')} Å
          </p>
        </section>
      ) : null}

      <section className="space-y-4 rounded-3 border border-line-2 bg-surface-1 p-5">
        <h2 className="text-sm font-[600] text-ink">{copy('ui.new_wizard.pocket.center')}</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <NumberField label="X" value={cx} onChange={setCx} unit="Å" />
          <NumberField label="Y" value={cy} onChange={setCy} unit="Å" />
          <NumberField label="Z" value={cz} onChange={setCz} unit="Å" />
        </div>
        <h2 className="pt-2 text-sm font-[600] text-ink">{copy('ui.new_wizard.pocket.size')}</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <NumberField label="X" value={sx} onChange={setSx} min={1} unit="Å" />
          <NumberField label="Y" value={sy} onChange={setSy} min={1} unit="Å" />
          <NumberField label="Z" value={sz} onChange={setSz} min={1} unit="Å" />
        </div>
      </section>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <Link to="/screens/new/target" className="no-underline">
          <Button>{copy('ui.action.back')}</Button>
        </Link>
        <Link to="/screens/new/molecules" className="no-underline">
          <Button variant="primary">{copy('ui.action.continue')}</Button>
        </Link>
      </div>
    </div>
  );
}
