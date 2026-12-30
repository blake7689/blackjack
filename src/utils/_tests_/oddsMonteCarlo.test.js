// The odds figures against play (#238): real decisions are sampled from random sessions, each move is played out many times from the cards the
// player cannot see (dealt, drawn and paid by judge.js, not by game code), and the average return and the share of wins must be what the table shows.
// The suite does 15 states (about 1 s). The full check, manual and not in CI: `ODDS_STATES=200 npx vitest run oddsMonteCarlo --reporter=default`
// (200,000 rounds a move, about 2 minutes; `ODDS_TRIALS=1000000` for more). A state outside the rule is named with its seed.
//
// The pass rule. Every figure is a mean of bounded results, so each gets the empirical Bernstein range (Audibert, Munos and Szepesvari 2009):
// |mean - figure| <= sqrt(2 V L / n) + 3 R L / n, L = ln(3 / d), V the variance seen and R the results' range. It holds for any bounded results,
// near certainties included, where the normal rule does not. d is 1% shared by all the figures checked, so a correct table fails a whole run less
// than 1 time in 100. That range is 1% to 3% of the bet, so a smaller error that leans one way is looked for over all states together: per move the
// summed differences are at most 4 standard errors.
//
// What it takes from the game: the figures, and after a hit or a split whether to go on (the table's own figures for that later hand decide, as the
// figure promises). So it proves that the figures are what that play returns, not that no better play exists (winChance.test.js covers that).
// As the table says of them: Split has no resplits and each hand is played from its own cards alone. A shoe with fewer than 60 cards unseen is
// left out: under 20 the table tops it up with a fresh one.
import { describe, it, expect } from "vitest";
import { mulberry32 } from "../cards";
import { analyseHand } from "../odds/odds";
import { answerParts } from "./askOdds";
import { add, dealerMustDraw, payout, valueOf } from "./judge";
import { movesOf, playSession } from "./mockTable";

const { ODDS_STATES, ODDS_TRIALS } = import.meta.env;
const FULL = ODDS_STATES !== undefined;
const TRIALS = Number(ODDS_TRIALS ?? (FULL ? 200_000 : 10_000));
const FALSE_ALARM = 0.01;

const card = (rank) => ({ rank, value: valueOf(rank) });
const STATES = [
  ["any hand", (s) => s.phase === "playerTurn"],
  ["a pair", (s, can) => s.phase === "playerTurn" && can.split],
  ["an offer", (s) => s.phase === "offers"],
  ["a split hand", (s) => s.phase === "playerTurn" && s.hands[s.selectedHandIndex].isSplit],
  ["three cards or more", (s) => s.phase === "playerTurn" && s.hands[s.selectedHandIndex].cards.length > 2],
];

// A decision of the wanted kind from the first session that has one, at a round that differs from seed to seed.
function sample(kind, from) {
  for (let seed = from; ; seed++) {
    let skip = seed % 7;
    let found = null;
    playSession(seed, 25, { decision({ s, bank }) {
      const unseen = [...s.shoe.filter((c) => c.type === "card"), ...s.dealerHole.cards, ...s.hands.flatMap((h) => h.hiddenCards)].map((c) => c.rank);
      // after a refill in the round the hole card is from another shoe than the one shown
      if (unseen.length < 60 || s.uncounted.length || !kind(s, movesOf(s, bank)) || skip-- > 0) return false;
      found = { seed, s, bank, unseen };
      return true;
    } });
    if (found) return found;
  }
}

