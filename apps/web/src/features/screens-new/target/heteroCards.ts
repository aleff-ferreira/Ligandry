// The cards of "Other non-protein groups" (UX_SPEC 4.1, AC-NEW.TARGET-01).
import type { NormalizedHetero } from './model';

export interface HeteroCard {
  /** The residue name: the unit of the choice. */
  key: string;
  /** The first entry of the receptor for this name: its role, its words about the engines. */
  item: NormalizedHetero;
  /** The chains the name was found in, in the receptor's order. */
  chains: string[];
  /** How many of it, in all of them. */
  count: number;
  choice: 'keep' | 'remove' | null;
  /** The open Decision, while there is one (the receptor names none once it is answered). */
  decisionId: string | null;
}

/**
 * One card for each residue name. The receptor lists an entry for each name and chain, but Keep and Remove (`choices.hetero`) and the Decision
 * (`hetero_group:<name>`) are for the name: cards of the same name in two chains would flip together and look as if they could be answered apart (F162).
 */
export function heteroCards(items: readonly NormalizedHetero[]): HeteroCard[] {
  const cards = new Map<string, HeteroCard>();
  for (const h of items) {
    const card = cards.get(h.key);
    if (!card) {
      cards.set(h.key, { key: h.key, item: h, chains: h.chain ? [h.chain] : [], count: h.count, choice: h.choice, decisionId: h.decisionId });
      continue;
    }
    card.count += h.count;
    if (h.chain && !card.chains.includes(h.chain)) card.chains.push(h.chain);
    card.choice = card.choice ?? h.choice;
    card.decisionId = card.decisionId ?? h.decisionId;
  }
  return [...cards.values()];
}
