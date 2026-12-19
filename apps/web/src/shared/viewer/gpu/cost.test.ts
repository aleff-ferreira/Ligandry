// What the WebGPU renderer tells the pacer a frame in motion cost. A browser in a window says a frame is finished at
// about the time the display takes it, and another program's turn on the GPU reaches that answer too. Neither gets
// shorter with fewer pixels. Where the GPU has a clock of its own, the cost is what the frame itself took.
import { describe, expect, it } from 'vitest';
import { Pacer } from '../pacing';
import { cost, lagging, worked } from './spectrometer';

const FULL = 1920 * 1080;
const FRAME = 1000 / 60;

/** Two readings of the GPU's clock as the buffer holds them: `ms` of work that began at `from` nanoseconds. */
function stamps(ms: number, from = 1797679723410653184n): Uint32Array {
  return new Uint32Array(new BigUint64Array([from, from + BigInt(Math.round(ms * 1e6))]).buffer);
}

describe("the time between two readings of the GPU's clock", () => {
  it('is their difference in milliseconds', () => {
    expect(worked(stamps(2.8))).toBeCloseTo(2.8, 9);
    expect(worked(stamps(20))).toBeCloseTo(20, 9);
  });

  it('is zero for two readings that are the same', () => {
    // A browser rounds its readings to a tenth of a millisecond: a light frame can begin and end on the same one.
    expect(worked(stamps(0))).toBe(0);
  });

  it('is nothing when the clock was not read', () => {
    expect(worked(new Uint32Array(4))).toBeUndefined();
    // The reading before the frame is missing: the one after it alone says nothing.
    expect(worked(new Uint32Array([0, 0, 1000, 5]))).toBeUndefined();
  });

  it('is nothing when the clock ran backwards', () => {
    const [a, b, c, d] = stamps(2);
    expect(worked(new Uint32Array([c!, d!, a!, b!]))).toBeUndefined();
  });

  it('takes a reading with one word of zeros for a reading', () => {
    expect(worked(new Uint32Array([0, 5, 2000, 5]))).toBeCloseTo(0.002, 9);
    expect(worked(new Uint32Array([1000, 0, 3000, 0]))).toBeCloseTo(0.002, 9);
  });

  it('reads the two numbers whole, across the edge of their low words', () => {
    // 256 ns before the low word wraps, and 1,024 ns after it has.
    expect(worked(stamps(0.00128, (5n << 32n) + 0xffffff00n))).toBeCloseTo(0.00128, 9);
    // Hours of the clock apart, in the high word alone.
    expect(worked(new Uint32Array([7, 1, 7, 3]))).toBeCloseTo((2 * 2 ** 32) / 1e6, 6);
  });
});

describe('the cost of a frame in motion', () => {
  it("is what the browser said where the GPU's clock was not read", () => {
    expect(cost(14, 0.5)).toBe(14);
    expect(cost(14, 0.5, undefined)).toBe(14);
  });

  it('is the time to hand the commands over, the time the GPU worked on them and 3 ms for the browser', () => {
    expect(cost(14, 0.5, 2.8)).toBeCloseTo(6.3, 9);
    expect(cost(40, 2, 9)).toBe(14);
  });

  it('counts a frame the GPU spent no measurable time on as the hand-over and the 3 ms', () => {
    expect(cost(14, 0.5, 0)).toBe(3.5);
  });

  it('is never more than what the browser said', () => {
    expect(cost(4, 0.5, 2)).toBe(4);
    expect(cost(4, 0.5, 5000)).toBe(4);
  });

  it('is what the browser said for a frame whose own time is over 15 ms: how late it was is not the clock\'s to say', () => {
    expect(cost(40, 2, 20)).toBe(40);
    expect(cost(64, 0.5, 13.9)).toBe(64);
    // At 15 ms a frame still had room.
    expect(cost(40, 0.5, 11.5)).toBe(15);
    expect(cost(40, 0.5, 11.6)).toBe(40);
  });

  it('is what the browser said once the answers have fallen behind the frames', () => {
    expect(cost(26, 0.5, 9, 24)).toBe(26);
    expect(cost(64, 0.5, 9, 36)).toBe(64);
    // The same frame while the answers keep up, or have only begun to fall behind.
    expect(cost(26, 0.5, 9, 0)).toBe(12.5);
    expect(cost(26, 0.5, 9, 23)).toBe(12.5);
  });

  it('is what the browser said then however little the clock read, so that a clock that reads too little hides nothing for long', () => {
    expect(cost(26, 0.5, 0.2, 36)).toBe(26);
    expect(cost(26, 0.5, 0, 24)).toBe(26);
  });

  it('is what the browser said where there is no clock, behind or not', () => {
    expect(cost(26, 0.5, undefined, 36)).toBe(26);
    expect(cost(26, 0.5, undefined, 0)).toBe(26);
  });
});

