// The AutoDock4Zn NA-TZ capture on a result row (API_CONTRACT 5.9a, ligandry/natz.py). A top pose with an atom typed NA within the
// capture distance of a TZ pseudo-atom is flagged ADG-NA-TZ-CAPTURE: the grid rewards that contact far more than an oxygen that
// coordinates the zinc, so the pose and its score may be an artefact of the grid. The flag says so in words, with the pose's own numbers.
// @copy-domains: engines
import { formatCount, formatDecimal } from '../../shared/lib';
import { copy, copyCode } from '../../shared/messages';
import { Popover, Tag } from '../../shared/ui';

/** What a result keeps of its poses' NA atoms against the TZ pseudo-atoms (`na_tz` of a result cell). */
export interface NaTzStat {
  pool?: number | null;
  pool_near?: number | null;
  pool_captured?: number | null;
  na_atoms?: number | null;
  top?: { min_distance_A?: number | null; atom?: number | null; captured?: boolean | null; near?: boolean | null } | null;
  retyped?: number[] | null;
  capture_A?: number | null;
  near_A?: number | null;
}

export const NA_TZ_CAPTURE_FLAG = 'ADG-NA-TZ-CAPTURE';

interface Notice {
  title: string;
  cause: string;
  effect: string;
}

/** The catalogue's three parts for the capture, with the pose's numbers when the row carries them (the flag alone has none). */
export function naTzNotice(stat: NaTzStat | null | undefined): Notice {
  const top = stat?.top;
  const cause = copyCode('engines', NA_TZ_CAPTURE_FLAG, 'cause');
  if (
    top &&
    typeof top.min_distance_A === 'number' &&
    typeof top.atom === 'number' &&
    typeof stat?.pool === 'number' &&
    typeof stat.pool_near === 'number' &&
    typeof stat.near_A === 'number'
  ) {
    return {
      title: copyCode('engines', NA_TZ_CAPTURE_FLAG, 'title', { distance: formatDecimal(top.min_distance_A, 2), atom: top.atom }),
      cause,
      effect: copyCode('engines', NA_TZ_CAPTURE_FLAG, 'effect', { near: formatCount(stat.pool_near), pool: formatCount(stat.pool), reach: formatDecimal(stat.near_A, 1) }),
    };
  }
  return { title: copy('results.flag.na_tz_capture_generic'), cause, effect: copy('results.flag.na_tz_capture_effect_generic') };
}

export function NaTzCaptureFlag({ ligand, stat }: { ligand: string; stat: NaTzStat | null | undefined }) {
  const notice = naTzNotice(stat);
  return (
    <Popover
      label={copy('results.flag.na_tz_capture_popover')}
      trigger={
        <button type="button" className="rounded-1" aria-label={copy('results.flag.na_tz_capture_label', { ligand })}>
          <Tag>{copy('results.flag.na_tz_capture')}</Tag>
        </button>
      }
    >
      <div className="space-y-2" data-na-tz-notice="">
        <p className="font-[600] text-ink">{notice.title}</p>
        <p className="text-ink-2">{notice.cause}</p>
        <p className="text-ink-2">{notice.effect}</p>
        <p className="mono text-xs text-ink-3">{NA_TZ_CAPTURE_FLAG}</p>
      </div>
    </Popover>
  );
}
