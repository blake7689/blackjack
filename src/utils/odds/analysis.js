// What analysis.worker.js does with a message (#15), kept apart from it so it runs without a worker. `post` answers with { id, result }.
import { missCost } from "./cost";
import { analyseHand, offerOdds } from "./odds";
import { cleanParams } from "../sim/params";
import { runSimulation } from "../sim/summary";

let latest = 0; // the newest hand asked about: an older one's split is not worth working out

export function analyse({ id, type, ...job }, post) {
  const send = (result) => post({ id, result });
  if (type === "costs") {
    send({ costs: Object.fromEntries(job.cells.map(({ cell, misses }) => [cell, missCost(cell, misses, job.rules)])) });
    return;
  }
  if (type === "simulate") { // the page gives a run a worker of its own, and cancels by ending it
    const params = cleanParams(job.params);
    if (!params) send({ error: "invalid" });
    else send({ summary: runSimulation(params, (progress) => send({ progress })) });
    return;
  }
  latest = id;
  if (type === "offers") {
    send(offerOdds(job.up, job.composition, job.settings));
    return;
  }
  const { moves, split } = analyseHand(job.hand, job.up, job.composition, job.settings);
  send(moves());
  // Split is the slow one: the others go first, and a newer hand waiting in the queue is read before it starts.
  if (split) setTimeout(() => { if (id === latest) send({ split: split() }); });
}
