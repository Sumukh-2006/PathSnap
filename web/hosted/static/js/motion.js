// Springs, and what is built from them: headlines whose letters settle like
// GPS points, buttons that lean towards the cursor, and an even scroll.

export const calm = matchMedia("(prefers-reduced-motion: reduce)");
export const clamp = (v, low = 0, high = 1) => Math.min(high, Math.max(low, v));
export const mix = (a, b, t) => a + (b - a) * t;
export const smooth = (t) => { const u = clamp(t); return u * u * (3 - 2 * u); };

/** Where the cursor is. Touch has none, so it stays far away. */
export const pointer = { x: -1e4, y: -1e4 };
addEventListener("pointermove", (e) => { if (e.pointerType !== "touch") { pointer.x = e.clientX; pointer.y = e.clientY; } }, { passive: true });
document.documentElement.addEventListener("pointerleave", () => { pointer.x = pointer.y = -1e4; });

/** Numbers pulled towards their goals. One spring can hold several. */
export class Spring {
  constructor(values, stiffness = 170, damping = 18) {
    this.at = [...values]; this.goal = [...values]; this.speed = values.map(() => 0);
    this.stiffness = stiffness; this.damping = damping;
  }

  /** Move on by dt seconds; true while still moving. */
  step(dt) {
    if (calm.matches) { this.at = [...this.goal]; this.speed.fill(0); return false; }
    // Short steps, or a slow frame would make a stiff spring explode.
    const steps = Math.ceil(Math.min(dt, .1) / .008), h = Math.min(dt, .1) / steps;
    let moving = false;
    this.at.forEach((_, i) => {
      for (let n = 0; n < steps; n++) {
        this.speed[i] += (this.stiffness * (this.goal[i] - this.at[i]) - this.damping * this.speed[i]) * h;
        this.at[i] += this.speed[i] * h;
      }
      if (Math.abs(this.speed[i]) > .02 || Math.abs(this.goal[i] - this.at[i]) > .02) moving = true;
      else { this.at[i] = this.goal[i]; this.speed[i] = 0; }
    });
    return moving;
  }
}

/** A headline whose letters start scattered and snap into line. */
export class Headline {
  constructor(element) {
    this.element = element;
    const text = element.textContent.trim();
    element.setAttribute("aria-label", text);
    element.innerHTML = text.split(" ").map((word) => `<span class="word" aria-hidden="true">${[...word].map((c) => `<i>${c}</i>`).join("")}</span>`).join(" ");
    this.letters = [...element.querySelectorAll("i")].map((node) => ({ node, seed: [Math.random() * 2 - 1, Math.random() * 2 - 1, Math.random() * 2 - 1], spring: new Spring([0, 0, 0], 210, 17) }));
    this.shown = -1;
    this.measure();
  }

  measure() {
    for (const l of this.letters) { l.x = l.node.offsetLeft + l.node.offsetWidth / 2; l.y = l.node.offsetTop + l.node.offsetHeight / 2; }
  }

  /** `settled` 0 to 1: how far the letters have found their line. */
  draw(settled, dt) {
    if (calm.matches) { if (this.shown !== 1) { this.shown = 1; for (const l of this.letters) l.node.style.cssText = ""; } return; }
    const box = this.element.getBoundingClientRect(), many = this.letters.length;
    if (box.bottom < -80 || box.top > innerHeight + 80) return;
    const near = pointer.y > box.top - 120 && pointer.y < box.bottom + 120;
    if (settled === this.shown && !near && !this.moving) return;
    this.shown = settled;
    this.moving = false;
    this.letters.forEach((l, i) => {
      const s = smooth(settled * 1.6 - .6 * i / many), away = 1 - s;
      let x = l.seed[0] * 110 * away, y = l.seed[1] * 90 * away, turn = l.seed[2] * 50 * away;
      if (near) {
        const dx = box.left + l.x - pointer.x, dy = box.top + l.y - pointer.y, d = Math.hypot(dx, dy) || 1, push = Math.max(0, 1 - d / 130) ** 2;
        x += dx / d * push * 34; y += dy / d * push * 34; turn += l.seed[2] * push * 26;
      }
      l.spring.goal = [x, y, turn];
      if (l.spring.step(dt)) this.moving = true;
      const [a, b, c] = l.spring.at;
      l.node.style.transform = a || b || c ? `translate(${a.toFixed(1)}px,${b.toFixed(1)}px) rotate(${c.toFixed(1)}deg)` : "";
      l.node.style.opacity = .12 + .88 * s;
    });
  }
}

/** Everything marked data-magnet leans towards a cursor close by. */
const magnets = new Map();
export function magnetise(root = document) {
  for (const node of root.querySelectorAll("[data-magnet]")) if (!magnets.has(node)) magnets.set(node, new Spring([0, 0], 220, 14));
}
export function drawMagnets(dt) {
  for (const [node, spring] of magnets) {
    if (!node.isConnected) { magnets.delete(node); continue; }
    const box = node.getBoundingClientRect(), [x, y] = spring.put ?? [0, 0];   // as last written, not as computed
    if (!box.width || box.bottom < 0 || box.top > innerHeight) continue;
    const dx = pointer.x - (box.left - x + box.width / 2), dy = pointer.y - (box.top - y + box.height / 2);
    const close = Math.abs(dx) < box.width / 2 + 34 && Math.abs(dy) < box.height / 2 + 34;
    const most = Number(node.dataset.magnet) || 12;
    spring.goal = close && !calm.matches ? [clamp(dx * .3, -most, most), clamp(dy * .3, -most, most)] : [0, 0];
    spring.step(dt);
    const put = spring.at.map((v) => Math.round(v * 10) / 10);
    if (Math.abs(put[0] - x) + Math.abs(put[1] - y) < .15 && (put[0] || put[1])) continue;
    if (put[0] === x && put[1] === y) continue;
    spring.put = put;
    node.style.translate = `${put[0]}px ${put[1]}px`;
  }
}

/** Scroll an element there with an even start and stop. Returns a way to stop it. */
export function glide(element, to, ms, done) {
  if (calm.matches) { element.scrollTop = to; done(); return () => {}; }
  const from = element.scrollTop, began = performance.now();
  let frame = requestAnimationFrame(function tick(now) {
    const t = clamp((now - began) / ms), e = t < .5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
    element.scrollTop = from + (to - from) * e;
    if (t < 1) frame = requestAnimationFrame(tick); else done();
  });
  return () => cancelAnimationFrame(frame);
}
