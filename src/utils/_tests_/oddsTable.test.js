// The table's side of the odds (#15): fair by construction (criterion 15), the worker's messages, what the dock and tip line show, and
// what a missed cell costs (criterion 12).
import { describe, it, expect, vi, afterEach } from "vitest";
import { composition, handOdds, offerOdds, card } from "../odds/odds";
import { oddsRequest, oddsView, percent } from "../odds/view";
import { missCost } from "../odds/cost";
import { analyse } from "../odds/analysis";
import { gameReducer, initialGameState, nextAutoAction, sanitizeSettings, RESET_SETTINGS } from "../gameReducer";
import { RULE_PRESETS, rulePresetOf } from "../rulePresets";
import { GamePhases } from "../constants/gamePhases";
import { stackedShoe, outOfCards, confirmBets } from "./stackedShoe";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

const run = (state, ...actions) => actions.reduce((s, a) => gameReducer(s, { refill: outOfCards, credits: 1000, ...a }), state);
const table = (codes, rules = {}) => {
  let s = run(initialGameState, { type: "START_GAME", shoe: stackedShoe(codes) });
  return run(s, { type: "SET_SETTING", values: { ...RULE_PRESETS.Vegas, showOdds: true, ...rules } });
};
// One spot, $10, past the deal step. Cards: player, up, player, hole, then whatever is drawn.
function dealt(codes, rules) {
  let s = run(table(codes, rules), { type: "ADD_BET", amount: 10 }, { type: "DEAL" });
  s = confirmBets(s);
  return run(s, { type: "DEAL_DONE" });
}
// The automatic steps up to the next round's betting, as the provider runs them.
function finish(state, extra = {}) {
  let s = confirmBets(state);
  while (s.phase !== GamePhases.POST_ROUND) s = confirmBets(run(s, { type: nextAutoAction(s), ...extra }));
  return run(s, { type: "CONTINUE" }, { type: "END_ROUND", ...extra });
}
const tally = (values) => values.reduce((counts, v) => ({ ...counts, [v]: (counts[v] ?? 0) + 1 }), {});
// How many of each value are missing from a full shoe of 6 decks, as { value: count }.
const gone = (job) => Object.fromEntries(composition(6, []).map((full, i) => [i + 2, full - job.composition[i]]).filter(([, n]) => n));
const job = (state) => JSON.parse(oddsRequest(state));

