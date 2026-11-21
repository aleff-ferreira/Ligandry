// The Doctor's check of the 3D view in this browser (UX_SPEC 7.2): it draws a protein-sized test scene for about thirty frames
// on a canvas nobody sees and reports what the browser says it draws with and how long a frame took. It runs here, in this
// browser, and nothing it measures is sent anywhere. The renderer is a lazy chunk, so a page that only offers the check does
// not carry it until the check runs.

export interface ViewerBrowserReport {
  /** The browser made a WebGL 2 context. */
  webgl2: boolean;
  /** What the browser says it draws with (empty when it does not say), and whether that name is a software rasteriser. */
  renderer: string;
  software: boolean;
  /** How many atoms the test scene has, how many frames were timed and the median time of one, in milliseconds. */
  atoms: number;
  frames: number;
  medianMs: number | null;
  /** Why the test drawing could not run, when it could not (the context exists but the drawing failed). */
  reason?: string;
}

export function measureViewerInBrowser(): Promise<ViewerBrowserReport> {
  return import('./benchmark').then((m) => m.measureViewer());
}