describe('how far the answers have fallen behind the frames', () => {
  it('rises by one for a late answer and falls by two for one in time', () => {
    expect(lagging(3, true)).toBe(4);
    expect(lagging(3, false)).toBe(1);
  });

  it('stays between 0 and 36', () => {
    expect(lagging(1, false)).toBe(0);
    expect(lagging(0, false)).toBe(0);
    expect(lagging(36, true)).toBe(36);
    expect(lagging(35, true)).toBe(36);
  });

  it('takes twenty-four late answers running to be behind, and seven in time to be level again from the most it can be', () => {
    let lag = 0;
    for (let i = 0; i < 23; i += 1) lag = lagging(lag, true);
    expect(cost(26, 0.5, 9, lag)).toBe(12.5);
    lag = lagging(lag, true);
    expect(cost(26, 0.5, 9, lag)).toBe(26);
    for (let i = 0; i < 100; i += 1) lag = lagging(lag, true);
    for (let i = 0; i < 6; i += 1) lag = lagging(lag, false);
    expect(cost(26, 0.5, 9, lag)).toBe(26);
    lag = lagging(lag, false);
    expect(cost(26, 0.5, 9, lag)).toBe(12.5);
  });

  it('is not behind for the late answers of a heavy view in a window: twenty-two in a row, or one in three', () => {
    // The longest runs of late answers measured in a view that lost no frame, and the densest half minute.
    let lag = 0, most = 0;
    for (let i = 0; i < 22; i += 1) most = Math.max(most, (lag = lagging(lag, true)));
    for (let i = 0; i < 1800; i += 1) most = Math.max(most, (lag = lagging(lag, i % 3 === 0)));
    expect(most).toBeLessThan(24);
  });

  it('is behind within a second when nine answers of ten are late, and stays there', () => {
    let lag = 0;
    const behind: boolean[] = [];
    for (let i = 0; i < 600; i += 1) behind.push((lag = lagging(lag, i % 10 !== 0)) > 23);
    expect(behind.indexOf(true)).toBeLessThan(60);
    expect(behind.slice(60).filter(Boolean).length).toBe(540);
  });
});

/**
 * Draws `frames` frames in motion and returns the scale of each, and how many were answered in time. `told(i, ms)` is
 * what the browser says frame i took and `work(pixels, i)` the `ms` the GPU spent on it, which the pacer learns only
 * when `clock` is set. A frame is answered late when that takes more than one frame of the display, and is reported
 * after the two that follow it have been drawn.
 */
function run(pacer: Pacer, frames: number, told: (index: number, ms: number) => number, work: (pixels: number, index: number) => number, clock: boolean, floor = 0.3): { scales: number[]; late: boolean[] } {
  const scales: number[] = [];
  const late: boolean[] = [];
  const flying: [number, number][] = [];
  let lag = 0;
  for (let i = 0; i < frames; i += 1) {
    const scale = pacer.scale(FULL, floor);
    scales.push(scale);
    const pixels = FULL * scale * scale;
    const ms = work(pixels, i);
    const answer = told(i, ms);
    late.push(answer > FRAME);
    lag = lagging(lag, answer > FRAME);
    flying.push([cost(answer, 0.5, clock ? worked(stamps(ms)) : undefined, lag), pixels]);
    if (flying.length > 2) pacer.sample(...flying.shift()!);
  }
  return { scales, late };
}

