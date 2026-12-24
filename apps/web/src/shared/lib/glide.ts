// A mark that says "here" (the plate under the current item of the rail, the line under a tab, the key of a segmented
// control) is drawn in another place when the state changes. To the eye it is still one thing: it sets out from where the last
// mark of its group stood, with the speed that one had, and comes to rest like a damped spring. A new change takes it
// over at any moment. The movement runs on the compositor, so it stays even while a page is being built behind it. Under
// reduced motion the mark is simply in its new place.
import { useCallback } from 'react';
import { motionReduced } from './motion';

/** The spring of UX_SPEC 8.8 for shared elements: stiffness 380, damping 34. */
const DECAY = 34 / 2;
const PULSE = Math.sqrt(380 - DECAY ** 2);
/** In seconds: `--dur-4`, the longest a movement may take. By then a mark that came 400 px is within a pixel of its place. */
const LENGTH = 0.4;
/** A mark that vanished longer ago than this (in ms) is not the one that appears now. */
const MEMORY = 1500;

/** How far from rest a thing is after `t` seconds, and how fast it moves, if it began `x` away with the speed `v`. */
export function springAt(x: number, v: number, t: number): [number, number] {
  const swing = (v + DECAY * x) / PULSE;
  const size = Math.exp(-DECAY * t);
  const cos = Math.cos(PULSE * t);
  const sin = Math.sin(PULSE * t);
  return [size * (x * cos + swing * sin), size * (v * cos - (x * PULSE + DECAY * swing) * sin)];
}

/** Left, top, width and height within the group, in px. */
type Box = [number, number, number, number];
interface Mark {
  el: HTMLElement;
  /** Its flight: how far it began from its place, how fast, and when. */
  from: Box;
  speed: Box;
  began: number;
}
interface Left {
  box: Box;
  speed: Box;
  at: number;
}

const marks = new Map<string, Mark>();
const left = new Map<string, Left>();
const REST: Box = [0, 0, 0, 0];

function boxOf(el: HTMLElement): Box {
  const frame = el.closest<HTMLElement>('[data-glide]');
  const own = el.getBoundingClientRect();
  const outer = frame?.getBoundingClientRect();
  return [own.left - (outer?.left ?? 0) + (frame?.scrollLeft ?? 0), own.top - (outer?.top ?? 0) + (frame?.scrollTop ?? 0), own.width, own.height];
}

/**
 * The `ref` of the mark. Give it to whichever item is current; the element around the group carries `data-glide`, and its
 * marks are measured within it. `group` is unique in the page.
 */
export function useGlide(group: string): (el: HTMLElement | null) => void {
  return useCallback(
    (el) => {
      const now = performance.now();
      if (!el) {
        // The old mark is still in the page at this moment, wherever its flight has taken it.
        const mark = marks.get(group);
        marks.delete(group);
        if (!mark?.el.isConnected) return;
        const t = (now - mark.began) / 1000;
        const speed = t < LENGTH ? (mark.from.map((x, i) => springAt(x, mark.speed[i]!, t)[1]) as Box) : REST;
        left.set(group, { box: boxOf(mark.el), speed, at: now });
        return;
      }
      const last = left.get(group);
      left.delete(group);
      const box = boxOf(el);
      const mark: Mark = { el, from: REST, speed: REST, began: 0 };
      marks.set(group, mark);
      if (!last || now - last.at > MEMORY || motionReduced() || typeof el.animate !== 'function' || !box[2] || !box[3]) return;
      const from = last.box.map((x, i) => x - box[i]!) as Box;
      if (from.every((x) => Math.abs(x) < 0.5)) return;
      Object.assign(mark, { from, speed: last.speed, began: now });
      const steps = Math.round(LENGTH * 100);
      const frames = Array.from({ length: steps + 1 }, (_, k) => {
        const [x, y, w, h] = (k === steps ? REST : from.map((d, i) => springAt(d, last.speed[i]!, k / 100)[0])) as Box;
        return { transformOrigin: '0 0', transform: `translate(${x}px, ${y}px) scale(${1 + w / box[2]}, ${1 + h / box[3]})` };
      });
      el.animate(frames, { duration: 1000 * LENGTH });
    },
    [group],
  );
}
