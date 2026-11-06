// NEW.TARGET (UX_SPEC 4.1, route /screens/new/target): choose a prepared protein target or upload a structure file.
// Owner: W5, milestone M2.
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { NEW_WIZARD_STEPS } from '../../../entities/plan';
import { asAppError, receptorsQuery } from '../../../shared/api';
import { formatCount } from '../../../shared/lib';
import { copy, copyCode } from '../../../shared/messages';
import { useBreadcrumb } from '../../../shared/shell';
import { Button, ErrorPanel, FileDrop, Skeleton, Stepper, Tag } from '../../../shared/ui';

export function NewTargetPage() {
  useBreadcrumb([{ label: copy('ui.screens.title'), href: '/screens' }, { label: copy('ui.new_wizard.step.target') }]);
  const { data, error, isPending, refetch } = useQuery(receptorsQuery());
  const [selectedId, setSelectedId] = useState('tgt-tr');
  const [uploadedFiles, setUploadedFiles] = useState<File[]>([]);

  const steps = NEW_WIZARD_STEPS.map((s) => ({
    id: s.id,
    label: copyCode('ui', 'new_wizard.step', s.id),
    href: s.href,
    status: (s.id === 'target' ? 'current' : 'todo') as 'current' | 'todo',
  }));

  return (
    <div className="content-gutter mx-auto w-full max-w-[var(--layout-wizard-column)] space-y-6 py-6" data-new-target="">
      <span className="sr-only">NEW.TARGET</span>
      <Stepper label={copy('ui.new_wizard.stepper_label')} steps={steps} current="target" />

      <h1 className="text-xl font-[600] text-ink">{copy('ui.new_wizard.target.title')}</h1>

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
          {(data ?? []).map((t) => {
            const active = selectedId === t.id;
            return (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(t.id)}
                  aria-pressed={active}
                  className={`flex w-full flex-wrap items-center justify-between gap-3 rounded-2 border px-4 py-3 text-left ${active ? 'border-ink bg-surface-2' : 'border-line-2 bg-surface-1 hover:bg-hover'}`}
                  data-target-choice={t.id}
                >
                  <div className="flex items-center gap-2">
                    <span className="font-[600] text-ink">{t.name}</span>
                    {t.is_example ? <Tag>{copy('ui.breadcrumb.state.example')}</Tag> : null}
                  </div>
                  <span className="num text-xs text-ink-2">
                    {copy('ui.targets.chains', { count: t.chains?.length ?? 0 })} · {copy('ui.targets.atoms', { count: formatCount(t.atoms) })}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <FileDrop
        label={copy('ui.targets.add')}
        accept=".pdb,.pdbqt,.cif,.mmcif"
        formats=".pdb, .cif, .pdbqt"
        chosen={uploadedFiles}
        onFiles={setUploadedFiles}
      />

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
        <Link to="/screens/new" className="no-underline">
          <Button>{copy('ui.action.back')}</Button>
        </Link>
        <Link to="/screens/new/pocket" className="no-underline">
          <Button variant="primary">{copy('ui.action.continue')}</Button>
        </Link>
      </div>
    </div>
  );
}
