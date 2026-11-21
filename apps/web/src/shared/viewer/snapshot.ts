// The pure part of saving an image of the view: the pixel size of each variant, getting transparency out of two renders,
// and flipping what the GPU hands back. The drawing itself is the renderer's (gl/renderer.ts) and the file is the
// browser's; everything here is arithmetic on pixels and is tested without either.

export type SnapshotVariant = 'theme' | 'transparent' | 'white' | 'publication';

/** An image never needs more than this many pixels along an edge; beyond it a file is large and a GPU may refuse the target. */
export const MAX_IMAGE_EDGE = 4096;
const PUBLICATION_RATIO = 2;

/**
 * The pixel ratio of the publication image: twice the screen's CSS pixels, but never past `maxEdge` along the longer side,
 * nor past what the GPU allows (`gpuLimit`, its largest render target), and never below one.
 */
export function publicationRatio(cssWidth: number, cssHeight: number, gpuLimit: number, maxEdge = MAX_IMAGE_EDGE): number {
  const longest = Math.max(1, cssWidth, cssHeight);
  const ceiling = Math.min(maxEdge, Math.max(1, gpuLimit)) / longest;
  return Math.max(1, Math.min(PUBLICATION_RATIO, ceiling));
}

/** Rows of an RGBA image from the bottom up (what `readPixels` returns) to the top down (what an image file holds). */
export function flipRows(pixels: Uint8Array, width: number, height: number): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(pixels.length);
  const row = width * 4;
  for (let y = 0; y < height; y += 1) out.set(pixels.subarray((height - 1 - y) * row, (height - y) * row), y * row);
  return out;
}

/**
 * The same pixels with every alpha at full. An image drawn over a background of its own is opaque; the alpha a GPU leaves in
 * the antialiased edges of a multisampled target (the fragment's own, where only some samples were covered) is not coverage
 * of the picture and must not reach the file, or a pale halo shows when it is placed on a coloured page.
 */
export function withFullAlpha(pixels: Uint8ClampedArray<ArrayBuffer>): Uint8ClampedArray<ArrayBuffer> {
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  return pixels;
}

/**
 * Transparency by difference matting. The same view is drawn over white and over black; a pixel that is the same in both is
 * fully opaque, one that differs by the whole range is fully transparent, and in between the difference is the coverage. That
 * handles antialiased edges, the faint faces of the box and depth cueing (which fades toward the background) without the
 * renderer knowing it is making a cut-out. The colour is the black render divided by the coverage (straight alpha).
 */
export function matteOverWhiteAndBlack(overWhite: Uint8ClampedArray, overBlack: Uint8ClampedArray): Uint8ClampedArray<ArrayBuffer> {
  const out = new Uint8ClampedArray(overBlack.length);
  for (let i = 0; i < overBlack.length; i += 4) {
    const spread = (overWhite[i]! - overBlack[i]! + (overWhite[i + 1]! - overBlack[i + 1]!) + (overWhite[i + 2]! - overBlack[i + 2]!)) / (3 * 255);
    const alpha = Math.min(1, Math.max(0, 1 - spread));
    if (alpha < 1 / 255) continue;
    out[i] = Math.min(255, Math.round(overBlack[i]! / alpha));
    out[i + 1] = Math.min(255, Math.round(overBlack[i + 1]! / alpha));
    out[i + 2] = Math.min(255, Math.round(overBlack[i + 2]! / alpha));
    out[i + 3] = Math.round(alpha * 255);
  }
  return out;
}

export const SNAPSHOT_FILE: Record<SnapshotVariant, string> = {
  theme: 'ligandry-3d-view.png',
  transparent: 'ligandry-3d-view-transparent.png',
  white: 'ligandry-3d-view-white.png',
  publication: 'ligandry-3d-view-publication.png',
};

/** Where and how large the publication image's scale bar is, in image pixels, for a bar of `barPx` screen pixels. */
export function scaleBarBox(imageHeight: number, ratio: number, barPx: number): { x: number; y: number; length: number; tick: number; font: number; stroke: number; labelY: number } {
  const margin = 18 * ratio;
  return {
    x: margin,
    y: imageHeight - margin,
    length: barPx * ratio,
    tick: 5 * ratio,
    font: 13 * ratio,
    stroke: 1.6 * ratio,
    labelY: imageHeight - margin - 9 * ratio,
  };
}
