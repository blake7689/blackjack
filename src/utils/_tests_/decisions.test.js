// The decision log, the active strategy and the round summary on the settle event (#3 phase 1; criterion 4).
import { describe, it, expect } from "vitest";
import { gameReducer, initialGameState, nextAutoAction } from "../gameReducer";
import { RULE_PRESETS } from "../rulePresets";
import { STRATEGIES } from "../strategy/recommend";
import { GamePhases } from "../constants/gamePhases";
import { stackedShoe, outOfCards, playRound, HandResult } from "./stackedShoe";

const run = (state, ...actions) => actions.reduce((s, a) => gameReducer(s, { refill: outOfCards, credits: 1000, ...a }), state);
const vegas = RULE_PRESETS.Vegas;
// A dealt round on the Vegas rules (plus `rules`), past the deal step. Cards: each spot's first, up, each spot's second, hole.
function dealt(codes, { rules = {}, bets = [10] } = {}) {
  let s = run(initialGameState, { type: "START_GAME", shoe: stackedShoe(codes) });
  s = run(s, { type: "SET_SETTING", values: { ...vegas, handSpots: bets.length, ...rules } });
  bets.forEach((amount, spot) => { s = run(s, { type: "ADD_BET", amount, spot }); });
  s = run(s, { type: "DEAL" });
  s = s.pendingBets.reduce((acc, { seq }) => run(acc, { type: "BET_CONFIRMED", seq }), s);
  return run(s, { type: "DEAL_DONE" });
}
const act = (s, type, more) => run(s, { type, handIdx: s.selectedHandIndex, ...more });
const brief = (s) => s.decisions.map(({ tag, spot, phase, offer, action, ranks, up }) => ({ tag, spot, phase, ...(offer && { offer }), action, ranks: ranks.join(" "), up }));