describe("fair by construction (criterion 15)", () => {
  // Everything the player cannot see, changed: the shoe's order and content, the hole card, a face-down card.
  const doctor = (s) => ({
    ...s,
    shoe: stackedShoe(["A", "A", "A", "A", "5"]),
    dealerHole: { cards: stackedShoe(["A"]) },
    hands: s.hands.map((h) => (h.hiddenCards ? { ...h, hiddenCards: stackedShoe(["2"]) } : h)),
  });

  it("asks the same question, so shows the same figures, whatever the shoe order and hole card are", () => {
    const state = dealt(["10", "6", "4", "9", "5", "K", "2"]);
    const asked = oddsRequest(state);
    expect(oddsRequest(doctor(state))).toBe(asked);
    expect(oddsRequest({ ...state, shoe: [...state.shoe].reverse(), dealerHole: { cards: [] } })).toBe(asked);
    expect(asked).not.toContain("stacked-"); // no card ids either
    const { hand, up, composition: counts, settings } = job(state);
    expect(handOdds(hand, up, counts, settings)).toEqual(handOdds(job(doctor(state)).hand, up, job(doctor(state)).composition, settings));
    expect(gone(job(state))).toEqual(tally([10, 4, 6])); // the hole 9 is still in the shoe
  });

  it("at the offers too", () => {
    const state = dealt(["10", "A", "6", "K"]);
    expect(state.phase).toBe(GamePhases.OFFERS);
    expect(job(state).type).toBe("offers");
    expect(oddsRequest(doctor(state))).toBe(oddsRequest(state));
  });

  it("never counts a face-down card, on this hand or an earlier one, until it is turned over", () => {
    let state = dealt(["5", "6", "8", "7", "6", "9", "3", "2"], { handSpots: 1, doubleFaceDown: true });
    state = confirmBets(run(state, { type: "SPLIT", handIdx: 0 }));
    expect(state.hands).toHaveLength(1); // 5,8 is no pair
    state = confirmBets(run(state, { type: "DOUBLE", handIdx: 0 }));
    expect(state.hands[0].hiddenCards).toHaveLength(1);
    expect(tally(state.seenValues)).toEqual(tally([5, 8, 6]));
  });

  it("with two spots, the first spot's face-down double stays out of the second's figures", () => {
    let s = run(table(["5", "10", "6", "6", "7", "7", "10", "2"], { handSpots: 2, doubleFaceDown: true }),
      { type: "ADD_BET", amount: 10, spot: 0 }, { type: "ADD_BET", amount: 10, spot: 1 }, { type: "DEAL" });
    s = run(confirmBets(s), { type: "DEAL_DONE" });
    const up = s.dealer.cards[0].value;
    s = confirmBets(run(s, { type: "DOUBLE", handIdx: 0 }));
    expect(s.hands[0].hiddenCards).toHaveLength(1);
    expect(s.selectedHandIndex).toBe(1);
    const onShow = [...s.hands.flatMap((h) => h.cards.map((c) => c.value)), up];
    expect(gone(job(s))).toEqual(tally(onShow));
    expect(job(s).hand.cards.map((c) => c.value)).toEqual(s.hands[1].cards.map((c) => c.value));
  });
});

describe("seenValues, the odds' composition", () => {
  it("adds up across rounds of one shoe and matches the running count's cards", () => {
    let s = dealt(["10", "6", "7", "9", "2", "5", "9", "8", "7"]);
    s = run(s, { type: "STAND", handIdx: 0 });
    s = finish(s);
    const first = [...s.seenValues];
    expect(first.length).toBe(s.seenIds.length);
    expect(first.slice(0, 3)).toEqual([10, 7, 6]);
    s = run(confirmBets(run(s, { type: "ADD_BET", amount: 10 }, { type: "DEAL" })), { type: "DEAL_DONE" });
    expect(s.seenValues).toEqual([...first, ...s.hands[0].cards.map((c) => c.value), s.dealer.cards[0].value]);
    expect(gone(job(s))).toEqual(tally(s.seenValues));
  });

  it("starts over with a new shoe at the cut card, and on a table rule change between rounds", () => {
    let s = run(dealt(["10", "6", "7", "9", "2"]), { type: "STAND", handIdx: 0 });
    s = finish({ ...s, cutCardFound: true }, { shoe: stackedShoe(["5", "6", "7", "8"]) });
    expect(s.seenValues).toEqual([]);
    const between = { ...table(["5"]), seenValues: [10, 10], seenIds: ["a", "b"] };
    const reloaded = run(between, { type: "LOAD_SETTINGS", saved: { ...between.settings, deckCount: 2 }, shoe: stackedShoe(["5"]) });
    expect(reloaded.seenValues).toEqual([]);
    expect(run(between, { type: "RESET_GAME", shoe: stackedShoe(["5"]), phase: GamePhases.PRE_DEAL }).seenValues).toEqual([]);
  });

  it("after a mid-round refill holds just the cards the new shoe has given (#238)", () => {
    let s = dealt(["10", "6", "4", "9"]); // the shoe is now empty
    s = { ...s, seenValues: [2, 2, 2, ...s.seenValues], seenIds: ["x", "y", "z", ...s.seenIds] };
    s = run(s, { type: "HIT", handIdx: 0, refill: () => stackedShoe(["3", "5"]) });
    expect(s.shoeSeq).toBeGreaterThan(1);
    expect(s.seenValues).toEqual([3]);
    expect(s.seenIds).toEqual([s.hands[0].cards[2].id]);
  });

  it("is empty after sign-out", () => {
    const s = run(dealt(["10", "6", "4", "9"]), { type: "SIGN_OUT" });
    expect(s.seenValues).toEqual([]);
  });

  it("never goes below none left, whatever was seen", () => {
    expect(composition(1, [11, 11, 11, 11, 11, 11])[9]).toBe(0);
  });
});

