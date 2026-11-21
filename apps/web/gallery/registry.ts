// The gallery registry (UX_SPEC 8.13, 13.5): every component ships here with all its states, in both themes and both
// densities, and those cells are the visual-regression baseline. An entry is data, so Playwright can address one cell
// by its id (`/__gallery?entry=Button&theme=light&density=compact`) and take exactly one screenshot of it.
import type { ReactNode } from 'react';

export interface GalleryState {
  /** Short state name, used in the screenshot file name: default, hover, focus, pressed, disabled, loading, error... */
  name: string;
  node: ReactNode;
  /** A state that only exists under reduced motion (the twins of 8.8). */
  reducedMotionTwin?: boolean;
}

export interface GalleryEntry {
  /** The component name of the inventory in 8.13. */
  id: string;
  /** Which row of 8.13 it belongs to. */
  group: 'Actions' | 'Inputs' | 'Guidance' | 'Feedback' | 'Overlays' | 'Navigation' | 'Data' | 'Setup and system' | 'Identity';
  /** The owning stream (8.13). */
  owner: string;
  /** One line: what the component is for and the rule it carries. */
  notes: string;
  states: GalleryState[];
}

export const THEMES = ['dark', 'light'] as const;
export const DENSITIES = ['comfortable', 'compact'] as const;
export type Theme = (typeof THEMES)[number];
export type Density = (typeof DENSITIES)[number];
