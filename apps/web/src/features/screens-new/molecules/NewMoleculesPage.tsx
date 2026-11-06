// NEW.MOLECULES (UX_SPEC 4.3, route /screens/new/molecules): select a molecule set or paste SMILES lines.
// Owner: W5, milestone M2.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { NEW_WIZARD_STEPS } from '../../../entities/plan';
import { asAppError, librariesQuery } from '../../../shared/api';
import { formatCount } from '../../../shared/lib';
import { copy, copyCode } from '../../../shared/messages';
import { useBreadcrumb } from '../../../shared/shell';
import { Button, ErrorPanel, Skeleton, SmilesInput, Stepper, Tag } from '../../../shared/ui';

export function NewMoleculesPage() {
  useBreadcrumb([{ label: copy('ui.screens.title'), href: '/screens' }, { label: copy('ui.new_wizard.step.molecules') }]);
  const { data, error, isPending, refetch } = useQuery(librariesQuery());
  const [selectedId, setSelectedId] = useState('lib-example');
  const [smilesText, setSmilesText] = useState('');

  const steps = NEW_WIZARD_STEPS.map((s) => ({
    id: s.id,
    label: copyCode('ui', 'new_wizard.step', s.id),
    href: s.href,
    status: (s.id === 'molecules' ? 'current' : 'todo') as 'current' | 'todo',
  }));

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6" data-new-molecules="">
      <span className="sr-only">NEW.MOLECULES</span>
      <Stepper label={copy('ui.new_wizard.stepper_label')} steps={steps} current="molecules" />

      <h1 className="text-xl font-[600] text-ink">{copy('ui.new_wizard.molecules.title')}</h1>

      {isPending ? (
        <Skeleton lines={4} label={copy('ui.state.loading')} />
      ) : error ? (
        <ErrorPanel
          error={asAppError(error)}
          actions={
            <Button size="sm" onClick={() => void refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : (
        <ul className="space-y-2">
          {(data ?? []).map((lib) => {
            const active = selectedId === lib.id;
            return (
              <li key={lib.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(lib.id)}
                  aria-pressed={active}
                  className={`flex w-full flex-wrap items-center justify-between gap-3 rounded-2 border px-4 py-3 text-left ${active ? 'border-ink bg-surface-2' : 'border-line-2 bg-surface-1 hover:bg-hover'}`}
                  data-library-choice={lib.id}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-[600] text-ink">{lib.name}</span>
                    {lib.molecule_class ? <Tag>{lib.molecule_class}</Tag> : null}
                  </div>
                  <span className="num text-xs text-ink-2">{formatCount(lib.total)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <SmilesInput value={smilesText} onChange={setSmilesText} />

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <Link to="/screens/new/pocket" className="no-underline">
          <Button>{copy('ui.action.back')}</Button>
        </Link>
        <Link to="/screens/new/engines" className="no-underline">
          <Button variant="primary">{copy('ui.action.continue')}</Button>
        </Link>
      </div>
    </div>
  );
}
