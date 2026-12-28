// The map behind the story: one drive, drawn on two canvases. The story says
// what should be seen (`goal`); the scene eases towards it on every frame.

import { Spring, calm, clamp, mix, pointer, smooth } from "./motion.js";

const BASE = 16;                     // world units are the map's pixels at this zoom
const SIZE = 256 * 2 ** BASE;
const TILES = 320, AT_ONCE = 8;      // map tiles kept, and loaded together
const RINGS = 30;                    // steps of refraction towards the lens's rim
const css = getComputedStyle(document.documentElement);
const C = Object.fromEntries(["ground", "raised", "road", "ink", "soft", "gps", "route", "bad", "truth"].map((n) => [n, css.getPropertyValue("--" + n).trim()]));
const rate = (speed, dt) => (calm.matches ? 1 : 1 - Math.exp(-dt * speed));

export class Scene {
  constructor(canvas, tiles) {
    this.canvas = canvas; this.pen = canvas.getContext("2d");
    this.under = tiles; this.underPen = tiles.getContext("2d");
    this.glass = document.createElement("canvas");
    this.kept = new Map(); this.loading = 0;
    this.built = new Map();
    this.goal = { noise: 1, dots: 1, gaps: 0, roads: .5, tiles: 0, at: 0, route: 0, probe: 0, lens: 0, others: 0 };
    this.now = { ...this.goal };
    this.lens = new Spring([innerWidth * .7, innerHeight * .5], 130, 17);
    this.snapped = new Spring([0, 0], 260, 15);
    this.stale = true;
    this.resize();
  }

  resize() {
    this.sharp = Math.min(2, devicePixelRatio || 1);
    this.width = innerWidth; this.height = innerHeight;
    this.canvas.width = this.width * this.sharp; this.canvas.height = this.height * this.sharp;
    this.under.width = this.width; this.under.height = this.height;
    this.radius = clamp(Math.min(this.width, this.height) * .21, 92, 190);
    this.stale = true;
  }

