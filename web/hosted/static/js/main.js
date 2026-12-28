// Ties the parts together: what is chosen, what is loaded, who draws.

import { Dock } from "./dock.js";
import { get, replay } from "./data.js";
import { MapView, twin } from "./mapview.js";
import { METHODS, distance, nameOf, percent } from "./methods.js";
import { Stats, drivePanel, enginePanel, insight, inspector, layerPanel, layersOn, markChoice } from "./panels.js";
import { calm } from "./motion.js";
import { Player } from "./player.js";
import { metres } from "./replay.js";
import { Story } from "./story.js";
import { Tour } from "./tour.js";

const $ = (id) => document.getElementById(id);
const narrow = matchMedia("(max-width: 820px)");
const FOLLOW_ZOOM = 16, SNAP_ZOOM = 17.5, SEEK = 10;

const state = { mode: "simulation", drive: null, model: "hmm", rival: "mcm", split: false, share: .5, follow: false };
let drives = [], shown = [], request = 0;

// ---- loading -----------------------------------------------------------------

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

async function load({ play = false, still = false } = {}) {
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
    else if (newDrive || newLayout) views[0].fit(!newLayout && !still);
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
  const apart = p + q === 0 ? "Both drive exactly the same roads." : `Outlined: ${distance(p)} only ${narrow.matches ? "above" : "on the left"}, ${distance(q)} only ${narrow.matches ? "below" : "on the right"}.`;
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
  if (narrow.matches) { setSide(false); setMore(false); }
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
  navigate(mode);
  if (mode === state.mode) return;
  state.mode = mode;
  setFollow(false);
  setSide(!narrow.matches);
  $("divider").hidden = mode === "compare" || !state.split;
  if (views[0]) views[0].split(null);
  setMore(false);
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
  if (document.body.dataset.scene === "story") return;
  history.replaceState(null, "", state.mode === "compare" ? `#compare/${state.drive}/${state.model}/${state.rival}` : `#${state.drive}/${state.model}`);
}
function recall(address) {
  const parts = address.slice(1).split("/"), known = (m) => METHODS.some((x) => x.id === m);
  if (parts[0] === "compare") { state.mode = "compare"; parts.shift(); } else state.mode = "simulation";
  state.drive = drives.some((d) => d.id === parts[0]) ? parts[0] : drives[0].id;
  if (known(parts[1])) state.model = parts[1];
  if (known(parts[2])) state.rival = parts[2];
  if (state.rival === state.model) state.rival = state.model === "mcm" ? "hmm" : "mcm";
}

function setMore(open) {
  $("extras").hidden = !open;
  $("more").setAttribute("aria-expanded", open);
  $("more").querySelector("span").textContent = open ? "Fewer options" : "More options";
}
function setSide(open) { document.body.classList.toggle("side-closed", !open); }

// ---- controls ---------------------------------------------------------------------------------

for (const button of document.querySelectorAll("[data-go]")) button.onclick = () => go(button.dataset.go);
$("battle").onclick = () => { if (state.rival === state.model) state.rival = state.model === "mcm" ? "hmm" : "mcm"; go("compare"); };
$("side-close").onclick = () => { setSide(false); $("side-open").focus(); };
$("side-open").onclick = () => { setSide(true); $("side-close").focus(); };
$("more").onclick = () => setMore($("extras").hidden);
$("mistakes").onclick = () => {
  const sizes = shown[0].mistakes.map((m) => m.wrongMetres + m.missedMetres);
  setMore(false);
  inspect(0, sizes.indexOf(Math.max(...sizes)));      // the biggest says most
};
$("follow").onclick = () => setFollow(!state.follow);
$("fit").onclick = () => { setFollow(false); views[0]?.fit(); };
$("full").hidden = !document.fullscreenEnabled;
$("full").onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen(); };
document.onfullscreenchange = () => { $("full").querySelector("use").setAttribute("href", `/vendor/icons.svg#${document.fullscreenElement ? "shrink" : "expand"}`); };
document.querySelectorAll("input[name=view]").forEach((input) => { input.onchange = () => setSplit(input.value === "split"); });
addEventListener("resize", () => navigate(state.mode));
document.fonts?.ready.then(() => navigate(state.mode));

layerPanel((name, on) => {
  views.forEach((v) => v.setLayer(name, on));
  if (name === "snap" && on) setFollow(true, SNAP_ZOOM);   // links are a few metres long
});
drivePanel([], () => {});
enginePanel((model) => { state.model = model; if (state.rival === model) state.rival = model === "mcm" ? "hmm" : "mcm"; if (narrow.matches) setSide(false); load(); });
heads();

