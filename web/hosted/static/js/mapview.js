// One Leaflet map that draws a replay. It knows nothing about the controls.
/* global L */

import { calm } from "./motion.js";

const colour = (name) => getComputedStyle(document.documentElement).getPropertyValue("--" + name).trim();
const CLOSE = 15;       // from this zoom on, single GPS points are told apart
const LINKS = 14;       // snapping links kept on screen

/** The drive's road network, drawn once into tiles so that panning is cheap. */
const Roads = L.GridLayer.extend({
  initialize(lines, options) {
    L.setOptions(this, options);
    this.lines = lines.map((line) => {
      const points = line.map(([lon, lat]) => L.CRS.EPSG3857.latLngToPoint(L.latLng(lat, lon), 0));
      return { points, box: L.bounds(points) };
    });
  },
  createTile(coords) {
    const tile = L.DomUtil.create("canvas"), size = this.getTileSize(), sharp = Math.min(2, devicePixelRatio || 1);
    tile.width = size.x * sharp; tile.height = size.y * sharp;
    const pen = tile.getContext("2d"), scale = 2 ** coords.z, corner = coords.scaleBy(size);
    const margin = 4 / scale;
    const area = L.bounds(corner.divideBy(scale).subtract([margin, margin]), corner.add(size).divideBy(scale).add([margin, margin]));
    pen.scale(sharp, sharp);
    pen.strokeStyle = colour("road");
    pen.lineWidth = Math.max(.7, Math.min(5, (coords.z - 11) * .62));
    pen.lineJoin = pen.lineCap = "round";
    pen.beginPath();
    for (const { points, box } of this.lines) {
      if (!area.intersects(box)) continue;
      points.forEach((p, i) => pen[i ? "lineTo" : "moveTo"](p.x * scale - corner.x, p.y * scale - corner.y));
    }
    pen.stroke();
    return tile;
  },
});

const PANES = ["roads", "truth", "differ", "route", "gps", "bad", "snap", "car"];

