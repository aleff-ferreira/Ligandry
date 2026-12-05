// The result of the cognate redock in the Pocket step's trust-check panel (UX_SPEC 4.2, API_CONTRACT 5.9): the RMSD, the verdict and the server's
// sentence, and under them the evidence the verdict rests on, as a list of terms a screen reader can walk (F164).
import type { ReactNode } from 'react';
import { formatCount, formatDecimal } from '../../../shared/lib';
import { copy } from '../../../shared/messages';
import { Figure, Tag } from '../../../shared/ui';
import type { RedockCause, RedockPose, RedockView } from './redock';

function causeText(cause: RedockCause): string {
  switch (cause) {
    case 'na_tz_capture':
      return copy('plan.pocket.redock.cause.na_tz_capture');
    case 'no_metal_coordination':
      return copy('plan.pocket.redock.cause.no_metal_coordination');
    case 'scoring':
      return copy('plan.pocket.redock.cause.scoring');
    case 'sampling':
      return copy('plan.pocket.redock.cause.sampling');
  }
}

const distances = (list: readonly number[]): string => list.map((d) => formatDecimal(d, 2)).join(', ');

/** One pose in words: its RMSD (a Figure, with its basis), its energy, which run it is and where the engine ranked it, and what it says about the metal. */
function PoseLine({ pose }: { pose: RedockPose }) {
  const parts: ReactNode[] = [];
  // Two decimals (the popover precision of a distance): the standard is a line at 2 Å, and 2.04 must not read "2.0".
  if (pose.rmsd) parts.push(<Figure key="rmsd" figure={pose.rmsd} basis={pose.rmsd.basis ?? 'redock:symmetry_rmsd'} kind="distance" where="popover" />);
  if (pose.energy !== null) parts.push(copy('plan.pocket.redock.energy', { value: formatDecimal(pose.energy, 1) }));
  if (pose.run !== null) parts.push(copy('plan.pocket.redock.run', { run: pose.run }));
  if (pose.rank !== null) parts.push(copy('plan.pocket.redock.rank', { rank: pose.rank }));
  // Within the 2 Å standard is not the whole verdict when a metal applies: say which of the two the pose misses.
  if (pose.withinGate === true && pose.metal && !pose.metal.coordinated) parts.push(copy('plan.pocket.redock.rmsd_ok_no_metal'));
  else if (pose.withinGate === true) parts.push(copy('plan.pocket.redock.within'));
  else if (pose.withinGate === false) parts.push(copy('plan.pocket.redock.above'));
  if (pose.metal) {
    parts.push(
      pose.metal.coordinated
        ? copy('plan.pocket.redock.metal_yes', { distances: distances(pose.metal.closest) })
        : copy('plan.pocket.redock.metal_no', { distances: distances(pose.metal.closest) }),
    );
  }
  return (
    <>
      {parts.map((part, i) => (
        <span key={i}>
          {i > 0 ? ' · ' : ''}
          {part}
        </span>
      ))}
    </>
  );
}

export interface RedockResultViewProps {
  result: RedockView;
  /** The draft's box is not the box this check ran with. */
  boxChanged: boolean;
}

export function RedockResultView({ result, boxChanged }: RedockResultViewProps) {
  const rows: { label: string; value: ReactNode }[] = [];
  if (result.top) rows.push({ label: copy('plan.pocket.redock.top'), value: <PoseLine pose={result.top} /> });
  if (result.best) rows.push({ label: copy('plan.pocket.redock.best'), value: <PoseLine pose={result.best} /> });
  if (result.pool) {
    const { poses, within, metalCoordinated } = result.pool;
    rows.push({
      label: copy('plan.pocket.redock.pool'),
      value: `${copy('plan.pocket.redock.pool_value', { within: formatCount(within), poses: formatCount(poses) })}${metalCoordinated !== null ? ` · ${copy('plan.pocket.redock.pool_metal', { count: formatCount(metalCoordinated) })}` : ''}`,
    });
    if (result.naTz && result.pool.naTzNear !== null) {
      rows.push({
        label: copy('plan.pocket.redock.na_tz'),
        value: copy('plan.pocket.redock.na_tz_value', {
          near: formatCount(result.pool.naTzNear),
          poses: formatCount(poses),
          reach: formatDecimal(result.naTz.near, 1),
          captured: formatCount(result.pool.naTzCaptured ?? 0),
          capture: formatDecimal(result.naTz.capture, 1),
        }),
      });
    }
  }
  if (result.first) {
    rows.push({
      label: copy('plan.pocket.redock.first'),
      value:
        result.first.gap !== null
          ? copy('plan.pocket.redock.first_gap', { rank: result.first.rank, gap: formatDecimal(result.first.gap, 1) })
          : copy('plan.pocket.redock.first_rank', { rank: result.first.rank }),
    });
  }
  if (result.metal) rows.push({ label: copy('plan.pocket.redock.metal'), value: result.metal.criterion });

  return (
    <div className="space-y-2 rounded-2 border border-line bg-surface-2 p-3 text-sm" data-testid="redock-result">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 font-[600] text-ink">
          <Figure figure={result.rmsd} basis={result.rmsd.basis ?? 'redock:symmetry_rmsd'} kind="distance" where="popover" />
          <Tag tone={result.pass ? 'strong' : 'neutral'}>
            {result.pass === true ? copy('plan.pocket.redock_pass') : result.pass === false ? copy('plan.pocket.redock_fail') : copy('plan.pocket.redock_inconclusive')}
          </Tag>
        </div>
        <span className="text-xs text-ink-3">
          {copy('plan.pocket.redock_threshold', { value: formatDecimal(result.threshold.value, 1), source: result.threshold.source })}
        </span>
      </div>
      <p className="text-xs text-ink-2">{result.sentence}</p>

      {rows.length > 0 ? (
        <div className="space-y-1 border-t border-line pt-2" data-redock-details="">
          <h3 className="text-xs font-[600] text-ink">{copy('plan.pocket.redock.details')}</h3>
          <dl className="grid gap-x-3 gap-y-1 text-xs sm:grid-cols-[12rem_1fr]">
            {rows.map((row) => (
              <div key={row.label} className="contents">
                <dt className="text-ink-3">{row.label}</dt>
                <dd className="num text-ink">{row.value}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}

      {result.cause ? (
        <p className="text-xs text-ink-2" data-redock-cause="">
          <span className="font-[600] text-ink">{copy('plan.pocket.redock.cause_label')}</span> {causeText(result.cause)}
        </p>
      ) : null}
      {result.retyped ? <p className="text-xs text-ink-2">{copy('plan.pocket.redock.retyped')}</p> : null}
      {boxChanged ? (
        <p className="text-xs text-ink" data-redock-box-changed="" role="status">
          {copy('plan.pocket.redock.box_changed')}
        </p>
      ) : null}
    </div>
  );
}
