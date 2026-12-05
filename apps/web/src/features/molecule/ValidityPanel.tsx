// PHYSICAL CHECKS (tab of MOLECULE; API_CONTRACT 9.6): the published physical-plausibility checks on a molecule's poses, per engine.
// A diagnostic, never a filter: nothing here changes a rank, a score or an export, the words are "passes" and "fails", never "valid pose"
// or "wrong pose", and every state is printed (a check with nothing to check is "Not applicable", never a pass).
// @copy-domains: results engines   (the server names its codes and the checks by id; every sentence comes from the catalogue)
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { asAppError, validityQuery, validityReferenceQuery, type PoseValidity, type ValidityCheck, type ValidityDoc, type ValidityReference } from '../../shared/api';
import { formatCount, formatDecimal } from '../../shared/lib';
import { copy, copyCode, hasCopy, type Params } from '../../shared/messages';
import { useFeature } from '../../shared/shell';
import { Banner, Button, CopyField, EngineChip, ErrorPanel, Skeleton, StateGlyph, Tag, type StateKind } from '../../shared/ui';

type Scope = 'top' | 'all';
type CheckState = ValidityCheck['state'];
type EngineGroup = ValidityDoc['engines'][string];

const GROUPS = ['chemistry', 'intramolecular', 'intermolecular'] as const;
const GLYPH: Record<CheckState, StateKind> = { pass: 'ok', fail: 'failure', not_applicable: 'not_available', not_evaluated: 'heads_up' };

const num = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined);
const dec = (value: unknown, digits: number): string | undefined => {
  const n = num(value);
  return n === undefined ? undefined : formatDecimal(n, digits);
};

/** A catalogue sentence for a server-named code, or null when a number it needs is missing: a raw `{placeholder}` must never reach the screen. */
function sentence(code: string, field: string, params: Params): string | null {
  if (!hasCopy(`results.${code}.${field}`)) return null;
  const text = copyCode('results', code, field, params);
  return /\{\w+\}/.test(text) ? null : text;
}

/** The limit the tool applied, in words: the numbers come from the tool's own preset (`threshold`), never from this file. */
function limitText(check: ValidityCheck): string | null {
  const t = (check.threshold ?? {}) as Record<string, number | string | boolean | undefined>;
  return sentence(`validity.check.${check.id}`, 'limit', {
    lower: dec(t.lower_factor, 2), upper: dec(t.upper_factor, 2), max: dec(t.max_deviation_A ?? t.max_ratio ?? t.max_overlap_percent, 3),
    min: dec(t.min_relative_distance, 2), conformers: num(t.conformers), factor: dec(t.bond_factor, 1),
    cutoff: dec(t.cutoff_A, 2),
  });
}

/** What was measured on this pose, from the check's `detail`; null when the tool reported no numbers for it. */
function measuredText(check: ValidityCheck): string | null {
  const d = (check.detail ?? {}) as Record<string, number | string | boolean | undefined>;
  return sentence(`validity.check.${check.id}`, 'measured', {
    outliers: num(d.outliers), of: num(d.of), rings: num(d.rings), bonds: num(d.double_bonds), deviation: dec(d.max_deviation_A, 3),
    clashes: num(d.clashes), shortest: dec(d.shortest_relative, 2), ratio: dec(d.ratio, 2), closest: dec(d.closest_A, 2), relative: dec(d.relative, 2),
    overlap: dec(d.overlap_percent, 2), ligand: typeof d.ligand_element === 'string' ? d.ligand_element : undefined,
    metal: typeof d.metal_element === 'string' ? d.metal_element : undefined, limit: dec(d.limit_A, 2),
    cutoff: dec(d.limit_A, 2),
  });
}

/** The reason an engine's poses are not checked: the catalogue's words for the code, else the server's own sentence. */
function notApplicableText(group: EngineGroup): string {
  const code = group.code ?? '';
  for (const domain of ['results', 'engines']) {
    if (code && hasCopy(`${domain}.${code}.title`)) return copyCode(domain, code, 'title');
  }
  return group.reason ?? copy('ui.state.no_data');
}

