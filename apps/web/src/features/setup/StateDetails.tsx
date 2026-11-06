// The lines a Setup check state adds under its title and body (UX_SPEC 3.7): the command to run, the options of S08,
// the three facts of the Blackwell build (S11), the table of cards of S13. The words are the catalogue's; the values are
// the row's measured facts, so nothing here is a rule of the page.
import type { ReactNode } from 'react';
import { formatMegabytes } from '../../shared/lib';
import { copy } from '../../shared/messages';
import { CommandBlock, installText, paramsFrom, type GpuInfo, type PreflightCheck, type SetupSelection } from '../../shared/system';
import { ChoiceCardGroup, EvidenceChip } from '../../shared/ui';

/** The three ways out of S08, in the order the specification gives them; the first is the one that is preselected. */
export const S08_CHOICES = ['prepare', 'cpu', 'example'] as const;
export type S08Choice = (typeof S08_CHOICES)[number];

export function s08Choice(selection: Pick<SetupSelection, 'profile' | 'with'>): S08Choice {
  if (selection.profile === 'example_only') return 'example';
  if (selection.with.includes('autodock-gpu')) return 'cpu';
  return 'prepare';
}

/** What choosing one of them does to the plan request: the Starter prepares only on this host; the others add or swap. */
export function s08Selection(choice: S08Choice): Pick<SetupSelection, 'profile' | 'with'> {
  if (choice === 'example') return { profile: 'example_only', with: [] };
  if (choice === 'cpu') return { profile: 'starter', with: ['autodock-gpu'] };
  return { profile: 'starter', with: [] };
}

export interface StateDetailsProps {
  check: Pick<PreflightCheck, 'state_id' | 'measured' | 'fixes'>;
  wsl: boolean;
  gpus: GpuInfo[];
  selection: Pick<SetupSelection, 'profile' | 'with'>;
  onChoice: (choice: S08Choice) => void;
}

export function StateDetails({ check, wsl, gpus, selection, onChoice }: StateDetailsProps): ReactNode {
  const params = paramsFrom(check.measured);
  const hasCommandFix = check.fixes.some((f) => f.kind === 'command' && f.command);
  switch (check.state_id) {
    case 'S03':
      return <p className="text-sm text-ink-2">{installText('S03', 'bundle', { file: 'ligandry-bundle.tar.xz' })}</p>;
    case 'S06':
      return (
        <div className="space-y-1">
          {hasCommandFix ? null : <CommandBlock lines={[installText('S06', 'command', { name: params.name ?? 'Ubuntu' }) ?? '']} prompt={false} />}
          <p className="text-sm text-ink-2">{installText('S06', 'usually')}</p>
        </div>
      );
    case 'S07':
      return <p className="text-sm text-ink-2">{installText('S07', 'usually')}</p>;
    case 'S08':
      return (
        <div className="space-y-3">
          <ChoiceCardGroup
            legend={installText('S08', 'legend') ?? ''}
            value={s08Choice(selection)}
            onChange={(value) => onChoice(value as S08Choice)}
            options={[
              { value: 'prepare', title: installText('S08', 'choice_prepare') ?? '', consequence: installText('S08', 'choice_prepare_note') ?? '' },
              {
                value: 'cpu',
                title: installText('S08', 'choice_cpu') ?? '',
                consequence: (
                  <span className="block space-y-1">
                    <span className="block">{installText('S08', 'choice_cpu_note')}</span>
                    <span className="flex items-center gap-2">
                      <EvidenceChip evidence="unverified" /> {installText('S08', 'cpu_unverified')}
                    </span>
                  </span>
                ),
              },
              { value: 'example', title: installText('S08', 'choice_example') ?? '', consequence: copy('ui.setup.choose.example_note') },
            ]}
          />
          <p className="text-sm text-ink-2">{installText('S08', 'gnina_not_offered')}</p>
        </div>
      );
    case 'S10':
      return (
        <div className="space-y-2">
          {wsl ? (
            <p className="text-sm text-ink-2">{installText('S10', 'update_wsl')}</p>
          ) : (
            <>
              <p className="text-sm text-ink-2">{installText('S10', 'update_native')}</p>
              <CommandBlock lines={[installText('S10', 'update_command') ?? '']} needsRoot />
            </>
          )}
          {check.fixes.some((f) => f.id === 'use_older') ? <p className="text-sm text-ink-2">{installText('S10', 'option_older')}</p> : null}
        </div>
      );
    case 'S11':
      return (
        <ul className="list-inside list-disc space-y-1 text-sm text-ink-2" data-s11="">
          <li>{installText('S11', 'needs', params)}</li>
          <li>{installText('S11', params.minutes !== undefined ? 'takes_known' : 'takes', params)}</li>
          <li>{installText('S11', 'good_to_know')}</li>
        </ul>
      );
    case 'S13':
      return (
        <div className="space-y-2">
          <EvidenceChip evidence="unverified" />
          <span className="ml-2 text-sm text-ink-2">{installText('S13', 'chip')}</span>
          <table className="w-full text-left text-sm" data-s13="">
            <thead>
              <tr className="text-ink-3">
                <th scope="col" className="py-1 font-[500]">{installText('S13', 'card')}</th>
                <th scope="col" className="py-1 font-[500]">{installText('S13', 'memory')}</th>
                <th scope="col" className="py-1 font-[500]">{installText('S13', 'compute')}</th>
                <th scope="col" className="py-1 font-[500]">{installText('S13', 'use')}</th>
              </tr>
            </thead>
            <tbody>
              {gpus.map((g) => (
                <tr key={g.id} className="border-t border-line text-ink-2">
                  <th scope="row" className="py-1 font-[500] text-ink">{g.name}</th>
                  <td className="num py-1">{formatMegabytes(g.memory_mb)}</td>
                  <td className="num py-1">{g.compute_cap ?? ''}</td>
                  <td className="py-1">{copy('ui.setup.check.yes')}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-sm text-ink-2">{installText('S13', 'note')}</p>
        </div>
      );
    case 'S15':
      return params.engine ? <p className="text-sm text-ink-2">{installText('S15', 'too_little', params)}</p> : undefined;
    case 'S19':
      return (
        <div className="space-y-1">
          <CommandBlock lines={[installText('S19', 'cli_offline', { file: 'ligandry-bundle.tar.xz' }) ?? '']} prompt label={installText('S19', 'cli_offline', { file: 'ligandry-bundle.tar.xz' }) ?? undefined} />
          <p className="text-sm text-ink-2">{installText('S19', 'cli_hint')}</p>
          <CommandBlock lines={[installText('S19', 'cli_bundle') ?? '']} prompt />
        </div>
      );
    default:
      return undefined;
  }
}
