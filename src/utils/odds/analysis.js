// What analysis.worker.js does with a message (#15), kept apart from it so it runs without a worker. `post` answers with { id, result }.
import { missCost } from "./cost";
import { analyseHand, offerOdds } from "./odds";

export function analyse({ id, type, ...job }, post) {
  const send = (result) => post({ id, result });
  if (type === "costs") {
    send({ costs: Object.fromEntries(job.cells.map(({ cell, misses }) => [cell, missCost(cell, misses, job.rules)])) });
    return;
  }
  const offer = type === "offers" && offerOdds(job.up, job.composition, job.settings, job.hand);
  if (offer && !job.hand) {
    send(offer);
    return;
  }
  // With a hand at the offers (early surrender) its moves come too, worked out as after the peek; `offer`'s unpeeked bust chance wins.
  const { moves, split } = analyseHand(job.hand, job.up, job.composition, job.settings);
  const own = moves();
  send({ ...own, ...offer, win: { ...own.win, ...offer?.win } });
  // Split is the slow one: the others go first, and a newer hand waiting in the queue is read before it starts. It is always worked
  // out, newer hand or not: the table keeps every decision's answer (#252).
  if (split) setTimeout(() => {
    const { ev, win } = split();
    send({ split: ev, win: { split: win } });
  });
}