describe("decisions", () => {
  it("logs hit and stand, with the hand as it was and the count before the draw", () => {
    let s = dealt(["2", "3", "4", "10", "5"]);
    const tag = s.hands[0].tag;
    s = act(s, "HIT");
    s = act(s, "STAND");
    expect(brief(s)).toEqual([
      { tag, spot: 0, phase: "play", action: "hit", ranks: "2 4", up: "3" },
      { tag, spot: 0, phase: "play", action: "stand", ranks: "2 4 5", up: "3" },
    ]);
    expect(s.decisions.map((d) => d.tc)).toEqual([3, 4]); // 2, 3 and 4 seen at the hit; the 5 too at the stand
    expect(s.decisions[0].legal).toEqual({ hit: true, double: true, triple: true, split: false, surrender: true });
    expect(s.decisions[1].legal).toMatchObject({ double: false, surrender: false });
  });

  it("records what was affordable", () => {
    const s = act(dealt(["6", "10", "5", "7"]), "STAND", { credits: 5 });
    expect(s.decisions[0].legal).toMatchObject({ double: false, triple: false });
  });

  it("logs a face-down double as double, never showing the hidden card", () => {
    const s = act(dealt(["6", "10", "5", "7", "king"], { rules: { doubleFaceDown: true } }), "DOUBLE");
    expect(brief(s)).toEqual([expect.objectContaining({ action: "double", ranks: "6 5" })]);
    expect(JSON.stringify(s.decisions)).not.toContain("king");
    expect(s.phase).toBe(GamePhases.DEALER_TURN);
  });

  it("logs triple and surrender", () => {
    expect(brief(act(dealt(["6", "10", "5", "7", "2", "3", "4"], { rules: { tripleDown: true } }), "TRIPLE"))[0].action).toBe("triple");
    expect(brief(act(dealt(["10", "10", "6", "7"]), "SURRENDER"))[0]).toMatchObject({ phase: "play", action: "surrender", ranks: "10 6" });
  });

  it("logs a split once, then each split hand under its own tag; the split card is not a decision", () => {
    let s = dealt(["8", "10", "8", "7", "10", "3"]);
    const first = s.hands[0].tag;
    s = act(s, "SPLIT");
    s = act(s, "STAND");
    expect(nextAutoAction(s)).toBe("DEAL_SPLIT_CARD");
    s = run(s, { type: "DEAL_SPLIT_CARD" });
    s = act(s, "STAND");
    const second = s.hands[1].tag;
    expect(second).not.toBe(first);
    expect(brief(s).map(({ tag, action, ranks }) => [tag, action, ranks])).toEqual([[first, "split", "8 8"], [first, "stand", "8 10"], [second, "stand", "8 3"]]);
    expect(s.decisions.map((d) => d.legal.split)).toEqual([true, false, false]);
  });

  it("split aces get their card and stand by themselves: only the split is logged", () => {
    let s = act(dealt(["A", "10", "A", "7", "9", "8"]), "SPLIT");
    while (nextAutoAction(s) === "DEAL_SPLIT_CARD") s = run(s, { type: "DEAL_SPLIT_CARD" });
    expect(s.phase).toBe(GamePhases.DEALER_TURN);
    expect(brief(s).map((d) => d.action)).toEqual(["split"]);
  });

  it("a dead split ace finished by the hand limit is not a decision", () => {
    let s = act(dealt(["A", "10", "A", "7", "A", "8"], { rules: { resplitAces: true, maxSplitHands: 2 } }), "SPLIT");
    s = run(s, { type: "DEAL_SPLIT_CARD" });
    expect(s.phase).toBe(GamePhases.DEALER_TURN);
    expect(s.decisions).toHaveLength(1);
  });

  it("a hand that reaches 21 stands by itself; a dealt blackjack asks nothing", () => {
    const s = act(dealt(["10", "10", "5", "7", "6"]), "HIT");
    expect(s.phase).toBe(GamePhases.DEALER_TURN);
    expect(s.decisions).toHaveLength(1);
    expect(dealt(["A", "10", "K", "7"]).decisions).toEqual([]);
  });

  it("logs No thanks once per open offer, and nothing for the peek", () => {
    let s = dealt(["10", "A", "6", "7"], { rules: { surrender: "early" } });
    expect(s.offers).toMatchObject({ insurance: true, surrender: true });
    s = run(s, { type: "DECLINE_OFFERS" });
    expect(brief(s)).toEqual([
      expect.objectContaining({ phase: "offer", offer: "insurance", action: "decline", ranks: "10 6", up: "ace" }),
      expect.objectContaining({ phase: "offer", offer: "surrender", action: "decline" }),
    ]);
    expect(s.phase).toBe(GamePhases.PEEK);
    expect(run(s, { type: "PEEK" }).decisions).toBe(s.decisions);
  });

  it("logs insurance, even money and early surrender at the offers", () => {
    const insured = run(dealt(["10", "A", "6", "7"]), { type: "TAKE_INSURANCE" });
    expect(brief(insured)).toEqual([expect.objectContaining({ phase: "offer", offer: "insurance", action: "insurance" })]);
    const even = run(dealt(["A", "A", "K", "7"], { rules: { blackjackPaysImmediately: false } }), { type: "EVEN_MONEY" });
    expect(brief(even)).toEqual([expect.objectContaining({ phase: "offer", offer: "evenMoney", action: "evenMoney", ranks: "ace king" })]);
    const gaveUp = run(dealt(["10", "K", "6", "7"], { rules: { surrender: "early" } }), { type: "SURRENDER" });
    expect(brief(gaveUp)).toEqual([expect.objectContaining({ phase: "offer", offer: "surrender", action: "surrender", up: "king" })]);
  });

  it("adds nothing for a refused or guarded action", () => {
    const playing = dealt(["10", "10", "6", "7"], { rules: { surrender: "none" } });
    for (const type of ["SPLIT", "SURRENDER", "TRIPLE", "TAKE_INSURANCE", "EVEN_MONEY", "DECLINE_OFFERS"]) expect(act(playing, type)).toBe(playing);
    expect(act(playing, "DOUBLE", { credits: 0 })).toBe(playing);
    expect(run(playing, { type: "STAND", handIdx: 1 })).toBe(playing);
    const offering = dealt(["10", "A", "6", "7"], { rules: { surrender: "none" } });
    for (const type of ["EVEN_MONEY", "SURRENDER", "HIT", "STAND"]) expect(act(offering, type)).toBe(offering);
    expect(run(offering, { type: "TAKE_INSURANCE", credits: 1 })).toBe(offering);
  });

  it("does not log declining insurance that could not be paid, but still logs the offers that were a choice", () => {
    const offered = dealt(["10", "A", "6", "7"], { rules: { surrender: "early" } });
    const broke = run(offered, { type: "DECLINE_OFFERS", credits: 4 });
    expect(broke.decisions.map((d) => d.offer)).toEqual(["surrender"]);
    expect(run(offered, { type: "DECLINE_OFFERS", credits: 5 }).decisions.map((d) => d.offer)).toEqual(["insurance", "surrender"]);
    expect(run(offered, { type: "DECLINE_OFFERS", credits: undefined }).decisions.map((d) => d.offer)).toEqual(["insurance", "surrender"]); // unknown = affordable
    const only = run(dealt(["10", "A", "6", "7"], { rules: { surrender: "none" } }), { type: "DECLINE_OFFERS", credits: 0 });
    expect(only.decisions).toEqual([]);
    expect(only.phase).toBe(GamePhases.PEEK);
  });

  it("keeps each spot's tag, and counts the split limit per spot", () => {
    let s = dealt(["8", "9", "10", "8", "9", "7", "3"], { bets: [10, 10], rules: { maxSplitHands: 2 } });
    const [a, b] = s.hands.map((h) => h.tag);
    s = act(s, "SPLIT"); // spot 1 draws the 3 (hand 8,3)
    s = act(s, "STAND");
    s = gameReducer(s, { type: "DEAL_SPLIT_CARD", refill: () => stackedShoe(["2", "2", "2"]) });
    s = act(s, "STAND");
    s = act(s, "STAND");
    expect(s.decisions.map((d) => [d.spot, d.legal.split])).toEqual([[0, true], [0, false], [0, false], [1, true]]);
    expect(s.decisions.at(-1).tag).toBe(b);
    expect(s.decisions[0].tag).toBe(a);
  });

  it("is emptied for the next round, and SET_STRATEGY lasts until sign-out", () => {
    const custom = { ...STRATEGIES["basic-dev"], id: "mine" };
    expect(initialGameState.strategy).toBe(STRATEGIES.basic);
    let s = run(dealt(["10", "10", "9", "7"]), { type: "SET_STRATEGY", strategy: custom });
    s = act(s, "STAND");
    while (nextAutoAction(s)) s = run(s, { type: nextAutoAction(s) });
    expect(s.phase).toBe(GamePhases.POST_ROUND);
    expect(s.decisions).toHaveLength(1);
    s = run(s, { type: "CONTINUE" }, { type: "END_ROUND" });
    expect(s.decisions).toEqual([]);
    expect(s.strategy).toBe(custom);
    expect(run(s, { type: "RESET_GAME", shoe: stackedShoe(["2"]), phase: GamePhases.PRE_DEAL }).strategy).toBe(custom);
    expect(run(s, { type: "SIGN_OUT" })).toMatchObject({ strategy: STRATEGIES.basic, decisions: [] });
  });
});

