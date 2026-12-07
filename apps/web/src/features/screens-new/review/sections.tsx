// The sections of NEW.REVIEW below the Sentence (UX_SPEC 4.6), in the order the page shows them: Before you start, Needs you and
// Heads-up, What will happen, What stays fixed, Cost, Reproducibility, Trust checks, and the fold-outs (exact commands, every
// effective parameter, the Methods paragraph). Each renders what the Plan holds and nothing the page worked out itself.
import { useId, useState, type ReactNode } from 'react';
import type { Draft, Fix, Notice, Plan } from '../../../shared/api';
import { formatBox, formatBytes, formatCoordinates, formatCount, formatHash, formatList, gridPoints } from '../../../shared/lib';
import { copy, copyCode } from '../../../shared/messages';
import { TRIAL_MOLECULES } from './actions';
import {
  Disclosure,
  NoticeRow,
  QuantityFigure,
  Sentence,
  SoftLink,
  WhyNot,
  durationText,
  groupNotices,
  headsUpsOf,
  infosOf,
  problemsOf,
  defaultText,
  readEffectiveParams,
  settingMeta,
  stepHref,
  useDefaults,
  type PatchMeta,
  type WizardStepId,
} from '../../../shared/plan';
import { Button, Checkbox, CodeBlock, ProvenanceChip, RigidStamp, SettingMeta, StatusPill, Tag, useCopy, type ProvenanceKind, type StateKind } from '../../../shared/ui';
import { Check, Copy } from 'lucide-react';

const stepLabel = (step: WizardStepId): string => copyCode('ui', 'new_wizard.step', step);

// ---- Before you start --------------------------------------------------------------------------------------------------------------------

const READINESS_ORDER = ['target', 'pocket', 'molecules', 'engines', 'flexibility', 'disk', 'gpu', 'network'] as const;
const STEP_KEYS: readonly string[] = ['target', 'pocket', 'molecules', 'engines', 'flexibility'];

const READINESS_PILL: Record<'ok' | 'note' | 'needs_you' | 'missing' | 'blocked', { kind: StateKind; word: () => string }> = {
  ok: { kind: 'ok', word: () => copy('ui.status.ok') },
  note: { kind: 'info', word: () => copy('ui.status.note') },
  needs_you: { kind: 'decision', word: () => copy('ui.status.decision') },
  missing: { kind: 'blocker', word: () => copy('plan.review.missing') },
  blocked: { kind: 'blocker', word: () => copy('ui.status.blocker') },
};

const readinessLabel = (key: string): string => {
  if (STEP_KEYS.includes(key)) return stepLabel(key as WizardStepId);
  if (key === 'disk') return copy('plan.review.ready.disk');
  if (key === 'gpu') return copy('plan.review.ready.gpu');
  return copy('plan.review.ready.network');
};

