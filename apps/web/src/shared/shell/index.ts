// The shell's contract with the features (UX_SPEC 10.3): stores, slots and the capability flags. Features import this,
// never `app/`. Owner: W1.
export { useUiStore, applyAppearance, effectiveTheme, reducedMotion, DEFAULT_APPEARANCE, type Appearance, type Theme, type Layout, type Density, type Motion, type HomeKind, type UiState } from './store';
export { useShellSlots, useBreadcrumb, useMarginNotes, useInspector, useRunBanner, usePrimaryAction, useSearchFocus, type Crumb, type MarginNotes, type RunBannerFacts } from './slots';
export { CapabilitiesProvider, useCapabilities, useFeature, FLAG_NAMES, type FeatureFlags, type FlagName } from './capabilities';
export { usePageShortcut, keyboardMap } from './shortcuts';
export { useFixRunner, type FixResult } from './fixes';
export { useAppearanceWriter } from './settings';
export type { PersistedUi } from './store';
export { applyEffects, effectsFromAddress, type Effects, type EffectsEnv } from './effects';
