// Ties the parts together: what is chosen, what is loaded, who draws.

import { Dock } from "./dock.js";
import { MapView, calm, twin } from "./mapview.js";
import { METHODS, distance, nameOf, percent } from "./methods.js";
import { Stats, drivePanel, enginePanel, insight, inspector, layerPanel, layersOn, markChoice } from "./panels.js";
import { Player } from "./player.js";
import { Replay, metres } from "./replay.js";
import { Tour } from "./tour.js";

const $ = (id) => document.getElementById(id);
const narrow = matchMedia("(max-width: 820px)");
const FOLLOW_ZOOM = 16, SNAP_ZOOM = 17.5, SEEK = 10;

const state = { mode: "simulation", drive: null, model: "hmm", rival: "mcm", split: false, share: .5, follow: false };
let drives = [], shown = [], request = 0;

// ---- loading -----------------------------------------------------------------

const kept = new Map();
function get(path) {
  if (!kept.has(path)) {
    const reply = fetch(path).catch(() => { throw new Error("No connection. Check your internet and try again."); })
      .then((r) => { if (!r.ok) throw new Error(`The server returned error ${r.status}.`); return r.json(); });
    reply.catch(() => kept.delete(path));
    kept.set(path, reply);
  }
  return kept.get(path);
}
const replays = new Map();
async function replay(drive, model) {
  const key = `${drive}/${model}`;
  if (!replays.has(key)) replays.set(key, new Replay(await get(`/api/match/${key}`)));
  return replays.get(key);
}

function fail(error, again) {
  $("toast").querySelector("p").textContent = error.message;
  $("toast").querySelector("button").onclick = () => { $("toast").hidden = true; again(); };
  $("toast").hidden = false;
}

// ---- maps ----------------------------------------------------------------------

/** What the panels cover, so the camera can aim at the free part of a map. */
function padding() {
  const top = $("bar").getBoundingClientRect().bottom, dock = $("dock").getBoundingClientRect();
  const bottom = innerHeight - dock.top;
  if (state.mode === "compare") {
    return narrow.matches ? { top: 48, right: 0, bottom: 0, left: 0 } : { top: top + 60, right: 0, bottom, left: 0 };
  }
  if (narrow.matches) return { top: top + 96, right: 0, bottom, left: 0 };
  const open = !document.body.classList.contains("side-closed");
  return { top: top + 40, right: innerWidth - $("right").getBoundingClientRect().left, bottom, left: open ? $("side").offsetWidth + 12 : 0 };
}

const views = [];
function view(n) {
  if (!views[n]) {
    views[n] = new MapView($(n ? "map-b" : "map-a"), { padding, onMistake: (m) => inspect(n, m), onDrag: () => setFollow(false) });
    for (const [name, on] of layersOn()) views[n].setLayer(name, on);
    if (n) twin(views[0].map, views[1].map);
  }
  return views[n];
}
const active = () => views.slice(0, shown.length);

const player = new Player(draw);
const dock = new Dock(player, { onMistake: inspect });
const stats = new Stats();

function draw(elapsed) {
  if (!shown.length) return;
  active().forEach((v) => v.draw(player.at, elapsed));
  if (state.follow) {
    // Two algorithms may disagree on the road, so there the camera follows the GPS.
    const points = shown[0].points, i = Math.min(Math.floor(player.at), player.last), next = points[i + 1] ?? points[i], part = player.at - i;
    views[0].track(shown.length > 1 ? [0, 1].map((k) => points[i][k] + part * (next[k] - points[i][k])) : views[0].spot, elapsed);
  }
  dock.draw();
  stats.draw(player.at);
  if (player.done && !player.playing) announce(shown.map((r) => `${nameOf[r.model]}: ${percent(r.score.correct_fraction)} right`).join(". "));
}
function announce(text) { if ($("status").textContent !== text) $("status").textContent = text; }

function setFollow(on, zoom = FOLLOW_ZOOM) {
  state.follow = on;
  $("follow").setAttribute("aria-pressed", on);
  if (on && shown.length) views[0].goTo(views[0].spot, Math.max(zoom, views[0].map.getZoom()));
}

// ---- showing what is chosen -------------------------------------------------------

