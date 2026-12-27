// The playback controller at the bottom.

import { CAUSES, distance, nameOf } from "./methods.js";
import { SPEEDS } from "./player.js";

const $ = (id) => document.getElementById(id);

export class Dock {
  constructor(player, { onMistake }) {
    this.player = player;
    this.onMistake = onMistake;
    $("speed").innerHTML = SPEEDS.map((s) => `<option value="${s}" ${s === 1 ? "selected" : ""}>${s}×</option>`).join("");
    $("speed").onchange = () => { player.speed = Number($("speed").value); };
    $("play").onclick = () => player.toggle();
    $("restart").onclick = () => player.seek(0);
    $("back").onclick = () => player.step(-1);
    $("next").onclick = () => player.step(1);
    $("seek").oninput = () => { player.seek(Number($("seek").value)); };
    this.#tips();
  }

  /** Put the replays' mistakes on the timeline: the first above it, a second below. */
  show(replays) {
    const last = replays[0].last;
    $("seek").max = last;
    $("total").textContent = `/ ${last + 1}`;
    $("marks").innerHTML = replays.flatMap((r, side) => r.mistakes.map((m, n) => {
      const text = `${replays.length > 1 ? nameOf[r.model] + ", " : ""}point ${m.fix + 1}: ${CAUSES[m.cause][0].toLowerCase()}, ${distance(m.wrongMetres || m.missedMetres)}`;
      return `<button class="mark ${side ? "below" : ""}" style="left:${100 * m.fix / last}%" data-side="${side}" data-n="${n}" aria-label="Mistake at ${text}" data-tip="${text[0].toUpperCase() + text.slice(1)}"></button>`;
    })).join("");
  }

  draw() {
    const { at, last, playing, done } = this.player, share = last ? at / last : 0;
    $("seek").value = at;
    $("fill").style.transform = `scaleX(${share})`;
    const count = String(Math.min(Math.floor(at), last) + 1);
    if ($("count").textContent !== count) {
      $("count").textContent = count;
      $("percent").textContent = `${Math.floor(100 * share)}%`;
      $("seek").setAttribute("aria-valuetext", `GPS point ${count} of ${last + 1}`);
    }
    const state = playing ? "pause" : done ? "rotate-ccw" : "play";
    if (this.state !== state) {
      this.state = state;
      $("play").innerHTML = `<svg aria-hidden="true"><use href="/vendor/icons.svg#${state}"/></svg>`;
      $("play").setAttribute("aria-label", playing ? "Pause" : done ? "Play again" : "Play");
    }
  }

  #tips() {
    const tip = $("tip"), hide = () => { tip.hidden = true; };
    const show = (e) => {
      const mark = e.target.closest(".mark");
      if (!mark) return hide();
      tip.textContent = mark.dataset.tip;
      tip.hidden = false;
      const at = mark.getBoundingClientRect(), half = tip.offsetWidth / 2;
      tip.style.left = `${Math.min(innerWidth - half - 8, Math.max(half + 8, at.left + at.width / 2))}px`;
      tip.style.top = `${$("timeline").getBoundingClientRect().top - 8}px`;
    };
    $("marks").addEventListener("pointerover", show);
    $("marks").addEventListener("focusin", show);
    $("marks").addEventListener("pointerout", hide);
    $("marks").addEventListener("focusout", hide);
    $("marks").onclick = (e) => {
      const mark = e.target.closest(".mark");
      if (mark) this.onMistake(Number(mark.dataset.side), Number(mark.dataset.n));
    };
  }
}
