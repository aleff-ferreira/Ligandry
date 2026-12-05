// The words for a flag of a result row (UX_SPEC 6.2): the table says what a flag means, the code stays as a tooltip and in the
// Record. A code this page has no words for is returned as null and shown as the code it is.
import { copy } from '../../shared/messages';

export function flagLabel(code: string): string | null {
  switch (code) {
    case 'SUPPLIED_FILE_UNAUDITED':
      return copy('results.flag.supplied_torsions');
    case 'RIGID_BODY':
      return copy('results.flag.rigid_body');
    case 'ENGINE_DISAGREES':
      return copy('results.flag.engine_disagrees');
    case 'FROZEN_MOVED':
      return copy('results.flag.frozen_moved');
    case 'OVER_LIMIT':
      return copy('results.flag.over_limit');
    case 'PREP_FAILED':
      return copy('results.flag.prep_failed');
    case 'ADG-NA-TZ-CAPTURE':
      return copy('results.flag.na_tz_capture');
    default:
      return null;
  }
}
