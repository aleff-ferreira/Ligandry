// The shapes the system components share. They come from the generated contract (packages/api-client), never from a
// hand-typed copy, so a contract change breaks the build here first.
import type { Schemas } from '../api';

export type PreflightCheck = Schemas['PreflightCheck'];
export type PreflightDoc = Schemas['PreflightDoc'];
export type SystemStep = Schemas['SystemStep'];
export type SystemFix = Schemas['Fix'];
export type InstallState = Schemas['InstallState'];
export type InstallComponentState = Schemas['InstallComponentState'];
export type InstallPlan = Schemas['InstallPlan'];
export type InstallPlanComponent = Schemas['InstallPlanComponent'];
export type InstallPlanStep = Schemas['InstallPlanStep'];
export type SmokeTest = Schemas['SmokeTest'];
export type Limits = Schemas['Limits'];
export type ComponentDoc = Schemas['ComponentDoc'];
export type ComponentState = Schemas['ComponentState'];
export type StorageDoc = Schemas['StorageDoc'];
export type DevicesDoc = Schemas['DevicesDoc'];
export type GpuInfo = Schemas['GpuInfo'];
export type SystemEvidence = Schemas['Evidence'];
export type SystemRange = Schemas['Range'];
export type JobRef = Schemas['JobRef'];
export type SystemJob = Schemas['Job'];
export type DoctorReport = Schemas['DoctorReport'];
export type DoctorRow = DoctorReport['rows'][number];
export type RemovePreview = Schemas['RemovePreview'];
export type RepairPreview = Schemas['RepairPreview'];
export type StorageCleanPreview = Schemas['StorageCleanPreview'];
export type ProfileDoc = Schemas['ProfileDoc'];
