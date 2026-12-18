// Shell slots a feature fills from its page (UX_SPEC 2.2): the breadcrumb, the margin notes (About this step,
// Ligandry noticed, If you are unsure), the Inspector content, the run banner, and the page's primary action for
// Ctrl+Enter. Features never import the shell; they set these through hooks and the shell renders them.
import { useEffect, type ReactNode } from 'react';
import { create } from 'zustand';

export interface Crumb {
  label: string;
  href?: string;
  state?: string;
}

export interface MarginNotes {
  /** At most two sentences and 220 characters (9.4): the length lint is in test/catalogue.test.ts. */
  about?: string;
  /** Live facts from the Plan; each links to the control it concerns. */
  noticed?: { id: string; text: string; href?: string; onFocus?: () => void }[];
  /** A recommended value with a Use-this button; never prose only. */
  unsure?: { text: string; useThisLabel?: string; onUseThis: () => void } | null;
}

export interface RunBannerFacts {
  protein: string;
  molecules: string;
  seed: string;
  skipped: string | null;
  policies: string[];
  plan_short: string;
  stamp: 'rigid_body' | null;
  engine_changes: string[];
  ledgerHref?: string;
}

interface ShellSlotsState {
  breadcrumb: Crumb[];
  marginNotes: MarginNotes | null;
  inspector: ReactNode | null;
  runBanner: RunBannerFacts | null;
  primaryAction: (() => void) | null;
  /** The page's search or filter box, for `/` (2.7). */
  searchFocus: (() => void) | null;
  /** Who is signed in on the hosted workstation (the gateway's session), set by the hosted feature once it has asked; null on a local build and until then. */
  hosted: { operator: boolean; pending: number; placement?: boolean; approval?: boolean } | null;
  set: (patch: Partial<Omit<ShellSlotsState, 'set'>>) => void;
}

export const useShellSlots = create<ShellSlotsState>()((set) => ({
  breadcrumb: [],
  marginNotes: null,
  inspector: null,
  runBanner: null,
  primaryAction: null,
  searchFocus: null,
  hosted: null,
  set: (patch) => set(patch),
}));

/** Sets the breadcrumb for the lifetime of the page. */
export function useBreadcrumb(crumbs: Crumb[]): void {
  const set = useShellSlots((s) => s.set);
  const key = JSON.stringify(crumbs);
  useEffect(() => {
    set({ breadcrumb: JSON.parse(key) as Crumb[] });
    return () => set({ breadcrumb: [] });
  }, [key, set]);
}

export function useMarginNotes(notes: MarginNotes | null): void {
  const set = useShellSlots((s) => s.set);
  useEffect(() => {
    set({ marginNotes: notes });
    return () => set({ marginNotes: null });
  }, [notes, set]);
}

export function useInspector(content: ReactNode | null): void {
  const set = useShellSlots((s) => s.set);
  useEffect(() => {
    set({ inspector: content });
    return () => set({ inspector: null });
  }, [content, set]);
}

export function useRunBanner(facts: RunBannerFacts | null): void {
  const set = useShellSlots((s) => s.set);
  useEffect(() => {
    set({ runBanner: facts });
    return () => set({ runBanner: null });
  }, [facts, set]);
}

/** The page's primary action (Continue, Start) for Ctrl+Enter (2.7). */
export function usePrimaryAction(action: (() => void) | null): void {
  const set = useShellSlots((s) => s.set);
  useEffect(() => {
    set({ primaryAction: action });
    return () => set({ primaryAction: null });
  }, [action, set]);
}

/** The page's search box, focused by `/` (2.7). */
export function useSearchFocus(focus: (() => void) | null): void {
  const set = useShellSlots((s) => s.set);
  useEffect(() => {
    set({ searchFocus: focus });
    return () => set({ searchFocus: null });
  }, [focus, set]);
}
