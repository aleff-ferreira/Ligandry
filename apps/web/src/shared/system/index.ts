// The public surface of the system components (UX_SPEC 10.3, 8.13): what Setup, Engines and Doctor show about this
// computer and what was installed on it. Owner: W3. Other streams import this folder and nothing deeper.
export { PreflightRow, CHECK_KIND, checkWord, type PreflightRowProps, type PreflightRowData } from './PreflightRow';
export { SystemStepCard, type SystemStepCardProps } from './SystemStepCard';
export { InstallStepRow, COMPONENT_KIND, componentWord, phaseText, stepFraction, type InstallStepRowProps } from './InstallStepRow';
export { CommandPreview, type CommandPreviewProps } from './CommandPreview';
export { LogViewer, type LogViewerProps, type LogLine } from './LogViewer';
export { ComponentCard, cardPlan, cardWord, type ComponentCardProps, type CardAction, type CardPlan, type CardPlanOptions } from './ComponentCard';
export { DeviceCard, type DeviceCardProps } from './DeviceCard';
export { StorageBar, categoryName, type StorageBarProps } from './StorageBar';
export { SupportReportPreview, type SupportReportPreviewProps } from './SupportReportPreview';
export { SupportReportDialog } from './SupportReportDialog';
export { StorageCleanDialog, type StorageCleanDialogProps } from './StorageCleanDialog';
export { ToolOutput } from './ToolOutput';
export { CommandBlock, type CommandBlockProps } from './CommandBlock';
export { StateCard, type StateCardProps } from './StateCard';
export { Measure, type MeasureProps, type MeasureKind } from './Measure';
export { installText, hasInstallState, paramsFrom } from './text';
export { saveTextFile } from './download';
export { WRAP_LABELS } from './wrapping';
export { fillNodes } from './fillNodes';
export { redactLine, redactLines, homeToTilde, REDACTED } from './redact';
export { buildSupportReport, supportReport, hostLines, type SupportReportInput, type ReportCheck } from './report';
export { storageQuery } from './queries';
export { asSystemStep, normalizePreflight, normalizePlan, normalizeInstall, normalizeDoctor, normalizeProfiles } from './tolerant';
export { useJobRun, useDoctorRun, jobFailure, type JobRun, type JobStatus, type DoctorRun } from './jobs';
export type * from './types';
export {
  EMPTY_SELECTION,
  EMPTY_RECORD,
  getSelection,
  updateSelection,
  resetSelection,
  useSetupSelection,
  planBody,
  withId,
  withoutId,
  toggleSelection,
  applySelectionPatch,
  readRecord,
  writeRecord,
  type SetupSelection,
  type SetupRecord,
  type SelectionPatch,
} from './setupSelection';