/** The algorithm above or below the current one in the list. */
function nextModel(by) {
  if (state.mode !== "simulation") return;
  const at = METHODS.findIndex((m) => m.id === state.model) + by;
  if (METHODS[at]) document.querySelector(`input[name=engine][value="${METHODS[at].id}"]`).click();
}
const KEYS = { ArrowUp: () => nextModel(-1), ArrowDown: () => nextModel(1), " ": () => player.toggle(), ArrowLeft: () => player.seek(player.at - SEEK), ArrowRight: () => player.seek(player.at + SEEK),
  f: () => setFollow(!state.follow), r: () => player.seek(0) };
addEventListener("keydown", (e) => {
  if (document.body.dataset.scene !== "lab") return;
  if (tour.open) return;           // the tour's own buttons have the keyboard
  if (e.key === "Escape") { closeInspector(); setMore(false); if (narrow.matches) setSide(false); return; }
  const act = KEYS[e.key.length > 1 ? e.key : e.key.toLowerCase()], on = document.activeElement;
  if (!act || !shown.length || e.ctrlKey || e.metaKey || e.altKey) return;
  // Someone using the keyboard on a control needs its keys. After a mouse
  // click the control only happens to hold the focus.
  if (on?.matches("select, input[type=range]") && e.key !== " ") return;
  if (on?.matches("select") || (on?.matches("button, input, a, summary") && on.matches(":focus-visible"))) return;
  if (on?.matches("button, summary, a, input")) on.blur();
  e.preventDefault();
  e.stopPropagation();
  act();
}, true);                          // before the map, which would use the arrows to pan

// ---- the tour ----------------------------------------------------------------------------------

let before = null;   // what the visitor had chosen when the tour began

const switchOf = (name) => document.querySelector(`#layers input[value=${name}]`);
function setSwitch(name, on) { if (switchOf(name).checked !== on) switchOf(name).click(); }

/** Put the page into one exact state, whatever it was in. */
async function setScene({ mode = "simulation", drive = state.drive, model = state.model, rival = state.rival, split = false, snap = false,
  more = false, side = false, mistake = null, play = false }) {
  hideOffer();
  closeInspector();
  const same = mode === state.mode && drive === state.drive && model === state.model && rival === state.rival;
  Object.assign(state, { drive, model, rival: rival === model ? (model === "mcm" ? "hmm" : "mcm") : rival });
  if (state.split !== split && state.mode === "simulation") setSplit(split);
  if (mode !== state.mode) await go(mode); else if (!same) await load();
  if (state.split !== split) setSplit(split);
  setSwitch("snap", snap);
  if (!split && !snap && state.follow) { setFollow(false); views[0]?.fit(); }
  setSide(side || !narrow.matches);
  setMore(more);
  if (mistake !== null && shown[0]?.mistakes[mistake]) inspect(0, mistake);
  else if (play && !calm.matches) player.play();
}
const tour = new Tour({ setScene, async onEnd() {
  const { at, playing, moreOpen, sideOpen, follow, ...scene } = before;
  before = null;
  await setScene(scene);
  setSide(sideOpen);
  setMore(moreOpen);
  player.pause();
  player.seek(at);
  if (follow !== state.follow) setFollow(follow);
  if (playing) player.play();
} });
function startTour() {
  if (!shown.length || tour.open || before) return;
  before = { mode: state.mode, drive: state.drive, model: state.model, rival: state.rival, split: state.split, snap: switchOf("snap").checked,
    follow: state.follow, at: player.at, playing: player.playing, moreOpen: !$("extras").hidden, sideOpen: !document.body.classList.contains("side-closed") };
  tour.start();
}
$("tour-start").onclick = startTour;

/** The first time the map is seen, offer to show it around. */
function offer() {
  try {
    if (localStorage.getItem("pathsnap-map-tour")) return;
    localStorage.setItem("pathsnap-map-tour", "1");
  } catch { return; }              // storage is blocked: better no offer than one every time
  $("offer").hidden = false;
}
function hideOffer() { $("offer").hidden = true; }
$("offer-yes").onclick = startTour;
$("offer-no").onclick = hideOffer;

// ---- the story and the map ------------------------------------------------------------------------

let ready = null, moving = false, late = false;

/** What the map needs once, whenever it is first opened. */
function prepare() {
  ready ??= get("/api/drives").then((found) => {
    drives = found;
    drivePanel(drives, (drive) => { state.drive = drive; if (narrow.matches) setSide(false); load({ play: true }); });
    setSide(!narrow.matches);
    document.body.classList.add("ready");
  });
  ready.catch(() => { ready = null; });
  return ready;
}