  /** Show a drive; `replay` is the answer that is drawn. Built once, then kept. */
  load(roads, replay) {
    const kept = this.built.get(replay.drive);
    if (kept) { Object.assign(this, kept); this.stale = true; return; }
    const [lat, lon] = replay.points[0];
    this.origin = absolute([lat, lon]);
    this.metre = SIZE / (40075016.7 * Math.cos(lat * Math.PI / 180));     // world units per metre
    this.replay = replay;
    this.roads = roads.map((line) => line.map(([x, y]) => this.world([y, x])));
    this.network = this.#path(this.roads);
    const driven = replay.truth.arcs.map((arc) => [this.world(arc.from), this.world(arc.to)]);
    this.dots = replay.points.map((p) => {
      const [x, y] = this.world(p), a = Math.random() * 6.283;
      return { x, y, u: Math.random(), v: Math.random(), late: Math.random(), a, dx: 0, dy: 0, vx: 0, vy: 0, real: closest([x, y], driven) };
    });
    this.whole = this.#path(replay.route.linesBefore(replay.route.arcs.length).map((l) => l.map((p) => this.world(p))));
    this.settled = replay.settled.map((l) => this.#path([l.map((p) => this.world(p))]));
    this.guesses = replay.frames.map((f) => this.#path(f.guess.map((l) => l.map((p) => this.world(p)))));
    this.heading = replay.route.spot(0).heading;
    const { origin, metre, roads: lines, network, dots, whole, settled, guesses, heading } = this;
    this.built.set(replay.drive, { origin, metre, replay, roads: lines, network, dots, whole, settled, guesses, heading });
    this.stale = true;
  }

  /** The other algorithm's answer, seen only through the lens. */
  setOther(replay) {
    const flat = (lines) => lines.map((l) => l.map((p) => this.world(p)));
    this.other = this.#path(flat(replay.route.linesBefore(replay.route.arcs.length)));
    this.wrong = this.#path(flat(replay.mistakes.flatMap((m) => m.wrong)));
    this.stale = true;
  }

  /** Measured from the drive's start, so that the numbers stay small and exact. */
  world(place) { const [x, y] = absolute(place); return [x - this.origin[0], y - this.origin[1]]; }
  #path(lines) {
    const path = new Path2D();
    for (const line of lines) line.forEach(([x, y], i) => path[i ? "lineTo" : "moveTo"](x, y));
    return path;
  }

  // ---- camera --------------------------------------------------------------

  /** A camera that shows these GPS points inside `area` (screen pixels). */
  frame(first, last, area, most = 18) {
    const seen = this.dots.slice(first, last + 1), xs = seen.map((d) => d.x), ys = seen.map((d) => d.y);
    const [l, r, t, b] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const zoom = Math.min(most, BASE + Math.log2(Math.min((area.right - area.left) / (r - l || 1), (area.bottom - area.top) / (b - t || 1))));
    return { x: (l + r) / 2, y: (t + b) / 2, zoom, ...middle(area) };
  }
  look(view) { this.aim = view; if (!this.eye) { this.eye = { ...view }; this.stale = true; } }
  /** Travel to a view in one even move. */
  fly(to, ms) {
    this.aim = to;
    if (calm.matches) { this.eye = { ...to }; this.stale = true; return Promise.resolve(); }
    return new Promise((done) => { this.trip = { from: { ...this.eye }, to, ms, gone: 0, done }; });
  }
  #travel(dt) {
    const { from, to, ms, done } = this.trip, t = clamp((this.trip.gone += dt * 1000) / ms), e = t < .5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
    // While zooming, ground must be covered at the pace the map grows, or the way there bends.
    const by = to.zoom - from.zoom, s = Math.abs(by) < .01 ? e : (1 - 2 ** (-by * e)) / (1 - 2 ** -by);
    for (const k of ["x", "y"]) this.eye[k] = mix(from[k], to[k], s);
    for (const k of ["zoom", "fx", "fy"]) this.eye[k] = mix(from[k], to[k], e);
    this.moved = true;
    if (t === 1) { this.trip = null; done(); }
  }
  toScreen(x, y) { const k = 2 ** (this.eye.zoom - BASE); return [this.eye.fx + (x - this.eye.x) * k, this.eye.fy + (y - this.eye.y) * k]; }
  toWorld(x, y) { const k = 2 ** (this.eye.zoom - BASE); return [this.eye.x + (x - this.eye.fx) / k, this.eye.y + (y - this.eye.fy) / k]; }

  /** The car's place in the world at GPS point `at`. */
  carAt(at) { const s = this.replay.route.spot(this.replay.drivenAt(at)); return { spot: this.world(s.spot), heading: s.heading }; }

  // ---- roads near a point ----------------------------------------------------

  /** The closest spot on each of the nearest roads: [{x, y, metres}], nearest first. */
  nearest([x, y], many = 4) {
    const found = [];
    for (const line of this.roads) {
      let best = null;
      for (let i = 1; i < line.length; i++) {
        const [sx, sy] = foot([x, y], line[i - 1], line[i]), d = Math.hypot(sx - x, sy - y);
        if (!best || d < best.d) best = { x: sx, y: sy, d };
      }
      if (best) found.push(best);
    }
    found.sort((a, b) => a.d - b.d);
    const apart = [];
    for (const f of found) {
      if (apart.length === many) break;
      // Two roads meeting at a corner share one spot; count it once.
      if (apart.every((o) => Math.hypot(o.x - f.x, o.y - f.y) > 3 * this.metre)) apart.push({ x: f.x, y: f.y, metres: f.d / this.metre });
    }
    return apart;
  }

  // ---- one frame -------------------------------------------------------------