describe("Show odds is a display setting", () => {
  it("is off by default, kept only as a true/false, not a table rule and part of no preset", () => {
    expect(initialGameState.settings.showOdds).toBe(false);
    expect(sanitizeSettings(undefined).showOdds).toBe(false);
    expect(sanitizeSettings({ v: 1 }).showOdds).toBe(false);
    expect(sanitizeSettings({ showOdds: true }).showOdds).toBe(true);
    expect(sanitizeSettings({ showOdds: "true" }).showOdds).toBe(false);
    expect(RESET_SETTINGS).not.toContain("showOdds");
    for (const preset of Object.values(RULE_PRESETS)) expect(preset).not.toHaveProperty("showOdds");
    expect(rulePresetOf({ ...initialGameState.settings, showOdds: true })).toBe("Vegas");
  });
});

describe("oddsRequest", () => {
  it("is only asked at a decision", () => {
    const turn = dealt(["10", "6", "4", "9"]);
    expect(oddsRequest(turn)).not.toBeNull();
    for (const phase of [GamePhases.PRE_DEAL, GamePhases.DEALING, GamePhases.PEEK, GamePhases.DEALER_TURN, GamePhases.SETTLING_HANDS, GamePhases.POST_ROUND]) {
      expect(oddsRequest({ ...turn, phase })).toBeNull();
    }
    expect(oddsRequest({ ...turn, hands: [{ ...turn.hands[0], status: "Done" }] })).toBeNull();
    expect(oddsRequest({ ...turn, hands: [{ ...turn.hands[0], awaitingCard: true }] })).toBeNull();
    expect(oddsRequest({ ...turn, selectedHandIndex: 5 })).toBeNull();
  });

  it("after a split asks about each hand in turn, a split-off hand with no share of the first bet, and nothing while it waits", () => {
    let s = dealt(["8", "6", "8", "7", "3", "10"], { splitDeal: "one" });
    s = confirmBets(run(s, { type: "SPLIT", handIdx: 0 }));
    expect(job(s).hand).toEqual({ cards: [{ rank: "8", value: 8 }, { rank: "3", value: 3 }], isSplit: true, baseStake: 10 });
    s = confirmBets(run(s, { type: "STAND", handIdx: 0 }));
    expect(oddsRequest(s)).toBeNull(); // the second hand waits for its card
    s = run(s, { type: "DEAL_SPLIT_CARD" });
    expect(job(s).hand).toEqual({ cards: [{ rank: "8", value: 8 }, { rank: "10", value: 10 }], isSplit: true, baseStake: 0 });
    expect(gone(job(s))).toEqual(tally([8, 8, 3, 10, 6]));
  });
});

describe("percent", () => {
  it.each([[0.4236, "42%"], [0.005, "1%"], [0.695, "70%"], [0, "0%"], [1, "100%"],
    [0.0049, "1%"], [0.997, "99%"], [1 - 1e-13, "100%"], [1e-13, "0%"], // 0% and 100% only for a sure thing (#238), give or take the sums' last digits
  ])("%f reads %s", (p, text) => {
    expect(percent(p)).toBe(text);
  });
});