// { name, range, play() -> [return, win] } for every figure the table shows at this decision.
function figures({ s, bank, unseen }, rng) {
  const rules = s.settings;
  const own = s.hands[s.selectedHandIndex];
  const up = s.dealer.cards[0].rank;
  const start = own.cards.map((c) => c.rank);
  const offered = s.phase === "offers";
  const deck = [...unseen];
  let next = 0;
  const draw = () => {
    const j = next + Math.floor(rng() * (deck.length - next));
    const rank = deck[j];
    deck[j] = deck[next];
    deck[next++] = rank;
    return rank;
  };
  // The dealer's second card, set aside before anyone draws. `peeked`: known not to make a blackjack.
  const deal = (peeked) => {
    let hole;
    do {
      next = 0;
      hole = draw();
    } while (peeked && add([up, hole]).total === 21);
    return hole;
  };
  const finish = (hole, hand) => {
    const dealer = [up, hole];
    while (dealerMustDraw(dealer, [hand], rules)) dealer.push(draw());
    return dealer;
  };
  const settle = (hole, hand) => {
    const net = payout(hand, finish(hole, hand), rules) - hand.bet;
    return [net, net > 0 ? 1 : 0];
  };

  // What the table's own figures say about a later hand.
  const left = Array(10).fill(0);
  for (const rank of unseen) left[valueOf(rank) - 2]++;
  const known = new Map();
  const goOn = (cards, drawn, split, first) => {
    const key = `${split}${first}${[...cards].sort()}`;
    if (!known.has(key)) {
      const counts = [...left];
      for (const rank of drawn) counts[valueOf(rank) - 2]--;
      const ev = analyseHand({ cards: cards.map(card), isSplit: split, baseStake: first }, card(up), counts, rules).moves();
      const played = ev.hit > ev.stand ? "hit" : "stand";
      known.set(key, split && cards.length === 2 && ev.double > ev[played] ? "double" : played);
    }
    return known.get(key);
  };
  const playOut = (cards, drawn, split, first) => {
    const hand = { cards, bet: 1, first, split };
    while (add(cards).total < 21) {
      const move = goOn(cards, drawn, split, first);
      if (move === "stand") break;
      const rank = draw();
      cards.push(rank);
      drawn.push(rank);
      if (move === "double") return { ...hand, bet: 2 };
    }
    return hand;
  };

  const first = own.baseStake === 0 ? 0 : 1;
  const hand = { cards: start, bet: 1, first, split: !!own.isSplit };
  const peeked = rules.dealerHoleBehaviour === "drawEarly_Check" && valueOf(up) >= 10;
  const more = (n) => {
    const hole = deal(peeked);
    const cards = [...start, draw()];
    if (n === 3 && add(cards).total <= 21) cards.push(draw());
    return settle(hole, { ...hand, cards, bet: n });
  };
  const turn = {
    stand: [2, () => settle(deal(peeked), hand)],
    hit: [2, () => {
      const hole = deal(peeked);
      const rank = draw();
      return settle(hole, playOut([...start, rank], [rank], hand.split, first));
    }],
    double: [4, () => more(2)],
    triple: [6, () => more(3)],
    surrender: [1, () => settle(deal(peeked), { ...hand, surrendered: true })],
    split: [8, () => {
      const hole = deal(peeked);
      const hands = [first, 0].map((stake) => {
        const rank = draw();
        return start[0] === "ace" && !rules.hitSplitAces ? { cards: ["ace", rank], bet: 1, first: stake, split: true } : playOut([start[0], rank], [rank], true, stake);
      });
      const at = next; // each hand meets the dealer as if it were the only one, from the same cards
      const ends = hands.map((h) => {
        next = at;
        return settle(hole, h);
      });
      return [ends[0][0] + ends[1][0], (ends[0][1] + ends[1][1]) / 2];
    }],
  };
  const list = [["dealerBust", 1, () => {
    const bust = add(finish(deal(peeked && !offered), { cards: ["10", "8"], bet: 1 })).total > 21 ? 1 : 0;
    return [bust, bust];
  }]];
  if (!offered || s.offers.surrender) {
    const can = { ...movesOf(s, bank), stand: true };
    list.push(...Object.keys(turn).filter((move) => can[move]).map((move) => [move, ...turn[move]]));
  }
  if (offered && s.offers.insurance) list.push(["insurance", 1.5, () => {
    const dealer = [up, deal(false)];
    const net = payout({ ...hand, insurance: 0.5 }, dealer, rules) - payout(hand, dealer, rules) - 0.5;
    return [net, net > 0 ? 1 : 0];
  }]);
  if (offered && s.offers.evenMoney) {
    list.push(["evenMoney", 1, () => settle(deal(false), { ...hand, evenMoney: true })]);
    list.push(["declineEvenMoney", 1.5, () => settle(deal(false), hand)]);
  }
  return list;
}

