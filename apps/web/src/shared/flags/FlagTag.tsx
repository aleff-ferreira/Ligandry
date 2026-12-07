// A flag of a result, as the Results table and the molecule page both show it (UX_SPEC 6.2, 6.4): its words with the code as the tooltip, a code nobody has
// worded as the code, and the NA-TZ capture as the button that explains it. One place, so the two pages never word a flag differently.
import { Tag } from '../ui';
import { NA_TZ_CAPTURE_FLAG, NaTzCaptureFlag, type NaTzStat } from './NaTzFlag';
import { flagLabel } from './flagLabel';

export interface FlagTagProps {
  code: string;
  /** The molecule the flag is on: the NA-TZ button names it. */
  ligand: string;
  /** The NA-TZ reading of the molecule, for the numbers in the explanation of the capture. */
  naTz?: NaTzStat | null;
  tone?: 'neutral' | 'strong';
}

export function FlagTag({ code, ligand, naTz, tone }: FlagTagProps) {
  if (code === NA_TZ_CAPTURE_FLAG) return <NaTzCaptureFlag ligand={ligand} stat={naTz} tone={tone} />;
  const label = flagLabel(code);
  return <Tag tone={tone}>{label ? <span title={code}>{label}</span> : <span className="mono">{code}</span>}</Tag>;
}
