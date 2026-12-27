// The clock every view shares. `at` is a fractional GPS point number.

export const SPEEDS = [0.5, 1, 2, 4, 8];
const SECONDS = 60;      // a whole drive at normal speed
const LONG_STEP = 5;     // a step this many times the usual one gets extra time

export class Player {
  constructor(onChange) {
    this.onChange = onChange;
    this.at = 0; this.last = 0; this.speed = 1; this.playing = false;
    this.cost = [];
    this.frame = null;
  }

  /** Play these replays (of one drive) together. Where a route covers much
   *  more road than usual between two points, that step takes longer, so the
   *  vehicle never seems to jump. */
  load(replays) {
    this.last = replays[0].last;
    this.cost = Array(this.last).fill(1);
    for (const r of replays) {
      const usual = r.route.length / this.last;
      for (let i = 0; i < this.last; i++) this.cost[i] = Math.max(this.cost[i], (r.along[i + 1] - r.along[i]) / (LONG_STEP * usual));
    }
    this.at = Math.min(this.at, this.last);
  }

  get done() { return this.at >= this.last; }

  play() {
    if (this.playing || !this.last) return;
    if (this.done) this.at = 0;
    this.playing = true;
    let before = performance.now();
    const tick = (now) => {
      const elapsed = Math.min(100, Math.max(0, now - before)) / 1000;   // a hidden tab must not leap ahead
      before = now;
      let budget = elapsed * this.speed * this.last / SECONDS;
      while (budget > 0 && !this.done) {
        const i = Math.floor(this.at), step = Math.min(i + 1 - this.at, budget / this.cost[i]);
        budget -= step * this.cost[i];
        this.at = i + 1 - this.at - step < 1e-6 ? i + 1 : this.at + step;
      }
      if (this.done) { this.at = this.last; this.playing = false; }
      this.frame = this.playing ? requestAnimationFrame(tick) : null;
      this.onChange(elapsed);
    };
    this.frame = requestAnimationFrame(tick);
    this.onChange(0);
  }

  pause() {
    cancelAnimationFrame(this.frame);
    this.playing = false;
    this.onChange(0);
  }

  toggle() { if (this.playing) this.pause(); else this.play(); }

  seek(at) {
    this.at = Math.min(this.last, Math.max(0, at));
    this.onChange(0);
  }

  /** To the GPS point before or after this one, and stop there. */
  step(by) {
    cancelAnimationFrame(this.frame);
    this.playing = false;
    this.seek(by > 0 ? Math.floor(this.at) + by : Math.ceil(this.at) + by);
  }
}