describe("oddsView", () => {
  const turn = dealt(["10", "6", "4", "9"]);
  const me = { credits: 1000, busy: false };
  // `win`: the chance each move wins, which is what shows. The plain keys are the average returns, which pick the best.
  const win = { stand: 0.4236, hit: 0.3, double: 0.29, triple: 0.05, split: 0.33 };
  const answer = { dealerBust: 0.4236, stand: -0.15, hit: -0.3, double: -0.6, surrender: -0.5, win };
  const figures = (view) => view.list.map((f) => [f.move, f.label, f.text, f.best]);

  it("shows nothing while the player cannot act", () => {
    expect(oddsView(turn, { ...me, busy: true }, answer)).toBeNull();
    for (const phase of [GamePhases.PRE_DEAL, GamePhases.DEALING, GamePhases.DEALER_TURN, GamePhases.POST_ROUND]) expect(oddsView({ ...turn, phase }, me, answer)).toBeNull();
    expect(oddsView({ ...turn, hands: [{ ...turn.hands[0], awaitingCard: true }] }, me, answer)).toBeNull();
  });

  it("counts no credits for a signed-out table", () => {
    expect(oddsView(turn, { credits: 0, busy: false }, answer).list.map((f) => f.move)).toEqual(["surrender", "stand", "hit"]);
  });

  it.each([[undefined], [{}], [{ split: 0.1, win: { split: 0.3 } }]])("keeps the place with no words before the moves' answer (%j)", (partial) => {
    expect(oddsView(turn, me, partial)).toEqual({ bust: "", list: [] });
  });

  it("gives the dealer's bust chance and each legal move's chance of winning in the dock's order, the best average return marked", () => {
    const view = oddsView(turn, me, answer);
    expect(view.bust).toBe("Dealer busts 42%");
    expect(figures(view)).toEqual([
      ["double", "Double", "29%", false],
      ["surrender", "Surrender", "$5", false],
      ["stand", "Stand", "42%", true],
      ["hit", "Hit", "30%", false],
    ]);
    expect(view.list.map((f) => f.after)).toEqual([" to win", undefined, " to win", " to win"]);
    expect(view.list[1].unit).toBe(" back"); // surrender shows the money kept, not a chance
    expect(JSON.stringify(view)).not.toContain("¢");
  });

  it("marks by average return, never by the chance of winning", () => {
    const view = oddsView(turn, me, { ...answer, double: 0.2, win: { ...win, double: 0.01 } });
    expect(view.list.filter((f) => f.best).map((f) => [f.move, f.text])).toEqual([["double", "1%"]]);
  });

  it("marks every move that ties for best to the cent per $1", () => {
    const view = oddsView(turn, me, { ...answer, stand: 0.2, hit: 0.2, double: 0.001 });
    expect(view.list.filter((f) => f.best).map((f) => f.move)).toEqual(["stand", "hit"]);
  });

  it.each(["coach"])("marks nothing with Strategy help %s: Coach marks its own suggestion", (strategyHelp) => {
    const coached = { ...turn, settings: { ...turn.settings, strategyHelp } };
    expect(oddsView(coached, me, answer).list.map((f) => f.best)).toEqual([false, false, false, false]);
  });

  it("marks the best with Post Round Tips, which is quiet while you play", () => {
    const checked = { ...turn, settings: { ...turn.settings, strategyHelp: "check" } };
    expect(oddsView(checked, me, answer).list.filter((f) => f.best).map((f) => f.move)).toEqual(["stand"]);
  });

  it("marks no best until the last legal move (Split) has arrived, and reads Split as approximate", () => {
    const pair = dealt(["8", "6", "8", "9"]);
    const early = { dealerBust: 0.4, stand: -0.1, hit: -0.4, double: -0.9, surrender: -0.5, win };
    expect(oddsView(pair, me, early).list.some((f) => f.best)).toBe(false);
    expect(oddsView(pair, me, early).list.map((f) => f.move)).not.toContain("split");
    const full = oddsView(pair, me, { ...early, split: 0.3 });
    expect(full.list.filter((f) => f.best).map((f) => f.move)).toEqual(["split"]);
    expect(full.list.filter((f) => f.approx).map((f) => [f.move, f.text])).toEqual([["split", "33%"]]);
  });

  it("leaves out what the hand, the balance or the rules do not allow", () => {
    const tripled = dealt(["6", "6", "5", "9"], { tripleDown: true });
    const all = { ...answer, triple: 0.9, split: 0.9 };
    expect(oddsView(tripled, me, all).list.map((f) => f.move)).toContain("triple");
    expect(oddsView(tripled, { ...me, credits: 15 }, all).list.map((f) => f.move)).not.toContain("triple");
    expect(oddsView(tripled, { ...me, credits: 5 }, all).list.map((f) => f.move)).toEqual(["surrender", "stand", "hit"]);
    expect(oddsView(dealt(["6", "6", "5", "9"]), me, all).list.map((f) => f.move)).not.toContain("triple");
  });

  describe("at the offers", () => {
    const insurance = dealt(["10", "A", "6", "7"]);
    const even = dealt(["A", "A", "K", "7"], { blackjackPaysImmediately: false });
    const offered = (ev) => ({ dealerBust: 0.11, insurance: ev, evenMoney: 1, declineEvenMoney: 1.04, win: { insurance: 0.3074, evenMoney: 1, declineEvenMoney: 0.6926 } });

    it("insurance shows the chance of a dealer blackjack, marked only when worth taking; refusing it has no figure", () => {
      expect(figures(oddsView(insurance, me, offered(-0.04)))).toEqual([["insurance", "Insurance", "31%", false]]);
      expect(figures(oddsView(insurance, me, offered(0.04)))).toEqual([["insurance", "Insurance", "31%", true]]);
      expect(oddsView(insurance, me, offered(0.04)).list[0].after).toBe(" chance of dealer blackjack");
    });

    it("an insurance the balance cannot cover has no figure", () => {
      expect(oddsView(insurance, { ...me, credits: 4 }, offered(0.04)).list).toEqual([]);
    });

    it("even money wins 100%, playing on wins when the dealer has no blackjack, the better average marked", () => {
      expect(figures(oddsView(even, me, offered(0)))).toEqual([["evenMoney", "Even money", "100%", false], ["decline", "No thanks", "69%", true]]);
      expect(oddsView(even, me, { ...offered(0), declineEvenMoney: 0.9 }).list[0].best).toBe(true);
    });

    it("early surrender shows the money kept", () => {
      const early = dealt(["10", "10", "6", "7"], { surrender: "early" });
      expect(early.offers.surrender).toBe(true);
      const [kept, ...rest] = oddsView(early, me, { dealerBust: 0.21 }).list;
      expect([kept.move, kept.text, kept.unit, kept.after]).toEqual(["surrender", "$5", " back", undefined]);
      expect(rest).toEqual([]); // playing on is not known until the hand's moves are
    });

    it("surrender's money is half the bet to the cent, in the chosen currency's words", () => {
      const early = dealt(["10", "10", "6", "7"], { surrender: "early" });
      const odd = { ...early, hands: [{ ...early.hands[0], bet: 25 }] };
      expect(oddsView(odd, me, { dealerBust: 0.2 }).list[0].text).toBe("$12.50");
    });
  });
});