async function load({ play = false } = {}) {
  const mine = ++request, { mode, drive, model, rival } = state;
  const wanted = mode === "compare" ? [model, rival] : [model];
  document.body.classList.add("loading");
  $("toast").hidden = true;
  markChoice(state, drives.find((d) => d.id === drive).scores);
  remember();
  try {
    const [roads, ...loaded] = await Promise.all([get(`/api/roads/${drive}`), ...wanted.map((m) => replay(drive, m))]);
    if (mine !== request) return;
    const newDrive = shown[0]?.drive !== drive, newLayout = shown.length !== loaded.length;
    const going = player.playing;
    player.pause();
    closeInspector();
    document.body.dataset.mode = mode;
    shown = loaded;
    if (shown.length > 1) versus();
    document.body.style.setProperty("--dock", `${$("dock").offsetHeight}px`);
    shown.forEach((r, n) => {
      const v = view(n);
      if (v.replay?.drive !== drive) v.setRoads(roads);
      v.show(r);
      if (newLayout) v.map.invalidateSize({ animate: false, pan: false });
    });
    if (newDrive) player.at = 0;
    player.load(shown);
    dock.show(shown);
    stats.show(shown[0]);
    insight(shown[0]);
    if (shown.length > 1) differences(); else views[0].split(state.split ? state.share : null);
    draw(0);
    if (newDrive && state.follow) setFollow(true);
    else if (newDrive || newLayout) views[0].fit(!newLayout);
    if ((going || (newDrive && play)) && !calm.matches) player.play();
    else if (newDrive && calm.matches) player.seek(player.last);
  } catch (error) {
    if (mine === request) fail(error, () => load({ play }));
    else return;
  }
  document.body.classList.remove("loading");
}

// ---- two algorithms side by side ---------------------------------------------------

function heads() {
  ["a", "b"].forEach((side, n) => {
    $(`head-${side}`).innerHTML = `<label><span class="hidden">${n ? "Right" : "Left"} algorithm</span><select>${METHODS.map((m) => `<option value="${m.id}">${m.name}</option>`).join("")}</select></label>
      <output class="num"></output><span></span>`;
    $(`head-${side}`).querySelector("select").onchange = (e) => {
      const [mine, other] = n ? ["rival", "model"] : ["model", "rival"];
      if (e.target.value === state[other]) state[other] = state[mine];   // picking the other one swaps them
      state[mine] = e.target.value;
      load();
    };
  });
}

function versus() {
  const [a, b] = shown, only = [a.onlyHere(b), b.onlyHere(a)];
  shown.forEach((r, n) => {
    const head = $(n ? "head-b" : "head-a"), many = r.mistakes.length;
    head.querySelector("select").value = r.model;
    head.querySelector("output").textContent = percent(r.score.correct_fraction);
    head.lastElementChild.textContent = many ? `${many} mistake${many > 1 ? "s" : ""}` : "No mistakes";
  });
  const [x, y] = shown.map((r) => r.score.correct_fraction), points = 100 * Math.abs(x - y);
  const result = x === y ? `Tie at ${percent(x)}` : `${nameOf[(x > y ? a : b).model]} leads by ${points < .1 ? "less than 0.1" : points.toFixed(1)} points`;
  const [p, q] = only.map((lines) => lines.reduce((sum, line) => sum + length(line), 0));
  const apart = p + q === 0 ? "Both drive exactly the same roads." : `Outlined: ${distance(p)} only on the left, ${distance(q)} only on the right.`;
  $("verdict").innerHTML = `<label><span class="hidden">Drive</span><select>${drives.map((d) => `<option value="${d.id}" ${d.id === state.drive ? "selected" : ""}>${d.place}</option>`).join("")}</select></label><b>${result}</b><span>${apart}</span>`;
  $("verdict").querySelector("select").onchange = (e) => { state.drive = e.target.value; load({ play: true }); };
}
const length = (line) => line.reduce((sum, p, i) => sum + (i ? metres(line[i - 1], p) : 0), 0);
function differences() { shown.forEach((r, n) => views[n].setDifference(r.onlyHere(shown[1 - n]))); }

// ---- mistakes ------------------------------------------------------------------------

function inspect(side, n) {
  const mistake = shown[side].mistakes[n], v = views[side];
  player.pause();
  setFollow(false);
  player.seek(mistake.fix);
  document.body.classList.add("inspecting");
  if (narrow.matches) setSide(false);
  active().forEach((other) => other.pick(other === v ? n : -1));
  inspector(shown[side], n, { onStep: (next) => inspect(side, next), onClose: closeInspector });
  v.fit(true, L.latLngBounds([...mistake.wrong, ...mistake.missed].flat()), 18);
}
function closeInspector() {
  $("inspector").hidden = true;
  document.body.classList.remove("inspecting");
  active().forEach((v) => v.pick(-1));
}

// ---- before and after -------------------------------------------------------------------

