// The public surface of the plan module (UX_SPEC 10.3, owner W6): the frame every step of the new-screen journey renders
// inside, the hooks that read and edit the one draft and the Plan computed for it, and the pieces that present them.
export { StepFrame, stepLabel, stepNames, type StepFrameProps } from './StepFrame';
export { adoptPlan, useDraft, usePlan, useWizard, useDecisionActions, useConflict, useHistory, answerChange, fixChange, fixMeta, receptorChoicesOf, type DecisionActions, type DraftApi, type HistoryApi, type PlanApi, type PlanPhaseWord } from './hooks';
export { inversePatch, type HistoryEntry, type PatchMeta } from './history';
export { wizard, WizardStore, apiTransport, WIZARD_TIMING, type DraftChange, type DraftSync, type DraftTransport, type HistorySummary, type PlanPhase, type SavePhase, type WizardState } from './store';
export { Sentence, type SentenceProps } from './Sentence';
export { DecisionCard, type DecisionCardProps } from './DecisionCard';
export { DecisionInbox, focusFirstDecision, INBOX_EXPANDED, type DecisionInboxProps } from './DecisionInbox';
export { NoticeRow, type NoticeRowProps } from '../notices';
export { NaTzReview, type NaTzReviewProps } from './NaTzReview';
export { NaTzPanel } from './NaTzPanel';
export { RETYPE_UNDO, hasRetypeAnswer, retypeState, retypeText, type RetypeState } from './natz';
export { naTzPlan, type NaTzState } from './natzFixture';
export { unexplainedDisabledControls } from './a11y';
export { Disclosure, type DisclosureProps } from './Disclosure';
export { Policy, POLICY_ANSWERS, POLICY_CLASSES, policyAnswerLabel, policyAppliedText, policyClassLabel, type PolicyClass, type PolicyProps } from './Policy';
export { PoliciesEditor } from './PoliciesEditor';
export { PriceTag, QuantityFigure, durationText, type PriceTagProps, type QuantityFigureProps } from './PriceTag';
export { WhyNot, type WhyNotProps } from './WhyNot';
export { SoftLink } from './SoftLink';
export { ChangesTray, useSettingChanges } from './ChangesTray';
export { LivePreview } from './LivePreview';
export { ValueCompare, WhatIfCompare, compareEstimates, useFlexibilityDefaults, useFlexibilityDefaultsFor, useWhatIf, type CompareRow, type ValueCompareProps, type WhatIfCompareProps } from './WhatIf';
export { collectChanges, composeResets, defaultDecimals, defaultText, flexDefaultOf, flexLabelText, flexValueText, formatSettingValue, isDefaultValue, settingMeta, changeLabel, defaultPresetOf, type SettingChange, type ChangeSources, type ValueFormat } from './changes';
export { makeDefaults, useDefaults, type Defaults, type DefaultsScope, type DefaultsStatus } from './defaults';
export { useGo } from './useGo';
export { useEngineNames } from './useEngineNames';
export type { Decision, DecisionOption } from './decisionTypes';
export {
  FRAME_STEPS,
  READINESS_STEPS,
  SCREEN_ID,
  answeredDecisions,
  asSentence,
  firstIncompleteStep,
  focusPlanField,
  groupNotices,
  headsUpsOf,
  infosOf,
  isOpen,
  needsYouCount,
  neighbour,
  openDecisions,
  planField,
  problemsOf,
  readEffectiveParams,
  sentenceText,
  stepHref,
  stepStates,
  textOrCopy,
  type EffectiveEntry,
  type EffectiveParam,
  type NoticeGroup,
  type PlanEngine,
  type PlanFlexibility,
  type Readiness,
  type SentenceToken,
  type StepId,
  type StepState,
  type StepStatus,
  type WizardStepId,
} from './model';
export { applyCustom, applyPreset, canSelectEngine, editAllEngines, editEngine, isUsed, type DraftEngine } from './engineEdits';
export { applyJsonPatch, applyMergePatch, composePatches, deepEqual, diffLeaves, jsonPatchAsChange, type LeafChange, type PatchOp, type Plain } from './patch';
export * as planFixtures from './fixtures';
export { normalizeReceptor, targetDecisionsOf, type NormalizedChain, type NormalizedHetero, type NormalizedReceptor } from './receptor';
export { restoreLabel, applyReceptorChoices, clearReceptorEdits, describeChoices, inverseChoices, patchReceptorChoices, recordReceptorEdit, useReceptorEdits, type DescribedChange, type ReceptorEdit } from './receptorChoices';