describe("session accuracy", () => {
  // Stands on 16 against a ten (a miss with no surrender) and runs the round to its settle.
  const playToSettle = (s) => {
    let next = act(s, "STAND");
    while (nextAutoAction(next)) next = run(next, { type: nextAutoAction(next) });
    return next;
  };
  const miss = () => playToSettle(dealt(["10", "10", "6", "7"], { rules: { surrender: "none" } }));

  it("adds the round's graded choices at the settle, whatever the help mode", () => {
    expect(initialGameState.session).toEqual({ decisions: 0, misses: 0, rounds: 0, net: 0, wins: 0, losses: 0, blackjacks: 0, dealerBlackjacks: 0, beats: 0, streak: 0 });
    const s = miss();
    expect(s.settings.strategyHelp).toBe("off");
    expect(s.session).toMatchObject({ decisions: 1, misses: 1 });
  });

  it("keeps counting across rounds and table resets, and is cleared by sign-out", () => {
    const first = miss();
    const table = run(first, { type: "CONTINUE" }, { type: "END_ROUND" });
    expect(table.session).toMatchObject({ decisions: 1, misses: 1 });
    const reset = run(table, { type: "RESET_GAME", shoe: stackedShoe(["10", "10", "9", "7"]), phase: GamePhases.PRE_DEAL });
    expect(reset.session).toMatchObject({ decisions: 1, misses: 1 });
    let again = run(reset, { type: "ADD_BET", amount: 10 }, { type: "DEAL" });
    again = again.pendingBets.reduce((acc, { seq }) => run(acc, { type: "BET_CONFIRMED", seq }), again);
    again = playToSettle(run(again, { type: "DEAL_DONE" }));
    expect(again.session).toMatchObject({ decisions: 2, misses: 1 }); // standing on 19 is right
    expect(run(again, { type: "SIGN_OUT" }).session).toMatchObject({ decisions: 0, misses: 0 });
  });

  it("is not touched by a grading failure, and the settle still goes out", () => {
    const s = miss();
    const broken = gameReducer({ ...s, phase: GamePhases.RESULTS, strategy: null, roundStrategy: null }, { type: "FINISH_RESULTS" });
    const { decisions, misses, rounds, net, losses } = s.session;
    // the graded counts stay as they were; the round's money is still counted
    expect(broken.session).toMatchObject({ decisions, misses, rounds: rounds + 1, net: 2 * net, losses: losses + 1 });
    expect(broken.creditEvents.at(-1)).toMatchObject({ kind: "settle" });
  });

  // The session's marks and the betting step are extras too (#238 N4): the money is paid whatever they do.
  it.each([
    ["the marks", { answers: null }, { streak: 0 }],
    ["the betting step", { betting: {} }, { streak: -2 }],
  ])("a round whose %s cannot be worked out still pays, once, and counts", (_, patch, session) => {
    const s = miss();
    const before = { ...s, phase: GamePhases.RESULTS, betStep: 3 };
    const done = gameReducer({ ...before, ...patch }, { type: "FINISH_RESULTS" });
    expect(done.creditEvents.slice(before.creditEvents.length)).toEqual([expect.objectContaining({ kind: "settle", amount: s.creditEvents.at(-1).amount })]);
    expect(done).toMatchObject({ phase: GamePhases.POST_ROUND, session: { ...session, rounds: 2, net: 2 * s.session.net, losses: 2 } });
    if ("betting" in patch) expect(done.betStep).toBe(3);
  });
});

