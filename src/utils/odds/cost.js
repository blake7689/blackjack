// What a missed cell costs on /stats (#15): the expected return of the wanted move less that of the move made, on a full shoe.
import { earlyOffer } from "../blackjackLogic";
import { card, composition, handOdds, offerOdds } from "./odds";

// A real chart cell: hard 4-21, soft 12-21 or a pair, against 2-A. The cell is client-written history: a huge row would stall the worker.
const CELL = /^(h(?:[4-9]|1\d|2[01])|s(?:1[2-9]|2[01])|p(?:[2-9]|10|A))v([2-9]|10|A)$/;
const valueOf = (text) => (text === "A" ? 11 : Number(text));

// The two cards that stand for a chart row: the pair, ace + the rest for a soft total, else ten (or all but a two) + the rest, which is
// a pair only for hard 4 (2,2) and hard 20 (10,10), the totals no other two cards make.
function cardsFor(type, row) {
  const n = valueOf(row);
  if (type === "p") return [n, n];
  if (type === "s") return [11, n === 12 ? 11 : n - 11];
  const first = Math.min(10, n - 2);
  return [first, n - first];
}

// action -> expected return in one chart cell, {} for a cell or offer these rules don't have. `offer`: which offer the move answered
// ("insurance", "evenMoney" or "surrender"), null for a move on the turn. "decline" is turning the offer down.
function cellOdds(cell, offer, rules) {
  if (cell === "insurance") {
    const even = offer === "evenMoney"; // the player's blackjack is out of the shoe too
    const odds = offerOdds(card(11), composition(rules.deckCount, even ? [11, 11, 10] : [11]), rules);
    return even ? { evenMoney: odds.evenMoney, decline: odds.declineEvenMoney } : { insurance: odds.insurance, decline: 0 };
  }
  const parts = CELL.exec(cell);
  if (!parts) return {};
  const values = cardsFor(parts[1][0], parts[1].slice(1));
  const up = valueOf(parts[2]);
  const counts = composition(rules.deckCount, [...values, up]);
  const odds = handOdds({ cards: values.map(card) }, card(up), counts, rules);
  if (offer !== "surrender") return odds;
  if (!earlyOffer(card(up), rules)) return {};
  // Turning early surrender down is playing on before the peek, which may then find a blackjack.
  const natural = counts[up === 11 ? 8 : 9] / counts.reduce((sum, c) => sum + c, 0);
  return { surrender: -0.5, decline: -natural + (1 - natural) * Math.max(odds.stand, odds.hit, odds.double ?? -Infinity, odds.split ?? -Infinity) };
}

// `misses`: [{ a, want }], each one time the cell was missed. The average loss per $1 bet, or null when these rules can't price one of them.
export function missCost(cell, misses, rules) {
  const priced = new Map();
  let sum = 0;
  for (const { a, want } of misses) {
    const offer = a === "decline" || want === "decline" || cell === "insurance" ? (a === "decline" ? want : a) : null;
    if (!priced.has(offer)) priced.set(offer, cellOdds(cell, offer, rules));
    const odds = priced.get(offer);
    const loss = odds[want] - odds[a];
    if (Number.isNaN(loss)) return null;
    sum += loss;
  }
  return sum / misses.length;
}
