// The pacer against GPUs that do not exist: each is a rule for how long a frame of so many pixels takes. What is checked is
// the behaviour a person would see: a fast GPU is left alone, a slow one is given fewer pixels until its frames are on time
// and no fewer than that, the stalls of another program and the clock of a GPU that saves power take no pixels away, and
// the size does not pump.
import { describe, expect, it } from 'vitest';
import { Pacer } from './pacing';

const FULL = 1920 * 1080;
const FRAME = 1000 / 60;

/** Draws `frames` frames in motion on a GPU that takes `cost(pixels, i)` over frame i, and returns the scale of each. */
function run(pacer: Pacer, frames: number, cost: (pixels: number, index: number) => number, floor = 0.3, whole = FULL): number[] {
  const scales: number[] = [];
  // A frame is reported after the two that follow it have been drawn, as a GPU reports them.
  const flying: [number, number][] = [];
  for (let i = 0; i < frames; i += 1) {
    const scale = pacer.scale(whole, floor);
    scales.push(scale);
    const pixels = whole * scale * scale;
    flying.push([cost(pixels, i), pixels]);
    if (flying.length > 2) pacer.sample(...flying.shift()!);
  }
  return scales;
}

const late = (scales: number[], cost: (pixels: number, index: number) => number, whole = FULL): number =>
  scales.filter((scale, i) => cost(whole * scale * scale, i) > FRAME).length;

/**
 * The stalls of another program: `share` of the frames, at moments of their own choosing, take from `shortest` to
 * `longest` milliseconds whatever their size. Zero for the other frames. A fixed sequence, so a test is the same every run.
 */
function stalls(frames: number, share: number, shortest: number, longest: number, seed = 7): number[] {
  const chance = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: frames }, () => (chance() < share ? shortest + (longest - shortest) * chance() : 0));
}

