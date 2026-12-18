// The motion of a target as its page shows it: the latest finished flexibility study's fluctuation per residue, and how the residues of the selected pocket compare with
// the protein as a whole. The numbers are the study's; this only reads them. The residues of a pocket are found in the target's own file, which the 3D view draws.
import type { CabsResult } from '../../shared/api';
import { quantile } from '../../shared/lib';
import { parseStructure } from '../../shared/viewer';

export interface MotionSummary {
  /** The fluctuation of each residue in angstroms, in chain order; residues the study gave none for are left out. */
  values: number[];
  median: number;
  max: number;
  /** The residues of the selected pocket that the study measured: how many, and their median. Null when no pocket is selected or none of its residues was measured. */
  pocket: { count: number; median: number } | null;
}

/** `pocketLabels` are the residues of the pocket as the study labels them (`A24`), or null when no pocket is selected. */
export function motionOf(result: CabsResult, pocketLabels: readonly string[] | null): MotionSummary {
  const measured = result.residues.filter((r) => r.rmsf_A !== null && Number.isFinite(r.rmsf_A));
  const values = measured.map((r) => r.rmsf_A as number);
  const inPocket = pocketLabels ? new Set(pocketLabels) : null;
  const pocketValues = inPocket ? measured.filter((r) => inPocket.has(r.label)).map((r) => r.rmsf_A as number) : [];
  return {
    values,
    median: quantile(values, 0.5) ?? 0,
    max: values.length ? Math.max(...values) : 0,
    pocket: pocketValues.length > 0 ? { count: pocketValues.length, median: quantile(pocketValues, 0.5) ?? 0 } : null,
  };
}

/** The residues that have an atom inside the box, named as the CABS-flex result names them (`A24`: the chain, the number and the insertion code). */
export function labelsInBox(structureText: string, box: { center: readonly number[]; size: readonly number[] }): string[] {
  const s = parseStructure(structureText);
  const out: string[] = [];
  for (const r of s.residues) {
    if (r.hetero) continue;
    let inside = false;
    for (let a = r.start; a < r.end && !inside; a += 1) {
      inside = [0, 1, 2].every((k) => Math.abs(s.xyz[3 * a + k]! - box.center[k]!) <= box.size[k]! / 2);
    }
    if (inside) out.push(`${r.chain}${r.seq}${r.icode}`);
  }
  return out;
}
