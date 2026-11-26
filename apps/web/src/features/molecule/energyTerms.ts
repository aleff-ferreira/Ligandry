// The energy terms of a molecule's best pose (API_CONTRACT 9.4), as the Energy tab prints them.
//
// The tab read `energy_terms` from the molecule document, which only the fake API writes; the real server serves the terms from their own route,
// GET /api/runs/{id}/results/{ligand}/energy, as `{ available, terms: { intermolecular, vdw_hbond_desolv, electrostatic, internal, torsional, unbound },
// torsional_breakdown, score_with_term, score_without_term }`. So every real screen said "the engine wrote no energy breakdown" beside a DLG that
// holds one (found in the MMP-1 audit of 25 November 2026: for a charged ligand the electrostatic term is the first thing to read). This file
// turns the real answer into the rows the tab already knows how to draw; it computes nothing and never invents a term.
import type { EnergyDoc } from '../../shared/api';
import { copyCode, hasCopy } from '../../shared/messages';
import type { Figure as FigureDoc } from '../../shared/api';

export interface EnergyRow {
  term: string;
  value: FigureDoc;
}

/** The terms in the order a reader follows the score: what the receptor does, the ligand's own, then the two that turn it into the score. */
export const ENERGY_TERM_ORDER = ['intermolecular', 'vdw_hbond_desolv', 'electrostatic', 'internal', 'torsional', 'unbound'] as const;

const isFigure = (value: unknown): value is FigureDoc => Boolean(value) && typeof value === 'object' && 'state' in (value as object);

/** The rows of an available breakdown, in the reading order; an unknown term is kept at the end under its own id, a missing one is left out. */
export function energyRowsOf(doc: EnergyDoc | null | undefined): EnergyRow[] {
  if (!doc || doc.available !== true || !doc.terms) return [];
  const ids = [...ENERGY_TERM_ORDER.filter((id) => id in doc.terms!), ...Object.keys(doc.terms).filter((id) => !(ENERGY_TERM_ORDER as readonly string[]).includes(id))];
  return ids.flatMap((id) => {
    const value = doc.terms![id];
    if (!isFigure(value)) return [];
    return [{ term: hasCopy(`results.molecule.energy_term.${id}`) ? copyCode('results', 'molecule.energy_term', id) : id, value }];
  });
}

/** The server's own words for why there is no breakdown (GNINA writes none, say), or null when it gave none. */
export function energyReasonOf(doc: EnergyDoc | null | undefined): string | null {
  return doc && doc.available === false && typeof doc.reason === 'string' && doc.reason.trim() ? doc.reason.trim() : null;
}
