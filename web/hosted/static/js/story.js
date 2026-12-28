// The scrolling story: what each chapter says, and what the map shows then.

import { get, replay } from "./data.js";
import { METHODS, distance, icon, nameOf, percent } from "./methods.js";
import { Headline, calm, clamp, drawMagnets, glide, magnetise, smooth } from "./motion.js";
import { thumbnail } from "./panels.js";
import { Scene } from "./scene.js";

const $ = (id) => document.getElementById(id);
const DRIVE = "00000067";            // a town grid, with a loop where GPS clearly misses the road
const LOOP = [205, 300];             // GPS points of that loop; the weak method goes wrong here
const CORNER = 80;                   // the GPS point with the most roads around it
const HIGHER = 1;                     // zoom levels above the map screen's view where a flight begins
const narrow = matchMedia("(max-width: 820px)");
const NOTHING = { noise: 0, dots: 1, gaps: 0, roads: .85, tiles: 1, route: 0, probe: 0, lens: 0 };

export class Story {
  /** `onOpen({drive, model})` opens the map; `onNear(drive)` says one may be next; `onFail(error, again)` reports. */
  constructor({ onOpen, onNear, onFail }) {
    this.onOpen = onOpen; this.onNear = onNear; this.onFail = onFail;
    this.scroller = $("story");
    this.scene = new Scene($("scene"), $("tiles"));
    this.sections = [...this.scroller.querySelectorAll(".ch")].map((node) => ({ node, name: node.dataset.name, beats: [...node.querySelectorAll(".beat")] }));
    this.headlines = [...this.scroller.querySelectorAll(".kinetic")].map((node) => new Headline(node));
    if (calm.matches) { $("mess").remove(); $("cue").textContent = "Scroll to follow the drive"; }    // nothing is scattered then
    this.awake = false;
    this.chapter = -1;
    this.#road();
    this.#controls();
    magnetise();
    this.#measure();
    addEventListener("resize", () => { this.scene.resize(); this.#measure(); });
    document.fonts?.ready.then(() => this.#measure());
  }

  wake() {
    if (this.awake) return;
    this.awake = true;
    this.began ??= performance.now();
    this.#load();
    this.before = performance.now();
    this.scene.stale = true;
    this.#measure();
    this.frame = requestAnimationFrame((now) => this.#tick(now));
  }
  rest() { this.awake = false; cancelAnimationFrame(this.frame); }

  // ---- to the map and back -----------------------------------------------------

  /** Clear the words away; the map behind them stays. */
  depart() { this.#stop(); document.body.classList.add("leaving"); }

  /** Have the map ready for a flight to this view. */
  expect(centre, zoom, most) { return this.scene.expect(centre, [zoom - HIGHER, zoom], most); }

  /** Fly to where the map screen will show this drive: `centre` and `zoom`. */
  async land({ roads, replay: answer, centre, zoom }) {
    this.away = true;
    const stage = $("story-stage"), higher = zoom - HIGHER;
    // The way there must be ready first, or the flight would cross blank ground.
    if (!calm.matches) await this.expect(centre, zoom, 1500);
    document.body.classList.remove("waiting");
    if (this.scene.replay?.drive !== answer.drive) {
      // Another town: change maps while nothing can be seen, and arrive from above.
      if (!calm.matches) await stage.animate({ opacity: [1, 0] }, { duration: 260, fill: "forwards" }).finished;
      this.scene.load(roads, answer);
      const [x, y] = this.scene.world(centre);
      this.scene.eye = { x, y, zoom: higher, fx: innerWidth / 2, fy: innerHeight / 2 };
      this.scene.now.route = 0;
      stage.getAnimations().forEach((a) => a.cancel());
      if (!calm.matches) stage.animate({ opacity: [0, 1] }, { duration: 420, easing: "ease-out" });
    }
    Object.assign(this.scene.goal, NOTHING, { roads: 1, dots: .55 });
    const [x, y] = this.scene.world(centre);
    await this.scene.fly({ x, y, zoom, fx: innerWidth / 2, fy: innerHeight / 2 }, 1100);
  }

  /** Back from the map: the story's own drive, seen from a little higher. */
  comeBack() {
    this.expected = null;
    if (this.answer) this.scene.load(null, this.answer);
    this.away = false;
    this.fresh = true;
    document.body.classList.remove("leaving", "waiting");
    this.wake();
  }

  /** Go to the five methods, with this one open. */
  explain(model) {
    const tile = this.scroller.querySelector(`.t-${model}`);
    this.asked = tile ? null : model;          // not loaded yet: as soon as it is
    if (!tile) return;
    this.scroller.scrollTop = this.sections[4].node.offsetTop;
    if (!tile.classList.contains("open")) this.#unfold(tile);
  }

  // ---- loading ---------------------------------------------------------------

  async #load() {
    if (this.loaded) return;
    try {
      const [roads, answer] = await Promise.all([get(`/api/roads/${DRIVE}`), replay(DRIVE, "hmm")]);
      this.scene.load(roads, answer);
      this.answer = answer;
      this.loaded = true;
      this.#facts({ points: answer.points.length, right: percent(answer.score.correct_fraction), km: distance(answer.score.true_length_m),
        miss: distance(Math.max(...this.scene.dots.map((d) => Math.hypot(d.x - d.real[0], d.y - d.real[1]))) / this.scene.metre) });
      const [drives, bench, ...answers] = await Promise.all([get("/api/drives"), get("/api/benchmark"), ...METHODS.map((m) => replay(DRIVE, m.id))]);
      const other = answers.find((r) => r.model === "mcm");
      this.scene.setOther(other);
      this.#facts({ "other-km": distance(other.score.predicted_length_m), bench: bench.drives });
      this.#bento(bench, answers, drives.find((d) => d.id === DRIVE));
      this.#picks(drives);
      this.#measure();
      if (this.asked) this.explain(this.asked);
    } catch (error) { this.onFail(error, () => this.#load()); }
  }
  #facts(facts) {
    for (const node of this.scroller.querySelectorAll("[data-fact]")) if (facts[node.dataset.fact] !== undefined) node.textContent = facts[node.dataset.fact];
  }

  // ---- every frame -------------------------------------------------------------

  #measure() {
    this.height = this.scroller.clientHeight;
    for (const s of this.sections) { s.top = s.node.offsetTop; s.long = s.node.offsetHeight; }
    for (const h of this.headlines) h.measure();
    this.#halts();
  }

  /** The part of the screen the map can use beside the words. */
  get area() {
    const w = innerWidth, h = innerHeight;
    return narrow.matches ? { left: 34, right: w - 62, top: 84, bottom: h * .47 } : { left: w * .5, right: w - 130, top: 110, bottom: h - 90 };
  }

  #tick(now) {
    if (!this.awake) return;
    const dt = Math.min(.1, (now - this.before) / 1000), top = this.scroller.scrollTop, middle = top + this.height * .55;
    this.before = now;
    let n = this.sections.findLastIndex((s) => middle >= s.top);
    n = Math.max(0, n);
    const s = this.sections[n], part = clamp((top - s.top) / Math.max(1, s.long - this.height));
    this.#enter(n);
    this.#beats(s, part);
    this.#follow(n, clamp((middle - s.top) / s.long));
    if (this.away) this.scene.draw(now, dt);
    else if (this.loaded) {
      const { view, ...goal } = this[`chapter${n + 1}`](part, now);
      Object.assign(this.scene.goal, NOTHING, goal);
      if (this.fresh) { this.fresh = false; this.scene.trip = null; this.scene.eye = { ...view, zoom: view.zoom - (calm.matches ? 0 : .7) }; }
      this.scene.look(view);
      this.scene.draw(now, dt);
      this.#handles(n);
    }
    this.#headlines(now, dt);
    drawMagnets(dt);
    this.frame = requestAnimationFrame((next) => this.#tick(next));
  }

  chapter1(p) {
    const s = this.scene, zoom = smooth((p - .62) / .3);
    const all = s.frame(0, s.replay.last, this.area), loop = s.frame(...LOOP, this.area, 18);
    return { view: zoom > .02 ? loop : all, noise: calm.matches ? 0 : 1 - smooth((p - .04) / .4), roads: .2 + .65 * smooth((p - .15) / .3), tiles: smooth((p - .2) / .25),
      gaps: zoom, at: 0 };
  }
  chapter2(p, now) {
    const s = this.scene, dot = s.dots[CORNER], view = s.frame(CORNER, CORNER, this.area, narrow.matches ? 16.8 : 17.4);
    if (!this.held) {
      const t = calm.matches ? 1 : now / 1000;       // until someone takes it, it wanders
      s.point = [dot.x + 52 * s.metre * Math.cos(t * .55), dot.y + 34 * s.metre * Math.sin(t * .83)];
    }
    return { view, probe: 1, dots: .22, at: 0 };
  }
  chapter3(p) {
    const s = this.scene, last = s.replay.last, at = last * clamp(p / .84), end = p > .86 || calm.matches;
    if (end) return { view: s.frame(0, last, this.area), route: 1, at, dots: 1 };
    const car = s.carAt(s.now.at).spot, { left, right, top, bottom } = this.area;
    return { view: { x: car[0], y: car[1], zoom: (narrow.matches ? 15.4 : 16) - 1.1 * smooth((p - .42) / .14), fx: (left + right) / 2, fy: (top + bottom) / 2, speed: 6 }, route: 1, at };
  }
  chapter4() {
    const s = this.scene;
    return { view: s.frame(LOOP[0] + 5, LOOP[1] - 25, this.area, 18), route: 1, at: s.replay.last, lens: 1, dots: .5 };
  }
  chapter5() {
    const s = this.scene;
    return { view: { ...s.frame(0, s.replay.last, { left: 0, right: innerWidth, top: 60, bottom: innerHeight }), }, route: .3, at: s.replay.last, dots: 0, roads: .35, tiles: .35 };
  }
  chapter6() {
    const s = this.scene, view = s.frame(0, s.replay.last, { left: innerWidth * .25, right: innerWidth * .75, top: innerHeight * .2, bottom: innerHeight * .8 });
    return { view: { ...view, zoom: view.zoom - 1.1 }, route: .5, at: s.replay.last, dots: 0, roads: .4, tiles: .5 };
  }

  #enter(n) {
    if (n === this.chapter) return;
    this.chapter = n;
    document.body.dataset.chapter = n + 1;
    this.held = this.moved = false;
    $("probe").classList.remove("held");
    this.stops.forEach((b, i) => { b.toggleAttribute("aria-current", i === n); });
  }
  #beats(section, part) {
    const many = section.beats.length;
    if (many < 2) return;
    // Chapter 1 turns when the camera dives in, chapter 3 with the drive.
    const marks = many === 2 ? [.58] : [.18, .5, .86], on = marks.filter((m) => part >= m).length;
    if (section.on !== on) {
      section.on = on;
      section.beats.forEach((b, i) => { b.classList.toggle("on", i === on); b.classList.toggle("past", i < on); });
    }
  }
  #headlines(now, dt) {
    for (const h of this.headlines) {
      const beat = h.element.closest(".beat"), box = h.element.getBoundingClientRect();
      if (box.top > this.height || box.bottom < 0) { if (h.shown > 0) h.draw(h.shown, dt); continue; }
      // In a pinned chapter the letters settle as the pane arrives, else as the headline does.
      let to = beat ? 1 - smooth(beat.parentElement.getBoundingClientRect().top / (this.height * .6)) : 1 - smooth((box.top - this.height * .6) / (this.height * .4));
      if (h === this.headlines[0]) to = 1;
      if (beat?.parentElement.querySelectorAll(".beat").length > 1 && !beat.classList.contains("on")) to = 0;
      h.level = (h.level ?? 0) + (to - (h.level ?? 0)) * (1 - Math.exp(-dt * 3.4));
      if (Math.abs(to - h.level) < .004) h.level = to;
      h.draw(h.level, dt);
    }
  }

  /** Move the two grips to what they hold, and write the readouts. */
  #handles(n) {
    const s = this.scene;
    if (n === 1 && s.point) {
      const box = $("probe").parentElement.getBoundingClientRect(), [x, y] = s.toScreen(...s.point);
      $("probe").style.transform = `translate(${x - box.left}px, ${y - box.top}px)`;
      const [a, b] = s.close ?? [];
      const text = a && b ? `<b>${Math.round(a.metres)} m</b> to the nearest road, ${Math.round(b.metres)} m to the next.` : "";
      if (this.pullText !== text) $("pull").innerHTML = this.pullText = text;
    }
    if (n === 2) {
      const { last } = s.replay, at = Math.min(last, Math.floor(s.now.at)), d = s.replay.decisions[Math.max(0, s.replay.decisionAt(at))];
      $("meter").querySelector("i").style.transform = `scaleX(${at / last})`;
      const text = at >= last - 1 ? `All ${last + 1} dots read` : `Dot ${at + 1} of ${last + 1}, ${d.candidates} possible roads`;
      if (this.meterText !== text) $("meter").querySelector("span").textContent = this.meterText = text;
    }
    if (n === 3 && s.other) {
      const box = $("lens").parentElement.getBoundingClientRect();
      if (!this.moved) {
        const spot = s.replay.points[248], [x, y] = s.toScreen(...s.world(spot));
        s.lens.goal = [x, y];
      }
      const [x, y] = s.lens.at;
      $("lens").style.width = $("lens").style.height = `${2 * s.radius}px`;
      $("lens").style.transform = `translate(${x - box.left - s.radius}px, ${y - box.top - s.radius}px)`;
    }
  }

  // ---- controls ------------------------------------------------------------------

  #controls() {
    $("skip").onclick = () => this.onOpen({ drive: DRIVE, model: "hmm" });
    $("to-top").onclick = () => this.#jump(0);

    const drag = (grip, move) => {
      let off = null;
      const ready = () => grip === $("lens") || this.scene.point;       // the probe has no place before its chapter is drawn
      grip.onpointerdown = (e) => { if (!ready()) return; const [x, y] = grip === $("lens") ? this.scene.lens.at : this.scene.toScreen(...this.scene.point); off = [x - e.clientX, y - e.clientY]; grip.setPointerCapture(e.pointerId); };
      grip.onpointermove = (e) => { if (off) move(e.clientX + off[0], e.clientY + off[1]); };
      // Let go of the focus too, or the arrow keys would move the grip and not the story.
      grip.onpointerup = grip.onpointercancel = () => { off = null; grip.blur(); };
      grip.onkeydown = (e) => {
        const by = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] }[e.key];
        if (!by) return;
        if (!ready()) return;
        e.preventDefault();
        e.stopPropagation();
        const [x, y] = grip === $("lens") ? this.scene.lens.goal : this.scene.toScreen(...this.scene.point);
        move(x + by[0], y + by[1]);
      };
    };
    const inside = (x, y) => [clamp(x, 20, innerWidth - 20), clamp(y, 70, innerHeight - 20)];
    drag($("probe"), (x, y) => { this.held = true; $("probe").classList.add("held"); this.scene.point = this.scene.toWorld(...inside(x, y)); });
    drag($("lens"), (x, y) => { this.moved = true; this.scene.lens.goal = inside(x, y); });
    // With a mouse the glass simply follows, wherever the map is.
    this.scroller.addEventListener("pointermove", (e) => {
      if (this.chapter !== 3 || e.pointerType === "touch") return;
      this.moved = true;
      this.scene.lens.goal = inside(e.clientX, e.clientY);
    }, { passive: true });
    addEventListener("keydown", (e) => {
      if (!this.awake || this.away || document.body.dataset.scene !== "story" || e.metaKey || e.ctrlKey || e.altKey) return;
      const step = { ArrowDown: 1, PageDown: 1, ArrowUp: -1, PageUp: -1 }[e.key] ?? (e.key === " " && !e.target.closest("button, a") ? (e.shiftKey ? -1 : 1) : 0);
      if (!step && e.key !== "Home" && e.key !== "End") return;
      e.preventDefault();
      if (step) { if (!e.repeat) this.#step(step); } else this.#glide(e.key === "Home" ? 0 : this.stopsAt.length - 1);
    });
    // The visitor's own scrolling always wins.
    for (const name of ["wheel", "touchstart"]) this.scroller.addEventListener(name, () => this.#stop(), { passive: true });
  }

  /** Where the arrow keys rest: once for every thing the story says. */
  #halts() {
    const parts = [[0, .97], [.5], [.09, .42, .8, .97], [.5]];
    this.stopsAt = this.sections.flatMap((s, n) => {
      const free = Math.max(0, s.long - this.height);
      if (parts[n]) return parts[n].map((p) => ({ top: s.top + p * free, chapter: n }));
      const pages = free > 60 ? Math.ceil(free / (this.height * .75)) : 0;      // longer than the screen: page through it
      return Array.from({ length: pages + 1 }, (_, i) => ({ top: s.top + (pages ? free * i / pages : 0), chapter: n }));
    });
  }
  /** One press, one stop; pressing again while moving goes one further. */
  #step(by) {
    const from = this.bound !== undefined ? this.stopsAt[this.bound].top : this.scroller.scrollTop;
    const next = by > 0 ? this.stopsAt.findIndex((h) => h.top > from + 6) : this.stopsAt.findLastIndex((h) => h.top < from - 6);
    if (next >= 0) this.#glide(next);
  }
  #glide(n) {
    this.#stop();
    const { top } = this.stopsAt[n], far = Math.abs(top - this.scroller.scrollTop) / this.height;
    this.bound = n;
    this.halt = glide(this.scroller, top, clamp(550 + 620 * far, 650, 2100), () => { this.bound = this.halt = undefined; });
  }
  #stop() { this.halt?.(); this.bound = this.halt = undefined; }
  #jump(n) { this.#glide(this.stopsAt.findIndex((h) => h.chapter === n)); this.scroller.focus({ preventScroll: true }); }

  // ---- the little road that shows the chapters ---------------------------------------

  #road() {
    const many = this.sections.length, gap = 46, x = (i) => (i % 2 ? 25 : 13), y = (i) => 14 + i * gap;
    const line = this.sections.map((_, i) => (i ? `C${x(i - 1)} ${y(i) - gap / 2} ${x(i)} ${y(i) - gap / 2} ${x(i)} ${y(i)}` : `M${x(0)} ${y(0)}`)).join("");
    $("road").innerHTML = `<svg viewBox="0 0 38 ${y(many - 1) + 14}" width="38" height="${y(many - 1) + 14}" aria-hidden="true"><path class="bed" d="${line}"/><path class="done" pathLength="1" d="${line}"/><circle class="car" r="6"/></svg>`
      + this.sections.map((s, i) => `<button style="left:${x(i)}px;top:${y(i)}px"><i></i><span>${s.name}</span></button>`).join("");
    this.done = $("road").querySelector(".done"); this.car = $("road").querySelector(".car");
    this.stops = [...$("road").querySelectorAll("button")];
    this.stops.forEach((b, i) => { b.onclick = () => this.#jump(i); });
  }
  #follow(n, part) {
    const share = clamp((n + clamp((part - .15) / .85) * (n < this.sections.length - 1 ? 1 : 0)) / (this.sections.length - 1));
    if (share === this.share) return;
    this.share = share;
    this.done.style.strokeDashoffset = 1 - share;
    const spot = this.done.getPointAtLength(share * this.done.getTotalLength());
    this.car.setAttribute("cx", spot.x); this.car.setAttribute("cy", spot.y);
  }

  // ---- the five methods ----------------------------------------------------------------

  #bento({ scores, sigma }, answers, drive) {
    const order = [...METHODS].sort((a, b) => scores[b.id] - scores[a.id]), best = order[0];
    $("bento").innerHTML = order.map((m) => {
      const r = answers.find((x) => x.model === m.id);
      return `<article class="tile t-${m.id}" data-id="${m.id}" style="--share:${scores[m.id]}">
        <button class="face" aria-expanded="false"><b>${m.name}</b><span class="score">${percent(scores[m.id])}</span><span class="brief">${m.brief}</span>${picture(r, drive.outline)}<i class="bar"></i></button>
        <div class="inside" hidden><ol>${m.steps.map((s) => `<li>${s.replace("{sigma}", sigma)}</li>`).join("")}</ol><p>Source: ${m.paper}.</p>
        <button class="pill" data-magnet="8" data-open="${m.id}">See it on the map ${icon("arrow-right")}</button></div></article>`;
    }).join("") + `<article class="tile t-how"><b>How it is scored</b><p class="formula"><span>metres both routes share</span><span>length of the longer route</span></p><p>Detours and missing roads both cost points.</p></article>`;
    $("bento").querySelector(`.t-${best.id}`).classList.add("best");
    $("bento").onclick = (e) => {
      const open = e.target.closest("[data-open]"), face = e.target.closest(".face");
      if (open) this.onOpen({ drive: DRIVE, model: open.dataset.open });
      else if (face) this.#unfold(face.parentElement);
    };
    // Light under the cursor, and a slight lean.
    $("bento").onpointermove = (e) => {
      const tile = e.target.closest(".tile");
      if (!tile || e.pointerType === "touch") return;
      const box = tile.getBoundingClientRect(), x = (e.clientX - box.left) / box.width, y = (e.clientY - box.top) / box.height;
      tile.style.cssText += `--x:${100 * x}%;--y:${100 * y}%;--rx:${calm.matches ? 0 : (.5 - y) * 5}deg;--ry:${calm.matches ? 0 : (x - .5) * 5}deg`;
    };
    $("bento").onpointerout = (e) => { const tile = e.target.closest(".tile"); if (tile && !tile.contains(e.relatedTarget)) { tile.style.setProperty("--rx", "0deg"); tile.style.setProperty("--ry", "0deg"); } };
    magnetise($("bento"));
    new IntersectionObserver((seen, watch) => { if (seen.some((s) => s.isIntersecting)) { $("bento").classList.add("seen"); watch.disconnect(); } }, { root: this.scroller, threshold: .15 }).observe($("bento"));
  }

  /** Open one tile and let the others flow to their new places. */
  #unfold(tile) {
    const tiles = [...$("bento").children], was = tiles.map((t) => t.getBoundingClientRect()), opening = !tile.classList.contains("open");
    for (const t of tiles) {
      const on = t === tile && opening;
      t.classList.toggle("open", on);
      t.querySelector(".face")?.setAttribute("aria-expanded", on);
      t.querySelector(".inside")?.toggleAttribute("hidden", !on);
    }
    // What stays closed fills two rows: two wide tiles, then three.
    tiles.filter((t) => t !== tile).forEach((t, i) => t.style.setProperty("--wide", opening ? (i < 2 ? 3 : 2) : ""));
    tile.style.removeProperty("--wide");
    $("bento").classList.toggle("reading", opening);
    this.#measure();
    if (calm.matches) return;
    tiles.forEach((t, i) => {
      const box = t.getBoundingClientRect(), a = was[i];
      t.animate([{ transform: `translate(${a.left - box.left}px, ${a.top - box.top}px) scale(${a.width / box.width}, ${a.height / box.height})`, transformOrigin: "0 0" }, { transform: "none", transformOrigin: "0 0" }],
        { duration: 520, easing: "cubic-bezier(.2, 1.25, .35, 1)" });
    });
  }

  // ---- choosing a drive -------------------------------------------------------------------

  #picks(drives) {
    $("picks").innerHTML = drives.map((d) => `<button data-id="${d.id}" data-magnet="9">${thumbnail(d.outline)}<b>${d.place}</b><span>${d.country}, ${d.km} km</span></button>`).join("");
    $("picks").onclick = (e) => { const b = e.target.closest("button"); if (b) this.onOpen({ drive: b.dataset.id, model: "hmm" }); };
    for (const name of ["pointerover", "focusin"]) $("picks").addEventListener(name, (e) => {
      const id = e.target.closest("button")?.dataset.id;
      if (!id || id === this.expected) return;
      this.expected = id;
      clearTimeout(this.soon);
      this.soon = setTimeout(() => this.onNear(id), 80);       // not for one only passed over
    });
    magnetise($("picks"));
  }
}

/** A method's own route on the story's drive, its mistakes in red. */
function picture(r) {
  const points = r.points, squash = Math.cos(points[0][0] * Math.PI / 180), xs = points.map((p) => p[1] * squash), ys = points.map((p) => -p[0]);
  const x = Math.min(...xs), y = Math.min(...ys), w = Math.max(...xs) - x, h = Math.max(...ys) - y, k = 100 / Math.max(w, h);
  const line = (l) => `M${l.map(([lat, lon]) => `${((lon * squash - x) * k).toFixed(1)} ${((-lat - y) * k).toFixed(1)}`).join("L")}`;
  const route = r.route.linesBefore(r.route.arcs.length).map(line).join(""), wrong = r.mistakes.flatMap((m) => m.wrong).map(line).join("");
  return `<svg class="picture" viewBox="-6 -6 ${(w * k + 12).toFixed(1)} ${(h * k + 12).toFixed(1)}" role="img" aria-label="${nameOf[r.model]} on this drive: ${percent(r.score.correct_fraction)} right"><path class="run" pathLength="1" d="${route}"/>${wrong ? `<path class="wrong" d="${wrong}"/>` : ""}</svg>`;
}
