// Every state of UX_SPEC 3.7, S00 to S47, keyed by id: the installer matrix (13.4) of the install screens.
import type { StateSpec } from './state-spec';
import { checkStates } from './states-check';
import { installStates } from './states-install';

export const STATES: Record<string, StateSpec> = Object.fromEntries([...checkStates, ...installStates].map((s) => [s.id, s]));
export const STATE_IDS = Array.from({ length: 48 }, (_, i) => `S${String(i).padStart(2, '0')}`);