/** One line per thing a screen needs, with its shape and word and, for the steps, a link to fix it. With no draft, every step reads Not started. */
export function ReadinessList({ plan }: { plan: Plan | null }) {
  return (
    <ul className="space-y-1.5" data-readiness="">
      {READINESS_ORDER.filter((key) => plan || STEP_KEYS.includes(key)).map((key) => {
        const entry = plan?.readiness?.[key];
        const pill = entry ? READINESS_PILL[entry.status] : { kind: 'queued' as StateKind, word: () => copy('ui.status.not_started') };
        return (
          <li key={key} className="flex flex-wrap items-center gap-x-3 gap-y-1" data-readiness-item={key} data-readiness-status={entry?.status ?? 'not_started'}>
            <StatusPill kind={pill.kind} word={pill.word()} className="min-w-28" />
            {STEP_KEYS.includes(key) ? (
              <SoftLink href={stepHref(key as WizardStepId)} className="font-[500]">
                {readinessLabel(key)}
              </SoftLink>
            ) : (
              <span className="font-[500] text-ink">{readinessLabel(key)}</span>
            )}
            {entry?.text ? <span className="text-sm text-ink-2">{entry.text}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}

// ---- Needs you and Heads-up --------------------------------------------------------------------------------------------------------------

/** Heads-ups shown at most this many causes at a time; the rest are a count that opens them (4.6). */
export const HEADS_UP_SHOWN = 5;

export function HeadsUps({
  plan,
  acknowledged,
  onAcknowledge,
  onFix,
  onShowAcknowledged,
}: {
  plan: Plan;
  acknowledged: ReadonlySet<string>;
  onAcknowledge: (notice: Notice) => void;
  onFix: (fix: Fix) => void;
  /** Brings the acknowledged ones back (the page forgets what it hid): without it the line that says how many are hidden is only a line. */
  onShowAcknowledged?: () => void;
}) {
  const [all, setAll] = useState(false);
  const groups = groupNotices(headsUpsOf(plan)).filter((g) => g.notices.some((n) => !acknowledged.has(n.id)));
  const hiddenByAck = headsUpsOf(plan).filter((n) => acknowledged.has(n.id)).length;
  const shown = all ? groups : groups.slice(0, HEADS_UP_SHOWN);
  const rest = groups.length - shown.length;
  if (groups.length === 0 && hiddenByAck === 0) return <p className="text-sm text-ink-2">{copy('plan.review.no_heads_up')}</p>;
  return (
    <div className="space-y-2" data-heads-ups="">
      <ul className="space-y-2">
        {shown.map((group) => {
          const live = group.notices.filter((n) => !acknowledged.has(n.id));
          const first = live[0] ?? group.notices[0];
          if (!first) return null;
          return <NoticeRow key={group.key} notice={first} count={live.length} onFix={onFix} onAcknowledge={() => live.forEach((n) => onAcknowledge(n))} />;
        })}
      </ul>
      {rest > 0 ? (
        <Button size="sm" onClick={() => setAll(true)} data-heads-up-more="">
          {copy('plan.review.more_heads_up', { count: rest, n: formatCount(rest) })}
        </Button>
      ) : null}
      {hiddenByAck > 0 ? (
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-ink-3" data-heads-up-hidden="">
          {copy('plan.review.acknowledged', { count: hiddenByAck, n: formatCount(hiddenByAck) })}
          {onShowAcknowledged ? (
            <Button size="sm" variant="ghost" onClick={onShowAcknowledged}>
              {copy('plan.review.acknowledged_show')}
            </Button>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}

export function Problems({ plan, onFix }: { plan: Plan; onFix: (fix: Fix) => void }) {
  const problems = problemsOf(plan);
  if (problems.length === 0) return null;
  return (
    <ul className="space-y-2" data-problems="" id="problems">
      {problems.map((n) => (
        <NoticeRow key={n.id} notice={n} onFix={onFix} />
      ))}
    </ul>
  );
}

export function GoodToKnow({ plan, onFix }: { plan: Plan; onFix: (fix: Fix) => void }) {
  const infos = infosOf(plan);
  if (infos.length === 0) return null;
  return (
    <Disclosure summary={copy('plan.review.good_to_know', { count: infos.length, n: formatCount(infos.length) })}>
      <ul className="space-y-2">
        {infos.map((n) => (
          <NoticeRow key={n.id} notice={n} onFix={onFix} />
        ))}
      </ul>
    </Disclosure>
  );
}

// ---- What will happen ----------------------------------------------------------------------------------------------------------------------

export function WhatWillHappen({ plan }: { plan: Plan }) {
  const basis = `plan:${formatHash(plan.plan_hash)}`;
  const device = plan.reproducibility?.device;
  return (
    <div className="space-y-3" data-what-will-happen="">
      <ol className="space-y-1.5">
        {(plan.steps ?? []).map((step, index) => (
          <li key={`${step.id}-${step.engine ?? ''}-${index}`} className="flex flex-wrap items-baseline gap-x-3 gap-y-1" data-step-id={step.id}>
            <span className="num w-5 text-ink-3">{index + 1}</span>
            <span className="text-ink">{step.title}</span>
            {step.seconds ? <QuantityFigure text={durationText(step.seconds)} what={copy('plan.review.step_time', { step: step.title })} basis={`${basis}:steps.${index}`} evidence={step.evidence} /> : null}
            {step.reuse ? <Tag>{step.reuse}</Tag> : null}
          </li>
        ))}
      </ol>
      {plan.estimates ? (
        <p className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm" data-totals="">
          {plan.estimates.seconds ? (
            <span>
              {copy('plan.review.total')} {copy('plan.price.about')} <QuantityFigure text={durationText(plan.estimates.seconds)} what={copy('plan.price.what_time')} basis={`${basis}:estimates.seconds`} evidence={plan.estimates.evidence} />
            </span>
          ) : (
            <span className="text-ink-2">{copy('plan.price.none')}</span>
          )}
          {typeof plan.estimates.disk_bytes === 'number' ? (
            <span>
              {copy('plan.price.disk')} <QuantityFigure text={formatBytes(plan.estimates.disk_bytes)} what={copy('plan.price.what_disk')} basis={`${basis}:estimates.disk`} evidence={plan.estimates.evidence} />
            </span>
          ) : null}
          {typeof plan.estimates.vram_bytes === 'number' ? (
            <span>
              {copy('plan.price.vram')} <QuantityFigure text={formatBytes(plan.estimates.vram_bytes)} what={copy('plan.price.what_vram')} basis={`${basis}:estimates.vram`} evidence={plan.estimates.evidence} />
            </span>
          ) : null}
        </p>
      ) : null}
      {device ? <p className="text-sm text-ink-2">{copy('plan.review.uses_gpu', { name: device.name })}</p> : null}
      {plan.reuse?.maps?.cached ? <p className="text-sm text-ink-2">{copy('plan.review.maps_reused')}</p> : null}
    </div>
  );
}

// ---- What stays fixed ------------------------------------------------------------------------------------------------------------------------

export function WhatStaysFixed({ plan }: { plan: Plan }) {
  const basis = `plan:${formatHash(plan.plan_hash)}`;
  const rows: [string, ReactNode][] = [];
  if (plan.target) {
    rows.push([copy('plan.review.fixed.protein'), plan.target.sentence]);
    const actions = plan.target.hetero_actions ?? [];
    if (actions.length > 0) {
      const removed = actions.filter((a) => a.action === 'remove').map((a) => a.key);
      const kept = actions.filter((a) => a.action === 'keep').map((a) => a.key);
      rows.push([
        copy('plan.review.fixed.cofactors'),
        [removed.length ? copy('plan.review.fixed.removed', { names: formatList(removed) }) : null, kept.length ? copy('plan.review.fixed.kept', { names: formatList(kept) }) : null].filter(Boolean).join('. '),
      ]);
    }
    rows.push([copy('plan.review.fixed.hydrogens'), plan.target.hydrogens === 'kept' ? copy('plan.review.fixed.h_kept') : copy('plan.review.fixed.h_added')]);
  }
  if (plan.molecules) {
    rows.push([copy('plan.review.fixed.shapes'), plan.molecules.shape === 'keep_file_3d' ? copy('plan.review.fixed.shape_keep') : copy('plan.review.fixed.shape_rebuild', { seed: String(plan.molecules.shape_seed) })]);
  }
  if (plan.box) {
    const triple = (v: readonly number[] | undefined): [number, number, number] => [v?.[0] ?? 0, v?.[1] ?? 0, v?.[2] ?? 0];
    const size = triple(plan.box.size);
    const spacing = plan.box.spacing || 0.375;
    const rawPoints = plan.box.points as readonly number[] | undefined;
    // Without the Plan's own points the grid is said as AutoGrid builds it (even intervals, one more point), never rounded over the spacing (N008).
    const points: [number, number, number] = rawPoints ? triple(rawPoints) : [gridPoints(size[0], spacing), gridPoints(size[1], spacing), gridPoints(size[2], spacing)];
    rows.push([
      copy('plan.review.fixed.box'),
      <QuantityFigure
        key="box"
        text={`${formatBox(size, points, spacing)} ${copy('plan.review.fixed.at')} ${formatCoordinates(triple(plan.box.center))}`}
        what={copy('plan.review.fixed.box')}
        basis={`${basis}:box`}
        evidence={null}
      />,
    ]);
  }
  rows.push([
    copy('plan.review.fixed.flexibility'),
    <span key="flex" className="inline-flex flex-wrap items-center gap-2">
      {plan.flexibility?.stamp === 'rigid_body' ? <RigidStamp /> : null}
      <Sentence tokens={plan.flexibility?.headline ?? []} className="text-sm" />
    </span>,
  ]);
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm" data-what-stays-fixed="">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-ink-3">{k}</dt>
          <dd className="min-w-0 text-ink">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---- Cost ------------------------------------------------------------------------------------------------------------------------------------

export function CostTable({ plan }: { plan: Plan }) {
  const basis = `plan:${formatHash(plan.plan_hash)}`;
  const rows = (plan.engines ?? []).filter((e) => e.use !== false);
  if (rows.length === 0) return <p className="text-sm text-ink-2">{copy('plan.price.none')}</p>;
  const prepare = (plan.steps ?? []).find((s) => s.id === 'prepare_ligands');
  return (
    <div className="space-y-2">
      <table className="w-full border-collapse text-left text-sm" data-cost="">
        <caption className="sr-only">{copy('plan.review.cost')}</caption>
        <thead>
          <tr className="text-xs text-ink-3">
            <th scope="col" className="py-1 pr-3 font-[500]">{copy('plan.review.cost.engine')}</th>
            <th scope="col" className="py-1 pr-3 text-right font-[500]">{copy('plan.review.cost.molecules')}</th>
            <th scope="col" className="py-1 pr-3 text-right font-[500]">{copy('plan.review.cost.batches')}</th>
            <th scope="col" className="py-1 font-[500]">{copy('plan.review.cost.time')}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((e) => {
            const per = plan.estimates?.per_engine?.[e.id];
            const seconds = per?.seconds ?? e.estimate?.seconds ?? null;
            return (
              <tr key={e.id} className="border-t border-line" data-cost-engine={e.id}>
                <th scope="row" className="py-1.5 pr-3 font-[500]">{e.name ?? e.id}</th>
                <td className="num py-1.5 pr-3 text-right">{e.counts ? formatCount(e.counts.will_dock) : copy('plan.review.cost.none')}</td>
                <td className="num py-1.5 pr-3 text-right">{per?.batches != null ? formatCount(per.batches) : copy('plan.review.cost.none')}</td>
                <td className="py-1.5">
                  {seconds ? (
                    <QuantityFigure text={durationText(seconds)} what={copy('plan.price.what_time')} basis={`${basis}:engines.${e.id}`} evidence={per?.evidence ?? e.estimate?.evidence ?? null} />
                  ) : (
                    <span className="text-ink-2">{copy('plan.price.none')}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {prepare?.seconds ? (
        <p className="text-sm text-ink-2">
          {copy('plan.review.cost.prepare')} <QuantityFigure text={durationText(prepare.seconds)} what={copy('plan.review.step_time', { step: prepare.title })} basis={`${basis}:steps.prepare_ligands`} evidence={prepare.evidence} />
        </p>
      ) : null}
    </div>
  );
}

// ---- Reproducibility ----------------------------------------------------------------------------------------------------------------------------

export function Reproducibility({ plan }: { plan: Plan }) {
  const r = plan.reproducibility;
  if (!r) return null;
  const versions = Object.entries(r.versions ?? {});
  const limits = Object.entries(r.limits ?? {});
  const seeds = Object.entries(r.seeds ?? {});
  const name = (id: string) => plan.engines.find((e) => e.id === id)?.name ?? id;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm" data-reproducibility="">
      {versions.length > 0 ? (
        <>
          <dt className="text-ink-3">{copy('plan.review.repro.versions')}</dt>
          {/* the server keys an engine's version `engine:<id>`; the person reads the engine's name */}
          <dd className="text-ink">{versions.map(([k, v]) => `${k.startsWith('engine:') ? name(k.slice('engine:'.length)) : k} ${v}`).join(', ')}</dd>
        </>
      ) : null}
      {limits.map(([id, l]) => (
        <div key={id} className="contents">
          <dt className="text-ink-3">{copy('plan.review.repro.limits', { engine: name(id) })}</dt>
          <dd className="text-ink">
            {l.max_torsions != null && l.max_atoms != null
              ? `${copy('plan.review.repro.limit_values', { bonds: formatCount(l.max_torsions), atoms: formatCount(l.max_atoms) })}${l.checked_at ? ` ${copy('engines.card.limits_checked', { date: l.checked_at.slice(0, 10) })}` : ''}`
              : copy('engines.card.limits_none')}
            {l.engine_version ? <span className="ml-2 text-ink-3">{l.engine_version}</span> : null}
          </dd>
        </div>
      ))}
      {Object.entries(r.hashes ?? {}).map(([k, v]) =>
        v ? (
          <div key={k} className="contents">
            <dt className="text-ink-3">{copy('plan.review.repro.hash', { what: copyCode('plan', 'review.repro.hash_name', k, undefined, k) })}</dt>
            <dd className="mono text-ink" title={v}>{formatHash(v)}</dd>
          </div>
        ) : null,
      )}
      {seeds.map(([id, list]) => (
        <div key={id} className="contents">
          <dt className="text-ink-3">{copy('plan.review.repro.seed', { engine: name(id) })}</dt>
          <dd className="mono text-ink">{list.join(', ')}</dd>
        </div>
      ))}
    </dl>
  );
}

// ---- Trust checks ---------------------------------------------------------------------------------------------------------------------------------

export function TrustChecks({ plan, draft, patch }: { plan: Plan; draft: Draft; patch: (change: Record<string, unknown>, meta?: PatchMeta) => void }) {
  const checks = plan.trust_checks;
  const selected = draft.trust_checks ?? { redock: false, controls_first: false, pilot: null };
  if (!checks) return null;
  const redockReason = checks.redock.available ? undefined : (checks.redock.reason ?? copy('plan.review.trust.redock_unavailable'));
  const controlsReason = checks.controls > 0 ? undefined : copy('plan.review.trust.no_controls');
  const pilotReason = checks.pilot ? undefined : copy('plan.review.trust.no_pilot');
  // Each check is a setting that starts off (4.6, 4.7): its edits are recorded so Undo takes them back, and the group says it differs when any is on.
  const meta = (id: string, label: string, on: boolean): PatchMeta => settingMeta({ step: 'review', id: `review:${id}`, label, from: on ? copy('plan.engines.off') : copy('plan.engines.on'), to: on ? copy('plan.engines.on') : copy('plan.engines.off') });
  const redockLabel = copy('plan.review.trust.redock');
  const controlsLabel = copy('plan.review.trust.controls', { count: checks.controls, n: formatCount(checks.controls) });
  const pilotLabel = copy('plan.review.trust.pilot_plain');
  // The checks start as the server states (`GET /api/defaults`): the pilot has no default of its own in that list, so the group's default line and Reset cover the two that do.
  const defaults = useDefaults();
  const redockDefault = defaults.draft('trust_checks.redock');
  const controlsDefault = defaults.draft('trust_checks.controls_first');
  const known = redockDefault !== undefined && controlsDefault !== undefined;
  const anyOn = known && (Boolean(selected.redock) !== Boolean(redockDefault.value) || Boolean(selected.controls_first) !== Boolean(controlsDefault.value));
  const groupDefault = known ? (defaultText(redockDefault) === defaultText(controlsDefault) ? defaultText(redockDefault) : `${redockLabel}: ${defaultText(redockDefault)}, ${controlsLabel}: ${defaultText(controlsDefault)}`) : undefined;
  return (
    <fieldset className="min-w-0 space-y-2 border-0 p-0" data-trust-checks="">
      <legend className="sr-only">{copy('plan.review.trust')}</legend>
      <Checkbox
        label={checks.redock.seconds ? copy('plan.review.trust.redock_timed', { duration: durationText(checks.redock.seconds) }) : redockLabel}
        checked={Boolean(selected.redock)}
        onChange={(on) => patch({ trust_checks: { redock: on } }, meta('redock', redockLabel, on))}
        disabledReason={redockReason}
      />
      <Checkbox
        label={controlsLabel}
        checked={Boolean(selected.controls_first)}
        onChange={(on) => patch({ trust_checks: { controls_first: on } }, meta('controls_first', controlsLabel, on))}
        disabledReason={controlsReason}
      />
      {(checks.pilot || (plan.molecules?.selected ?? 0) > TRIAL_MOLECULES) && <Checkbox
        label={checks.pilot ? copy('plan.review.trust.pilot', { n: formatCount(checks.pilot.n), seed: String(checks.pilot.seed) }) : pilotLabel}
        checked={Boolean(selected.pilot)}
        onChange={(on) => patch({ trust_checks: { pilot: on && checks.pilot ? { n: checks.pilot.n, seed: checks.pilot.seed } : null } }, meta('pilot', pilotLabel, on))}
        disabledReason={pilotReason}
        help={checks.pilot?.seconds ? copy('plan.review.trust.pilot_time', { duration: durationText(checks.pilot.seconds) }) : undefined}
      />}
      <SettingMeta
        {...(known ? { defaultText: groupDefault, defaultWhy: redockDefault.reason ?? undefined, defaultBasis: redockDefault.basis ?? undefined } : { unavailableReason: defaults.whyNot('draft', 'trust_checks.redock') ?? undefined })}
        changed={anyOn}
        valueKey={`${selected.redock}${selected.controls_first}`}
        onReset={known ? () => patch({ trust_checks: { redock: redockDefault.value, controls_first: controlsDefault.value } }, settingMeta({ step: 'review', id: 'review:trust', label: copy('plan.review.trust'), from: copy('plan.engines.on'), to: groupDefault ?? '', reset: true })) : undefined}
        resetLabel={copy('ui.setting.reset_named', { label: copy('plan.review.trust') })}
        resetTo={groupDefault ? copy('ui.setting.reset_to', { value: groupDefault }) : undefined}
      />
    </fieldset>
  );
}

// ---- The unchecked remainder of a sampled audit ----------------------------------------------------------------------------------------------

// The two answers the run carries out. A third, "pause the screen and ask me", was taken away: no run waits for a Decision (F257).
const REMAINDER: { value: 'skip_and_list' | 'fail_visibly'; label: () => string }[] = [
  { value: 'skip_and_list', label: () => copy('plan.over_limit_policy.skip') },
  { value: 'fail_visibly', label: () => copy('plan.over_limit_policy.fail') },
];

/** `We checked a stratified sample of 500 of 16,212 molecules.` and a radio group with no preselection: Start waits for one (4.6). */
export function RemainderRadio({ plan, value, onChange }: { plan: Plan; value: string | null; onChange: (value: 'skip_and_list' | 'fail_visibly') => void }) {
  const uid = useId();
  const audit = plan.flexibility?.audit;
  if (!audit || audit.status !== 'sampled') return null;
  // The engine whose limit the question names is the first in use that has one; the numbers are the Plan's.
  const limited = (plan.engines ?? []).find((e) => e.use && e.limits?.max_torsions != null);
  const applied = (plan.policies_applied ?? []).find((p) => p.decision_id.includes('remainder'));
  return (
    <section id="remainder" className="space-y-3 rounded-2 border border-line-2 bg-surface-1 p-4" data-remainder="">
      <p className="text-ink">{copy('plan.sampled.body', { audited: formatCount(audit.audited), of: formatCount(audit.of), seed: String(audit.seed ?? '') })}</p>
      {applied ? (
        <p className="text-sm text-ink-2">{copy('plan.review.remainder_policy', { policy: applied.policy_name })}</p>
      ) : (
        <fieldset className="min-w-0 space-y-2 border-0 p-0">
          <legend className="mb-1 text-ink">{copy('plan.over_limit_policy.question', { engine: limited?.name ?? '', limit: limited?.limits.max_torsions != null ? formatCount(limited.limits.max_torsions) : '' })}</legend>
          {REMAINDER.map((option) => (
            <label key={option.value} className="flex cursor-pointer items-center gap-2">
              <input type="radio" name={`${uid}-remainder`} value={option.value} checked={value === option.value} onChange={() => onChange(option.value)} className="h-5 w-5 accent-[var(--ink-1)]" />
              <span>{option.label()}</span>
            </label>
          ))}
          {value ? null : <WhyNot id={`${uid}-why`} reason={copy('plan.review.remainder_why')} />}
        </fieldset>
      )}
    </section>
  );
}

// ---- Folds ----------------------------------------------------------------------------------------------------------------------------------

export function ExactCommands({ plan }: { plan: Plan }) {
  const commands = plan.commands?.length ? plan.commands.map((c) => ({ engine: c.engine, line: c.argv.map(quote).join(' ') })) : (plan.engines ?? []).filter((e) => e.use !== false && e.command).map((e) => ({ engine: e.id, line: e.command.map(quote).join(' ') }));
  const name = (id: string) => plan.engines.find((e) => e.id === id)?.name ?? id;
  return (
    <Disclosure summary={copy('plan.review.show_commands')}>
      {commands.length === 0 ? (
        <p className="text-sm text-ink-2">{copy('plan.engines.command_pending')}</p>
      ) : (
        commands.map((c) => (
          <div key={c.engine} className="space-y-1">
            <p className="text-sm font-[500] text-ink">{name(c.engine)}</p>
            <CodeBlock lines={[c.line]} label={copy('plan.engines.command_label', { engine: name(c.engine) })} />
          </div>
        ))
      )}
      <p className="text-xs text-ink-3">{copy('plan.engines.command_sample')}</p>
    </Disclosure>
  );
}

function quote(arg: string): string {
  return /^[A-Za-z0-9_./:=,@%+-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function EffectiveParameters({ plan }: { plan: Plan }) {
  const used = (plan.engines ?? []).filter((e) => e.use !== false);
  return (
    <Disclosure summary={copy('plan.review.show_params')}>
      {used.map((engine) => (
        <div key={engine.id} className="space-y-1" data-effective-params={engine.id}>
          <p className="text-sm font-[500] text-ink">{engine.name ?? engine.id}</p>
          <table className="w-full border-collapse text-left text-sm">
            <caption className="sr-only">{copy('plan.review.params_for', { engine: engine.name ?? engine.id })}</caption>
            <thead>
              <tr className="text-xs text-ink-3">
                <th scope="col" className="pr-3 font-[500]">{copy('plan.review.param.name')}</th>
                <th scope="col" className="pr-3 font-[500]">{copy('plan.review.param.value')}</th>
                <th scope="col" className="font-[500]">{copy('plan.review.param.from')}</th>
              </tr>
            </thead>
            <tbody>
              {readEffectiveParams(engine).map((p) => (
                <tr key={p.key} className="border-t border-line align-top" data-param={p.key}>
                  <th scope="row" className="pr-3 py-1 font-[400]">{p.label}</th>
                  <td className="mono pr-3 py-1">
                    {typeof p.value === 'object' && p.value !== null ? JSON.stringify(p.value) : String(p.value ?? '')}
                    {p.unit ? <span className="unit"> {p.unit}</span> : null}
                  </td>
                  <td className="py-1">
                    {p.provenance ? <ProvenanceChip kind={p.provenance as ProvenanceKind} showAll /> : null}
                    {p.level === 'managed' ? <span className="ml-2 text-xs text-ink-3">{copy('plan.review.param.read_only')}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </Disclosure>
  );
}

export function MethodsParagraph({ plan }: { plan: Plan }) {
  const { copied, copyText } = useCopy();
  if (!plan.methods) return null;
  return (
    <Disclosure summary={copy('plan.review.methods')}>
      <p className="text-sm text-ink" data-methods="">
        {plan.methods}
      </p>
      <Button size="sm" onClick={() => void copyText(plan.methods)} icon={copied ? <Check size={14} /> : <Copy size={14} />}>
        {copied ? copy('ui.action.copied') : copy('plan.review.copy_methods')}
      </Button>
    </Disclosure>
  );
}
