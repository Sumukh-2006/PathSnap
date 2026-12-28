// Everything the page fetches, each address once.

import { Replay } from "./replay.js";

const kept = new Map(), replays = new Map();

export function get(path) {
  if (!kept.has(path)) {
    const reply = fetch(path).catch(() => { throw new Error("No connection. Check your internet and try again."); })
      .then((r) => { if (!r.ok) throw new Error(`The server returned error ${r.status}.`); return r.json(); });
    reply.catch(() => kept.delete(path));
    kept.set(path, reply);
  }
  return kept.get(path);
}

export async function replay(drive, model) {
  const key = `${drive}/${model}`;
  if (!replays.has(key)) replays.set(key, new Replay(await get(`/api/match/${key}`)));
  return replays.get(key);
}