export class MapView {
  /** `padding()` gives the pixels covered by panels: {top, right, bottom, left}. */
  constructor(element, { padding, onMistake, onDrag }) {
    this.padding = padding;
    this.onMistake = onMistake;
    this.map = L.map(element, { zoomControl: false, zoomSnap: .25, wheelPxPerZoomLevel: 90, attributionControl: false }).setView([48, 40], 4);
    L.control.attribution({ position: "bottomright", prefix: '<a href="https://leafletjs.com">Leaflet</a>' }).addTo(this.map);
    const base = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, className: "base",
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' });
    this.map.once("moveend", () => base.addTo(this.map));      // not before there is a place to show
    this.groups = {};
    PANES.forEach((name, i) => {
      const pane = this.map.createPane(name);
      pane.style.zIndex = 300 + 10 * i;
      if (name !== "bad") pane.style.pointerEvents = "none";
      this.groups[name] = L.layerGroup().addTo(this.map);
    });
    this.pens = { route: L.canvas({ pane: "route", padding: .3 }), gps: L.canvas({ pane: "gps", padding: .3 }),
      truth: L.canvas({ pane: "truth", padding: .3 }), differ: L.canvas({ pane: "differ", padding: .3 }) };
    for (const name of ["bad", "snap"]) this.pens[name] = L.svg({ pane: name, padding: .3 });

    const cyan = colour("route");
    this.truth = this.#line("truth", { color: colour("truth"), weight: 13, opacity: .42 });
    this.differ = this.#line("differ", { color: colour("ink"), weight: 15, opacity: .3 });
    this.glow = this.#line("route", { color: cyan, weight: 13, opacity: .16 });
    this.casing = this.#line("route", { color: colour("ground"), weight: 7, opacity: .8 });
    this.trail = this.#line("route", { color: cyan, weight: 4 });
    this.tip = this.#line("route", { color: cyan, weight: 4 });
    this.under = this.#line("route", { color: colour("ground"), weight: 8, opacity: .75 });
    this.guess = this.#line("route", { color: cyan, weight: 3.5, dashArray: "1 9" });
    this.raw = this.#line("gps", { color: colour("gps"), weight: 1.5, opacity: .7 });
    this.dots = [];
    this.links = [];

    this.car = L.marker([0, 0], { pane: "car", interactive: false, keyboard: false, icon: L.divIcon({ className: "car", iconSize: [44, 44],
      html: `<span class="halo"></span><svg viewBox="0 0 44 44"><path d="M22 9.500 31.500 33.200 22 28.200 12.500 33.200Z"/></svg>` }) });
    this.ends = ["start", "finish"].map((name) => L.marker([0, 0], { interactive: false, keyboard: false, icon: L.divIcon({ className: "end " + name, iconSize: [14, 14],
      html: `<i></i><b>${name === "start" ? "Start" : "Finish"}</b>` }) }));
    this.heading = 0;
    this.divider = null;
    this.map.on("zoomend", () => { this.#sizeDots(); this.#placeCar(); });
    this.map.on("move zoomend viewreset resize", () => this.#clip());
    this.map.on("dragstart", onDrag);
  }

  #line(pane, style) {
    return L.polyline([], { pane, renderer: this.pens[pane], interactive: false, lineJoin: "round", lineCap: "round", smoothFactor: .5, ...style }).addTo(this.groups[pane]);
  }

  // ---- what is shown ----------------------------------------------------

  setRoads(lines) {
    this.groups.roads.clearLayers();
    if (lines) this.groups.roads.addLayer(new Roads(lines, { pane: "roads", maxZoom: 19, updateWhenZooming: false }));
  }

  setLayer(name, on) {
    if (on) this.groups[name].addTo(this.map); else this.groups[name].remove();
    if (name === "snap") this.snapping = on;
    if (name === "snap" && this.replay) { this.#clearLinks(); if (on) this.#snap(this.point); }
  }

  /** Replace the replay. The caller draws it afterwards. */
  show(replay) {
    const sameDrive = this.replay?.drive === replay.drive;
    this.replay = replay;
    this.arc = this.frame = this.point = null;
    this.truth.setLatLngs(replay.truth.linesBefore(replay.truth.arcs.length));
    this.differ.setLatLngs([]);
    this.#clearLinks();
    if (!sameDrive) {
      this.groups.gps.clearLayers().addLayer(this.raw);
      const style = this.#dotStyle();
      this.dots = replay.points.map((p) => L.circleMarker(p, { pane: "gps", renderer: this.pens.gps, interactive: false,
        fillColor: colour("gps"), color: colour("ground"), ...style, fillOpacity: this.#ahead() }).addTo(this.groups.gps));
      this.lit = 0;
      this.heading = replay.route.spot(0).heading;
      this.ends[0].setLatLng(replay.points[0]).addTo(this.map);
      this.ends[1].setLatLng(replay.points.at(-1)).addTo(this.map);
    }
    this.groups.bad.clearLayers();
    this.bad = replay.mistakes.map((mistake, n) => this.#mistake(mistake, n));
    this.seen = 0;
  }

  #mistake(mistake, n) {
    const pieces = [];
    for (const [lines, dashed] of [[mistake.missed, true], [mistake.wrong, false]]) {
      if (!lines.length) continue;
      const base = { pane: "bad", renderer: this.pens.bad, bubblingMouseEvents: false, lineCap: "round" };
      pieces.push(L.polyline(lines, { ...base, color: colour("ground"), weight: 11, opacity: .85, className: "mistake" }),
        L.polyline(lines, { ...base, color: colour("bad"), weight: dashed ? 4 : 6, dashArray: dashed ? "7 8" : null, className: "mistake" }));
    }
    return L.featureGroup(pieces).on("click", () => this.onMistake(n));
  }

  /** Brighten one mistake and mark its three positions: where the GPS was,
   *  where the match is and where the vehicle really was. -1 for none. */
  pick(n) {
    this.marks?.remove();
    if (n >= 0) {
      const r = this.replay, { fix } = r.mistakes[n], base = { pane: "snap", renderer: this.pens.snap, interactive: false };
      const raw = r.points[fix], matched = r.matched(fix), real = r.trueSpot(fix);
      const ring = (spot, name, radius) => L.circleMarker(spot, { ...base, radius, weight: 3, color: colour(name), fillColor: colour("ground"), fillOpacity: 1 });
      this.marks = L.layerGroup([L.polyline([matched, raw, real], { ...base, color: colour("ink"), weight: 1.5, dashArray: "3 4" }),
        ring(real, "truth", 8), ring(matched, "route", 6), ring(raw, "gps", 4)]).addTo(this.map);
    }
    this.bad?.forEach((group, i) => group.eachLayer((l) => l.getElement?.()?.classList.toggle("picked", i === n)));
  }

  setDifference(lines) { this.differ.setLatLngs(lines); }

  // ---- drawing a moment ---------------------------------------------------

  /** Draw the drive at GPS point `at`; `elapsed` seconds since the last call. */
  draw(at, elapsed) {
    const r = this.replay, point = Math.min(Math.floor(at), r.last), done = at >= r.last;
    const driven = r.drivenAt(at), here = r.route.spot(driven);
    if (r.frames && !done) this.#drawFrame(point); else this.#drawTrail(here, done);

    const turn = (here.heading - this.heading + 540) % 360 - 180;
    this.heading += turn * (elapsed && !calm.matches ? 1 - Math.exp(-elapsed * 14) : 1);
    this.spot = here.spot;
    if (!this.map.hasLayer(this.car)) this.car.setLatLng(here.spot).addTo(this.map);
    this.#placeCar();

    if (point === this.point) return;
    while (this.lit <= point) this.dots[this.lit++].setStyle({ fillOpacity: 1 });
    while (this.lit > point + 1) this.dots[--this.lit].setStyle({ fillOpacity: this.#ahead() });
    this.raw.setLatLngs(this.divider === null ? [] : r.points.slice(0, point + 1));
    r.mistakes.forEach((m, n) => {
      const on = m.first <= point || done;
      if (on !== this.groups.bad.hasLayer(this.bad[n])) this.groups.bad[on ? "addLayer" : "removeLayer"](this.bad[n]);
    });
    if (this.snapping) this.#snap(point);
    this.point = point;
  }

  #drawTrail(here, done) {
    const r = this.replay;
    if (this.arc !== here.arc || this.frame !== null) {
      this.arc = here.arc;
      this.frame = null;
      const lines = r.route.linesBefore(done ? r.route.arcs.length : here.arc);
      for (const line of [this.glow, this.casing, this.trail]) line.setLatLngs(lines);
      for (const line of [this.under, this.guess]) line.setLatLngs([]);
    }
    this.tip.setLatLngs(done ? [] : [r.route.arcs[here.arc].from, here.spot]);
  }

  #drawFrame(point) {
    const r = this.replay;
    let low = -1, high = r.frames.length - 1;
    while (low < high) { const middle = (low + high + 1) >> 1; if (r.frames[middle].at <= point + 1) low = middle; else high = middle - 1; }
    if (low === this.frame) return;
    this.frame = low;
    this.arc = null;
    const settled = low < 0 ? [] : r.settled.slice(0, r.frames[low].settled);
    for (const line of [this.glow, this.casing, this.trail]) line.setLatLngs(settled);
    for (const line of [this.under, this.guess]) line.setLatLngs(low < 0 ? [] : r.frames[low].guess);
    this.tip.setLatLngs([]);
  }

  #placeCar() {
    if (!this.spot || !this.map.hasLayer(this.car)) return;
    this.car.setLatLng(this.spot);
    // Leaflet rounds markers to whole pixels, which makes slow driving shake.
    const icon = this.car.getElement();
    L.DomUtil.setPosition(icon, this.map.project(this.spot).subtract(this.map.getPixelOrigin()));
    icon.lastElementChild.style.transform = `rotate(${this.heading}deg)`;
  }

  /** How strongly points still to come show; far out they overlap. */
  #ahead() { return this.map.getZoom() >= CLOSE ? .35 : .1; }

  #dotStyle() { return this.map.getZoom() >= CLOSE ? { radius: 4, weight: 1.5 } : { radius: 2.5, weight: 0 }; }

  /** Zoomed out, the dots lie under the route, which covers them as it grows;
   *  close up they lie on top, so that each one can be seen. */
  #sizeDots() {
    this.map.getPane("gps").style.zIndex = this.map.getZoom() >= CLOSE ? 340 : 325;
    const style = this.#dotStyle();
    if (this.dots[0]?.options.radius !== style.radius) {
      // Off the map while they change, or each one would redraw on its own.
      const on = this.map.hasLayer(this.groups.gps);
      if (on) this.groups.gps.remove();
      this.dots.forEach((dot, i) => { Object.assign(dot.options, style, { fillOpacity: i < this.lit ? 1 : this.#ahead() }); dot._radius = style.radius; });
      if (on) this.groups.gps.addTo(this.map);
    }
  }

  // ---- snapping -----------------------------------------------------------

  #clearLinks() { this.groups.snap.clearLayers(); this.links = []; this.linked = null; }

  /** Links from the newest GPS points to the road each was matched to, and
   *  the other candidates of the very newest. Only the method's own choices. */
  #snap(point) {
    const r = this.replay, newest = r.decisionAt(point ?? 0);
    if (newest === this.linked) return;
    if (this.linked === null || newest < this.linked || newest - this.linked > LINKS) { this.#clearLinks(); this.linked = newest - 1; }
    this.options?.remove();
    for (let n = Math.max(0, this.linked + 1); n <= newest; n++) this.links.push(this.#link(r, r.decisions[n]));
    while (this.links.length > LINKS) this.links.shift().remove();
    this.linked = newest;
    if (newest < 0) return;
    const { fix, others } = r.decisions[newest], thin = { pane: "snap", renderer: this.pens.snap, interactive: false };
    this.options = L.layerGroup(others.flatMap((spot) => [
      L.polyline([r.points[fix], spot], { ...thin, color: colour("soft"), weight: 1, opacity: .7, dashArray: "2 4" }),
      L.circleMarker(spot, { ...thin, radius: 3.5, weight: 1.5, color: colour("soft"), fillColor: colour("ground"), fillOpacity: 1 })])).addTo(this.groups.snap);
  }

  #link(r, { fix, chosen }) {
    const base = { pane: "snap", renderer: this.pens.snap, interactive: false };
    const line = L.polyline([r.points[fix], chosen], { ...base, color: colour("ink"), weight: 2, className: "link" });
    const group = L.layerGroup([line,
      L.circleMarker(r.points[fix], { ...base, radius: 7, weight: 2, color: colour("gps"), fill: false, className: "seen" }),
      L.circleMarker(chosen, { ...base, radius: 5, weight: 2.5, color: colour("route"), fillColor: colour("ground"), fillOpacity: 1, className: "snapped" })]).addTo(this.groups.snap);
    line.getElement()?.setAttribute("pathLength", 1);
    return group;
  }

  // ---- camera -------------------------------------------------------------

  /** Pixels from the map's centre to the centre of its uncovered part. */
  #offCentre() { const p = this.padding(); return L.point((p.left - p.right) / 2, (p.top - p.bottom) / 2); }

  fit(animate = true, bounds = this.replay && L.latLngBounds(this.replay.points), maxZoom = 19) {
    if (!bounds) return;
    const { centre, zoom } = this.framing(bounds, maxZoom);
    this.#show(centre, zoom, animate);
  }
  #show(centre, zoom, animate = true) {
    // Leaflet ignores a new view while a zoom is still running, so end that zoom first.
    const { map } = this, go = (options) => { if (map._animatingZoom) map._onZoomTransitionEnd(); map.setView(centre, zoom, options); };
    go({ animate: animate && !calm.matches });
    // A zoom may also have been waiting for this frame, and would now lead away again.
    requestAnimationFrame(() => { if (map._animatingZoom && !map._animateToCenter.equals(centre)) go({ animate: false }); });
  }
  /** The view that shows these bounds between the panels. */
  framing(bounds, maxZoom = 19) {
    const p = this.padding(), first = L.point(p.left + 40, p.top + 48), last = L.point(p.right + 40, p.bottom + 32), box = L.latLngBounds(bounds);
    const zoom = Math.min(maxZoom, this.map.getBoundsZoom(box, false, first.add(last)));
    const middle = this.map.project(box.getSouthWest(), zoom).add(this.map.project(box.getNorthEast(), zoom)).divideBy(2);
    return { centre: this.map.unproject(middle.add(last.subtract(first).divideBy(2)), zoom), zoom };
  }

  /** Bring a spot to the middle of the uncovered part, at least this close. */
  goTo(spot, zoom = this.map.getZoom()) {
    const centre = this.map.unproject(this.map.project(spot, zoom).subtract(this.#offCentre()), zoom);
    this.#show(centre, zoom);
  }

  /** Ease towards a spot; called on every frame while following. */
  track(spot, elapsed) {
    if (this.map._animatingZoom || this.map._panAnim?._inProgress) return;
    const target = this.map.getSize().divideBy(2).add(this.#offCentre());
    const away = this.map.latLngToContainerPoint(spot).subtract(target);
    const share = elapsed && !calm.matches ? 1 - Math.exp(-elapsed * 5) : 1;
    if (Math.abs(away.x) + Math.abs(away.y) > 2) this.map.panBy(away.multiplyBy(share), { animate: false });
  }

  // ---- before and after ---------------------------------------------------

  /** Left of the divider only the raw GPS shows, right of it only the match.
   *  `share` is 0 to 1 of the map's width, or null for no divider. */
  split(share) {
    this.divider = share;
    this.raw.setLatLngs(share === null || !this.replay ? [] : this.replay.points.slice(0, (this.point ?? 0) + 1));
    this.#clip();
  }

  #clip() {
    const size = this.map.getSize(), a = this.map.containerPointToLayerPoint([0, 0]), b = this.map.containerPointToLayerPoint(size);
    const x = a.x + (this.divider ?? 0) * size.x;
    const box = (left, right) => `polygon(${left}px ${a.y}px, ${right}px ${a.y}px, ${right}px ${b.y}px, ${left}px ${b.y}px)`;
    for (const name of ["truth", "route", "bad", "snap", "car"]) this.map.getPane(name).style.clipPath = this.divider === null ? "" : box(x, b.x);
    this.map.getPane("gps").style.clipPath = this.divider === null ? "" : box(a.x, x);
  }
}

/** Keep two maps of the same size on the same place. */
export function twin(one, two) {
  let copying = false;
  const copy = (from, to) => {
    const still = (work) => { if (!copying) { copying = true; work(); copying = false; } };
    from.on("zoomanim", (e) => still(() => to.setView(e.center, e.zoom, { animate: !e.noUpdate })));
    from.on("move zoomend moveend", () => {
      if (from._animatingZoom || to._animatingZoom) return;
      still(() => {
        if (from.getZoom() !== to.getZoom()) to.setView(from.getCenter(), from.getZoom(), { animate: false });
        else to.panBy(to.latLngToContainerPoint(from.getCenter()).subtract(to.getSize().divideBy(2)), { animate: false });
      });
    });
  };
  copy(one, two);
  copy(two, one);
}