describe("round summary on the settle event", () => {
  const settleOf = (s) => s.creditEvents.filter((e) => e.kind === "settle").at(-1);
  // Spot 1 splits eights and doubles the second hand, spot 2 doubles 11, spot 3 surrenders 16; only spot 1 insures. Dealer soft 18.
  const bigRound = () => playRound({
    cards: ["8", "5", "10", "A", "8", "6", "6", "7", "10", "3", "9", "10"],
    bets: [10, 10, 10],
    rules: vegas,
    offers: ["take_insurance"],
    spotActions: { 0: ["split", "stand", "double"], 1: ["double"], 2: ["surrender"] },
  });

  it("has the history API's shape for a 3-spot round with a split, double, insurance and surrender", () => {
    const r = bigRound();
    const round = settleOf(r.state).round;
    const [a, c, d, e] = round.detail.hands;
    expect(round).toEqual({
      v: 1, shoeSeq: r.state.shoeSeq, preset: "Vegas", spots: 3, hands: 4, wins: 2, losses: 1, pushes: 1, blackjacks: 0, decisions: 8, misses: 2, dealerUp: 11,
      detail: { decks: 6, dealer: { cards: ["A♥", "7♥"], total: 18 }, hands: [a, c, d, e], tc: 0 },
    });
    expect(a).toEqual({ spot: 0, cards: ["8♥", "10♥"], stake: 10, insurance: 5, result: HandResult.PUSH, payout: 10, d: [
      { a: "insurance", want: "decline", cell: "insurance", offer: "insurance" }, { a: "split", want: "surrender", cell: "p8vA" }, { a: "stand", want: "stand", cell: "h18vA" },
    ] });
    expect(c).toEqual({ spot: 0, cards: ["8♥", "3♥", "9♥"], stake: 20, insurance: 0, result: HandResult.WIN, payout: 40, d: [{ a: "double", want: "double", cell: "h11vA" }] });
    expect(d).toEqual({ spot: 1, cards: ["5♥", "6♥", "10♥"], stake: 20, insurance: 0, result: HandResult.WIN, payout: 40, d: [
      { a: "decline", want: "decline", cell: "insurance", offer: "insurance" }, { a: "double", want: "double", cell: "h11vA" },
    ] });
    expect(e).toEqual({ spot: 2, cards: ["10♥", "6♥"], stake: 10, insurance: 0, result: HandResult.SURRENDER, payout: 5, d: [
      { a: "decline", want: "decline", cell: "insurance", offer: "insurance" }, { a: "surrender", want: "surrender", cell: "h16vA" },
    ] });
    expect(settleOf(r.state).amount).toBe(95);
  });

  it("does not count a hand whose stake was refused, and marks it in the detail", () => {
    const { state } = bigRound();
    const hands = state.hands.map((h, i) => (i === 3 ? { ...h, bet: 0, payout: 0 } : h)); // spot 3 refused
    const round = settleOf(gameReducer({ ...state, phase: GamePhases.RESULTS, hands }, { type: "FINISH_RESULTS" })).round;
    expect(round).toMatchObject({ spots: 2, hands: 3, wins: 2, losses: 0, pushes: 1, decisions: 8 });
    expect(round.detail.hands[3]).toMatchObject({ result: "refused", payout: 0, d: [{ a: "decline" }, { a: "surrender" }] });
  });

  it("a refused split stake: the split-off hand is not counted and reads refused", () => {
    const r = playRound({ cards: ["8", "10", "8", "7", "10", "3"], rules: vegas, actions: ["split", "stand", "stand"], refuse: [1] });
    expect(r.hands.map((h) => h.bet)).toEqual([10, 0]);
    const round = settleOf(r.state).round;
    expect(round).toMatchObject({ spots: 1, hands: 1, wins: 1, losses: 0, pushes: 0, decisions: 3 });
    expect(round.detail.hands[1]).toMatchObject({ stake: 0, result: "refused", payout: 0 });
    expect(round.detail.hands[1].d).toHaveLength(1);
  });

  it("a refused spot stake: its spot is not counted", () => {
    const r = playRound({ cards: ["10", "10", "10", "8", "9", "7"], bets: [10, 10], rules: vegas, refuse: [1] });
    const round = settleOf(r.state).round;
    expect(round).toMatchObject({ spots: 1, hands: 1, wins: 1 });
    expect(round.detail.hands.map((h) => h.result)).toEqual([HandResult.WIN, "refused"]);
  });

  it("a refused double keeps the hand counted at its first stake", () => {
    const r = playRound({ cards: ["6", "10", "5", "7", "king"], rules: vegas, actions: ["double"], refuse: [1] });
    const round = settleOf(r.state).round;
    expect(round).toMatchObject({ hands: 1, wins: 1 });
    expect(round.detail.hands[0]).toMatchObject({ stake: 10, result: HandResult.WIN });
  });

  it("stays under 8000 characters for 3 spots and 12 hands, each hit to the end, with two offers declined per spot", () => {
    const spotCards = ["8", "8", ...Array(20).fill("2")];
    const turns = ["split", "split", "split", ...Array(4).fill(["hit", "hit", "hit", "hit", "stand"]).flat()];
    const r = playRound({
      cards: ["8", "8", "8", "A", "8", "8", "8", "5", ...spotCards, ...spotCards, ...spotCards, "2", "2"],
      bets: [10, 10, 10], rules: { ...vegas, surrender: "early" }, spotActions: { 0: [...turns], 1: [...turns], 2: [...turns] },
    });
    const round = settleOf(r.state).round;
    expect(round).toMatchObject({ spots: 3, hands: 12, decisions: 75 });
    expect(round.detail.hands.every((h) => h.cards.length === 6)).toBe(true);
    expect(round.detail.hands.flatMap((h) => h.d).filter((d) => d.offer)).toHaveLength(6);
    expect(JSON.stringify(round).length).toBeLessThan(8000);
  });

  // The results step again on the finished round, with something about it changed.
  const finish = (state, patch) => settleOf(gameReducer({ ...state, phase: GamePhases.RESULTS, ...patch }, { type: "FINISH_RESULTS" }));

  it("is left off above 8000 characters, and the settle still carries the same amount", () => {
    const { state } = bigRound();
    const size = (n) => ({ betShoe: "x".repeat(n) });
    const spare = 8000 - JSON.stringify(finish(state, size(0)).round).length;
    expect(JSON.stringify(finish(state, size(spare)).round)).toHaveLength(8000);
    const over = finish(state, size(spare + 1));
    expect(over).not.toHaveProperty("round");
    expect(over).toMatchObject({ kind: "settle", amount: 95 });
  });

  // #256 D1: the history must show the round as the player was coached through it.
  it("is graded by the strategy the round was dealt with, not one chosen mid-round", () => {
    const standing = { ...STRATEGIES.basic, id: "stands", chart: "S".repeat(340), deviations: false }; // Basic hits this 12
    let s = dealt(["10", "10", "2", "8", "5"]);
    s = run(s, { type: "SET_STRATEGY", strategy: standing });
    s = act(s, "HIT");
    s = act(s, "STAND");
    while (s.phase !== GamePhases.POST_ROUND) s = run(s, { type: nextAutoAction(s) });
    const { round } = settleOf(s);
    expect([round.decisions, round.misses]).toEqual([2, 0]);
    expect(round.detail.hands[0].d[0]).toMatchObject({ a: "hit", want: "hit" });
  });

  it("is left off when building it fails, and the settle still goes out", () => {
    const { state } = bigRound();
    const event = finish(state, { strategy: null, roundStrategy: null });
    expect(event).not.toHaveProperty("round");
    expect(event).toMatchObject({ kind: "settle", amount: 95 });
  });
});