function setSplit(on) {
  state.split = on;
  $("divider").hidden = !on;
  document.querySelector(`input[name=view][value=${on ? "split" : "replay"}]`).checked = true;
  if (!shown.length) return;
  views[0].split(on ? state.share : null);
  // The two differ by a few metres, which only shows close up.
  if (on) { if (player.done) player.seek(player.last / 2); setFollow(true, 17); } else { setFollow(false); views[0].fit(); }
  moveDivider(state.share);
}
function moveDivider(share) {
  state.share = Math.min(.95, Math.max(.05, share));
  $("divider").style.left = `${100 * state.share}%`;
  $("divider").setAttribute("aria-valuenow", Math.round(100 * state.share));
  if (state.split && state.mode === "simulation") views[0].split(state.share);
}
$("divider").onpointerdown = (e) => {
  $("divider").setPointerCapture(e.pointerId);
  $("divider").onpointermove = (move) => moveDivider(move.clientX / innerWidth);
};
$("divider").onpointerup = $("divider").onpointercancel = () => { $("divider").onpointermove = null; };
$("divider").onkeydown = (e) => {
  const by = { ArrowLeft: -.02, ArrowRight: .02 }[e.key];
  if (by) { moveDivider(state.share + by); e.preventDefault(); e.stopPropagation(); }
};

// ---- moving between the parts of the site ---------------------------------------------------

function go(mode) {
  if (mode === "methodology") { $("methodology").showModal(); return navigate(mode); }
  $("methodology").close();
  navigate(mode);
  if (mode === state.mode) return;
  state.mode = mode;
  setFollow(false);
  setSide(!narrow.matches);
  $("divider").hidden = mode === "compare" || !state.split;
  if (views[0]) views[0].split(null);
  $("layers").open = mode !== "compare" && !narrow.matches;
  return load();
}
function navigate(mode) {
  for (const button of document.querySelectorAll("[data-go]")) {
    const on = button.dataset.go === mode;
    button.toggleAttribute("aria-current", on);
    if (on) { const bar = document.querySelector("nav .marker"); bar.style.left = `${button.offsetLeft}px`; bar.style.width = `${button.offsetWidth}px`; }
  }
}
function remember() {
  history.replaceState(null, "", state.mode === "compare" ? `#compare/${state.drive}/${state.model}/${state.rival}` : `#${state.drive}/${state.model}`);
}
function recall() {
  const parts = location.hash.slice(1).split("/"), known = (m) => METHODS.some((x) => x.id === m);
  if (parts[0] === "compare") { state.mode = "compare"; parts.shift(); }
  state.drive = drives.some((d) => d.id === parts[0]) ? parts[0] : drives[0].id;
  if (known(parts[1])) state.model = parts[1];
  if (known(parts[2])) state.rival = parts[2];
  if (state.rival === state.model) state.rival = state.model === "mcm" ? "hmm" : "mcm";
}

function setSide(open) { document.body.classList.toggle("side-closed", !open); }

// ---- controls ---------------------------------------------------------------------------------

for (const button of document.querySelectorAll("[data-go]")) button.onclick = () => go(button.dataset.go);
$("battle").onclick = () => { if (state.rival === state.model) state.rival = state.model === "mcm" ? "hmm" : "mcm"; go("compare"); };
$("side-close").onclick = () => { setSide(false); $("side-open").focus(); };
$("side-open").onclick = () => { setSide(true); $("side-close").focus(); };
$("follow").onclick = () => setFollow(!state.follow);
$("fit").onclick = () => { setFollow(false); views[0]?.fit(); };
$("full").hidden = !document.fullscreenEnabled;
$("full").onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen(); };
document.onfullscreenchange = () => { $("full").querySelector("use").setAttribute("href", `/vendor/icons.svg#${document.fullscreenElement ? "shrink" : "expand"}`); };
document.querySelectorAll("input[name=view]").forEach((input) => { input.onchange = () => setSplit(input.value === "split"); });
$("method-close").onclick = () => $("methodology").close();
$("methodology").onclick = (e) => { if (e.target === $("methodology")) $("methodology").close(); };
$("methodology").onclose = () => navigate(state.mode);
addEventListener("resize", () => navigate($("methodology").open ? "methodology" : state.mode));
document.fonts?.ready.then(() => navigate(state.mode));

layerPanel((name, on) => {
  views.forEach((v) => v.setLayer(name, on));
  if (name === "snap" && on) setFollow(true, SNAP_ZOOM);   // links are a few metres long
});
drivePanel([], () => {});
enginePanel((model) => { state.model = model; if (state.rival === model) state.rival = model === "mcm" ? "hmm" : "mcm"; if (narrow.matches) setSide(false); load(); });
heads();

const KEYS = { " ": () => player.toggle(), ArrowLeft: () => player.seek(player.at - SEEK), ArrowRight: () => player.seek(player.at + SEEK),
  f: () => setFollow(!state.follow), r: () => player.seek(0) };
