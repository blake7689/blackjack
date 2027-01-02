// Thousands of random rounds through the real reducer, each held to judge.js, a second opinion that shares no code with the game (#238): what
// every hand paid, when the dealer drew, the count, the step and unit of the betting plan, the balance, the legal moves and Coach against the published charts.
// The suite plays 3,000 rounds from fixed seeds (about 3 s). `MOCK_ROUNDS=200000 npx vitest run mockRounds` plays more, `MOCK_SEED=<n>` starts at
// another seed; a problem names its session's seed, which replays it.
import { describe, it, expect } from "vitest";
import { handActions, spotHands } from "../blackjackLogic";
import { cardsRemaining } from "../cards";
import { planBet, sized } from "../strategy/betting";
import { BETTING, chartMove, dealerFault, dealerMustDraw, heldUnit, hiLo, legalMoves, money, nextBet, nextStep, payout, trueCount, unitOf } from "./judge";
import { movesOf, plain, playSession } from "./mockTable";
import { chartFor } from "./publishedCharts";

const { MOCK_ROUNDS, MOCK_SEED } = import.meta.env;

const ranks = (cards) => cards.split(" ").map((c) => ({ A: "ace", K: "king", Q: "queen", J: "jack" })[c] ?? c);
const hand = (cards, bet = 10, extra = {}) => ({ cards: ranks(cards), bet, first: bet, ...extra });
const VEGAS = { dealerHoleBehaviour: "drawEarly_Check", dealerHitsSoft17: true, blackjackPayout: "3:2", noHoleCardLoss: "original", surrender: "late", blackJackOnSplit: false,
  blackjackPaysImmediately: true, dealerDrawsOnPlayerBlackjack: true, dealerDrawsOnceOn21: false, doubleOn: "any", doubleAfterSplit: true, maxSplitHands: 4, resplitAces: false,
  hitSplitAces: false, tripleDown: false };
const EUROPE = { ...VEGAS, dealerHoleBehaviour: "drawAfter", dealerHitsSoft17: false, noHoleCardLoss: "all", surrender: "none", blackjackPaysImmediately: false };

