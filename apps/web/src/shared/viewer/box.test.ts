// The search box: the one edit function, its corners and handles.
import { describe, expect, it } from 'vitest';
import { BOX_EDGES, boxCorners, faceOf, handleDirection, handlePosition, HANDLE_IDS, insideBox, MIN_EDGE, nudgeBox, sameBox } from './box';

const box = { center: [10, 20, 30] as [number, number, number], size: [24, 24, 24] as [number, number, number] };

describe('nudgeBox', () => {
  it('moves the centre', () => {
    expect(nudgeBox(box, 'centre', 2, -0.5)).toEqual({ center: [10, 20, 29.5], size: [24, 24, 24] });
  });
  it('grows a face and keeps the opposite one where it was', () => {
    const next = nudgeBox(box, 'nx', 0, -2); // delta along -x on the -x face: the face moves outward by 2
    expect(next.size[0]).toBe(26);
    expect(next.center[0]).toBe(9);
    expect(next.center[0] - next.size[0] / 2).toBe(-4);
    expect(next.center[0] + next.size[0] / 2).toBe(22); // the +x face did not move
  });
  it('stops shrinking at the minimum edge and moves the centre only as far as the face really went', () => {
    const next = nudgeBox({ center: [0, 0, 0], size: [2, 2, 2] }, 'px', 0, -5);
    expect(next.size[0]).toBe(MIN_EDGE);
    expect(next.center[0]).toBe(-0.5);
  });
  it('keeps a cube a cube', () => {
    expect(nudgeBox(box, 'py', 1, 1, true).size).toEqual([25, 25, 25]);
  });
  it('rounds to 0.01 A', () => {
    expect(nudgeBox(box, 'centre', 0, 0.123456).center[0]).toBe(10.12);
  });
});

describe('box geometry', () => {
  it('has eight corners and twelve edges between corners that differ in one axis', () => {
    const corners = boxCorners(box);
    expect(corners).toHaveLength(8);
    expect(corners[0]).toEqual([-2, 8, 18]);
    expect(corners[7]).toEqual([22, 32, 42]);
    expect(BOX_EDGES).toHaveLength(12);
    for (const [a, b] of BOX_EDGES) {
      let differing = 0;
      for (let k = 0; k < 3; k += 1) if (corners[a]![k] !== corners[b]![k]) differing += 1;
      expect(differing).toBe(1);
    }
  });

  it('puts each handle at its face centre', () => {
    expect(handlePosition(box, 'centre')).toEqual([10, 20, 30]);
    expect(handlePosition(box, 'px')).toEqual([22, 20, 30]);
    expect(handlePosition(box, 'nz')).toEqual([10, 20, 18]);
    expect(HANDLE_IDS).toHaveLength(7);
  });

  it('knows the outward direction of a face and has none for the centre', () => {
    expect(handleDirection('ny')).toEqual([0, -1, 0]);
    expect(handleDirection('centre')).toBeNull();
    expect(faceOf('pz')).toEqual({ idx: 2, sign: 1 });
  });

  it('knows what is inside, with an optional margin', () => {
    expect(insideBox(box, 10, 20, 30)).toBe(true);
    expect(insideBox(box, 22.1, 20, 30)).toBe(false);
    expect(insideBox(box, 22.1, 20, 30, 0.2)).toBe(true);
  });

  it('compares boxes by value', () => {
    expect(sameBox(box, { center: [10, 20, 30], size: [24, 24, 24] })).toBe(true);
    expect(sameBox(box, { center: [10, 20, 30], size: [24, 24, 25] })).toBe(false);
    expect(sameBox(null, null)).toBe(true);
    expect(sameBox(box, null)).toBe(false);
  });
});