describe("the odds figures against simulated play", () => {
  const states = Number(ODDS_STATES ?? 15);
  it(`${states} states, ${TRIALS} rounds for each move`, () => {
    const started = Date.now();
    const checks = [];
    let seed = 0;
    for (let i = 0; i < states; i++) {
      const [kind, wanted] = STATES[i % STATES.length];
      const state = sample(wanted, seed + 1);
      seed = state.seed;
      const { s } = state;
      const answer = answerParts(s).parts.reduce((all, part) => ({ ...all, ...part, win: { ...all.win, ...part.win } }), {});
      const rng = mulberry32(1e6 + seed);
      for (const [name, range, play] of figures(state, rng)) {
        const sums = [0, 0];
        const squares = [0, 0];
        for (let t = 0; t < TRIALS; t++) {
          const out = play();
          for (const k of [0, 1]) {
            sums[k] += out[k];
            squares[k] += out[k] * out[k];
          }
        }
        const shown = name === "dealerBust" ? [answer.dealerBust] : name === "surrender" ? [answer.surrender] : [answer[name], answer.win[name]];
        shown.forEach((figure, k) => {
          const mean = sums[k] / TRIALS;
          checks.push({ what: `${name} ${k ? "win" : "return"}`, figure, mean, variance: Math.max(0, squares[k] / TRIALS - mean * mean), range: k ? 1 : range,
            where: `seed ${seed}, ${kind}: ${s.hands[s.selectedHandIndex].cards.map((c) => c.rank)} against ${s.dealer.cards[0].rank}, ${state.unseen.length} cards unseen, ${JSON.stringify(s.settings)}` });
        });
      }
    }
    const L = Math.log((3 * checks.length) / FALSE_ALARM);
    const off = checks.filter((c) => !(Math.abs(c.mean - c.figure) <= Math.sqrt((2 * c.variance * L) / TRIALS) + (3 * c.range * L) / TRIALS));
    const pooled = [...new Set(checks.map((c) => c.what))].map((what) => {
      const all = checks.filter((c) => c.what === what);
      const gap = all.reduce((sum, c) => sum + c.mean - c.figure, 0);
      const error = Math.sqrt(all.reduce((sum, c) => sum + c.variance / TRIALS, 0));
      return { what, states: all.length, gap: gap / all.length, z: Math.abs(gap) < 1e-9 ? 0 : gap / error };
    });
    if (FULL) {
      const widest = Math.max(...checks.map((c) => Math.sqrt((2 * c.variance * L) / TRIALS) + (3 * c.range * L) / TRIALS));
      const furthest = Math.max(...checks.map((c) => Math.abs(c.mean - c.figure)));
      console.log(`${checks.length} figures, ${off.length} outside; widest range ${widest.toFixed(4)}, largest gap ${furthest.toFixed(4)}; ${Math.round((Date.now() - started) / 1000)} s\n`
        + pooled.map((p) => `${p.what.padEnd(24)} ${String(p.states).padStart(4)} states  mean gap ${p.gap.toFixed(5).padStart(9)}  ${p.z.toFixed(2).padStart(6)} standard errors`).join("\n"));
    }
    expect(off).toEqual([]);
    expect(pooled.filter((p) => !(Math.abs(p.z) <= 4))).toEqual([]);
  }, 7_200_000);
});