  draw(time, dt) {
    if (!this.replay || !this.aim) return;
    let busy = this.stale;
    const follow = rate(this.aim.speed ?? 4.5, dt), ease = rate(6, dt);
    if (this.trip) { this.#travel(dt); busy = true; } else for (const k of ["x", "y", "zoom", "fx", "fy"]) {
      const left = this.aim[k] - this.eye[k];
      if (Math.abs(left) > 1e-3) { this.eye[k] += left * follow; busy = this.moved = true; }
    }
    for (const k in this.goal) {
      const left = this.goal[k] - this.now[k];
      if (left) { this.now[k] = Math.abs(left) < 1e-3 ? this.goal[k] : this.now[k] + left * ease; busy = true; }
    }
    if (this.now.lens > .01 && this.lens.step(dt)) busy = true;
    if (this.now.probe > .01 && this.point) {
      this.close = this.nearest(this.point);
      if (this.close[0]) this.snapped.goal = [this.close[0].x, this.close[0].y];
      this.snapped.step(dt);
      busy = true;
    }
    if (this.#moveDots(dt) || (this.now.noise > .01 && !calm.matches)) busy = true;
    if (this.moved || this.stale || (this.now.tiles > .01 && !this.tiled)) this.#drawTiles();
    this.under.style.opacity = .6 * this.now.tiles;
    if (!busy) return;
    this.stale = this.moved = false;

    const { pen, now } = this;
    pen.setTransform(1, 0, 0, 1, 0, 0);
    pen.clearRect(0, 0, this.canvas.width, this.canvas.height);
    this.#camera(pen);
    this.#stroke(pen, this.network, C.road, this.roadWidth, now.roads);
    // From afar the route covers the dots it has passed; close up they lie on top.
    const above = this.eye.zoom > 16.6 || now.route < .01, flat = () => pen.setTransform(this.sharp, 0, 0, this.sharp, 0, 0);
    flat();
    if (now.gaps > .01) this.#drawGaps(pen);
    if (now.dots > .01 && !above) this.#drawDots(pen, time);
    this.#camera(pen);
    if (now.route > .01) this.#drawRoute(pen);
    flat();
    if (now.dots > .01 && above) this.#drawDots(pen, time);
    if (now.route > .01 && now.at < this.replay.last) this.#drawCar(pen, time);
    if (now.probe > .01) this.#drawProbe(pen);
    if (now.lens > .01 && this.other) this.#drawLens(pen);
  }

  get roadWidth() { return clamp((this.eye.zoom - 11.5) * .8, .8, 7); }
  #camera(pen, sharp = this.sharp, fx = this.eye.fx, fy = this.eye.fy, x = this.eye.x, y = this.eye.y, zoom = this.eye.zoom) {
    const k = sharp * 2 ** (zoom - BASE);
    pen.setTransform(k, 0, 0, k, sharp * fx - x * k, sharp * fy - y * k);
    this.pixel = sharp / k;          // world units per screen pixel
    pen.lineJoin = pen.lineCap = "round";
  }
  #stroke(pen, path, colour, width, alpha = 1, dash = []) {
    pen.globalAlpha = alpha; pen.strokeStyle = colour; pen.lineWidth = width * this.pixel;
    pen.setLineDash(dash.map((d) => d * this.pixel));
    pen.stroke(path);
    pen.setLineDash([]); pen.globalAlpha = 1;
  }

  /** The live decoder's view: roads it has settled on, and its open guess. */
  #drawRoute(pen) {
    const r = this.replay, { at, route } = this.now, wide = clamp(this.eye.zoom - 11, 3, 6);
    const line = (path, a = 1) => {
      this.#stroke(pen, path, C.route, wide * 3.4, .15 * route * a);
      this.#stroke(pen, path, C.ground, wide * 1.7, .8 * route * a);
      this.#stroke(pen, path, C.route, wide, route * a);
    };
    if (at >= r.last - .5) return line(this.whole);
    let low = -1, high = r.frames.length - 1;
    while (low < high) { const m = (low + high + 1) >> 1; if (r.frames[m].at <= at + 1) low = m; else high = m - 1; }
    if (low < 0) return;
    const done = new Path2D();
    for (const p of this.settled.slice(0, r.frames[low].settled)) done.addPath(p);
    line(done);
    this.#stroke(pen, this.guesses[low], C.ground, wide * 1.8, .75 * route);
    this.#stroke(pen, this.guesses[low], C.route, wide * .9, route, [1, 9]);
  }

  #moveDots(dt) {
    if (calm.matches || this.now.dots < .01) return false;
    let moving = false;
    const h = Math.min(dt, .033);
    for (const d of this.dots) {
      const px = (d.sx ?? -1e5) - pointer.x, py = (d.sy ?? -1e5) - pointer.y, far = Math.hypot(px, py);
      if (far < 120 && this.now.probe < .5 && this.now.lens < .5) { const f = (1 - far / 120) ** 2 * 5200 / (far || 1); d.vx += px * f * h; d.vy += py * f * h; }
      if (!d.dx && !d.dy && !d.vx && !d.vy) continue;
      d.vx += (-90 * d.dx - 11 * d.vx) * h; d.vy += (-90 * d.dy - 11 * d.vy) * h;
      d.dx += d.vx * h; d.dy += d.vy * h;
      if (Math.abs(d.dx) + Math.abs(d.dy) + Math.abs(d.vx) + Math.abs(d.vy) < .3) d.dx = d.dy = d.vx = d.vy = 0; else moving = true;
    }
    return moving;
  }

  #drawDots(pen, time) {
    const { noise, dots, at, route } = this.now, k = 2 ** (this.eye.zoom - BASE), big = clamp((this.eye.zoom - 12.5) * 1.05, 1.9, 5);
    const passed = route > .5 ? at : Infinity;
    pen.fillStyle = C.gps;
    this.dots.forEach((d, i) => {
      let x = this.eye.fx + (d.x - this.eye.x) * k, y = this.eye.fy + (d.y - this.eye.y) * k, size = big;
      if (noise > .001) {
        const n = smooth(noise * 1.7 - .7 * d.late), t = calm.matches ? 0 : time / 1000;
        x = mix(x, (d.u * 1.1 - .05) * this.width + 26 * Math.sin(t * .5 + d.a), n);
        y = mix(y, (d.v * 1.1 - .05) * this.height + 26 * Math.cos(t * .42 + d.a * 2), n);
        size = mix(big, 1.4 + 2.6 * d.late, n);
      }
      d.sx = x; d.sy = y;
      x += d.dx; y += d.dy;
      if (x < -9 || y < -9 || x > this.width + 9 || y > this.height + 9) return;
      pen.globalAlpha = dots * (i <= passed ? .95 : .4) * (noise > .001 ? mix(1, .35 + .65 * d.late, noise) : 1);
      pen.beginPath(); pen.arc(x, y, size, 0, 7); pen.fill();
    });
    pen.globalAlpha = 1;
  }

  /** From each GPS point to the road that was really driven. */
  #drawGaps(pen) {
    pen.strokeStyle = C.ink; pen.lineWidth = 1.5; pen.globalAlpha = .75 * this.now.gaps;
    pen.beginPath();
    for (const d of this.dots) {
      const [x, y] = this.toScreen(d.x, d.y), [a, b] = this.toScreen(...d.real);
      if (x < 0 || y < 0 || x > this.width || y > this.height) continue;
      pen.moveTo(x, y); pen.lineTo(mix(x, a, this.now.gaps), mix(y, b, this.now.gaps));
    }
    pen.stroke();
    pen.globalAlpha = 1;
  }

  #drawCar(pen, time) {
    const { spot, heading } = this.carAt(this.now.at), [x, y] = this.toScreen(...spot);
    this.heading += ((heading - this.heading + 540) % 360 - 180) * (calm.matches ? 1 : .2);
    pen.globalAlpha = this.now.route;
    pen.fillStyle = "rgb(34 211 238 / .16)"; pen.strokeStyle = "rgb(34 211 238 / .6)"; pen.lineWidth = 1;
    pen.beginPath(); pen.arc(x, y, 21 + (calm.matches ? 0 : 2 * Math.sin(time / 300)), 0, 7); pen.fill(); pen.stroke();
    pen.save();
    pen.translate(x, y); pen.rotate(this.heading * Math.PI / 180);
    pen.beginPath(); pen.moveTo(0, -13); pen.lineTo(10, 11); pen.lineTo(0, 6); pen.lineTo(-10, 11); pen.closePath();
    pen.fillStyle = C.ink; pen.fill();
    pen.restore();
    pen.globalAlpha = 1;
  }

  /** The visitor's own point, and the roads pulling at it. */
  #drawProbe(pen) {
    if (!this.point || !this.close?.length) return;
    const [x, y] = this.toScreen(...this.point), near = this.close[0].metres, a = this.now.probe;
    pen.lineCap = "round";
    this.close.forEach((spot, i) => {
      const [sx, sy] = this.toScreen(spot.x, spot.y), pull = clamp(1.25 - spot.metres / (near + 45), .12, 1);
      pen.globalAlpha = a * pull * (i ? .8 : 1);
      pen.strokeStyle = i ? C.soft : C.ink; pen.lineWidth = i ? 1.5 : 2.5;
      pen.setLineDash(i ? [2, 6] : []);
      pen.beginPath(); pen.moveTo(x, y); pen.lineTo(sx, sy); pen.stroke();
      pen.setLineDash([]);
      if (i) { pen.fillStyle = C.ground; pen.strokeStyle = C.soft; pen.beginPath(); pen.arc(sx, sy, 5, 0, 7); pen.fill(); pen.stroke(); }
    });
    const [gx, gy] = this.toScreen(...this.snapped.at);
    pen.globalAlpha = a;
    pen.fillStyle = "rgb(34 211 238 / .2)"; pen.beginPath(); pen.arc(gx, gy, 20, 0, 7); pen.fill();
    pen.fillStyle = C.ground; pen.strokeStyle = C.route; pen.lineWidth = 4; pen.beginPath(); pen.arc(gx, gy, 9, 0, 7); pen.fill(); pen.stroke();
    pen.globalAlpha = 1;
  }

  /** A ball of glass: a second drawing of the map, bent towards the rim. */
  #drawLens(pen) {
    const r = this.radius * smooth(this.now.lens), [x, y] = this.lens.at, size = Math.ceil(2 * r * 1.5), s = this.sharp;
    if (r < 4) return;
    if (this.glass.width !== Math.ceil(size * s)) this.glass.width = this.glass.height = Math.ceil(size * s);
    const g = this.glass.getContext("2d"), [wx, wy] = this.toWorld(x, y);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.fillStyle = "#1a2636"; g.fillRect(0, 0, this.glass.width, this.glass.height);
    this.#camera(g, s, size / 2, size / 2, wx, wy, this.eye.zoom);
    this.#stroke(g, this.network, "#51677f", this.roadWidth);
    const wide = clamp(this.eye.zoom - 11, 3, 6);
    this.#stroke(g, this.other, C.route, wide);
    this.#stroke(g, this.wrong, "#1a2636", wide * 2.2);
    this.#stroke(g, this.wrong, C.bad, wide * 1.5);

    pen.save();
    pen.shadowColor = "rgb(0 0 0 / .6)"; pen.shadowBlur = 40 * s; pen.shadowOffsetY = 14 * s;
    pen.fillStyle = "#1a2636"; pen.beginPath(); pen.arc(x, y, r, 0, 7); pen.fill();
    pen.restore();
    // Rings from the rim inwards; each covers the middle of the one before.
    for (let n = RINGS; n > 0; n--) {
      const out = n / RINGS, edge = r * Math.sqrt(1 - (1 - out) ** 2 * .999), zoom = 1.18 - .5 * (edge / r) ** 7, d = size * zoom;
      pen.save();
      pen.beginPath(); pen.arc(x, y, edge, 0, 7); pen.clip();
      pen.drawImage(this.glass, x - d / 2, y - d / 2, d, d);
      pen.restore();
    }
    const shine = pen.createRadialGradient(x - r * .35, y - r * .5, r * .05, x, y, r);
    shine.addColorStop(0, "rgb(255 255 255 / .20)"); shine.addColorStop(.45, "rgb(255 255 255 / .03)"); shine.addColorStop(.86, "rgb(255 255 255 / 0)"); shine.addColorStop(1, "rgb(190 235 255 / .30)");
    pen.fillStyle = shine; pen.beginPath(); pen.arc(x, y, r, 0, 7); pen.fill();
    pen.lineWidth = 1.5; pen.strokeStyle = "rgb(241 245 249 / .65)"; pen.beginPath(); pen.arc(x, y, r, 0, 7); pen.stroke();
    pen.lineWidth = 3; pen.lineCap = "round"; pen.strokeStyle = "rgb(255 255 255 / .7)"; pen.beginPath(); pen.arc(x, y, r * .93, 3.75, 4.5); pen.stroke();
  }

  // ---- map tiles ---------------------------------------------------------------

  #drawTiles() {
    const pen = this.underPen;
    pen.clearRect(0, 0, this.width, this.height);
    this.tiled = this.goal.tiles > .01 || this.now.tiles > .01;
    if (!this.tiled) return;
    for (const { z, tx, ty, x, y, d } of this.#cover(this.eye, this.origin)) {
      const tile = this.#tile(z, tx, ty);
      if (tile) { pen.drawImage(tile, x, y, d, d); continue; }
      // Until it arrives, the matching part of a wider tile stands in.
      for (let up = 1; up < 6; up++) {
        const wide = this.kept.get(`${z - up}/${tx >> up}/${ty >> up}`);
        if (!wide?.ready) continue;
        const part = 256 >> up;
        pen.drawImage(wide.image, (tx % 2 ** up) * part, (ty % 2 ** up) * part, part, part, x, y, d, d);
        break;
      }
    }
  }

  /** The map tiles a view needs, and where each goes on the screen. */
  #cover(view, origin) {
    const z = clamp(Math.round(view.zoom), 3, 19), k = 2 ** (view.zoom - z), unit = 2 ** (z - BASE), found = [];
    const left = (view.x + origin[0]) * unit - view.fx / k, top = (view.y + origin[1]) * unit - view.fy / k;
    for (let ty = Math.floor(top / 256); ty * 256 < top + this.height / k; ty++) {
      for (let tx = Math.floor(left / 256); tx * 256 < left + this.width / k; tx++) found.push({ z, tx, ty, x: (tx * 256 - left) * k, y: (ty * 256 - top) * k, d: 256 * k + .6 });
    }
    return found;
  }

  /** Have the tiles around `centre` ready at these zooms, or give up waiting. */
  async expect(centre, zooms, most) {
    const [x, y] = absolute(centre), until = performance.now() + most;
    const wanted = zooms.flatMap((zoom) => this.#cover({ x, y, zoom, fx: this.width / 2, fy: this.height / 2 }, [0, 0]));
    while (wanted.filter(({ z, tx, ty }) => !this.#tile(z, tx, ty)).length && performance.now() < until) await new Promise((done) => { setTimeout(done, 40); });
  }

  #tile(z, x, y) {
    const key = `${z}/${x}/${y}`, tile = this.kept.get(key);
    if (tile) { this.kept.delete(key); this.kept.set(key, tile); return tile.ready && tile.image; }
    if (this.loading >= AT_ONCE) return null;
    const image = new Image(), fresh = { image, ready: false };
    this.kept.set(key, fresh);
    this.loading++;
    const next = () => { this.loading--; this.stale = true; };
    image.onload = () => { fresh.ready = true; next(); };
    image.onerror = next;      // the roads are drawn anyway
    image.src = `https://tile.openstreetmap.org/${key}.png`;
    if (this.kept.size > TILES) this.kept.delete(this.kept.keys().next().value);
    return null;
  }
}

function absolute([lat, lon]) {
  const s = Math.sin(lat * Math.PI / 180);
  return [SIZE * (lon + 180) / 360, SIZE * (.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI))];
}
/** The spot on the line from a to b that is closest to a point. */
function foot([x, y], [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay, u = clamp(((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1));
  return [ax + u * dx, ay + u * dy];
}
function closest(point, lines) {
  let best = null, least = Infinity;
  for (const [a, b] of lines) {
    const spot = foot(point, a, b), d = Math.hypot(spot[0] - point[0], spot[1] - point[1]);
    if (d < least) { least = d; best = spot; }
  }
  return best;
}
const middle = (area) => ({ fx: (area.left + area.right) / 2, fy: (area.top + area.bottom) / 2 });