function CheckRow({ check }: { check: ValidityCheck }) {
  const limit = limitText(check);
  const measured = check.state === 'not_applicable' || check.state === 'not_evaluated' ? (check.reason ?? null) : measuredText(check);
  const detail = (check.detail ?? {}) as Record<string, unknown>;
  const isMetalRoleCheck = check.id === 'metal_contact' || check.id === 'non_donor_metal_contact';
  const showNonDonorClashTag = isMetalRoleCheck && check.state === 'fail' && detail.is_donor === false;
  const showDonorCoordTag = isMetalRoleCheck && (check.state === 'pass' || check.state === 'fail') && detail.is_donor === true;
  return (
    <tr className="border-b border-line align-top last:border-0" data-check={check.id} data-state={check.state}>
      <th scope="row" className="py-2 pr-3 text-left font-[500] text-ink">
        <span className="flex flex-wrap items-center gap-1.5">
          <span>{copyCode('results', `validity.check.${check.id}`, 'label')}</span>
          {showNonDonorClashTag ? (
            <Tag tone="strong">{copy('results.validity.metal_non_donor_tag')}</Tag>
          ) : showDonorCoordTag ? (
            <Tag tone="neutral">{copy('results.validity.metal_donor_tag')}</Tag>
          ) : null}
        </span>
        {limit ? <span className="mt-0.5 block text-xs font-[400] text-ink-3">{limit}</span> : null}
      </th>
      <td className="py-2 pr-3 whitespace-nowrap">
        <span className="inline-flex items-center gap-1.5">
          <span className="state-mark" data-filled={check.state === 'fail' || check.state === 'pass' ? 'true' : 'false'}>
            <StateGlyph kind={GLYPH[check.state]} />
          </span>
          <span className={check.state === 'fail' ? 'font-[600] text-ink' : 'text-ink-2'}>{copyCode('results', 'validity.state', check.state)}</span>
        </span>
      </td>
      <td className="py-2 text-sm text-ink-2">{measured}</td>
    </tr>
  );
}