// Every amount below was worked out by hand from the rules, not from this code or the game's.
describe("the judge, on rounds worked out by hand", () => {
  // [what happens, the hand, the dealer's cards, the rules, what comes back]
  it.each([
    ["20 beats 19: the bet and as much again", hand("K Q"), "10 9", VEGAS, 20],
    ["18 and 18: the bet back", hand("10 8"), "9 9", VEGAS, 10],
    ["17 loses to 20", hand("10 7"), "K J", VEGAS, 0],
    ["a bust loses though the dealer busts too", hand("10 6 K"), "10 6 9", VEGAS, 0],
    ["the dealer busts on 12", hand("10 2"), "10 6 9", VEGAS, 20],
    ["two aces and a nine are 21, against 20", hand("A A 9"), "K Q", VEGAS, 20],
    ["a blackjack pays 3 to 2", hand("A K"), "10 9", VEGAS, 25],
    ["a blackjack at a 6 to 5 table", hand("A K"), "10 9", { ...VEGAS, blackjackPayout: "6:5" }, 22],
    ["a blackjack beats a dealer 21 of three cards", hand("A K"), "7 7 7", VEGAS, 25],
    ["blackjack against blackjack: a push", hand("A K"), "A Q", VEGAS, 10],
    ["a blackjack paid before the dealer had one", hand("A K"), "A Q", { ...EUROPE, blackjackPaysImmediately: true }, 25],
    ["three sevens lose to a dealer blackjack", hand("7 7 7"), "A K", EUROPE, 0],
    ["a doubled 11 that wins pays both bets", hand("6 5 9", 20, { first: 10 }), "10 8", VEGAS, 40],
    ["a double loses both bets to a dealer blackjack in Europe", hand("6 5 9", 20, { first: 10 }), "10 A", EUROPE, 0],
    ["a double gets its second bet back where only the first is lost", hand("6 5 9", 20, { first: 10 }), "10 A", { ...EUROPE, noHoleCardLoss: "original" }, 10],
    ["a doubled hand that busts gets nothing back there", hand("10 6 K", 20, { first: 10 }), "10 A", { ...EUROPE, noHoleCardLoss: "original" }, 0],
    ["an ace and a king after a split are only 21: 1 to 1", hand("A K", 10, { split: true, first: 0 }), "10 9", VEGAS, 20],
    ["the same where a split may make a blackjack", hand("A K", 10, { split: true, first: 0 }), "10 9", { ...VEGAS, blackJackOnSplit: true }, 25],
    ["surrender keeps half", hand("10 6", 15, { surrendered: true }), "10 9", VEGAS, 7.5],
    ["late surrender with no hole card, then a dealer blackjack", hand("10 6", 10, { surrendered: true }), "10 A", { ...EUROPE, surrender: "late" }, 0],
    ["early surrender keeps half even then", hand("10 6", 10, { surrendered: true }), "10 A", { ...EUROPE, surrender: "early" }, 5],
    ["insurance pays 2 to 1 on a dealer blackjack: no loss", hand("10 9", 10, { insurance: 5 }), "A K", VEGAS, 15],
    ["insurance is lost when there is none, and the hand still wins", hand("10 9", 10, { insurance: 5 }), "A 7", VEGAS, 20],
    ["even money is 1 to 1 whatever the dealer has", hand("A K", 10, { evenMoney: true }), "A Q", VEGAS, 20],
  ])("%s", (_, mine, dealer, rules, back) => {
    expect(payout(mine, ranks(dealer), rules)).toBe(back);
  });

  // [what happens, the dealer's cards, the hands, the rules, whether the dealer takes another]
  it.each([
    ["16 draws", "10 6", [hand("10 8")], VEGAS, true],
    ["hard 17 stands", "10 7", [hand("10 8")], VEGAS, false],
    ["soft 17 draws where the table says so", "A 6", [hand("10 8")], VEGAS, true],
    ["soft 17 stands where it does not", "A 6", [hand("10 8")], EUROPE, false],
    ["an ace, a six and a ten are a hard 17", "A 6 10", [hand("10 8")], VEGAS, false],
    ["soft 18 stands", "A 7", [hand("10 9")], VEGAS, false],
    ["16 stands when every hand is bust", "10 6", [hand("10 6 K")], VEGAS, false],
    ["16 stands against a blackjack alone", "10 6", [hand("A K")], VEGAS, false],
    ["16 draws for the one hand left", "10 6", [hand("10 6 K"), hand("10 2")], VEGAS, true],
    ["one card is drawn against a 21 where the rule says once", "10 6", [hand("7 7 7")], { ...EUROPE, dealerDrawsOnceOn21: true }, false],
    ["but not while another hand has less", "10 6", [hand("7 7 7"), hand("10 9")], { ...EUROPE, dealerDrawsOnceOn21: true }, true],
    ["a ten alone draws to see whether an unpaid blackjack stands", "10", [hand("A K")], EUROPE, true],
    ["and does not once it was paid", "10", [hand("A K")], { ...EUROPE, dealerDrawsOnPlayerBlackjack: false }, false],
    ["insurance alone still needs the second card", "A", [hand("10 6 K", 10, { insurance: 5 })], EUROPE, true],
  ])("the dealer: %s", (_, dealer, hands, rules, draws) => {
    expect(dealerMustDraw(ranks(dealer), hands, rules)).toBe(draws);
  });

  it("says which way a dealer went wrong", () => {
    expect(dealerFault(ranks("10 6"), [hand("10 8")], VEGAS)).toMatch("too early");
    expect(dealerFault(ranks("10 7 2"), [hand("10 8")], VEGAS)).toMatch("too many");
    expect(dealerFault(ranks("10 6 2"), [hand("10 8")], VEGAS)).toBe(null);
  });

  it("counts, bets and steps", () => {
    expect(ranks("2 3 4 5 6 7 8 9 10 J Q K A").map(hiLo)).toEqual([1, 1, 1, 1, 1, 0, 0, 0, -1, -1, -1, -1, -1]);
    expect([trueCount(6, 156), trueCount(7, 104), trueCount(3, 20)]).toEqual([2, 4, 3]); // 6 over 3 decks, 7 over 2, never less than one deck
    expect([-3, 1, 2, 3, 4, 5, 9].map((count) => nextBet(BETTING.count, 0, count))).toEqual([1, 1, 1, 2, 4, 8, 8]);
    const walk = (plan, nets) => nets.map(((step) => (net) => nextBet(plan, step = nextStep(plan, step, net), 0))(0));
    expect(walk(BETTING.martingale, [-1, -1, 0, -1, 1, -1, -1, -1, -1, -1, -1])).toEqual([2, 4, 4, 8, 1, 2, 4, 8, 16, 32, 1]);
    expect(walk(BETTING.paroli, [1, 1, 1, 1, -1])).toEqual([2, 4, 1, 2, 1]);
    expect(walk(BETTING[1326], [1, 1, 0, 1, 1, 1, -1])).toEqual([3, 2, 2, 6, 1, 3, 1]);
  });

  it("sizes a unit at 1% of the balance down the ladder, and holds it between 0.5% and 2%", () => {
    expect([0, 60, 199, 200, 1000, 2500, 10000, 50000, 1e7].map(unitOf)).toEqual([1, 1, 1, 2, 10, 25, 100, 500, 25000]);
    expect([heldUnit(0, 1000), heldUnit(10, 2000), heldUnit(10, 2001), heldUnit(10, 500), heldUnit(10, 499), heldUnit(2, 450)]).toEqual([10, 10, 20, 10, 2, 2]);
  });

  it("knows the legal moves and reads the chart", () => {
    const moves = (cards, up, rules, extra, count = 1, bank = 100) => {
      const can = legalMoves(hand(cards, 10, extra), up, count, bank, rules);
      return Object.keys(can).filter((m) => can[m]).join(" ");
    };
    expect(moves("8 8", "10", VEGAS)).toBe("hit double split surrender");
    expect(moves("8 8", "10", VEGAS, {}, 4)).toBe("hit double surrender"); // four hands already
    expect(moves("8 8", "10", VEGAS, {}, 1, 5)).toBe("hit surrender"); // can't pay for more
    expect(moves("8 3 2", "10", VEGAS)).toBe("hit");
    expect(moves("10 8", "6", { ...EUROPE, doubleOn: "9-11" })).toBe("hit");
    expect(moves("A 5", "6", VEGAS, { split: true })).toBe("");
    const says = (name, cards, up, extra) => {
      const h = hand(cards, 10, extra);
      return chartMove(chartFor[name](6), h, up, legalMoves(h, up, 1, 100, VEGAS));
    };
    expect([says("Vegas", "10 6", "10"), says("Vegas", "10 4 2", "10"), says("Vegas", "A 7", "3"), says("Vegas", "A 4 3", "3"), says("Vegas", "8 8", "6"), says("Vegas", "Q K", "6"),
      says("Vegas", "A 3 7", "9"), says("Vegas", "2 2", "9"), says("Vegas", "10 5 5", "ace")])
      .toEqual(["surrender", "hit", "double", "stand", "split", "stand", "stand", "hit", "stand"]);
  });
});

