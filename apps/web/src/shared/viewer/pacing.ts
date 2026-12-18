// Keeps a view in motion inside the display's frame budget by drawing it with fewer pixels. The settled picture is always
// drawn in full, so a GPU that is fast enough never sees a difference. It reads only how long frames that were going to be
// drawn anyway took to leave the GPU: a renderer times its own frames and reports them to `sample`.
const SIXTY = 1000 / 60;

export class Pacer {
  /** The pixels a frame in motion can hold and still be on time. Unknown (no limit) until frames have been late. */
  #afford = Infinity;
  /** The time one frame has: the longest whole number of display periods that still makes sixty frames a second. */
  #budget = SIXTY;
  /** How long each of the latest thirty-six frames took. */
  #recent: number[] = [];
  /** Frames of a picture just made larger that are still to be passed over. */
  #grace = 0;
  /** The frames since the size last changed or was last weighed, how many of them were slow, and the share that is usual. */
  #seen = 0;
  #slow = 0;
  #usual = 0;
  /** How many frames pass between two weighings. A try for more pixels that fails doubles it. */
  #patience = 60;
  /** The try under way: what was afforded before it, its age in frames and the slow frames it has had. */
  #before = Infinity;
  #age = Infinity;
  #tried = 0;
  /**
   * The last time pixels were taken away: what was afforded then, the pixels and time of the slow frames, the middle
   * one of the latest twelve frame times, whether no frame of that size was on time, and the share of slow frames usual
   * before.
   */
  #cut = { afford: Infinity, pixels: 0, ms: 0, mid: 0, dense: false, usual: 0 };
  /** The first of a run of such times: what was afforded then, the pixels of the view, the middle one of its frame times, and whether none was on time. */
  #first = { afford: Infinity, pixels: 0, mid: 0, dense: false };
  /** Runs of late frames, one after another, that a smaller view was no faster than that one. */
  #vain = 0;
  /** Frames left to look away for after fewer pixels did not help, how long the next such time lasts, and the pixels it is about. */
  #away = 0;
  #rest = 60;
  #futile = 0;
  /** The pixels of the view at rest and of its frames in motion, as last asked. */
  #whole = 0;
  #drawn = 0;
  #last = 0;
  #gaps: number[] = [];

