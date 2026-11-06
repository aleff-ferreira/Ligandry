// The documents the chemistry components render (API_CONTRACT 2.6, 2.7, 7.4 to 7.7). Every type is the generated
// contract type: nothing here is a second description of the server's documents. The components compute no count, no
// limit and no flag (U1); they print what these documents carry.
import type { Schemas } from '../api';

export type FlexAudit = Schemas['FlexAudit'];
export type AuditBond = Schemas['AuditBond'];
export type AuditCounts = Schemas['AuditCounts'];
export type AuditFlag = Schemas['AuditFlag'];
export type AuditFlagCode = Schemas['AuditFlagCode'];
export type BondReason = Schemas['BondReason'];
export type Drawing = Schemas['Drawing'];
export type FlexSummary = Schemas['FlexSummary'];
export type FlexibilityOptions = Schemas['FlexibilityOptions'];
export type FlexibilityOptionsPatch = Schemas['FlexibilityOptionsPatch'];
export type FreezeRule = Schemas['FreezeRule'];
export type LigandFlexOverride = Schemas['LigandFlexOverride'];
export type WhatIf = Schemas['WhatIf'];
export type WhatIfIn = Schemas['WhatIfIn'];
export type Ack = Schemas['Ack'];
export type SentenceToken = Schemas['SentenceToken'];
export type Limits = Schemas['Limits'];
export type QualityBands = Schemas['QualityBands'];

export type BondState = AuditBond['state'];
export type DrawingBond = Drawing['bonds'][number];
export type DrawingAtom = Drawing['atoms'][number];

/** A bond is addressed by its two atom indices, smaller first, so the list and the drawing agree on one key. */
export type BondKey = string;

export function bondKey(a: number, b: number): BondKey {
  return a <= b ? `${a}-${b}` : `${b}-${a}`;
}

/** What a person can ask the audit panel to change. The owner of the draft turns each into a draft patch. */
export type AuditChange =
  | { kind: 'freeze_bond'; bond: AuditBond }
  | { kind: 'unfreeze_bond'; bond: AuditBond }
  | { kind: 'freeze_like'; bond: AuditBond }
  | { kind: 'option'; option: string; value: string | boolean; bond?: AuditBond };

/** The state the BondList filter chips switch between. */
export type BondFilter = 'all' | BondState;

export type RulePreview = Schemas['RulePreviewOut'];
export type JobRef = Schemas['JobRef'];