describe('the pacer', () => {
  it('leaves a GPU that is on time alone, whatever the browser adds to every frame', () => {
    // Six milliseconds whatever the size, and a little for the pixels: under the budget, but never "fast".
    const scales = run(new Pacer(), 1200, (pixels) => 6 + pixels / 1e6);
    expect(new Set(scales)).toEqual(new Set([1]));
  });

  it('does not answer to one slow frame in twenty', () => {
    const scales = run(new Pacer(), 1200, (_pixels, i) => (i % 20 === 7 ? 30 : 7));
    expect(new Set(scales)).toEqual(new Set([1]));
  });

  it('leaves the picture whole through the stalls of another program, however many and however long', () => {
    // A frame of three to five frames' time now and then, among frames that are on time, is not this view's doing.
    for (const share of [1 / 16, 1 / 4, 1 / 3]) {
      const held = stalls(3600, share, 40, 90);
      const scales = run(new Pacer(), 3600, (pixels, i) => held[i] || 6 + pixels / 1e6);
      expect(new Set(scales)).toEqual(new Set([1]));
    }
  });

  it('leaves the picture whole when a drag begins with a burst of stalled frames', () => {
    // Ten frames in a row, before any frame has been on time: fewer than the twelve that would say the GPU is slow.
    const scales = run(new Pacer(), 600, (_pixels, i) => (i < 10 ? 80 : 6));
    expect(new Set(scales)).toEqual(new Set([1]));
  });

  it('believes a GPU that is late with every frame once twelve frames have said so', () => {
    // A frame and a half over each, or three frames' time. A few late frames in a row could be a clock that dips or
    // another program, until none of twelve is on time.
    for (const full of [25, 50]) {
      const cost = (pixels: number): number => 4 + ((full - 4) * pixels) / FULL;
      const scales = run(new Pacer(), 120, cost);
      const first = scales.findIndex((scale) => scale < 1);
      expect(first).toBeGreaterThanOrEqual(12);
      expect(first).toBeLessThan(16);
      expect(late(scales.slice(40), cost)).toBe(0);
    }
  });

  it('answers within a dozen frames to a third of them late, where the usual frame is close to late itself', () => {
    // Two frames in three use nearly all of the time there is, the third is late: want of time, not a passing dip.
    const cost = (pixels: number, i: number): number => ((i % 3 ? 14.2 : 16.6) * pixels) / FULL;
    const scales = run(new Pacer(), 240, cost);
    const first = scales.findIndex((scale) => scale < 1);
    expect(first).toBeGreaterThanOrEqual(12);
    expect(first).toBeLessThan(16);
  });

  it('leaves a GPU that saves power alone when its clock dips', () => {
    // Ten milliseconds a frame at any size, since its clock follows its load, and eighteen for ten frames in a row
    // every few seconds while the clock rises again. Fewer pixels would only have it run slower still.
    const scales = run(new Pacer(), 3600, (_pixels, i) => (i % 200 >= 100 && i % 200 < 110 ? 18 : 10));
    expect(new Set(scales)).toEqual(new Set([1]));
  });

  it('leaves a GPU that slows down to its load alone, once fewer pixels have made its usual frame no faster', () => {
    // Fourteen and a half milliseconds a frame at any size, close to late, and seventeen for five frames now and then.
    const scales = run(new Pacer(), 3600, (_pixels, i) => (i % 150 >= 100 && i % 150 < 105 ? 17 : 14.5));
    const reduced = scales.filter((scale) => scale < 1).length;
    // Fewer are tried for a second, and then not again for half a minute.
    expect(reduced).toBeGreaterThan(0);
    expect(reduced).toBeLessThan(0.05 * scales.length);
    expect(scales.at(-1)).toBe(1);
  });

  it('takes a GPU that turns slow in the middle of a drag at its word, twelve frames on', () => {
    const cost = (pixels: number, i: number): number => (i < 300 ? 6 : 4 + (46 * pixels) / FULL);
    const scales = run(new Pacer(), 600, cost);
    expect(scales.slice(0, 312).every((scale) => scale === 1)).toBe(true);
    expect(scales[316]).toBeLessThan(1);
    expect(late(scales.slice(340), cost)).toBe(0);
  });

  it('gives a slow GPU fewer pixels within a few frames, and holds its frames on time from then on', () => {
    // Three milliseconds of the browser's own, and twenty for the pixels of the whole view: 23 ms a frame in full.
    const cost = (pixels: number): number => 3 + (20 * pixels) / FULL;
    const scales = run(new Pacer(), 1200, cost);
    expect(scales[0]).toBe(1);
    const settled = scales.slice(60);
    // A try for more pixels that fails costs a few frames, and comes less often each time.
    expect(late(settled, cost)).toBeLessThan(0.02 * settled.length);
    // It is not given fewer pixels than it needs: the settled frames use most of the time there is.
    const used = settled.map((scale) => cost(FULL * scale * scale));
    expect(Math.min(...used)).toBeGreaterThan(0.5 * FRAME);
    // Late frames over the whole run, the first ones included, stay under one in twenty.
    expect(late(scales, cost)).toBeLessThan(60);
  });

  it('never goes under the floor, however slow the GPU', () => {
    const scales = run(new Pacer(), 600, (pixels) => 40 + pixels / 1e4, 0.6);
    expect(Math.min(...scales)).toBe(0.6);
  });

  it('comes back from the floor once the GPU has time again', () => {
    const pacer = new Pacer();
    // A GPU that cannot hold the frame rate even at the floor stays there: the fewest pixels are its best.
    const held = run(pacer, 1200, (pixels) => 12 + (40 * pixels) / FULL, 0.6);
    expect(held.at(-1)).toBe(0.6);
    // Then it has time (the other program has ended, the device has cooled). The whole picture within four seconds.
    const back = run(pacer, 600, () => 5, 0.6);
    expect(back.slice(240).every((scale) => scale === 1)).toBe(true);
  });

  it('returns to the full picture after a stall that has passed', () => {
    // Another program holds the GPU for half a second: every frame takes three times as long.
    const cost = (pixels: number, i: number): number => (i >= 100 && i < 130 ? 3 : 1) * (4 + (4 * pixels) / FULL);
    const scales = run(new Pacer(), 1500, cost);
    expect(Math.min(...scales)).toBeLessThan(1);
    expect(scales.at(-1)).toBe(1);
    // And it is back within eight seconds of motion.
    expect(scales.slice(130 + 480).every((scale) => scale === 1)).toBe(true);
  });

  it('still sees that GPU run short of time while it is left alone', () => {
    // The same GPU, left alone twice. Then the view turns heavy: twenty-five milliseconds a frame in full, none on time.
    const cost = (pixels: number, i: number): number => (i >= 2300 ? 4 + (21 * pixels) / FULL : i % 150 >= 100 && i % 150 < 105 ? 17 : 14.5);
    const scales = run(new Pacer(), 2700, cost);
    expect(scales.slice(2200, 2300).every((scale) => scale === 1)).toBe(true);
    const first = scales.findIndex((scale, i) => i >= 2300 && scale < 1);
    expect(first).toBeGreaterThanOrEqual(2312);
    expect(first).toBeLessThan(2316);
    // The view had been on time, so the whole picture is asked for once more, a second later: twenty-six late frames,
    // four passed over, eight waited for, twelve that say so and two on their way. Then none.
    expect(late(scales.slice(2340), (pixels) => cost(pixels, 2340))).toBeLessThanOrEqual(26);
    expect(late(scales.slice(2420), (pixels) => cost(pixels, 2420))).toBe(0);
  });

  it('leaves alone a view whose frames use nine tenths of the time there is', () => {
    // Not late: a frame that leaves a tenth of its time is shown when it should be. A GPU that saves power settles there.
    const scales = run(new Pacer(), 1200, () => 14.8);
    expect(new Set(scales)).toEqual(new Set([1]));
  });

  it('asks for the whole picture again a second after another program stalled every frame, and keeps it', () => {
    // On time for five seconds. Then fourteen frames in a row take forty-five milliseconds, whatever their size.
    const cost = (pixels: number, i: number): number => (i >= 300 && i < 314 ? 45 : 6 + pixels / 1e6);
    const scales = run(new Pacer(), 1200, cost);
    const first = scales.findIndex((scale) => scale < 1);
    expect(first).toBeGreaterThanOrEqual(312);
    expect(first).toBeLessThan(318);
    // Twelve such frames could be a GPU short of time. A view that had been on time is asked again in one step, not
    // made to grow back by halves: sixty frames at the smaller size, and four on their way.
    const back = scales.findIndex((scale, i) => i > first && scale === 1);
    expect(back - first).toBeLessThan(70);
    expect(scales.slice(back).every((scale) => scale === 1)).toBe(true);
  });

  it('does not keep the smallest picture for late frames that it does not help', () => {
    // Another program stalls the first quarter of a second, before any frame has been on time. After it one frame in
    // three, or one in two, is late whatever its size, and the others are close to it: a GPU that another program shares.
    for (const every of [3, 2]) {
      const cost = (_pixels: number, i: number): number => (i < 14 ? 45 : i % every === 0 ? 16.5 : 13.5);
      const scales = run(new Pacer(), 1200, cost, 0.6);
      expect(scales[20], `one in ${every}`).toBe(0.6);
      // Nothing more can be taken, and what was taken has not made the view on time: at the next weighing the whole
      // picture is asked for again. It is no later than the smallest one was, and stays, but for a look now and then
      // at whether fewer pixels help by now.
      expect(scales[80], `one in ${every}`).toBe(1);
      const after = scales.slice(80);
      expect(after.filter((scale) => scale === 1).length, `one in ${every}`).toBeGreaterThan(0.85 * after.length);
      expect(Math.min(...after), `one in ${every}`).toBeGreaterThan(0.7);
    }
  });

  it('leaves the whole picture alone for a while once it has held after being asked for again', () => {
    // A GPU that saves power: fourteen and a half milliseconds a frame at any size. After five seconds another program
    // stalls fourteen frames in a row. Three seconds later the clock dips: five frames of seventeen milliseconds.
    const cost = (_pixels: number, i: number): number => (i >= 300 && i < 314 ? 45 : i >= 480 && i < 485 ? 17 : 14.5);
    const scales = run(new Pacer(), 560, cost);
    expect(scales[330]).toBeLessThan(1);
    // The whole picture is asked for a second after the burst, holds for a second and a half, and is then left alone
    // for two seconds: a dip of the clock that would have taken pixels from a view whose usual frame is close to
    // late takes none.
    expect(scales.slice(400).every((scale) => scale === 1)).toBe(true);
  });

  it('tries a quarter more pixels where the latest frames leave room for no more than that', () => {
    // Twenty milliseconds a frame in full from the first frame on. After three seconds nine and a half at any size.
    const cost = (pixels: number, i: number): number => (i < 180 ? 4 + (16 * pixels) / FULL : 9.5);
    const scales = run(new Pacer(), 420, cost);
    const before = scales[181]!;
    const grown = scales.slice(181).find((scale) => scale > before)!;
    expect(before).toBeLessThan(1);
    expect((grown * grown) / (before * before)).toBeCloseTo(1.25, 2);
  });

  it('waits for a GPU that takes ten frames to speed up for a larger picture', () => {
    // Twenty milliseconds a frame in full for the first three seconds. Then the view turns light, on a GPU that saves
    // power: nine milliseconds at any size, but the ten frames after each larger picture take twenty-two.
    let last = 0;
    let rising = 0;
    const cost = (pixels: number, i: number): number => {
      if (i < 180) return 4 + (16 * pixels) / FULL;
      if (pixels > 1.01 * last) rising = last ? 10 : 0;
      last = pixels;
      if (rising > 0) {
        rising -= 1;
        return 22;
      }
      return 9;
    };
    const scales = run(new Pacer(), 1500, cost);
    expect(scales[170]).toBeLessThan(1);
    expect(scales.slice(180 + 600).every((scale) => scale === 1)).toBe(true);
  });

  it('does not judge more pixels by the frames a GPU takes to speed up for them', () => {
    // Another program holds the GPU for half a second. This GPU saves power: each time its picture grows, its first
    // three frames take twenty milliseconds while its clock rises.
    let last = 0;
    let rising = 0;
    const cost = (pixels: number, i: number): number => {
      if (pixels > 1.01 * last) rising = last ? 3 : 0;
      last = pixels;
      if (rising > 0) {
        rising -= 1;
        return 20;
      }
      return (i >= 100 && i < 130 ? 3 : 1) * (4 + (4 * pixels) / FULL);
    };
    const scales = run(new Pacer(), 1500, cost);
    expect(Math.min(...scales)).toBeLessThan(1);
    expect(scales.slice(130 + 480).every((scale) => scale === 1)).toBe(true);
  });

  it('does not take a GPU that is slow to wake for one that is short of time', () => {
    // A page that is late whatever its size for half a second, so that fewer pixels are tried and returned. The whole
    // picture then takes this GPU twelve frames to speed up for, and six milliseconds a frame after that.
    let last = 0;
    let rising = 0;
    const cost = (pixels: number, i: number): number => {
      if (pixels > 1.01 * last) rising = last ? 12 : 0;
      last = pixels;
      if (rising > 0) {
        rising -= 1;
        return 20;
      }
      return i < 28 ? 20 : 6;
    };
    const scales = run(new Pacer(), 600, cost);
    expect(scales[20]).toBeLessThan(1);
    expect(scales.slice(30).every((scale) => scale === 1)).toBe(true);
  });

  it('does not pump at the edge of what a GPU can do', () => {
    // On time at nine tenths of the pixels, late at all of them.
    const cost = (pixels: number): number => (pixels > 0.92 * FULL ? 18 : 9);
    const scales = run(new Pacer(), 3600, cost);
    const changes = scales.slice(1).filter((scale, i) => scale !== scales[i]).length;
    // Tried again only now and then, and less often each time it fails: a handful of changes in a minute of motion.
    expect(changes).toBeLessThan(24);
    expect(late(scales, cost)).toBeLessThan(0.03 * scales.length);
  });

  it('gives the pixels back when fewer of them do not make the frames faster', () => {
    // A page whose own work makes every frame late, whatever its size: twenty milliseconds, none of them for pixels.
    const scales = run(new Pacer(), 3600, () => 20);
    const reduced = scales.filter((scale) => scale < 1).length;
    // It tries, sees no gain, and looks away for longer each time: most of the minute is drawn in full.
    expect(reduced).toBeGreaterThan(0);
    expect(reduced).toBeLessThan(0.15 * scales.length);
    expect(scales.at(-1)).toBe(1);
  });

  it('gives all of the pixels back when the smallest picture is as late as the whole one, though a step down seemed to help', () => {
    // Ninety milliseconds a frame whatever its size. Just as the first step down is judged they take seventy for a
    // moment, so the step looks like a gain and a second one follows it.
    const cost = (_pixels: number, i: number): number => (i >= 14 && i < 26 ? 70 : 90);
    const scales = run(new Pacer(), 3600, cost);
    expect(Math.min(...scales)).toBeCloseTo(0.3, 6);
    // Neither size is kept: the whole picture is back within two seconds, and for most of the minute.
    expect(scales.slice(100, 300).every((scale) => scale === 1)).toBe(true);
    expect(scales.filter((scale) => scale < 1).length).toBeLessThan(0.1 * scales.length);
    expect(scales.at(-1)).toBe(1);
  });

  it('keeps the smallest picture for a GPU that it helps, through the stall of another program', () => {
    // Late in full and late at the floor, but twice as fast there. For eight frames in every two hundred another
    // program makes each frame take three times as long.
    const cost = (pixels: number, i: number): number => (i % 200 >= 100 && i % 200 < 108 ? 3 : 1) * (12 + (40 * pixels) / FULL);
    const scales = run(new Pacer(), 2400, cost, 0.6);
    expect(scales.slice(30).every((scale) => scale === 0.6)).toBe(true);
  });

  it('keeps the pixels it took from a GPU whose late frames are the fewer ones', () => {
    // Eight frames in twelve take eight milliseconds whatever their size. The other four take a frame and a half in
    // full and need two steps down to be on time. The frames that were never late say nothing about whether a step helped.
    const cost = (pixels: number, i: number): number => (i % 12 >= 8 ? 10 + (14 * pixels) / FULL : 8);
    const scales = run(new Pacer(), 1800, cost);
    // The whole picture is asked for once, since two frames in three had been on time. Its late frames are later than
    // the smaller picture's were, so it is not kept.
    expect(scales.slice(120, 240).filter((scale) => scale === 1).length).toBeGreaterThan(0);
    const settled = scales.slice(300);
    expect(Math.max(...settled)).toBeLessThan(0.6);
    expect(late(settled, cost)).toBe(0);
  });

  it('keeps a slow GPU at the size it needs while another program stalls it', () => {
    // Twenty milliseconds a frame in full, and a quarter of all frames held up for three to five frames' time.
    const held = stalls(3600, 1 / 4, 40, 90);
    const own = (pixels: number): number => 4 + (16 * pixels) / FULL;
    const scales = run(new Pacer(), 3600, (pixels, i) => held[i] || own(pixels));
    const settled = scales.slice(240);
    // Its own frames are on time, and it has no fewer pixels than it would have without the other program.
    expect(settled.filter((scale, i) => !held[i + 240] && own(FULL * scale * scale) > FRAME).length).toBe(0);
    expect(Math.min(...settled)).toBeGreaterThan(0.65);
    expect(Math.max(...settled)).toBeLessThan(1);
  });

  it('takes back within twenty frames the pixels it returned in error', () => {
    // Twenty milliseconds a frame in full. Soon after it was given fewer pixels, twelve frames in a row take thirty:
    // none on time and as slow as before, so the pixels look as if they had not been the ones to take, and they are
    // returned.
    const cost = (pixels: number, i: number): number => (i >= 40 && i < 52 ? 30 : 4 + (16 * pixels) / FULL);
    const scales = run(new Pacer(), 600, cost);
    expect(scales[30]).toBeLessThan(1);
    // In full no frame is on time: the first four are passed over, twelve say so, and two are on their way.
    const whole = scales.slice(52).filter((scale) => scale === 1).length;
    expect(whole).toBeGreaterThan(0);
    expect(whole).toBeLessThan(22);
    expect(scales.filter((scale, i) => i >= 90 && cost(FULL * scale * scale, i) > FRAME).length).toBe(0);
  });

  it('does not return the pixels for a few slow frames in a row', () => {
    // The same GPU. Eight frames in a row take thirty, twice: some of the latest twelve are on time each time.
    const burst = (i: number): boolean => (i >= 40 && i < 48) || (i >= 100 && i < 108);
    const cost = (pixels: number, i: number): number => (burst(i) ? 30 : 4 + (16 * pixels) / FULL);
    const scales = run(new Pacer(), 600, cost);
    expect(scales.slice(20).every((scale) => scale < 1)).toBe(true);
    expect(scales.filter((scale, i) => i >= 30 && !burst(i) && cost(FULL * scale * scale, i) > FRAME).length).toBe(0);
  });

  it('does not return pixels that twelve late frames asked for when a third of the later frames are slow', () => {
    // The same GPU. For two seconds one frame in three takes twenty-six milliseconds whatever its size: as slow as its
    // frames in full were, but the others are on time now, and none was then.
    const slowed = (i: number): boolean => i >= 60 && i < 180 && i % 3 === 0;
    const cost = (pixels: number, i: number): number => (slowed(i) ? 26 : 4 + (16 * pixels) / FULL);
    const scales = run(new Pacer(), 900, cost);
    expect(scales.slice(20).every((scale) => scale < 1)).toBe(true);
    expect(scales.filter((scale, i) => i >= 30 && !slowed(i) && cost(FULL * scale * scale, i) > FRAME).length).toBe(0);
    // The slow frames took some more pixels for a while. The size this GPU needs is back within five seconds of them.
    expect(Math.min(...scales.slice(480))).toBeGreaterThan(0.65);
  });

  it('does not keep a smaller view through short stalls that look like slow frames of its own', () => {
    // A quarter of all frames take fifteen to twenty-five milliseconds whatever their size: late, but no later than a
    // GPU short of time would be. Fewer pixels are tried and do not help, and the whole picture comes back each time.
    for (const seed of [2, 84, 88, 109, 140, 250]) {
      const held = stalls(7200, 1 / 4, 15, 25, seed);
      const scales = run(new Pacer(), 7200, (pixels, i) => held[i] || 6 + pixels / 1e6);
      expect(scales.filter((scale) => scale < 1).length, `sequence ${seed}`).toBeLessThan(0.2 * scales.length);
      expect(scales.slice(-600).filter((scale) => scale === 1).length, `sequence ${seed}`).toBeGreaterThan(400);
    }
  });

  it('gives every step back when a second one did not help a view that could be drawn in time', () => {
    // One frame in three takes 28 ms whatever its size, the others six. While the first step down is judged the
    // slow ones take 22 for a moment, so the step looks like a gain and a second one follows it.
    const cost = (_pixels: number, i: number): number => (i % 3 ? 6 : i >= 36 && i < 80 ? 22 : 28);
    const scales = run(new Pacer(), 3600, cost);
    expect(Math.min(...scales)).toBeLessThan(0.45);
    // Neither size is kept: the whole picture is back within two seconds, and for most of the minute.
    expect(scales.slice(116, 236).every((scale) => scale === 1)).toBe(true);
    expect(scales.filter((scale) => scale < 1).length).toBeLessThan(0.1 * scales.length);
    expect(scales.at(-1)).toBe(1);
  });

  it('carries what it learned to a larger view of the same GPU', () => {
    const pacer = new Pacer();
    const cost = (pixels: number): number => 3 + (20 * pixels) / FULL;
    run(pacer, 600, cost);
    // The same GPU, a view of four times the pixels: its first frame in motion is already small enough.
    const first = pacer.scale(4 * FULL, 0.3);
    expect(cost(4 * FULL * first * first)).toBeLessThan(FRAME);
  });

  it('paces a 120 Hz display to sixty frames a second and a 90 Hz one to ninety', () => {
    const budgetOf = (hz: number): number => {
      const pacer = new Pacer();
      for (let i = 0; i < 40; i += 1) pacer.beat(1000 + (i * 1000) / hz);
      // The budget shows in what is called slow: a frame of 12 ms is on time at 60 and 120 Hz, late at 90 Hz.
      const scales = run(pacer, 200, () => 12);
      return Math.min(...scales);
    };
    expect(budgetOf(60)).toBe(1);
    expect(budgetOf(120)).toBe(1);
    expect(budgetOf(90)).toBeLessThan(1);
  });
});
