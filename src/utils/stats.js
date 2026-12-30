// What the Analytics page makes of the history API's answers (#15). Pure. A round's `detail` is client-written JSON the server returns as it got
// it, so it is read only through `readDetail`: strings and numbers of the right type, everything else empty.
import { cents } from "./blackjackLogic";
import { HandResult } from "./constants/handResult";
import { describe } from "./strategy/advice";
import { isMatch } from "./strategy/recommend";

export const RANGES = [["session", "Session"], ["7", "7 days"], ["30", "30 days"], ["all", "All"]];

// The `from` of 7 and 30 days by the device clock, ISO UTC; nothing for All. Session's start is the server's own (getSessionStart).
export function rangeStart(range, now = Date.now()) {
  const days = Number(range);
  return days ? new Date(now - days * 86_400_000).toISOString() : undefined;
}

// With unlimited splits a round can pass the 12 hands the history stores: it settles, but has no row here (the client cannot tell which).
export const NOT_KEPT = "History is kept for 365 days. A single round split into more than 12 hands is not recorded.";
export const netOf = (round) => cents(round.payout - round.stake);
// To the nearest whole, but never 0% or 100% unless it is exactly that (1 miss in 500 is not 100% accuracy).
export const percent = (part, whole) => {
  const n = Math.round((100 * part) / whole);
  return part > 0 && part < whole ? Math.min(99, Math.max(1, n)) : n;
};

export const timeLabel = (iso) => new Date(iso).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
// A day of `daily` is a UTC date: shown as that date wherever the player is.
export const dayLabel = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });

// The bankroll line: cumulative net from 0, oldest first. `steps`: [label, net of that step].
function cumulative(steps) {
  let sum = 0;
  return [{ label: "Start", value: 0 }, ...steps.map(([label, net]) => ({ label, value: (sum = cents(sum + net)) }))];
}
export const netByRound = (newestFirst) => cumulative([...newestFirst].reverse().map((round, i) => [`Round ${i + 1}`, netOf(round)]));
export const netByDay = (daily) => cumulative(daily.map((day) => [dayLabel(day.date), day.net]));

const list = (v) => (Array.isArray(v) ? v : []);
const text = (v) => (typeof v === "string" ? v : "");

export function readDetail(detail) {
  return {
    decks: Number.isInteger(detail?.decks) ? detail.decks : null,
    dealer: list(detail?.dealer?.cards).map(text),
    hands: list(detail?.hands).map((hand) => ({
      spot: Number.isInteger(hand?.spot) ? hand.spot : 0,
      cards: list(hand?.cards).map(text),
      result: text(hand?.result),
      decisions: list(hand?.d).map((d) => ({ a: text(d?.a), want: text(d?.want), cell: text(d?.cell), offer: text(d?.offer) })),
    })),
  };
}

// What a round's insurance won (+) or cost (-), 0 with none. Each hand stores its stake; a dealer blackjack (two cards making 21) paid 2 to 1,
// anything else kept it (settleHand).
export function insuranceNet(detail) {
  const staked = cents(list(detail?.hands).reduce((sum, hand) => sum + (hand?.insurance > 0 ? Number(hand.insurance) : 0), 0));
  return list(detail?.dealer?.cards).length === 2 && detail.dealer.total === 21 ? cents(staked * 2) : -staked;
}

// A hand's result -> [the table's tag class, its word]. Maps, not objects: the keys come from stored JSON.
export const RESULT_TAGS = new Map([
  [HandResult.WIN, ["win", "Win"]], [HandResult.LOSE, ["lose", "Lose"]], [HandResult.PUSH, ["push", "Push"]],
  [HandResult.SURRENDER, ["surrender", "Surrender"]], ["refused", ["refused", "Refused"]],
]);

// The dealer up cards with the best and the worst return (net per money bet against them; 11 = ace), every tied card named; null with none on
// record. `covered`: the rounds that have a card.
export function dealerCards(rows) {
  const cards = list(rows).filter((d) => d.stake > 0).map((d) => ({ ...d, rate: d.net / d.stake }));
  if (!cards.length) return null;
  const at = (rate) => {
    const tied = cards.filter((c) => c.rate === rate);
    return { rate, ups: tied.map((c) => c.up), rounds: tied.reduce((sum, c) => sum + c.rounds, 0) };
  };
  const rates = cards.map((c) => c.rate);
  return { best: at(Math.max(...rates)), worst: at(Math.min(...rates)), covered: cards.reduce((sum, c) => sum + c.rounds, 0) };
}

// action -> [the move, what the player did]
const MOVES = new Map([
  ["hit", ["Hit", "hit"]], ["stand", ["Stand", "stood"]], ["double", ["Double", "doubled"]], ["triple", ["Triple", "tripled"]], ["split", ["Split", "split"]],
  ["surrender", ["Surrender", "surrendered"]], ["insurance", ["Insurance", "took insurance"]], ["evenMoney", ["Even money", "took even money"]],
  ["decline", ["Declined", "declined"]],
]);
const moveName = (action) => MOVES.get(action)?.[0] ?? action;
export const wantedName = (action) => (action === "decline" ? "Decline" : moveName(action));

export function decisionText({ a, want, offer }) {
  const declined = a === "decline" && MOVES.get(offer)?.[0];
  const move = declined ? `Declined ${declined.toLowerCase()}` : moveName(a);
  return isMatch(a, want) ? `✓ ${move}` : `${move} — wanted ${wantedName(want)}`;
}

export function cellName(cell) {
  const words = describe(cell, "hard ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// The chart cells missed most often: [{ cell, text, misses }], "Hard 16 vs 10 · stood 4× · wanted Hit"; misses ([{ a, want }]) is what a cost is worked from.
export function topMisses(rounds, limit = 10) {
  const cells = new Map();
  const misses = rounds.flatMap((round) => readDetail(round.detail).hands.flatMap((hand) => hand.decisions)).filter((d) => !isMatch(d.a, d.want));
  for (const { a, want, cell } of misses) {
    const entry = cells.get(cell) ?? { cell, misses: [], did: new Map(), wanted: new Set() };
    entry.misses.push({ a, want });
    entry.did.set(a, (entry.did.get(a) ?? 0) + 1);
    entry.wanted.add(want);
    cells.set(cell, entry);
  }
  return [...cells.values()].sort((x, y) => y.misses.length - x.misses.length).slice(0, limit).map(({ cell, misses, did, wanted }) => ({
    cell,
    misses,
    text: `${cellName(cell)} · ${[...did].map(([a, n]) => `${MOVES.get(a)?.[1] ?? a} ${n}×`).join(", ")} · wanted ${[...wanted].map(wantedName).join(" or ")}`,
  }));
}

// Rounds (newest first) by shoe, the newest shoe first.
export function groupByShoe(rounds) {
  const shoes = new Map();
  for (const round of rounds) {
    if (!shoes.has(round.shoeId)) shoes.set(round.shoeId, []);
    shoes.get(round.shoeId).push(round);
  }
  return [...shoes.values()];
}