function CheckTable({ group, checks, caption }: { group: string; checks: ValidityCheck[]; caption: string }) {
  if (checks.length === 0) return null;
  return (
    <div className="panel-scroll" data-check-group={group}>
      <table className="w-full border-collapse text-sm">
        <caption className="pb-1 text-left text-xs font-[600] legend">{caption}</caption>
        <thead className="sr-only">
          <tr>
            <th scope="col">{copy('results.validity.col.check')}</th>
            <th scope="col">{copy('results.validity.col.result')}</th>
            <th scope="col">{copy('results.validity.col.measured')}</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((check) => (
            <CheckRow key={check.id} check={check} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PoseCard({ pose, selected }: { pose: PoseValidity; selected: boolean }) {
  if (pose.state !== 'value') {
    return (
      <Banner kind="failure" title={copy('results.validity.failed')}>
        {pose.reason}
        {pose.cause ? ` ${pose.cause}` : ''}
      </Banner>
    );
  }
  const checks = pose.checks ?? [];
  const outcome = pose.outcome ?? 'incomplete';
  const added = pose.added_checks ?? [];
  const addedNotable = added.filter((c) => c.state === 'fail');
  const nonDonorClash = added.find((c) => c.id === 'non_donor_metal_contact' && c.state === 'fail');
  const nonDonorDetail = (nonDonorClash?.detail ?? {}) as Record<string, unknown>;
  const nonDonorBannerText = nonDonorClash
    ? copy('results.validity.non_donor_metal_clash_banner', {
        ligand: String(nonDonorDetail.ligand_atom ?? nonDonorDetail.ligand_element ?? 'ligand atom'),
        element: String(nonDonorDetail.ligand_element ?? '?'),
        closest: dec(nonDonorDetail.closest_A, 2) ?? '?',
        metal: String(nonDonorDetail.metal_element ?? 'metal'),
        limit: dec(nonDonorDetail.limit_A, 2) ?? '?',
      })
    : null;
  return (
    <article className="space-y-3 rounded-2 border border-line-2 p-4" data-pose-validity={pose.pose_id} data-outcome={outcome} aria-current={selected ? 'true' : undefined}>
      <header className="flex flex-wrap items-center gap-2">
        <h4 className="text-sm font-[600] text-ink">{copy('results.validity.pose_label', { index: formatCount(pose.index) })}</h4>
        {pose.is_best ? <Tag>{copy('results.validity.badge.best')}</Tag> : null}
        {pose.is_engine_top ? <Tag>{copy('results.validity.badge.top')}</Tag> : null}
        <span className="inline-flex items-center gap-1.5" data-outcome-label={outcome}>
          <span className="state-mark" data-filled={outcome === 'passes' ? 'true' : 'false'}>
            <StateGlyph kind={outcome === 'passes' ? 'ok' : outcome === 'fails' ? 'failure' : 'heads_up'} />
          </span>
          <span className="font-[600] text-ink">
            {outcome === 'fails'
              ? copy('results.validity.outcome.fails', { failed: formatCount(pose.failed ?? 0), of: formatCount(pose.of ?? 18) })
              : copyCode('results', 'validity.outcome', outcome)}
          </span>
        </span>
        <span className="text-sm text-ink-3">
          {copy('results.validity.counts', { passed: formatCount(pose.passed ?? 0), failed: formatCount(pose.failed ?? 0), na: formatCount((pose.not_applicable ?? 0) + (pose.not_evaluated ?? 0)) })}
        </span>
      </header>
      {nonDonorBannerText ? (
        <div data-non-donor-metal-banner={pose.pose_id}>
          <Banner kind="failure" title={nonDonorBannerText} />
        </div>
      ) : null}
      {pose.in_contact === false ? <Banner kind="heads_up" title={copy('results.validity.not_in_contact')} /> : null}
      <div className="space-y-4">
        {GROUPS.map((group) => (
          <CheckTable key={group} group={group} caption={copyCode('results', 'validity.group', group)} checks={checks.filter((c) => c.group === group)} />
        ))}
      </div>
      {added.length > 0 ? (
        <details className="rounded-2 border border-line p-3" open={addedNotable.length > 0}>
          <summary className="cursor-pointer text-sm font-[500] text-ink">{copy('results.validity.added.title')}</summary>
          <p className="mt-2 text-sm text-ink-2">{copy('results.validity.added.help')}</p>
          <table className="mt-2 w-full border-collapse text-sm">
            <tbody>
              {added.map((check) => (
                <CheckRow key={check.id} check={check} />
              ))}
            </tbody>
          </table>
        </details>
      ) : null}
    </article>
  );
}

function EngineSection({ engine, group, selectedPoseId }: { engine: string; group: EngineGroup; selectedPoseId?: string | null }) {
  const extGroup = group as EngineGroup & {
    cofactors_excluded?: boolean;
    excluded_cofactors?: string[];
    waters_excluded?: boolean;
  };
  const excludedCofactors = Array.isArray(extGroup.excluded_cofactors) ? extGroup.excluded_cofactors : [];
  const hasCofactorWarning = Boolean(extGroup.cofactors_excluded || extGroup.waters_excluded);
  const engineLabel = hasCopy(`engines.${engine}.name`) ? copyCode('engines', engine, 'name') : engine;
  const cofactorWarningText = hasCofactorWarning
    ? excludedCofactors.length > 0
      ? copy('results.validity.cofactor_free_warning', { engine: engineLabel, cofactors: excludedCofactors.join(', ') })
      : copy('results.validity.cofactor_free_warning_waters', { engine: engineLabel })
    : null;
  return (
    <section className="space-y-3 panel p-5" data-validity-engine={engine} data-state={group.state}>
      <h3 className="flex flex-wrap items-center gap-2 text-base font-[600] text-ink">
        <EngineChip engine={engine} full />
      </h3>
      {cofactorWarningText ? (
        <div data-cofactor-warning={engine}>
          <Banner kind="heads_up" title={cofactorWarningText} />
        </div>
      ) : null}
      {group.state === 'not_applicable' ? (
        <Banner kind="info" title={notApplicableText(group)} />
      ) : (
        <>
          {group.frame === 'paired_receptor' ? (
            <div data-paired-receptor={engine}>
              <Banner
                kind="info"
                title={copy('results.validity.paired_receptor_note', {
                  cofactors: excludedCofactors.length > 0 ? excludedCofactors.join(', ') : 'none',
                })}
              />
            </div>
          ) : null}
          <p className="text-sm text-ink-2">
            {group.scope === 'all'
              ? copy('results.validity.scope.all', { computed: formatCount(group.computed ?? group.poses.length), total: formatCount(group.total_poses ?? group.poses.length) })
              : copy('results.validity.scope.top', { computed: formatCount(group.computed ?? group.poses.length), total: formatCount(group.total_poses ?? group.poses.length) })}
          </p>
          {group.poses.map((pose) => (
            <PoseCard key={pose.pose_id} pose={pose} selected={pose.pose_id === selectedPoseId} />
          ))}
        </>
      )}
    </section>
  );
}

/** "How to read this": the published numbers, recomputed from the authors' public data and read from the server, never typed here. */
function ReadingGuide({ reference }: { reference: ValidityReference | undefined }) {
  const data = reference?.available === false ? undefined : reference;
  const set = data?.sets?.posebusters308;
  const vina = set?.vina;
  const dl = set?.diffdock;
  const crystal = set?.crystal_structures;
  const pair = (rate: number[] | undefined): [string, string] | null => (rate && rate.length === 2 ? [formatCount(rate[0] ?? 0), formatCount(rate[1] ?? 0)] : null);
  const vinaCorrect = pair(vina?.valid_given_correct);
  const vinaIncorrect = pair(vina?.valid_given_incorrect);
  const dlCorrect = pair(dl?.valid_given_correct);
  const dlIncorrect = pair(dl?.valid_given_incorrect);
  const lines: string[] = [];
  if (vinaCorrect && vinaIncorrect) {
    lines.push(copy('results.validity.read.not_correctness', { set: data?.set_descriptions?.posebusters308 ?? '', a: vinaCorrect[0], b: vinaCorrect[1], c: vinaIncorrect[0], d: vinaIncorrect[1] }));
  }
  if (dlCorrect && dlIncorrect) lines.push(copy('results.validity.read.deep', { a: dlCorrect[0], b: dlCorrect[1], c: dlIncorrect[0], d: dlIncorrect[1] }));
  if (vina && vina.valid_given_correct && typeof vina.n === 'number' && typeof vina.valid === 'number') {
    lines.push(copy('results.validity.read.flagged', { flagged: formatCount(vina.n - vina.valid), near: formatCount((vina.correct ?? 0) - (vina.valid_given_correct[0] ?? 0)) }));
  }
  if (crystal && typeof crystal.n === 'number' && typeof crystal.valid === 'number') {
    lines.push(copy('results.validity.read.crystal', { failed: formatCount(crystal.n - crystal.valid), n: formatCount(crystal.n) }));
  }
  lines.push(copy('results.validity.read.scope'), copy('results.validity.read.defaults'), copy('results.validity.read.no_hit_rate'));
  if (data?.source) lines.push(copy('results.validity.read.source', { record: data.source.zenodo_record ?? '', license: data.source.license ?? '' }));
  return (
    <section className="space-y-2 panel p-5" data-validity-reading>
      <h3 className="text-base font-[600] text-ink">{copy('results.validity.read.title')}</h3>
      <ul className="list-disc space-y-1.5 pl-5 text-sm text-ink-2">
        {lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </section>
  );
}

interface ValidityPanelProps {
  id: string;
  ligand: string;
  selectedPoseId?: string | null;
}

/**
 * One panel per molecule. The page stays mounted while a reader steps from molecule to molecule (j and k), and the checks of the next one take a
 * few seconds: without this the previous molecule's poses and verdicts stayed on screen under the new name until the new ones arrived, and a
 * `Check every pose` pressed for one molecule was asked again for the next (F175). The panel's own `keepPreviousData` still smooths the change of
 * scope within one molecule.
 */
export function ValidityPanel(props: ValidityPanelProps) {
  return <MoleculeChecks key={`${props.id}/${props.ligand}`} {...props} />;
}

function MoleculeChecks({ id, ligand, selectedPoseId }: ValidityPanelProps) {
  const feature = useFeature('pose_validity');
  const [scope, setScope] = useState<Scope>('top');
  const checks = useQuery({ ...validityQuery(id, ligand, scope), enabled: feature.enabled, placeholderData: keepPreviousData });
  const reference = useQuery(validityReferenceQuery());

  if (feature.loaded && !feature.enabled) {
    return (
      <div className="space-y-3" data-validity-unavailable>
        <Banner kind="info" title={copy('results.validity.unavailable')}>
          <CopyField what={copy('results.validity.install_what')} value={copy('results.validity.install_command')} />
        </Banner>
        <ReadingGuide reference={reference.data} />
      </div>
    );
  }
  return (
    <div className="space-y-4" data-validity-panel>
      <section className="space-y-2">
        <h2 className="text-base font-[600] text-ink">{copy('results.validity.title')}</h2>
        <p className="text-sm text-ink-2">{copy('results.validity.intro')}</p>
        <Banner kind="info" title={copy('results.validity.diagnostic')} />
      </section>
      {checks.isPending ? <Skeleton lines={6} label={copy('ui.state.loading')} /> : null}
      {checks.error && !checks.data ? (
        <ErrorPanel
          error={asAppError(checks.error)}
          actions={
            <Button variant="primary" size="sm" onClick={() => void checks.refetch()}>
              {copy('ui.action.try_again')}
            </Button>
          }
        />
      ) : null}
      {checks.data ? (
        <>
          <p className="text-xs text-ink-3" data-validity-source>
            {checks.data.tool
              ? copy('results.validity.source', { tool: checks.data.tool.name ?? '', version: checks.data.tool.version ?? '', rdkit: checks.data.tool.rdkit ?? '', authors: checks.data.paper?.authors ?? '', journal: checks.data.paper?.journal ?? '' })
              : null}{' '}
            {checks.data.planned ? copyCode('results', 'validity.planned', String((checks.data.planned as { source?: string | null }).source ?? 'none')) : null}{' '}
            {checks.data.receptor ? copy('results.validity.receptor', { source: checks.data.receptor.source ?? '' }) : null}
          </p>
          {Object.entries(checks.data.engines).map(([engine, group]) => (
            <EngineSection key={engine} engine={engine} group={group} selectedPoseId={selectedPoseId} />
          ))}
          {scope === 'top' ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" loading={checks.isFetching} onClick={() => setScope('all')}>
                {copy('results.validity.action.all')}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
      <ReadingGuide reference={reference.data} />
    </div>
  );
}
