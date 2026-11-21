// Saving an image: the sizes, the row order and the transparency arithmetic.
import { describe, expect, it } from 'vitest';
import { flipRows, matteOverWhiteAndBlack, MAX_IMAGE_EDGE, publicationRatio, scaleBarBox, SNAPSHOT_FILE, withFullAlpha } from './snapshot';

describe('publicationRatio', () => {
  it('is two for an ordinary view', () => {
    expect(publicationRatio(900, 560, 16384)).toBe(2);
  });
  it('is capped so the longer side stays within the largest sensible image', () => {
    const ratio = publicationRatio(3000, 1700, 16384);
    expect(ratio).toBeCloseTo(MAX_IMAGE_EDGE / 3000, 9);
    expect(3000 * ratio).toBeLessThanOrEqual(MAX_IMAGE_EDGE + 1e-6);
  });
  it('respects a smaller GPU limit', () => {
    expect(publicationRatio(1200, 700, 2048)).toBeCloseTo(2048 / 1200, 9);
  });
  it('never goes below one, even on a huge view', () => {
    expect(publicationRatio(9000, 5000, 16384)).toBe(1);
  });
});

describe('flipRows', () => {
  it('puts the last row first', () => {
    const rows = Uint8Array.from([1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4]); // 2 x 2: bottom row then top row
    expect(Array.from(flipRows(rows, 2, 2))).toEqual([3, 3, 3, 3, 4, 4, 4, 4, 1, 1, 1, 1, 2, 2, 2, 2]);
  });
});

describe('withFullAlpha', () => {
  it('makes every alpha full and leaves the colours alone', () => {
    // An antialiased edge of a multisampled target holds the fragment's own alpha (0.62 here), which is not coverage of the picture.
    const edge = new Uint8ClampedArray([10, 20, 30, 158, 200, 210, 220, 0, 1, 2, 3, 255]);
    expect(Array.from(withFullAlpha(edge))).toEqual([10, 20, 30, 255, 200, 210, 220, 255, 1, 2, 3, 255]);
  });
});

describe('matteOverWhiteAndBlack', () => {
  const px = (r: number, g: number, b: number, a = 255) => [r, g, b, a];

  it('keeps an opaque pixel as it is', () => {
    const out = matteOverWhiteAndBlack(Uint8ClampedArray.from(px(200, 100, 50)), Uint8ClampedArray.from(px(200, 100, 50)));
    expect(Array.from(out)).toEqual([200, 100, 50, 255]);
  });

  it('makes an empty pixel (white over white, black over black) fully transparent', () => {
    const out = matteOverWhiteAndBlack(Uint8ClampedArray.from(px(255, 255, 255)), Uint8ClampedArray.from(px(0, 0, 0)));
    expect(out[3]).toBe(0);
  });

  it('recovers the colour and the coverage of a half-covered pixel', () => {
    // A pure red (255, 0, 0) object covering half the pixel: over black it is (127.5, 0, 0), over white (255, 127.5, 127.5).
    const out = matteOverWhiteAndBlack(Uint8ClampedArray.from(px(255, 128, 128)), Uint8ClampedArray.from(px(128, 0, 0)));
    expect(out[3]).toBeGreaterThan(125);
    expect(out[3]).toBeLessThan(131);
    expect(out[0]).toBeGreaterThan(245);
    expect(out[1]).toBeLessThan(3);
    expect(out[2]).toBeLessThan(3);
  });

  it('works pixel by pixel across an image', () => {
    const white = Uint8ClampedArray.from([...px(255, 255, 255), ...px(10, 20, 30)]);
    const black = Uint8ClampedArray.from([...px(0, 0, 0), ...px(10, 20, 30)]);
    const out = matteOverWhiteAndBlack(white, black);
    expect(out[3]).toBe(0);
    expect(Array.from(out.slice(4))).toEqual([10, 20, 30, 255]);
  });
});

describe('the files and the scale bar', () => {
  it('names each variant distinctly', () => {
    expect(new Set(Object.values(SNAPSHOT_FILE)).size).toBe(4);
    expect(SNAPSHOT_FILE.theme).toBe('ligandry-3d-view.png');
  });
  it('puts the scale bar at the lower left, scaled with the image', () => {
    const one = scaleBarBox(600, 1, 80);
    const two = scaleBarBox(1200, 2, 80);
    expect(one.x).toBeLessThan(one.y);
    expect(one.length).toBe(80);
    expect(two.length).toBe(160);
    expect(two.x).toBe(one.x * 2);
    expect(two.y).toBe(1200 - (600 - one.y) * 2);
  });
});
