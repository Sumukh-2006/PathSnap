// The floating panels: drives, algorithms, layers, statistics, mistakes.

import { calm } from "./motion.js";
import { CAUSES, METHODS, distance, icon, nameOf, percent } from "./methods.js";
import { metres } from "./replay.js";

const $ = (id) => document.getElementById(id);

/** Count a number up or down to its new value. */
export function roll(element, value, format) {
  cancelAnimationFrame(element.rolling);
  const from = element.value ?? value, began = performance.now();
  element.value = value;
  const tick = (now) => {
    const t = calm.matches ? 1 : Math.min(1, Math.max(0, now - began) / 400);
    element.textContent = format(t === 1 ? value : from + (value - from) * (1 - (1 - t) ** 3));
    if (t < 1) element.rolling = requestAnimationFrame(tick);
  };
  tick(began);
}

/** The drive's own route, scaled to fit a small picture. */
export function thumbnail(outline) {
  const squash = Math.cos(outline[0][1] * Math.PI / 180), xs = outline.map((p) => p[0] * squash), ys = outline.map((p) => -p[1]);
  const [x, y, w, h] = [Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
  const scale = Math.min(104 / w, 36 / h);
  const points = xs.map((v, i) => `${(60 + (v - x - w / 2) * scale).toFixed(1)},${(22 + (ys[i] - y - h / 2) * scale).toFixed(1)}`).join(" ");
  return `<svg viewBox="0 0 120 44" aria-hidden="true"><polyline points="${points}"/><polyline class="run" pathLength="1" points="${points}"/></svg>`;
}

export function drivePanel(drives, onPick) {
  $("drives").innerHTML = drives.map((d) => `<label class="drive"><input type="radio" name="drive" value="${d.id}">${thumbnail(d.outline)}
    <b>${d.place}</b><span>${d.country}</span><span class="num">${d.km} km</span><span class="num">${d.fixes} pts</span></label>`).join("");
  $("drives").onchange = (e) => onPick(e.target.value);
}

export function enginePanel(onPick) {
  $("engines").innerHTML = METHODS.map((m) => `<label class="engine" title="${m.brief}"><input type="radio" name="engine" value="${m.id}">
    <b>${m.name}</b><output class="num"></output><i></i><span><span>${m.brief} <button type="button" data-explain="${m.id}">How it works</button></span></span></label>`).join("");
  $("engines").onchange = (e) => onPick(e.target.value);
}

export function markChoice({ drive, model }, scores) {
  document.querySelector(`input[name=drive][value="${drive}"]`).checked = true;
  document.querySelector(`input[name=engine][value="${model}"]`).checked = true;
  for (const m of METHODS) {
    const card = document.querySelector(`input[name=engine][value="${m.id}"]`).parentElement, share = scores[m.id];
    card.style.setProperty("--share", share ?? 0);
    if (share !== undefined) roll(card.querySelector("output"), share, percent);
  }
}

export function insight(replay) {
  const picks = replay.decisions, average = picks.reduce((sum, d) => sum + d.candidates, 0) / picks.length;
  $("insight").innerHTML = `Chose a road at <b class="num">${picks.length}</b> of <b class="num">${replay.points.length}</b> GPS points, from about <b class="num">${Math.round(average)}</b> candidates each. `
    + (replay.frames ? "Dashed road is its guess at that moment; solid road is settled." : "It answers once the drive is over; the replay reveals that answer.");
}

// ---- layers ----------------------------------------------------------------

const LAYERS = [["gps", "Raw GPS points", true], ["route", "Matched roads", true], ["bad", "Mistakes", true],
  ["truth", "Ground truth", false], ["snap", "Live snapping", false], ["roads", "Road network", true]];

export function layerPanel(onChange) {
  $("layers").innerHTML = LAYERS.map(([id, label, on]) => `<label class="layer"><i class="key ${id}"></i><span>${label}</span>
    <input type="checkbox" role="switch" value="${id}" ${on ? "checked" : ""}></label>`).join("");
  $("layers").onchange = (e) => onChange(e.target.value, e.target.checked);
}
export const layersOn = () => LAYERS.map(([id]) => [id, document.querySelector(`#layers input[value=${id}]`).checked]);

// ---- statistics --------------------------------------------------------------

export class Stats {
  constructor() {
    $("stats").innerHTML = `<dl>
      <div title="Share of the matched road driven so far that lies on the true route"><dt>Right so far</dt><dd id="s-live"></dd></div>
      <div><dt>GPS points</dt><dd id="s-points"></dd></div>
      <div><dt>Mistakes passed</dt><dd id="s-bad"></dd></div>
      <div><dt>Distance</dt><dd id="s-km"></dd></div></dl>`;
  }

  show(replay) {
    this.replay = replay;
    const { score, mistakes } = replay, extra = score.predicted_length_m - score.overlap_m, missed = score.true_length_m - score.overlap_m;
    roll($("s-final"), score.correct_fraction, percent);
    $("says").textContent = !mistakes.length ? `${nameOf[replay.model]} found every road of this drive.`
      : `${nameOf[replay.model]} ${[extra >= 1 && `added ${distance(extra)} that was never driven`, missed >= 1 && `left out ${distance(missed)}`].filter(Boolean).join(" and ") || "is off by less than a metre"}.`;
    $("mistakes").hidden = !mistakes.length;
    $("mistakes").querySelector("span").textContent = mistakes.length === 1 ? "Show 1 mistake" : `Show ${mistakes.length} mistakes`;
    $("legend").querySelector(".wrong").hidden = !mistakes.length;
  }

  draw(at) {
    const r = this.replay, point = Math.min(Math.floor(at), r.last), live = r.rightSoFar(at);
    const set = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
    set("s-live", live === null ? "–" : percent(live > 1 - 1e-9 ? 1 : live));
    set("s-points", `${point + 1} / ${r.points.length}`);
    set("s-bad", `${r.mistakes.filter((m) => m.fix <= point).length} / ${r.mistakes.length}`);
    set("s-km", `${(r.drivenAt(at) / 1000).toFixed(1)} / ${(r.route.length / 1000).toFixed(1)} km`);
  }
}

// ---- one mistake ---------------------------------------------------------------

export function inspector(replay, n, { onStep, onClose }) {
  const box = $("inspector"), m = replay.mistakes[n], [title, why] = CAUSES[m.cause];
  const spot = ([lat, lon]) => `${lat.toFixed(5)}, ${lon.toFixed(5)}`, i = m.fix, many = replay.mistakes.length;
  const rows = [["Algorithm", nameOf[replay.model]], ["GPS point", `${i + 1} of ${replay.points.length}`],
    ["Raw GPS", spot(replay.points[i]), "gps"], ["Matched position", spot(replay.matched(i)), "route"], ["True position", spot(replay.trueSpot(i)), "truth"],
    ["Matched to true", distance(replay.gap(i))], ["Raw GPS to matched", distance(metres(replay.points[i], replay.matched(i)))]];
  if (m.wrongMetres) rows.push(["Wrong road", distance(m.wrongMetres)]);
  if (m.missedMetres) rows.push(["Road missed", distance(m.missedMetres)]);
  box.innerHTML = `<header><h2>${icon("triangle-alert")}${title}</h2><button class="icon" data-do="close" title="Close (Esc)" aria-label="Close">${icon("x")}</button></header>
    <p>${why}</p><dl>${rows.map(([k, v, ring], at) => `<div><dt>${ring ? `<i class="ring" style="--c:var(--${ring})"></i>` : ""}${k}</dt><dd${at ? "" : ' class="words"'}>${v}</dd></div>`).join("")}</dl>
    <footer><button class="icon" data-do="-1" aria-label="Previous mistake" title="Previous mistake" ${many < 2 ? "disabled" : ""}>${icon("chevron-left")}</button>
    <span>Mistake <b class="num">${n + 1}</b> of <b class="num">${many}</b></span>
    <button class="icon" data-do="1" aria-label="Next mistake" title="Next mistake" ${many < 2 ? "disabled" : ""}>${icon("chevron-right")}</button></footer>`;
  box.onclick = (e) => {
    const what = e.target.closest("[data-do]")?.dataset.do;
    if (what === "close") onClose();
    else if (what) {
      onStep((n + Number(what) + many) % many);
      box.querySelector(`[data-do="${what}"]`)?.focus({ preventScroll: true });
    }
  };
  box.hidden = false;
  box.scrollIntoView({ block: "nearest" });
}