// Follows one session and writes down everything that is not as the judge has it.
function referee(seed, problems, seen) {
  const wrong = (what, facts) => problems.push(`seed ${seed}: ${what} ${JSON.stringify(facts)}`);
  let shoe = new Set(); // the ids of the shoe in play: only its cards are counted
  let counted = new Set();
  let running = 0;
  let betStep = 0;
  let unit = 0;
  return {
    step({ before, after, bank, fresh, action }) {
      // between runs and before a deal the unit follows the balance, the chips in the circles included
      if ((after.phase === "none" || after.phase === "preDeal") && betStep === 0) {
        const next = heldUnit(unit, bank + after.betCircle);
        if (unit && next !== unit) seen.resized++;
        unit = next;
      }
      if (after.betUnit !== unit) wrong(`the unit after ${action.type}`, { game: after.betUnit, judge: unit, balance: bank + after.betCircle, betStep });
      const wants = action.type === "START_GAME" || (action.type === "END_ROUND" && before.settings.includeCutCard && (before.cutCardFound || !before.shoe.some((c) => c.type === "cut")));
      const took = fresh && after.shoe.some((c) => fresh.has(c.id));
      if (action.type === "END_ROUND" && took !== wants) wrong("a new shoe without the cut card, or none with it", { wants });
      if (took) {
        shoe = fresh;
        counted = new Set();
        running = 0;
        if (before.phase !== "endRound" && before.phase !== "none") seen.refills++;
      }
      for (const c of [...after.hands.flatMap((h) => h.cards), ...after.dealer.cards]) {
        if (!shoe.has(c.id) || counted.has(c.id)) continue;
        counted.add(c.id);
        running += hiLo(c.rank);
      }
      if (after.runningCount !== running) wrong(`the count after ${action.type}`, { game: after.runningCount, judge: running });
    },
    betting({ s, bank, bettingId, tip }) {
      const count = trueCount(running, cardsRemaining(s.shoe));
      const bet = nextBet(BETTING[bettingId], betStep, count) * unit;
      const game = planBet(sized(s.betting, s.betUnit), s.betStep, count);
      if (game !== bet) wrong(`${bettingId}'s bet`, { game, judge: bet, betStep, unit, count });
      // Coach's line names it, wherever the balance covers it on every spot (the chips, 1, 5, 25 and 100, make every bet of the plans)
      const line = `Suggested bet $${bet.toLocaleString("en-US")}${s.settings.handSpots > 1 ? " per spot" : ""}`;
      if (bank + s.betCircle >= bet * s.settings.handSpots && !tip.lines.at(-1).includes(line)) wrong("the suggested bet", { line, lines: tip.lines });
    },
    decision({ s, bank, coach, preset }) {
      seen.decisions++;
      if (s.phase !== "playerTurn") return;
      const h = plain(s.hands[s.selectedHandIndex]);
      const up = s.dealer.cards[0].rank;
      const decks = s.settings.deckCount;
      const can = movesOf(s, bank);
      const game = handActions(s.hands[s.selectedHandIndex], s.dealer, spotHands(s.hands, s.hands[s.selectedHandIndex].spot), bank, s.settings);
      game.triple &&= s.settings.tripleDown;
      if (Object.keys(can).some((m) => can[m] !== game[m])) wrong("the legal moves", { hand: h, up, game, judge: can, rules: s.settings });
      if (!preset || s.strategy.id !== "basic") return;
      const judge = chartMove(chartFor[preset](decks > 2 ? 6 : decks), h, up, can);
      seen.charted++;
      if (coach !== judge) wrong(`Coach at ${preset}, ${decks} deck(s)`, { hand: h, up, coach, judge });
    },
    round({ s, start, bank, staked }) {
      const rules = s.settings;
      const dealer = s.dealer.cards.map((c) => c.rank);
      const hands = s.hands.map(plain);
      let back = 0;
      s.hands.forEach((h, i) => {
        const judge = payout(hands[i], dealer, rules);
        back += judge;
        if (money(h.payout) !== judge) wrong("a payout", { hand: hands[i], dealer, game: h.payout, judge, rules });
      });
      // the dealer plays before a face-down card is turned over, so it goes by the cards it can see
      const shown = s.hands.map((h, i) => ({ ...hands[i], cards: h.cards.filter((c) => !c.revealed).map((c) => c.rank) }));
      const fault = dealerFault(dealer, shown, rules);
      if (fault) wrong(fault, { dealer, hands: shown, rules });
      const stakes = money(hands.reduce((sum, h) => sum + h.bet + h.insurance, 0));
      if (stakes !== money(staked)) wrong("the stakes taken", { staked, stakes });
      const net = money(back - stakes);
      if (money(bank - start) !== net) wrong("the balance", { start, bank, net });
      betStep = nextStep(BETTING[s.betting.id], betStep, net);
      if (s.betStep !== betStep) wrong(`${s.betting.id}'s step`, { game: s.betStep, judge: betStep, net });
    },
  };
}

describe("the game against the judge", () => {
  const target = Number(MOCK_ROUNDS ?? 3000);
  it(`${target} random rounds`, () => {
    const problems = [];
    const seen = { rounds: 0, sessions: 0, decisions: 0, charted: 0, refills: 0, resized: 0 };
    for (let seed = Number(MOCK_SEED ?? 1); seen.rounds < target && problems.length < 20; seed++) {
      seen.sessions++;
      seen.rounds += playSession(seed, 25, referee(seed, problems, seen));
    }
    if (MOCK_ROUNDS) console.log(JSON.stringify(seen));
    expect(problems).toEqual([]);
    expect(Math.min(seen.charted, seen.refills, seen.resized)).toBeGreaterThan(0); // the run reached what it is for
  }, 3_600_000);
});
