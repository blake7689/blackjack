// The table's question answered by the worker's own code and stored in the round, as GameProvider and the worker do it (#252).
// `parts` limits how many of the worker's messages arrive (Split is the second).
import { gameReducer } from "../gameReducer";
import { analyse } from "../odds/analysis";
import { oddsRequest } from "../odds/view";

export function answerParts(state) {
  const request = oddsRequest(state);
  const parts = [];
  const later = [];
  const realTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (fn) => later.push(fn); // Split waits one turn of the worker's queue: run it here
  try {
    analyse({ id: 1, ...JSON.parse(request) }, ({ result }) => parts.push(result));
    later.forEach((fn) => fn());
  } finally {
    globalThis.setTimeout = realTimeout;
  }
  return { request, parts };
}

export function answered(state, parts = Infinity) {
  const { request, parts: all } = answerParts(state);
  return all.slice(0, parts).reduce((s, result) => gameReducer(s, { type: "ODDS_ANSWER", request, result }),
    gameReducer(state, { type: "ODDS_ASKED", request }));
}
