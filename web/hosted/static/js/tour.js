// The guided tour: a spotlight on one part of the page at a time, and a card
// that explains it. Every stop puts the page in the state it talks about.

const $ = (id) => document.getElementById(id);
const GAP = 14, EDGE = 8;

/** `scene` sets the page up for a stop: anything not named is off. */
const STOPS = [
  { at: "#drives", scene: { side: true }, title: "Pick a real drive",
    text: "Four recorded drives from Russia, Italy and Japan. The small line on each card is the shape of its route." },
  { at: "#engines", scene: { side: true, model: "mcm" }, title: "Choose who does the matching",
    text: "Five algorithms, each with its accuracy on this drive. We switched to Multiple candidates, because it makes mistakes worth seeing. The up and down arrows switch between them." },
  { at: "#dock", scene: { model: "mcm", play: true }, title: "Control the replay",
    text: "Play, drag the bar, step one GPS point at a time, or go up to 8×. The buttons on the right follow the vehicle and show the whole route. On a keyboard, use Space, the left and right arrows, F and R." },
  { at: "#result", scene: { model: "mcm" }, title: "Read the result",
    text: "How much of the road is right, and what went wrong in plain words. \"More options\" opens everything else." },
  { at: "#inspector", scene: { model: "mcm", mistake: 3 }, title: "Look inside a mistake",
    text: "Each red mark on the playback bar is a mistake. Click one, or a red road on the map, to see what went wrong and by how far. The arrows go to the next one." },
  { at: "#layers", scene: { model: "mcm", more: true, snap: true, play: true }, title: "Watch points snap to roads",
    text: "Live snapping links each GPS point to the road the algorithm chose. Grey dots are candidates it turned down. The other switches show or hide each layer, including the true route." },
  { at: "#view", scene: { model: "mcm", more: true, split: true, play: true }, title: "See before and after",
    text: "Raw GPS on the left, the matched route on the right. Drag the white handle across the map." },
  { at: "#dock", scene: { mode: "compare", model: "mcm", play: true }, title: "Put two algorithms side by side",
    text: "Both maps move and play together. Pick an algorithm above each map; the result is shown here. Roads that only one of them chose are outlined." },
  { at: "#story-link", scene: {}, title: "Want to know why it works?",
    text: "The story explains the problem, all five algorithms and how they are scored. That's the tour. You can take it again from Tour, up here." },
];

export class Tour {
  /** `setScene(scene)` may return a promise; `onEnd` runs once it is over. */
  constructor({ setScene, onEnd }) {
    this.setScene = setScene;
    this.onEnd = onEnd;
    this.open = false;
    this.busy = null;
    $("tour-next").onclick = () => this.#go(this.stop + 1);
    $("tour-back").onclick = () => this.#go(this.stop - 1);
    $("tour-skip").onclick = () => this.end();
    // Before the page's own shortcuts, so that Escape ends only the tour.
    addEventListener("keydown", (e) => {
      if (this.open && e.key === "Escape") { e.stopImmediatePropagation(); this.end(); }
    }, true);
  }

  start() {
    if (this.open || this.busy) return;
    this.open = true;
    this.cameFrom = document.activeElement;
    this.#go(0);
  }

  async end() {
    if (!this.open) return;
    this.open = false;
    cancelAnimationFrame(this.frame);
    $("tour").hidden = $("spotlight").hidden = true;
    await this.busy;
    this.onEnd();
    this.cameFrom?.focus?.({ preventScroll: true });
  }

  async #go(n) {
    if (this.busy) return;                 // one scene at a time
    if (n >= STOPS.length) { this.end(); return; }
    this.stop = n;
    const { at, scene, title, text } = STOPS[n];
    this.busy = Promise.resolve(this.setScene(scene)).catch(() => {});
    await this.busy;
    this.busy = null;
    if (!this.open) return;
    $("tour-title").textContent = title;
    $("tour-text").textContent = text;
    $("tour-count").textContent = `${n + 1} of ${STOPS.length}`;
    $("tour-back").hidden = n === 0;
    $("tour-skip").hidden = n === STOPS.length - 1;
    $("tour-next").textContent = n === STOPS.length - 1 ? "Done" : "Next";
    this.target = document.querySelector(at);
    // Where the map is what to watch, it stays bright.
    $("spotlight").classList.toggle("light", Boolean(scene.play || scene.mistake !== undefined));
    this.target.scrollIntoView({ block: "nearest" });
    $("tour").hidden = $("spotlight").hidden = false;
    $("tour-next").focus({ preventScroll: true });
    cancelAnimationFrame(this.frame);
    this.#follow();
  }

  /** Stay on the target while panels slide, scroll or resize. */
  #follow() {
    const box = this.target.getBoundingClientRect(), light = $("spotlight").style, card = $("tour");
    const seen = box.width > 0 && !this.target.closest("[hidden]");
    $("spotlight").classList.toggle("nowhere", !seen);
    if (seen) {
      light.transform = `translate(${box.left - 6}px, ${box.top - 6}px)`;
      light.width = `${box.width + 12}px`;
      light.height = `${box.height + 12}px`;
    }
    const [x, y] = seen ? this.#place(box, card.offsetWidth, card.offsetHeight) : [(innerWidth - card.offsetWidth) / 2, (innerHeight - card.offsetHeight) / 2];
    card.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
    this.frame = requestAnimationFrame(() => this.#follow());
  }

  /** Beside the target where there is room, else at the far end of the screen. */
  #place(box, w, h) {
    const within = (value, most) => Math.max(EDGE, Math.min(most - EDGE, value));
    const x = within(box.left + (box.width - w) / 2, innerWidth - w), y = within(box.top, innerHeight - h);
    const beside = [[box.right + GAP, y, box.right + GAP + w <= innerWidth - EDGE], [box.left - GAP - w, y, box.left - GAP - w >= EDGE]];
    const stacked = [[x, box.top - GAP - h, box.top - GAP - h >= EDGE], [x, box.bottom + GAP, box.bottom + GAP + h <= innerHeight - EDGE]];
    const spot = (box.width > box.height * 2 ? [...stacked, ...beside] : [...beside, ...stacked]).find(([, , fits]) => fits);
    return spot ?? [x, box.top + box.height / 2 > innerHeight / 2 ? EDGE : innerHeight - h - EDGE];
  }
}
