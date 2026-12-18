// Capability flags (UX_SPEC 11.5, 0.6): every feature whose backend does not exist yet sits behind one. A false flag
// renders the control disabled with a visible reason, never hidden and never fake. The flags come from GET /api/system.
import { createContext, useContext, type ReactNode } from 'react';
import { copy } from '../messages';

export type FeatureFlags = Record<string, boolean>;

/** Every flag of 11.5, in the contract's order; a flag absent from the server document reads false. */
export const FLAG_NAMES = [
  'session_token',
  'plan_api',
  'install_api',
  'samples',
  'receptor_upload',
  'receptor_keep_hetero',
  'receptor_flex',
  'box_suggest',
  'box_drag',
  'pocket_scan',
  'redock_check',
  'depictions',
  'csv_gz_intake',
  'flex_audit',
  'streaming_audit',
  'bond_freeze',
  'fixed_shape_mode',
  'limits_probe',
  'engine_progress_per_ligand',
  'stop_keeps_partial',
  'replicate_runs',
  'typed_contacts',
  'pose_serving',
  'pose_validity',
  'receipts',
  'consensus_custom',
  'export_jobs',
  'offline_bundle',
  'remote_backends',
  'cabs_flex',
  'cabs_peptide',
  'cabs_dock',
] as const;
export type FlagName = (typeof FLAG_NAMES)[number];

interface CapabilitiesValue {
  flags: FeatureFlags;
  /** False until GET /api/system answered; a gate then shows its loading state instead of a false reason. */
  loaded: boolean;
}

const CapabilitiesContext = createContext<CapabilitiesValue>({ flags: {}, loaded: false });

export function CapabilitiesProvider({ flags, loaded, children }: { flags: FeatureFlags; loaded: boolean; children: ReactNode }) {
  return <CapabilitiesContext.Provider value={{ flags, loaded }}>{children}</CapabilitiesContext.Provider>;
}

export function useCapabilities(): CapabilitiesValue {
  return useContext(CapabilitiesContext);
}

/** `[enabled, reason]`: the reason is the text a disabled control shows when the flag is false (`Not available yet in this version`). */
export function useFeature(flag: FlagName): { enabled: boolean; reason: string | undefined; loaded: boolean } {
  const { flags, loaded } = useCapabilities();
  const enabled = flags[flag] === true;
  return { enabled, reason: enabled ? undefined : copy('ui.state.gated'), loaded };
}