describe("the worker's messages", () => {
  const counts = composition(6, [8, 8, 6]);
  const pairJob = (id) => ({ id, type: "hand", hand: { cards: [card(8), card(8)] }, up: { value: 6 }, composition: counts, settings: initialGameState.settings });

  it("answers the offers and the costs at once", () => {
    const post = vi.fn();
    analyse({ id: 1, type: "offers", up: { value: 11 }, composition: composition(6, [11]), settings: initialGameState.settings }, post);
    expect(post).toHaveBeenLastCalledWith({ id: 1, result: offerOdds(card(11), composition(6, [11]), initialGameState.settings) });
    analyse({ id: 2, type: "costs", rules: initialGameState.settings, cells: [{ cell: "h16v10", misses: [{ a: "stand", want: "hit" }] }, { cell: "junk", misses: [{ a: "stand", want: "hit" }] }] }, post);
    expect(post).toHaveBeenLastCalledWith({ id: 2, result: { costs: { h16v10: missCost("h16v10", [{ a: "stand", want: "hit" }], initialGameState.settings), junk: null } } });
  });

  it("sends the quick moves first and Split after", () => {
    vi.useFakeTimers();
    const post = vi.fn();
    analyse(pairJob(3), post);
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0].result).toHaveProperty("stand");
    expect(post.mock.calls[0][0].result).not.toHaveProperty("split");
    vi.runAllTimers();
    expect(post).toHaveBeenLastCalledWith({ id: 3, result: { split: expect.any(Number), win: { split: expect.any(Number) } } });
  });

  it("works out every hand's split, even with a newer one waiting: every decision's answer is kept (#252)", () => {
    vi.useFakeTimers();
    const post = vi.fn();
    analyse(pairJob(4), post);
    analyse(pairJob(5), post);
    vi.runAllTimers();
    expect(post.mock.calls.filter(([m]) => "split" in m.result).map(([m]) => m.id)).toEqual([4, 5]);
  });

  it("the worker file passes messages through", async () => {
    const posted = [];
    const self = { postMessage: (m) => posted.push(m) };
    vi.stubGlobal("self", self);
    await import("../odds/analysis.worker.js");
    self.onmessage({ data: { id: 9, type: "offers", up: { value: 10 }, composition: composition(6, [10]), settings: initialGameState.settings } });
    expect(posted).toEqual([{ id: 9, result: { dealerBust: expect.any(Number) } }]);
  });
});