  /**
   * An animation frame at `now`. Frames that follow one another show the display's period: a late frame takes longer,
   * never shorter, so the second shortest gap of a run is the period (a 120 Hz display is paced to 60, a 90 Hz one to 90).
   */
  beat(now: number): void {
    const gap = now - this.#last;
    this.#last = now;
    if (gap < 3 || gap > 100) return;
    this.#gaps.push(gap);
    if (this.#gaps.length < 30) return;
    const period = Math.min(SIXTY, this.#gaps.sort((a, b) => a - b)[1]!);
    this.#gaps = [];
    this.#budget = period * Math.floor((SIXTY + 0.6) / period);
  }

  /** The share of each edge a frame in motion is drawn at, for a view that holds `pixels` in full. Never under `floor`. */
  scale(pixels: number, floor: number): number {
    const scale = Math.max(floor, Math.min(1, Math.sqrt(this.#afford / pixels)));
    this.#whole = pixels;
    this.#drawn = pixels * scale * scale;
    // What cannot be taken away is not counted as taken: a view held at the floor grows from the floor.
    if (this.#afford < this.#drawn) this.#afford = this.#drawn;
    return scale;
  }

  /**
   * A frame in motion that held `pixels` left the GPU `ms` after it was begun. That time includes a share the browser
   * adds to every frame, which no change of size removes, so it is only ever compared with the whole budget.
   */
  sample(ms: number, pixels: number): void {
    // A frame of another size was on its way when the size changed, or belongs to another view.
    if (Math.abs(pixels - this.#drawn) > 0.08 * this.#drawn) return;
    // A GPU that saves power runs as slowly as its load allows, and takes a few frames to speed up for a larger
    // picture. Those frames are late whatever it can do.
    if (this.#grace > 0) {
      this.#grace -= 1;
      return;
    }
    const limit = 0.85 * this.#budget;
    this.#recent.push(ms);
    if (this.#recent.length > 36) this.#recent.shift();
    // No frame of this size is on time when all but one of the latest twelve are late: a GPU short of time has no
    // quick frames, and a stall of another program's seldom lasts that long.
    const latest = this.#recent.slice(-12);
    const order = [...latest].sort((a, b) => a - b);
    const dense = order.length === 12 && order[1]! > limit;
    // Fewer pixels did not help a view of this size a moment ago. A larger view is news. So is a view that has no frame
    // on time, the first time: that one does need fewer, and the slow frames seen after they were taken were another
    // program's. Where the same is found again, the frames are late whatever their size.
    if (this.#away > 0) {
      this.#away -= 1;
      if (pixels <= 1.3 * this.#futile && !(dense && this.#rest <= 120)) return;
      this.#away = 0;
    }
    // A frame that took more than two frames' time was held up by something other than its pixels, unless no frame of
    // its size is on time: another program had the GPU. Such a frame is not counted as slow.
    const own = (time: number): boolean => time > limit && (time <= 2 * this.#budget || dense);
    const late = own(ms);
    const slow = latest.filter(own);
    // Some frames are on time, and yet a third are late in each of three dozens running: more than half a second,
    // which no change of the GPU's clock takes.
    const lasting = this.#recent.length === 36 && [0, 12, 24].every((from) => this.#recent.slice(from, from + 12).filter(own).length >= 4);
    // A view whose usual frame has time to spare is not short of time when a few frames in a row are late: the clock
    // of a GPU that saves power dips now and then and takes a few frames to rise again, at any size. Where the usual
    // frame is close to late, a third of a dozen late is want of time.
    const usual = [...this.#recent].sort((a, b) => a - b)[this.#recent.length >> 1]!;
    const short = order.length === 12 && slow.length >= 4 && usual > 0.9 * limit;
    this.#seen += 1;
    if (late) this.#slow += 1;
    const trying = this.#age < 90;
    if (trying) {
      this.#age += 1;
      if (late) this.#tried += 1;
      // The pixels last added have held for a second and a half: the next try may come sooner.
      if (this.#age === 90) this.#patience = Math.max(60, this.#patience / 2);
    }
    // Fewer pixels are for a view that has no frame on time, whose late frames keep coming, or whose usual frame is
    // close to late. Pixels on trial are judged at once: three late frames among their first six are enough.
    if (dense || lasting || short || (trying && this.#age <= 6 && this.#tried >= 3)) {
      const worst = slow.reduce((a, b) => a + b, 0) / slow.length;
      if (trying) {
        // The pixels just added were too many: back to what worked, and twice as long before the next try.
        this.#afford = this.#before;
        this.#patience = Math.min(900, this.#patience * 2);
      } else if (pixels < 0.9 * this.#cut.pixels && worst > 0.85 * this.#cut.ms && (dense || !this.#cut.dense)) {
        // Fewer pixels did not make the frames faster, so their time is not spent on pixels. Where no frame was on
        // time before and some are now, they did: the slow frames left have another cause. A step that did not help
        // says the same of the steps before it, each of which was kept on one reading, unless the view they began
        // with had no frame on time: they are all given back.
        this.#return();
      } else {
        const mid = order[(order.length - 1) >> 1]!;
        if (pixels < 0.9 * this.#first.pixels && mid > limit && mid > 0.85 * this.#first.mid) {
          // Most frames of the smaller view are late, and take as long as those of the whole one did, although one
          // step down seemed to help or the view is as small as it may be. Three such runs in a row are no stall of
          // another program's: none of the pixels were the ones to take. The size holds while this is counted.
          if (++this.#vain === 3) this.#giveBack(this.#first.afford, this.#first.pixels);
        } else {
          // As many pixels as would have met six tenths of the budget, if all of the time were spent on pixels.
          const earlier = this.#seen - this.#recent.length;
          this.#vain = 0;
          if (!this.#first.pixels) this.#first = { afford: this.#afford, pixels, mid, dense };
          this.#cut = { afford: this.#afford, pixels, ms: worst, mid, dense, usual: earlier >= 24 ? Math.max(0, this.#slow - this.#recent.filter(own).length) / earlier : this.#usual };
          this.#afford = Math.min(this.#afford, pixels * Math.max(0.3, Math.min(0.85, (0.6 * this.#budget) / worst)));
        }
      }
      this.#settle();
      return;
    }
    if (this.#seen < this.#patience) return;
    // A weighing: the share of slow frames at this size.
    const share = this.#slow / this.#seen;
    this.#seen = this.#slow = 0;
    if (trying) return;
    const calm = share <= 0.02;
    // The usual frame was close to late when pixels were taken away, and is no faster now for having fewer: a GPU that
    // saves power has slowed to its load, and will again. Such a view is left alone for half a minute.
    const idle = this.#cut.mid > 0.9 * limit && pixels < 0.9 * this.#cut.pixels && usual > 0.85 * this.#cut.mid;
    if (this.#cut.pixels && (idle || (!calm && this.#cut.usual > 0.02 && share > 0.5 * this.#cut.usual))) {
      // Or as many slow frames as were usual before. It was not the pixels, in this step or in those before it.
      this.#return();
      if (idle) this.#away = 1800;
      this.#settle();
      return;
    }
    this.#usual = share;
    this.#vain = 0;
    if (calm) {
      // The pixels last taken away were the ones to take, and whatever is taken away next is the first of a new run.
      this.#cut.pixels = this.#first.pixels = 0;
      this.#rest = 60;
    }
    if (this.#afford === Infinity) return;
    if (this.#afford >= this.#whole) {
      // The view is drawn in full already. A limit learned on a larger view is forgotten once it is far away.
      if (calm) this.#afford = this.#afford > 4 * this.#whole ? Infinity : this.#afford * 1.25;
      return;
    }
    if (share > 0.2) return;
    // More pixels are tried: as many as the slowest of the latest frames leaves room for, if all of its time went on
    // pixels, and a quarter more at least. What a GPU has room for shows only when it is asked.
    this.#before = this.#afford;
    this.#afford *= Math.max(1.25, Math.min(2, (0.8 * limit) / Math.max(...latest.filter((time) => time <= limit || own(time)))));
    this.#age = this.#tried = 0;
    this.#recent = [];
    this.#grace = 4;
  }

  /** The pixels last taken away come back, and with them those of the steps before, unless no frame was on time then. */
  #return(): void {
    const from = !this.#first.dense && this.#first.pixels > this.#cut.pixels ? this.#first : this.#cut;
    this.#giveBack(from.afford, from.pixels);
  }

  /**
   * Pixels taken away come back: what was afforded when a view of `pixels` was made smaller. The pacer then looks away
   * from views of that size, for twice as long each time this happens.
   */
  #giveBack(afford: number, pixels: number): void {
    this.#afford = afford;
    this.#futile = pixels;
    if (pixels >= this.#first.pixels) this.#first.pixels = 0;
    this.#cut.pixels = this.#vain = 0;
    this.#away = this.#rest = Math.min(1800, this.#rest * 2);
    this.#grace = 4;
  }

  /** The size has been decided on other grounds than a weighing: what was counted so far belongs to the old one. */
  #settle(): void {
    this.#recent = [];
    this.#seen = this.#slow = 0;
    this.#age = Infinity;
  }
}

/** One for each way of drawing: what a GPU can hold in time is learned once for the page, not once for each viewer. */
export const pacers = { webgl2: new Pacer(), webgpu: new Pacer() };
