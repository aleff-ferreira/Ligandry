// UI state the shell and the features share (UX_SPEC 1.4, 10.5): theme, layout, density, motion, contrast, text size,
// single-key shortcuts, "show provenance everywhere", collapsed panels. Persisted in localStorage as a per-viewer
// convenience (every access in try/catch); the server copy in GET/PUT /api/settings is the record (7.4), applied on load.
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { createSafeStorage } from '../lib';

export type Theme = 'auto' | 'dark' | 'light';
export type Layout = 'guided' | 'workbench';
export type Density = 'comfortable' | 'compact';
export type Motion = 'auto' | 'reduce';
export type HomeKind = 'next_step' | 'bridge';

export interface Appearance {
  theme: Theme;
  layout: Layout;
  home: HomeKind;
  density: Density;
  motion: Motion;
  text_size_pct: number;
  patterns: boolean;
  more_contrast: boolean;
  single_key_shortcuts: boolean;
}

export const DEFAULT_APPEARANCE: Appearance = {
  theme: 'auto',
  layout: 'guided',
  home: 'next_step',
  density: 'comfortable',
  motion: 'auto',
  text_size_pct: 100,
  patterns: false,
  more_contrast: false,
  single_key_shortcuts: true,
};

export interface UiState {
  appearance: Appearance;
  /** `Show provenance everywhere` (8.12, palette). */
  showProvenance: boolean;
  expertControls: boolean;
  railCollapsed: boolean;
  marginOpen: boolean;
  inspectorOpen: boolean;
  /** Set once the server copy was read; later changes are written through PUT /api/settings. */
  serverSynced: boolean;
  setAppearance: (patch: Partial<Appearance>) => void;
  setShowProvenance: (on: boolean) => void;
  setExpertControls: (on: boolean) => void;
  toggleRail: () => void;
  toggleMargin: () => void;
  toggleInspector: () => void;
  setInspectorOpen: (open: boolean) => void;
  markServerSynced: () => void;
}

/** The slice that survives a reload: per-viewer conveniences only (10.5). */
export type PersistedUi = Pick<UiState, 'appearance' | 'showProvenance' | 'expertControls' | 'railCollapsed' | 'marginOpen' | 'inspectorOpen'>;

export const useUiStore = create<UiState>()(
  persist<UiState, [], [], PersistedUi>(
    (set) => ({
      appearance: DEFAULT_APPEARANCE,
      showProvenance: false,
      expertControls: false,
      railCollapsed: false,
      marginOpen: true,
      inspectorOpen: true,
      serverSynced: false,
      setAppearance: (patch) => set((s) => ({ appearance: { ...s.appearance, ...patch } })),
      setShowProvenance: (on) => set({ showProvenance: on }),
      setExpertControls: (on) => set({ expertControls: on }),
      toggleRail: () => set((s) => ({ railCollapsed: !s.railCollapsed })),
      toggleMargin: () => set((s) => ({ marginOpen: !s.marginOpen })),
      toggleInspector: () => set((s) => ({ inspectorOpen: !s.inspectorOpen })),
      setInspectorOpen: (open) => set({ inspectorOpen: open }),
      markServerSynced: () => set({ serverSynced: true }),
    }),
    {
      name: 'ligandry.ui',
      version: 1,
      storage: {
        getItem: (name) => {
          const raw = createSafeStorage('local').getItem(name);
          if (!raw) return null;
          try {
            return JSON.parse(raw) as never;
          } catch {
            return null;
          }
        },
        setItem: (name, value) => createSafeStorage('local').setItem(name, JSON.stringify(value)),
        removeItem: (name) => createSafeStorage('local').removeItem(name),
      },
      partialize: (s) => ({ appearance: s.appearance, showProvenance: s.showProvenance, expertControls: s.expertControls, railCollapsed: s.railCollapsed, marginOpen: s.marginOpen, inspectorOpen: s.inspectorOpen }),
    },
  ),
);

/** Writes the appearance to `<html>` as the data attributes the stylesheet reads (8.2, 8.7, 8.8, 8.2 rule 6). */
export function applyAppearance(a: Appearance): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  if (a.theme === 'auto') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', a.theme);
  root.setAttribute('data-layout', a.layout);
  root.setAttribute('data-density', a.density);
  if (a.motion === 'reduce') root.setAttribute('data-motion', 'reduce');
  else root.removeAttribute('data-motion');
  if (a.more_contrast) root.setAttribute('data-contrast', 'more');
  else root.removeAttribute('data-contrast');
  root.style.setProperty('--text-scale', String(a.text_size_pct / 100));
}

/** The effective theme after `auto` follows the browser (dark when it expresses no preference, 1.4). */
export function effectiveTheme(theme: Theme): 'dark' | 'light' {
  if (theme !== 'auto') return theme;
  if (typeof window === 'undefined' || !window.matchMedia) return 'dark';
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

/** Whether motion is reduced right now: the user setting overrides the system in either direction (8.8). */
export function reducedMotion(motion: Motion): boolean {
  if (motion === 'reduce') return true;
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