// Criterion 12. The expected costs are differences of published figures (6 decks, S17, peek: odds.test.js has the sources).
describe("what a missed cell costs", () => {
  const rules = { ...initialGameState.settings, deckCount: 6, dealerHitsSoft17: false, dealerHoleBehaviour: "drawEarly_Check", doubleOn: "any", surrender: "late", maxSplitHands: 4, doubleAfterSplit: true };
  const once = (a, want) => [{ a, want }];

  it.each([
    ["h16v10", "stand", "hit", -0.534676 - -0.540954],
    ["h9v3", "double", "hit", 0.105932 - 0.132529],
    ["h12v4", "stand", "hit", -0.210364 - -0.211115],
    ["s18v9", "stand", "hit", -0.098469 - -0.182640],
    ["h17v10", "hit", "stand", -0.418457 - -0.580066],
    ["h20v10", "hit", "stand", 0.559145 - -0.847142], // only two tens make it
    ["p10v6", "split", "stand", 0.702826 - 0.566767], // Split is this code's no-resplit figure
  ])("%s: %s instead of %s", (cell, a, want, cost) => {
    expect(missCost(cell, once(a, want), rules)).toBeCloseTo(cost, 2);
  });

  it("stands for a row with the pair, the ace and the rest, or ten and the rest", () => {
    const same = (cell, values, up) => {
      const odds = handOdds({ cards: values.map(card) }, card(up), composition(6, [...values, up]), rules);
      expect(missCost(cell, once("stand", "hit"), rules)).toBeCloseTo(odds.hit - odds.stand, 12);
    };
    same("h14v6", [10, 4], 6);
    same("h5v10", [3, 2], 10);
    same("h4vA", [2, 2], 11);
    same("s13v2", [11, 2], 2);
    same("pAv6", [11, 11], 6);
    same("p3v7", [3, 3], 7);
  });

  it("averages over the times the cell was missed, each move priced on its own", () => {
    const one = missCost("h11v6", once("hit", "double"), rules);
    const two = missCost("h11v6", once("stand", "double"), rules);
    expect(missCost("h11v6", [{ a: "hit", want: "double" }, { a: "stand", want: "double" }, { a: "hit", want: "double" }], rules)).toBeCloseTo((2 * one + two) / 3, 12);
  });

  it("can be nothing or less (a count play a full shoe does not bear out)", () => {
    expect(missCost("h16v10", once("hit", "stand"), rules)).toBeLessThan(0);
  });

  it("prices insurance and even money from the offer", () => {
    const insurance = (3 * (96 / 311) - 1) / 2; // 96 tens of 311
    expect(missCost("insurance", once("insurance", "decline"), rules)).toBeCloseTo(-insurance, 10);
    expect(missCost("insurance", once("decline", "insurance"), rules)).toBeCloseTo(insurance, 10);
    const declined = (1 - 95 / 309) * 1.5;
    expect(missCost("insurance", once("evenMoney", "decline"), rules)).toBeCloseTo(declined - 1, 10);
    expect(missCost("insurance", once("decline", "evenMoney"), rules)).toBeCloseTo(1 - declined, 10);
  });

  it("prices turning early surrender down as playing on before the peek (the published no-hole-card figure)", () => {
    const early = { ...rules, surrender: "early" };
    expect(missCost("h16v10", once("decline", "surrender"), early)).toBeCloseTo(-0.5 - -0.570817, 3);
    expect(missCost("h16vA", once("decline", "surrender"), early)).toBeCloseTo(-0.5 - -0.664664, 3);
    expect(missCost("h16v10", once("surrender", "decline"), { ...rules, surrender: "earlyNoAce" })).toBeCloseTo(-0.570817 - -0.5, 3);
  });

  it("a soft 12 row is the pair of aces", () => {
    const odds = handOdds({ cards: [card(11), card(11)] }, card(6), composition(6, [11, 11, 6]), rules);
    expect(missCost("s12v6", once("stand", "hit"), rules)).toBeCloseTo(odds.hit - odds.stand, 12);
  });

  it("turning early surrender down plays on with the best move there is: split, or neither split nor double", () => {
    const early = { ...rules, surrender: "early" };
    for (const [cell, extra] of [["p8v10", {}], ["h16v10", { doubleOn: "10-11" }]]) expect(missCost(cell, once("decline", "surrender"), { ...early, ...extra })).toBeGreaterThan(0);
  });

  it("shows none for a move or a cell these rules do not have", () => {
    expect(missCost("h16v10", once("stand", "surrender"), { ...rules, surrender: "none" })).toBeNull();
    expect(missCost("h16v10", once("decline", "surrender"), rules)).toBeNull(); // late surrender is never an offer
    expect(missCost("h16vA", once("decline", "surrender"), { ...rules, surrender: "earlyNoAce" })).toBeNull();
    expect(missCost("h12v4", once("stand", "split"), rules)).toBeNull();
    expect(missCost("xyz", once("stand", "hit"), rules)).toBeNull();
    expect(missCost("h11v6", [{ a: "hit", want: "double" }, { a: "stand", want: "fold" }], rules)).toBeNull();
  });

  it("prices only real chart cells: stored history is client-written", () => {
    for (const cell of ["h99999999v2", "h3v2", "h22v2", "s11v2", "p1v2", "p11v2", "h16v1", "h16v99999999"]) expect(missCost(cell, once("stand", "hit"), rules), cell).toBeNull();
    for (const cell of ["h4v2", "h21vA", "s12v10", "s21v2", "p2v2", "p10v2", "pAvA"]) expect(missCost(cell, once("stand", "hit"), rules), cell).not.toBeNull();
  });

  it("follows the rules it is given: the same cell costs differently where the dealer hits soft 17", () => {
    expect(missCost("h11vA", once("hit", "double"), rules)).not.toBe(missCost("h11vA", once("hit", "double"), { ...rules, dealerHitsSoft17: true }));
    expect(missCost("h16v10", once("stand", "hit"), { ...initialGameState.settings, ...RULE_PRESETS.Europe })).not.toBeNull();
  });
});