/** A fixed sequence of numbers from 0 to 1, so a test is the same every run. */
function dice(seed = 7): () => number {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

describe('the pacer, told the cost by a GPU with a clock', () => {
  // In a window the answer comes at about the time the display takes the picture: 13 to 16.5 ms after the frame began,
  // however little the GPU had to do. The view below takes the GPU 5 ms in full.
  const window = (): ((index: number, ms: number) => number) => {
    const chance = dice();
    return (_, ms) => Math.max(ms + 3.5, 13 + 3.5 * chance());
  };
  const light = (pixels: number): number => (5 * pixels) / FULL;

  it('leaves a view whole that the GPU draws in 5 ms, though the browser reports every frame near the display period', () => {
    const { scales } = run(new Pacer(), 3600, window(), light, true);
    expect(Math.min(...scales)).toBe(1);
  });

  it('would draw that view smaller without the clock, for no gain', () => {
    const { scales } = run(new Pacer(), 3600, window(), light, false);
    expect(Math.min(...scales)).toBeLessThan(1);
  });

  it("takes no pixels for the turns of another program, which reach the browser's answer and not the clock", () => {
    // Fourteen frames of sixteen take 30 to 58 ms to be answered, for a quarter of a second in every two. The GPU
    // spent 2 ms on each. Without the clock twelve such frames in a row are enough to take pixels.
    const stalls = (): ((index: number) => number) => {
      const chance = dice(11);
      return (index) => (index % 120 >= 60 && index % 120 < 76 && index % 16 !== 3 && index % 16 !== 11 ? 30 + 28 * chance() : 9);
    };
    const work = (pixels: number): number => (2 * pixels) / FULL;
    expect(Math.min(...run(new Pacer(), 3600, stalls(), work, true).scales)).toBe(1);
    expect(Math.min(...run(new Pacer(), 3600, stalls(), work, false).scales)).toBeLessThan(1);
  });

  it('reads a stall that keeps the answers behind for a second as it would without the clock, and gives the pixels back after it', () => {
    // Sixty frames in a row answered after 30 to 58 ms, once every ten seconds, on a view the GPU draws in 2 ms.
    const chance = dice(13);
    const told = (index: number): number => (index % 600 >= 300 && index % 600 < 360 ? 30 + 28 * chance() : 9);
    const work = (pixels: number): number => (2 * pixels) / FULL;
    const { scales } = run(new Pacer(), 3600, told, work, true);
    expect(Math.min(...scales)).toBeLessThan(1);
    // Whole again for most of the time between two stalls.
    expect(scales.filter((scale) => scale === 1).length).toBeGreaterThan(0.6 * scales.length);
  });

  it('takes none from a view the GPU spends 9 ms on for a stall of fourteen frames, once in a while', () => {
    // A quarter of a second of another program, every six seconds. The answers fall behind, but not for long enough.
    const chance = dice(5);
    const told = (index: number): number => (index % 360 >= 180 && index % 360 < 194 ? 30 + 28 * chance() : 14.5);
    const work = (pixels: number): number => (9 * pixels) / FULL;
    expect(Math.min(...run(new Pacer(), 3600, told, work, true).scales)).toBe(1);
  });

  it('still gives a GPU that needs 24 ms for the whole view fewer pixels, until its frames are on time and no fewer', () => {
    const slow = (pixels: number): number => (24 * pixels) / FULL;
    // Frames that miss a refresh are answered at the next one.
    const told = (_: number, ms: number): number => FRAME * Math.ceil((ms + 3.5) / FRAME) - 1;
    const { scales } = run(new Pacer(), 3600, told, slow, true);
    const settled = scales.slice(-600);
    // On time with the 3 ms the browser needs: the GPU's share is under 11.8 ms.
    expect(Math.max(...settled.map((scale) => slow(FULL * scale * scale)))).toBeLessThan(0.92 * FRAME - 3.5);
    // And not smaller than a GPU of that speed needs: more than half the pixels it could hold.
    expect(Math.min(...settled)).toBeGreaterThan(Math.sqrt((0.5 * (0.92 * FRAME - 3.5)) / 24));
    // Late frames are the first ones and those of the tries for more pixels: fewer than one in thirty.
    expect(scales.filter((scale) => slow(FULL * scale * scale) + 3.5 > 0.92 * FRAME).length).toBeLessThan(120);
  });

  // A display whose browser needs 8 ms after the GPU, not 3: a view the GPU draws in 10 ms is answered after 18.5 ms,
  // one frame behind, though its own time says it has room.
  const deep = (_: number, ms: number): number => ms + 8.5;
  const heavy = (pixels: number): number => (10 * pixels) / FULL;

  it('gives a view fewer pixels when the answers stay a frame behind, though the clock alone finds it on time', () => {
    const { scales, late } = run(new Pacer(), 3600, deep, heavy, true);
    expect(cost(18.5, 0.5, 10)).toBeLessThan(0.92 * FRAME);
    expect(Math.max(...scales.slice(-600))).toBeLessThan(1);
    // The answers come in time again, but for the tries for more pixels that such a display turns down.
    expect(late.slice(-1800).filter(Boolean).length).toBeLessThan(180);
    // And the view is not drawn smaller than that takes: 8.2 ms of the GPU are in time, so half of the pixels at least.
    expect(Math.min(...scales.slice(-600))).toBeGreaterThan(Math.sqrt(0.5));
  });

  it('would leave that view a frame behind for good with the clock alone', () => {
    // What the lag is for: without it the GPU's own time hides a display that needs longer.
    const scales: number[] = [];
    const pacer = new Pacer();
    const flying: [number, number][] = [];
    for (let i = 0; i < 1800; i += 1) {
      const scale = pacer.scale(FULL, 0.3);
      scales.push(scale);
      const pixels = FULL * scale * scale;
      flying.push([cost(deep(i, heavy(pixels)), 0.5, heavy(pixels)), pixels]);
      if (flying.length > 2) pacer.sample(...flying.shift()!);
    }
    expect(Math.min(...scales)).toBe(1);
  });

  it('keeps the pixels it took from a GPU that saves power and is short of time, though its own time is no shorter for them', () => {
    // The whole view takes the GPU 14 ms at full clock, so the answers come a frame behind. With half the pixels the
    // driver lowers the clock: the GPU's own time is back at 13.5 ms within the second, as measured on the workstation.
    // What the smaller view gains is the wait: its answers come in time. The clock alone would read "no faster" and
    // give the pixels back.
    const since: number[] = [];
    const work = (pixels: number, index: number): number => {
      const share = pixels / FULL;
      if (share > 0.95) { since.length = 0; return 14; }
      since.push(index);
      return since.length < 30 ? 14 * share : Math.min(13.5, 28 * share);
    };
    // The browser needs 6 ms after the GPU here, and answers at the refresh that shows the frame.
    const told = (_: number, ms: number): number => Math.max(ms + 3.3, FRAME * Math.ceil((ms + 6.5) / FRAME) - 3);
    const { scales, late } = run(new Pacer(), 3600, told, work, true, 0.6);
    // Never back at full size for long once it has been cut, and in time for most of the last half minute.
    expect(scales.slice(300).filter((scale) => scale > 0.95).length).toBeLessThan(120);
    expect(late.slice(-1800).filter(Boolean).length).toBeLessThan(360);
  });

  it('finds out a GPU that needs 24 ms though its clock reads a fiftieth of that', () => {
    // A clock that reads too little says every frame has room. The answers fall behind, and they are believed.
    const slow = (pixels: number): number => (24 * pixels) / FULL;
    const told = (_: number, ms: number): number => FRAME * Math.ceil((ms + 3.5) / FRAME) - 1;
    const scales: number[] = [];
    const late: boolean[] = [];
    const pacer = new Pacer();
    const flying: [number, number][] = [];
    let lag = 0;
    for (let i = 0; i < 3600; i += 1) {
      const scale = pacer.scale(FULL, 0.3);
      scales.push(scale);
      const pixels = FULL * scale * scale;
      const answer = told(i, slow(pixels));
      late.push(answer > FRAME);
      lag = lagging(lag, answer > FRAME);
      flying.push([cost(answer, 0.5, slow(pixels) / 50, lag), pixels]);
      if (flying.length > 2) pacer.sample(...flying.shift()!);
    }
    // Below full size nine frames in ten, and in time but for the tries for more pixels, which such a clock cannot
    // turn down before the answers do.
    expect(scales.slice(-1800).filter((scale) => scale < 1).length).toBeGreaterThan(1620);
    expect(late.slice(-1800).filter(Boolean).length).toBeLessThan(270);
  });

  it("gives a GPU whose clock reads nothing the pixels the browser's answer allows", () => {
    // A clock that left zeros is no clock: the 24 ms GPU is still found out by what the browser says.
    const slow = (pixels: number): number => (24 * pixels) / FULL;
    const scales: number[] = [];
    const pacer = new Pacer();
    const flying: [number, number][] = [];
    for (let i = 0; i < 1800; i += 1) {
      const scale = pacer.scale(FULL, 0.3);
      scales.push(scale);
      const pixels = FULL * scale * scale;
      flying.push([cost(slow(pixels) + 3.5, 0.5, worked(new Uint32Array(4))), pixels]);
      if (flying.length > 2) pacer.sample(...flying.shift()!);
    }
    expect(Math.max(...scales.slice(-300))).toBeLessThan(0.9);
  });
});
