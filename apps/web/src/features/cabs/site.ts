// The binding-site hint of a docking: the residues of a saved pocket, found by which residues of the target have an atom inside the pocket's box. The server wants
// them as `number:chain`; this reads the target's own file, the one the 3D view shows, so the residues named are the residues drawn.
import { parseStructure } from '../../shared/viewer';

export interface SiteBox {
  center: readonly number[];
  size: readonly number[];
}

/** The residues of the chains in `chains` (all chains when empty) that have an atom inside the box, as `number:chain`, in file order. */
export function residuesInBox(structureText: string, box: SiteBox, chains: readonly string[] = []): string[] {
  const s = parseStructure(structureText);
  const out: string[] = [];
  for (const r of s.residues) {
    if (r.hetero || (chains.length > 0 && !chains.includes(r.chain))) continue;
    let inside = false;
    for (let a = r.start; a < r.end && !inside; a += 1) {
      inside = [0, 1, 2].every((k) => Math.abs(s.xyz[3 * a + k]! - box.center[k]!) <= box.size[k]! / 2);
    }
    if (inside) out.push(`${r.seq}${r.icode}:${r.chain}`);
  }
  return out;
}