addEventListener("keydown", (e) => {
  if (e.key === "Escape") { closeInspector(); hideIntro(); if (narrow.matches) setSide(false); return; }
  const act = KEYS[e.key.length > 1 ? e.key : e.key.toLowerCase()], on = document.activeElement;
  if (!act || !shown.length || e.ctrlKey || e.metaKey || e.altKey || $("methodology").open) return;
  // Someone using the keyboard on a control needs its keys. After a mouse
  // click the control only happens to hold the focus.
  if (on?.matches("select, input[type=range]") && e.key !== " ") return;
  if (on?.matches("select") || (on?.matches("button, input, a, summary") && on.matches(":focus-visible"))) return;
  if (on?.matches("button, summary, a, input")) on.blur();
  e.preventDefault();
  act();
});

// ---- the tour ----------------------------------------------------------------------------------

let before = null;   // what the visitor had chosen when the tour began

const switchOf = (name) => document.querySelector(`#layers input[value=${name}]`);
function setSwitch(name, on) { if (switchOf(name).checked !== on) switchOf(name).click(); }

/** Put the page into one exact state, whatever it was in. */
async function setScene({ mode = "simulation", drive = state.drive, model = state.model, rival = state.rival, split = false, snap = false,
  layers = false, side = false, mistake = null, play = false }) {
  hideIntro();
  $("methodology").close();
  closeInspector();
  const same = mode === state.mode && drive === state.drive && model === state.model && rival === state.rival;
  Object.assign(state, { drive, model, rival: rival === model ? (model === "mcm" ? "hmm" : "mcm") : rival });
  if (state.split !== split && state.mode === "simulation") setSplit(split);
  if (mode !== state.mode) await go(mode); else if (!same) await load();
  if (state.split !== split) setSplit(split);
  setSwitch("snap", snap);
  if (!split && !snap && state.follow) { setFollow(false); views[0]?.fit(); }
  setSide(side || !narrow.matches);
  $("layers").open = layers || (mode === "simulation" && !narrow.matches);
  if (mistake !== null && shown[0]?.mistakes[mistake]) inspect(0, mistake);
  else if (play && !calm.matches) player.play();
}
const tour = new Tour({ setScene, async onEnd() {
  const { at, playing, layersOpen, sideOpen, follow, ...scene } = before;
  before = null;
  await setScene(scene);
  setSide(sideOpen);
  $("layers").open = layersOpen;
  player.pause();
  player.seek(at);
  if (follow !== state.follow) setFollow(follow);
  if (playing) player.play();
} });
function startTour() {
  if (!shown.length || tour.open || before) return;
  before = { mode: state.mode, drive: state.drive, model: state.model, rival: state.rival, split: state.split, snap: switchOf("snap").checked,
    follow: state.follow, at: player.at, playing: player.playing, layersOpen: $("layers").open, sideOpen: !document.body.classList.contains("side-closed") };
  tour.start();
}
$("tour-start").onclick = startTour;

// ---- first visit ------------------------------------------------------------------------------

function hideIntro() {
  if ($("intro").hidden || $("intro").classList.contains("leaving")) return;
  $("intro").classList.add("leaving");
  setTimeout(() => { $("intro").hidden = true; }, 250);
}
function welcome() {
  try {
    if (localStorage.getItem("pathsnap-tour-offered")) return;
    localStorage.setItem("pathsnap-tour-offered", "1");
  } catch { return; }   // storage is blocked: better no greeting than one every time
  $("intro").hidden = false;
  $("intro-tour").onclick = startTour;
  $("intro-skip").onclick = hideIntro;
  document.getElementById("stage").addEventListener("pointerdown", hideIntro, { once: true });
}

async function methodology() {
  const { drives: count, scores, sigma } = await get("/api/benchmark");
  $("method-list").innerHTML = METHODS.map((m) => `<details name="method"><summary><b>${m.name}</b><span>${m.brief}</span></summary>
    <ol>${m.steps.map((s) => `<li>${s.replace("{sigma}", sigma)}</li>`).join("")}</ol><p>Source: ${m.paper}.</p></details>`).join("");
  $("bench-note").textContent = `Share of road distance matched correctly over ${count} test drives with added noise and gaps. These are the project's measured results, not the drives on this page.`;
  $("bench").tBodies[0].innerHTML = [...METHODS].sort((a, b) => scores[b.id] - scores[a.id])
    .map((m) => `<tr><th scope="row">${m.name}</th><td><i style="--share:${scores[m.id]}"></i><span class="num">${percent(scores[m.id])}</span></td></tr>`).join("");
}

async function start() {
  try {
    drives = await get("/api/drives");
    drivePanel(drives, (drive) => { state.drive = drive; if (narrow.matches) setSide(false); load({ play: true }); });
    recall();
    document.body.dataset.mode = state.mode;
    setSide(!narrow.matches);
    $("layers").open = state.mode !== "compare" && !narrow.matches && innerHeight > 700;
    navigate(state.mode);
    await load({ play: true });
    document.body.classList.add("ready");
    welcome();
    methodology().catch(() => {});
  } catch (error) { fail(error, start); }
}
start();
