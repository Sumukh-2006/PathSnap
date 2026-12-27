// One finished match, ready to be played back. Pure data: nothing here draws.

const flip = ([lon, lat]) => [lat, lon];
export const flipAll = (parts) => parts.map((part) => part.map(flip));

/** Metres between two [lat, lon] positions; exact enough within one town. */
export function metres([a, b], [c, d]) {
  return Math.hypot((c - a) * 111195, (d - b) * 111195 * Math.cos(a * Math.PI / 180));
}

/** A route as numbered arcs, so a position is "arc number + share of it". */
class Path {
  constructor(parts) {
    this.arcs = [];
    this.length = 0;
    for (const part of flipAll(parts)) {
      for (let i = 1; i < part.length; i++) {
        const long = metres(part[i - 1], part[i]);
        this.arcs.push({ from: part[i - 1], to: part[i], at: this.length, long, starts: i === 1 });
        this.length += long;
      }
    }
  }

  /** Metres driven at a position given as arc number + share. */
  metresAt(position) {
    const k = Math.min(Math.floor(position), this.arcs.length - 1);
    return k < 0 ? 0 : this.arcs[k].at + (position - k) * this.arcs[k].long;
  }

  /** The arc, spot and heading (degrees from north) after so many metres. */
  spot(driven) {
    let low = 0, high = this.arcs.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.arcs[middle].at <= driven) low = middle; else high = middle - 1;
    }
    const { from, to, at, long } = this.arcs[low];
    const share = long ? Math.min(1, Math.max(0, (driven - at) / long)) : 0;
    return {
      arc: low,
      spot: [from[0] + share * (to[0] - from[0]), from[1] + share * (to[1] - from[1])],
      heading: Math.atan2((to[1] - from[1]) * Math.cos(from[0] * Math.PI / 180), to[0] - from[0]) * 180 / Math.PI,
    };
  }

  /** Lines covering arcs 0 up to, but not including, `end`. */
  linesBefore(end) {
    const lines = [];
    for (let k = 0; k < end; k++) {
      if (this.arcs[k].starts) lines.push([this.arcs[k].from]);
      lines.at(-1).push(this.arcs[k].to);
    }
    return lines;
  }
}

export class Replay {
  constructor(raw) {
    this.drive = raw.drive;
    this.model = raw.model;
    this.score = raw.score;
    this.points = raw.gps.map(flip);
    this.last = this.points.length - 1;
    this.route = new Path(raw.route);
    this.truth = new Path(raw.truth);
    this.along = raw.along.map((p) => this.route.metresAt(p));
    this.truthAlong = raw.truth_along.map((p) => this.truth.metresAt(p));
    this.decisions = raw.decisions.map(({ fix, candidates, options }) => ({
      fix, candidates, chosen: flip(options[0]), others: options.slice(1).map(flip) }));
    this.mistakes = raw.mistakes.map((m) => this.#mistake(m));
    this.frames = raw.frames && this.#frames(raw.frames);
    this.#countWrong(raw);
  }

  #mistake({ first, last, cause, stretches }) {
    const line = (wrong) => stretches.filter((s) => s.wrong === wrong).map((s) => s.line.map(flip));
    const sum = (wrong) => stretches.filter((s) => s.wrong === wrong).reduce((total, s) => total + s.metres, 0);
    // Shown at the GPS point where the match is farthest from the truth.
    let fix = first;
    for (let i = first; i <= last; i++) if (this.gap(i) > this.gap(fix)) fix = i;
    return { first, last, fix, cause, wrong: line(true), missed: line(false), wrongMetres: sum(true), missedMetres: sum(false) };
  }

  /** The live decoder's settled roads, shared between frames, and its guesses. */
  #frames(frames) {
    this.settled = [];
    return frames.map(({ at, settled, guess }) => {
      this.settled.push(...flipAll(settled));
      return { at, settled: this.settled.length, guess: flipAll(guess) };
    });
  }

  /** Metres of wrong road before each arc, for the running score. */
  #countWrong(raw) {
    const wrong = new Set();
    for (const s of raw.mistakes.flatMap((m) => m.stretches)) if (s.wrong) for (let k = 0; k < s.line.length - 1; k++) wrong.add(s.arc + k);
    this.wrongBefore = [0];
    this.route.arcs.forEach((arc, k) => this.wrongBefore.push(this.wrongBefore[k] + (wrong.has(k) ? arc.long : 0)));
    this.isWrong = wrong;
  }

  /** Metres of route driven at a (fractional) GPS point. */
  drivenAt(at) {
    const i = Math.min(Math.floor(at), this.last), next = this.along[i + 1] ?? this.along[i];
    return at >= this.last ? this.route.length : this.along[i] + (at - i) * (next - this.along[i]);
  }

  matched(i) { return this.route.spot(this.along[i]).spot; }
  trueSpot(i) { return this.truth.spot(this.truthAlong[i]).spot; }
  gap(i) { return metres(this.matched(i), this.trueSpot(i)); }

  /** Share of the matched road driven so far that is on the true route. */
  rightSoFar(at) {
    const driven = this.drivenAt(at);
    if (driven <= 0) return null;
    const { arc } = this.route.spot(driven), inArc = driven - this.route.arcs[arc].at;
    return 1 - (this.wrongBefore[arc] + (this.isWrong.has(arc) ? inArc : 0)) / driven;
  }

  /** Index of the newest decision made by GPS point i, or -1. */
  decisionAt(i) {
    let low = -1, high = this.decisions.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (this.decisions[middle].fix <= i) low = middle; else high = middle - 1;
    }
    return low;
  }

  /** Lines of road this replay's route drives and the other's does not. */
  onlyHere(other) {
    const key = (arc) => arc.from + ">" + arc.to, left = new Map(), lines = [];
    for (const arc of other.route.arcs) left.set(key(arc), (left.get(key(arc)) || 0) + 1);
    let open = false;
    for (const arc of this.route.arcs) {
      const n = left.get(key(arc)) || 0;
      left.set(key(arc), n - 1);
      if (n > 0) { open = false; continue; }
      if (open && !arc.starts) lines.at(-1).push(arc.to); else lines.push([arc.from, arc.to]);
      open = true;
    }
    return lines;
  }
}