/** Draw a drive on the map while the story still covers it. Returns the view. */
async function stage(chosen) {
  await prepare();
  Object.assign(state, { mode: "simulation" }, chosen);
  // Fetched before anything is drawn, so that a failure leaves the story standing.
  const [roads, answer] = await Promise.all([get(`/api/roads/${state.drive}`), replay(state.drive, "hmm"), replay(state.drive, state.model)]);
  if (state.rival === state.model) state.rival = state.model === "mcm" ? "hmm" : "mcm";
  document.body.dataset.mode = state.mode;
  setMore(false);
  if (state.split) setSplit(false);
  setFollow(false);
  await load({ still: true });
  player.pause();
  views[0].fit(false);
  const { lat, lng } = views[0].map.getCenter();
  return { roads, replay: answer, centre: [lat, lng], zoom: views[0].map.getZoom() };
}
/** A drive may be chosen next: have it ready. */
async function near(drive) {
  if (moving) return;
  try {
    const { centre, zoom } = await stage({ drive, model: "hmm" });
    if (!moving) await story.expect(centre, zoom, 4000);
  } catch { /* choosing it will report what is wrong */ }
}

/** Open the map. From the story, its camera flies to the drive first. */
async function openMap({ address = null, ...chosen } = {}) {
  if (moving) return;
  moving = true;
  $("toast").hidden = true;
  const arrived = document.body.dataset.scene === "lab", flying = !arrived && address === null;
  if (flying) { story.depart(); document.body.classList.add("waiting"); }
  try {
    if (flying) {
      await story.land(await stage(chosen));
      history.pushState(null, "", `#${state.drive}/${state.model}`);
    } else {
      await prepare();
      if (address !== null) recall(address);
      document.body.dataset.mode = state.mode;
      setMore(false);
      await load({ still: true });
      player.pause();
    }
    if (!arrived) {
      document.body.dataset.scene = "both";
      if (!calm.matches) await arrive();
    }
    document.body.dataset.scene = "lab";
    $("lab").inert = false;
    $("story").inert = true;
    story.depart();
    story.rest();
    navigate(state.mode);
    if (flying) $("to-story").focus({ preventScroll: true });
    if (!calm.matches) player.play(); else player.seek(player.last);
    if (state.mode === "simulation") offer();
  } catch (error) {
    if (!arrived) story.comeBack();
    fail(error, () => openMap({ address, ...chosen }));
  }
  settle();
}

/** The map screen fades in over the same view, and its panels slide into place. */
function arrive() {
  const ease = "cubic-bezier(.2, .8, .3, 1)", shift = narrow.matches ? "0 24px" : "-28px 0";
  for (const [id, from] of [["bar", "0 -20px"], ["side", shift], ["right", "28px 0"], ["dock", "0 28px"]]) $(id).animate({ translate: [from, "0 0"] }, { duration: 520, easing: ease });
  return $("lab").animate({ opacity: [0, 1] }, { duration: 380, easing: "ease-out" }).finished;
}

async function openStory({ remembered = false, explain = null } = {}) {
  if (moving || document.body.dataset.scene === "story") return;
  moving = true;
  player.pause();
  request++;                       // a drive still loading must not start playing
  document.body.classList.remove("loading");
  closeInspector();
  hideOffer();
  $("lab").inert = true;           // at once: a click while it fades would change the address
  $("story").inert = false;
  story.comeBack();
  if (explain) story.explain(explain);
  document.body.dataset.scene = "both";
  if (!remembered) history.pushState(null, "", location.pathname + location.search);
  if (!calm.matches) await $("lab").animate({ opacity: [1, 0] }, { duration: 340, easing: "ease-in-out" }).finished;
  document.body.dataset.scene = "story";
  $("story").focus({ preventScroll: true });
  settle();
}
document.addEventListener("click", (e) => { const link = e.target.closest("[data-explain]"); if (link) { e.preventDefault(); openStory({ explain: link.dataset.explain }); } });
$("to-story").onclick = $("story-link").onclick = () => openStory();
/** The explanation once had an address of its own; it is a chapter now. */
function oldAddress() {
  if (location.hash !== "#methodology") return;
  history.replaceState(null, "", location.pathname + location.search);
  story.explain("hmm");
}
/** Show what the address names. Back or Forward pressed on the way is obeyed on arrival. */
function visit() {
  if (moving) { late = true; return; }
  oldAddress();
  if (location.hash) openMap({ address: location.hash }); else openStory({ remembered: true });
}
function settle() {
  moving = false;
  if (late) { late = false; visit(); }
}
addEventListener("popstate", visit);

const story = new Story({ onOpen: openMap, onNear: near, onFail: fail });
oldAddress();
if (location.hash) openMap({ address: location.hash });
else story.wake();