// #238: the shoe can run out while a round is being played; the round is still filed under the shoe it was bet in.
describe("the round's shoe (#238)", () => {
  const rest = (s) => {
    let next = s;
    while (nextAutoAction(next)) next = run(next, { type: nextAutoAction(next), refill: () => stackedShoe(["2", "2", "2", "2"]) });
    return next;
  };
  const answered = (s) => s.pendingBets.reduce((acc, { seq }) => run(acc, { type: "BET_CONFIRMED", seq }), s);
  const summaryOf = (s) => s.creditEvents.filter((e) => e.kind === "settle").at(-1).round;

  it("runs out on a hit: the summary carries the betting shoe, and the next round the new one", () => {
    let s = dealt(["10", "10", "2", "7"]); // the deal takes all four cards
    const bettingShoe = s.shoeSeq;
    s = act(s, "HIT", { refill: () => stackedShoe(["3", "2", "2", "2"]) });
    expect(s.shoeSeq).toBe(bettingShoe + 1);
    s = rest(act(s, "STAND"));
    expect(summaryOf(s).shoeSeq).toBe(bettingShoe);

    s = run(s, { type: "CONTINUE" }, { type: "END_ROUND" }, { type: "ADD_BET", amount: 10 }, { type: "DEAL", refill: () => stackedShoe(["10", "10", "9", "7"]) });
    s = rest(act(run(answered(s), { type: "DEAL_DONE" }), "STAND"));
    expect(summaryOf(s).shoeSeq).toBe(bettingShoe + 1);
  });

  it("runs out during the deal: still the shoe the bet was made in", () => {
    let s = run(initialGameState, { type: "START_GAME", shoe: stackedShoe(["10", "10"]) });
    s = run(s, { type: "SET_SETTING", values: vegas }, { type: "ADD_BET", amount: 10 });
    const bettingShoe = s.shoeSeq;
    s = run(s, { type: "DEAL", refill: () => stackedShoe(["9", "7", "2", "2"]) });
    expect(s.shoeSeq).toBe(bettingShoe + 1);
    s = rest(act(run(answered(s), { type: "DEAL_DONE" }), "STAND"));
    expect(summaryOf(s).shoeSeq).toBe(bettingShoe);
  });
});
