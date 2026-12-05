// Client-side engine applicability matrix helper (O9e): mirrors backend solvent-sensitivity rules
// so CampaignNewPage previews collapsed sequence-only / protein-only cells immediately before launch.

export interface TreatmentSpec {
  id: string;
  label: string;
  waters: 'remove' | 'keep' | 'selected';
  selected_waters: string[];
}

export interface ApplicabilityCell {
  cellId: string;
  treatmentId: string;
  treatmentLabel: string;
  engineId: string;
  active: boolean;
  deduplicatedTo: string | null;
  sensitivityMode: 'water_sensitive' | 'sequence_only' | 'protein_only' | 'not_used';
  rationale: string;
}

const SOLVENT_INSENSITIVE: Record<string, { mode: 'sequence_only' | 'protein_only' | 'not_used'; rationale: string }> = {
  boltz2: {
    mode: 'sequence_only',
    rationale: 'Boltz-2 reads polymer sequence only and ignores crystallographic waters; duplicate water treatments collapse.',
  },
  dynamicbind: {
    mode: 'protein_only',
    rationale: 'DynamicBind uses polymer heavy atoms only and strips solvent/cofactors; duplicate water treatments collapse.',
  },
  cellgemma: {
    mode: 'not_used',
    rationale: 'CellGemma predicts a cell\'s response from the molecule\'s SMILES and never reads the protein or its waters; duplicate water treatments collapse.',
  },
};

export function computeApplicabilityMatrix(
  treatments: ReadonlyArray<TreatmentSpec>,
  engines: ReadonlyArray<string>,
): ApplicabilityCell[] {
  const firstByEngine = new Map<string, string>();
  const out: ApplicabilityCell[] = [];
  for (const t of treatments) {
    for (const eid of engines) {
      const cellId = `${t.id}__${eid}`;
      const ins = SOLVENT_INSENSITIVE[eid];
      if (ins) {
        const first = firstByEngine.get(eid);
        if (first) {
          out.push({
            cellId,
            treatmentId: t.id,
            treatmentLabel: t.label || t.id,
            engineId: eid,
            active: false,
            deduplicatedTo: first,
            sensitivityMode: ins.mode,
            rationale: ins.rationale,
          });
          continue;
        }
        firstByEngine.set(eid, cellId);
        out.push({
          cellId,
          treatmentId: t.id,
          treatmentLabel: t.label || t.id,
          engineId: eid,
          active: true,
          deduplicatedTo: null,
          sensitivityMode: ins.mode,
          rationale: ins.rationale,
        });
      } else {
        out.push({
          cellId,
          treatmentId: t.id,
          treatmentLabel: t.label || t.id,
          engineId: eid,
          active: true,
          deduplicatedTo: null,
          sensitivityMode: 'water_sensitive',
          rationale: 'Coordinate-based docking engine; distinct water treatment runs separately.',
        });
      }
    }
  }
  return out;
}
