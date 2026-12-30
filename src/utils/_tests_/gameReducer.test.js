import { describe, it, expect, afterEach } from "vitest";
import { createShoe, mulberry32 } from "../cards";
import { setCurrency } from "../money";
import { composition } from "../odds/odds";
import { gameReducer, initialGameState, nextAutoAction, sanitizeSettings, autoDealOn, SETTING_RANGES, SETTINGS_VERSION, LEGACY_RULES, RESET_SETTINGS } from "../gameReducer";
import { RULE_PRESETS } from "../rulePresets";
import { GamePhases } from "../constants/gamePhases";
import { PRESETS } from "../strategy/betting";
import { stackedShoe, realCards, outOfCards, playRound, confirmBets, HandResult, HandStatus } from "./stackedShoe";

const run = (state, ...actions) => actions.reduce((s, a) => gameReducer(s, { refill: outOfCards, credits: 1000, ...a }), state);
const started = (cards) => run(initialGameState, { type: "START_GAME", shoe: stackedShoe(cards) });
// These scenarios predate splitDeal (#133): they play the old rule, both split hands dealt at once.
const dealing = (cards, bet = 10) => run(started(cards), { type: "SET_SETTING", key: "splitDeal", value: "both" }, { type: "ADD_BET", amount: bet }, { type: "DEAL" });
const dealt = (cards, bet = 10) => run(dealing(cards, bet), { type: "DEAL_DONE" });
const withoutSeq = (e) => { const copy = { ...e }; delete copy.seq; delete copy.handTag; delete copy.round; return copy; };
const events = (s) => s.creditEvents.map(withoutSeq);
const local = (amount) => ({ kind: "local", amount });
const bet = (amount, newRound, alreadyDeducted) => ({ kind: "bet", amount, newRound, alreadyDeducted });
const settle = (amount) => ({ kind: "settle", amount });

describe("betting", () => {
  it("takes a bet from the balance locally and refunds it on clear", () => {
    const s = run(started(["5"]), { type: "ADD_BET", amount: 10 }, { type: "ADD_BET", amount: 5 }, { type: "CLEAR_BET" });
    expect(s.betCircle).toBe(0);
    expect(events(s)).toEqual([local(-10), local(-5), local(15)]);
  });

  it("refuses a bet above the balance, outside PRE_DEAL, and an empty clear", () => {
    const s = started(["5"]);
    expect(run(s, { type: "ADD_BET", amount: 10, credits: 5 })).toBe(s);
    expect(run(initialGameState, { type: "ADD_BET", amount: 1 })).toBe(initialGameState);
    expect(run(s, { type: "CLEAR_BET" })).toBe(s);
    expect(run(initialGameState, { type: "CLEAR_BET" })).toBe(initialGameState);
  });

  it("deals only in PRE_DEAL with a bet, and persists the balance", () => {
    expect(run(started(["5"]), { type: "DEAL" }).phase).toBe(GamePhases.PRE_DEAL);
    const s = dealt(["10", "10", "9", "7"]);
    expect(s.phase).toBe(GamePhases.PLAYER_TURN);
    expect(s.initialBet).toBe(10);
    expect(events(s).at(-1)).toEqual(bet(10, true, true));
    expect(run(s, { type: "DEAL" })).toBe(s);
  });
});

describe("dealing phase", () => {
  it("DEAL puts the cards on the table and waits in DEALING, whose next step is DEAL_DONE", () => {
    const s = dealing(["10", "10", "9", "7"]);
    expect(s.phase).toBe(GamePhases.DEALING);
    expect(s.hands[0].cards).toHaveLength(2);
    expect(s.dealer.cards).toHaveLength(1);
    expect(nextAutoAction(s)).toBe("DEAL_DONE");
  });

  it("DEAL_DONE hands over to the player, or to the dealer when the first hand is already done", () => {
    expect(run(dealing(["10", "10", "9", "7"]), { type: "DEAL_DONE" }).phase).toBe(GamePhases.PLAYER_TURN);
    const blackjack = run(dealing(["A", "5", "K", "6"]), { type: "DEAL_DONE" });
    expect(blackjack.phase).toBe(GamePhases.DEALER_TURN);
    expect(nextAutoAction(blackjack)).toBe("DEALER_REVEAL");
  });

  it("the player cannot act while dealing", () => {
    const s = dealing(["10", "10", "9", "7", "2"]);
    expect(run(s, { type: "HIT", handIdx: 0 })).toBe(s);
    expect(run(s, { type: "STAND", handIdx: 0 })).toBe(s);
  });

  it("DEAL_DONE outside DEALING does nothing, even with no hands", () => {
    const playing = dealt(["10", "10", "9", "7"]);
    expect(run(playing, { type: "DEAL_DONE" })).toBe(playing);
    expect(run(initialGameState, { type: "DEAL_DONE" })).toBe(initialGameState);
    const s = dealing(["10", "10", "9", "7"]);
    const voided = run(s, { type: "BET_REJECTED", seq: s.pendingBets[0].seq });
    expect(voided.phase).toBe(GamePhases.PRE_DEAL);
    expect(run(voided, { type: "DEAL_DONE" })).toBe(voided);
  });
});

describe("player actions", () => {
  it("ignores actions out of turn, on the wrong hand, or on a finished hand (double clicks)", () => {
    const s = dealt(["10", "10", "9", "7", "2"]);
    expect(run(s, { type: "HIT", handIdx: 1 })).toBe(s);
    const stood = run(s, { type: "STAND", handIdx: 0 });
    expect(run(stood, { type: "STAND", handIdx: 0 })).toBe(stood);
    expect(run(initialGameState, { type: "HIT", handIdx: 0 })).toBe(initialGameState);
  });

  it("double and split need the stake in the balance and the right cards", () => {
    const pair = dealt(["8", "10", "8", "7"]);
    expect(run(pair, { type: "DOUBLE", handIdx: 0, credits: 5 })).toBe(pair);
    expect(run(pair, { type: "SPLIT", handIdx: 0, credits: 5 })).toBe(pair);
    const noPair = dealt(["8", "10", "9", "7", "2"]);
    expect(run(noPair, { type: "SPLIT", handIdx: 0 })).toBe(noPair);
    const threeCards = run(noPair, { type: "HIT", handIdx: 0 });
    expect(run(threeCards, { type: "DOUBLE", handIdx: 0 })).toBe(threeCards);
  });

  it("double and split take the extra stake once and persist it", () => {
    const doubled = run(dealt(["5", "10", "6", "7", "10"]), { type: "DOUBLE", handIdx: 0 });
    expect(events(doubled).at(-1)).toEqual(bet(10, false, false));
    expect(doubled.betCircle).toBe(20);
    const split = run(dealt(["8", "10", "8", "7", "3", "10"]), { type: "SPLIT", handIdx: 0 });
    expect(events(split).at(-1)).toEqual(bet(10, false, false));
    expect(split.betCircle).toBe(20);
    expect(split.hands).toHaveLength(2);
    expect(split.selectedHandIndex).toBe(0);
  });

  it("triple is ignored when off (never a split), too short of credits, or not on two cards", () => {
    const pair = dealt(["8", "10", "8", "7", "3", "10"]);
    expect(run(pair, { type: "TRIPLE", handIdx: 0 })).toBe(pair);
    const on = (s) => ({ ...s, settings: { ...s.settings, tripleDown: true } });
    expect(run(on(pair), { type: "TRIPLE", handIdx: 0, credits: 19 })).toEqual(on(pair));
    const threeCards = run(on(dealt(["8", "10", "9", "7", "2"])), { type: "HIT", handIdx: 0 });
    expect(run(threeCards, { type: "TRIPLE", handIdx: 0 })).toBe(threeCards);
  });

  it("triple takes two more stakes in one ledger bet and counts both cards", () => {
    const start = dealt(["5", "10", "6", "7", "4", "5"]);
    const tripled = run({ ...start, settings: { ...start.settings, tripleDown: true } }, { type: "TRIPLE", handIdx: 0 });
    expect(events(tripled).at(-1)).toEqual(bet(20, false, false));
    expect(tripled.betCircle).toBe(30);
    expect(tripled.phase).toBe(GamePhases.DEALER_TURN);
    expect(tripled.seenIds).toHaveLength(start.seenIds.length + 2);
  });

  it("triple needs two stakes: a balance that affords a double but not a triple is refused, exactly two stakes is enough", () => {
    const start = dealt(["5", "10", "6", "7", "4", "5"]);
    const on = { ...start, settings: { ...start.settings, tripleDown: true } };
    expect(run(on, { type: "DOUBLE", handIdx: 0, credits: 19 }).hands[0].isDouble).toBe(true);
    expect(run(on, { type: "TRIPLE", handIdx: 0, credits: 19 })).toBe(on);
    expect(run(on, { type: "TRIPLE", handIdx: 0, credits: 20 }).hands[0].bet).toBe(30);
  });

  it("triple on a pair triples it (never splits) and a second triple, or one on a finished hand, is ignored", () => {
    const pair = dealt(["8", "10", "8", "7", "3", "10"]);
    const on = { ...pair, settings: { ...pair.settings, tripleDown: true } };
    const tripled = run(on, { type: "TRIPLE", handIdx: 0 });
    expect(tripled.hands).toHaveLength(1);
    expect(tripled.hands[0]).toMatchObject({ bet: 30 });
    expect(run(tripled, { type: "TRIPLE", handIdx: 0 })).toBe(tripled);
    const blackjack = run({ ...started(["A", "5", "K", "6"]), settings: on.settings }, { type: "ADD_BET", amount: 10 }, { type: "DEAL" }, { type: "DEAL_DONE" });
    expect(run(blackjack, { type: "TRIPLE", handIdx: 0 })).toBe(blackjack);
  });

  it("triple on the wrong hand, or one that stood, is ignored; after a split the next hand plays", () => {
    const split = run(dealt(["8", "10", "8", "7", "3", "10", "2", "9", "4"]), { type: "SPLIT", handIdx: 0 });
    const on = { ...split, settings: { ...split.settings, tripleDown: true } };
    expect(run(on, { type: "TRIPLE", handIdx: 1 })).toBe(on);
    expect(run(on, { type: "TRIPLE", handIdx: 5 })).toBe(on);
    const stood = run(on, { type: "STAND", handIdx: 0 });
    expect(run(stood, { type: "TRIPLE", handIdx: 0 })).toBe(stood);
    const tripled = run(on, { type: "TRIPLE", handIdx: 0 });
    expect(tripled.hands.map((h) => h.bet)).toEqual([30, 10]);
    expect([tripled.phase, tripled.selectedHandIndex, tripled.betCircle]).toEqual([GamePhases.PLAYER_TURN, 1, 40]);
    expect(events(tripled).filter((e) => e.kind === "bet" && !e.newRound)).toEqual([bet(10, false, false), bet(20, false, false)]);
  });

  it("a refill between the two triple cards still draws the second card", () => {
    const start = dealt(["5", "10", "6", "7", "4"]);
    const on = { ...start, settings: { ...start.settings, tripleDown: true } };
    const tripled = run(on, { type: "TRIPLE", handIdx: 0, refill: () => stackedShoe(["5", "9"]) });
    expect(tripled.hands[0].cards.map((c) => c.rank)).toEqual(["5", "6", "4", "5"]);
    expect(tripled.hands[0].total).toBe(20);
    expect(tripled.shoe.map((c) => c.rank)).toEqual(["9"]);
    expect(start.shoe).toHaveLength(1);
  });

  it("moves to the next hand, then to the dealer", () => {
    const split = run(dealt(["8", "10", "8", "7", "3", "10"]), { type: "SPLIT", handIdx: 0 });
    const second = run(split, { type: "STAND", handIdx: 0 });
    expect(second.selectedHandIndex).toBe(1);
    expect(second.phase).toBe(GamePhases.PLAYER_TURN);
    const dealerTurn = run(second, { type: "STAND", handIdx: 1 });
    expect(dealerTurn.phase).toBe(GamePhases.DEALER_TURN);
    expect(dealerTurn.selectedHandIndex).toBe(0);
  });
});

describe("face-down double", () => {
  const faceDown = (cards, bet = 10) => {
    const s = dealt(cards, bet);
    return run({ ...s, settings: { ...s.settings, doubleFaceDown: true } }, { type: "DOUBLE", handIdx: 0 });
  };
  const autoSteps = (state) => {
    const order = [];
    let s = confirmBets(state);
    while (s.phase !== GamePhases.POST_ROUND) { order.push(nextAutoAction(s)); s = run(s, { type: nextAutoAction(s) }); }
    return { order, s };
  };

  it("keeps the card out of the hand, the total and the count, and still takes the extra stake", () => {
    const s = faceDown(["6", "10", "5", "7", "3"]);
    const [hand] = s.hands;
    expect(hand.cards).toHaveLength(2);
    expect(hand.hiddenCards.map((c) => c.rank)).toEqual(["3"]);
    expect([hand.total, hand.totals, hand.isBusted, hand.result, hand.status, hand.bet]).toEqual([11, [11], false, HandResult.NONE, HandStatus.DONE, 20]);
    expect(s.seenIds).toHaveLength(3); // the hidden card is not counted
    expect(events(s).at(-1)).toEqual(bet(10, false, false));
    expect(s.phase).toBe(GamePhases.DEALER_TURN);
  });

  it("reveals every hand in one step before SETTLE, then settles on the revealed total", () => {
    const { order, s } = autoSteps(faceDown(["6", "10", "5", "7", "3"]));
    expect(order).toEqual(["DEALER_REVEAL", "REVEAL_HIDDEN", "SETTLE", "FINISH_RESULTS"]);
    expect(s.hands[0]).toMatchObject({ total: 14, totals: [14], hiddenCards: [], result: HandResult.LOSE, payout: 0 });
    expect(s.seenIds).toHaveLength(5);
  });

  it("a hidden bust shows no bust until the reveal, then loses the doubled stake", () => {
    const s = faceDown(["10", "10", "2", "6", "K", "5"]);
    expect([s.hands[0].total, s.hands[0].isBusted, s.hands[0].result]).toEqual([12, false, HandResult.NONE]);
    const revealed = run(run(s, { type: "DEALER_REVEAL" }, { type: "DEALER_STEP" }), { type: "REVEAL_HIDDEN" });
    expect(revealed.hands[0]).toMatchObject({ total: 22, isBusted: true, result: HandResult.LOSE, status: HandStatus.DONE, bet: 20 });
    expect(revealed.phase).toBe(GamePhases.SETTLING_HANDS);
  });

  it("an ace hand keeps both totals, and is not a blackjack, after the reveal", () => {
    const s = faceDown(["A", "10", "5", "9", "5"]);
    expect(s.hands[0].totals).toEqual([16, 6]);
    const revealed = run(s, { type: "REVEAL_HIDDEN" });
    expect(revealed.hands[0]).toMatchObject({ totals: [21, 11], isBlackjack: false, status: HandStatus.DONE });
  });

  it("reveals both split hands at once and leaves a hand with no hidden card alone", () => {
    const split = run(dealt(["8", "10", "8", "7", "3", "2", "4", "5"]), { type: "SPLIT", handIdx: 0 });
    const on = { ...split, settings: { ...split.settings, doubleFaceDown: true } };
    const doubled = run(on, { type: "DOUBLE", handIdx: 0 }, { type: "DOUBLE", handIdx: 1 });
    expect(doubled.hands.map((h) => h.hiddenCards.length)).toEqual([1, 1]);
    const revealed = run(doubled, { type: "REVEAL_HIDDEN" });
    expect(revealed.hands.map((h) => [h.cards.length, h.hiddenCards.length])).toEqual([[3, 0], [3, 0]]);
    const mixed = run(on, { type: "DOUBLE", handIdx: 0 }, { type: "STAND", handIdx: 1 });
    const mixedRevealed = run(mixed, { type: "REVEAL_HIDDEN" });
    expect(mixedRevealed.hands[1]).toEqual(mixed.hands[1]);
  });

  it("goes straight to SETTLE when the option is on but nothing was doubled face down", () => {
    const s = dealt(["10", "10", "9", "7"]);
    const on = run({ ...s, settings: { ...s.settings, doubleFaceDown: true } }, { type: "STAND", handIdx: 0 });
    expect(autoSteps(on).order).toEqual(["DEALER_REVEAL", "SETTLE", "FINISH_RESULTS"]);
  });

  it("still reveals when the option is turned off mid-round", () => {
    const s = faceDown(["6", "10", "5", "7", "3"]);
    const off = run(s, { type: "SET_SETTING", key: "doubleFaceDown", value: false });
    expect(autoSteps(off).order).toEqual(["DEALER_REVEAL", "REVEAL_HIDDEN", "SETTLE", "FINISH_RESULTS"]);
  });

  it("is off by default, so a double shows its card at once", () => {
    expect(initialGameState.settings.doubleFaceDown).toBe(false);
    const s = run(dealt(["6", "10", "5", "7", "3"]), { type: "DOUBLE", handIdx: 0 });
    expect([s.hands[0].cards, s.hands[0].hiddenCards].map((c) => c.length)).toEqual([3, 0]);
  });

  it("ignores every player action on a hand that was doubled face down", () => {
    const split = run(dealt(["8", "10", "8", "7", "3", "2", "4"]), { type: "SPLIT", handIdx: 0 });
    const on = { ...split, settings: { ...split.settings, doubleFaceDown: true, tripleDown: true } };
    const doubled = run(on, { type: "DOUBLE", handIdx: 0 });
    expect(doubled.selectedHandIndex).toBe(1);
    for (const type of ["HIT", "STAND", "DOUBLE", "TRIPLE", "SPLIT"]) expect(run(doubled, { type, handIdx: 0 })).toBe(doubled);
    // ...and once the dealer's turn starts, on every hand
    const all = run(doubled, { type: "STAND", handIdx: 1 });
    for (const type of ["HIT", "STAND", "DOUBLE", "TRIPLE", "SPLIT"]) expect(run(all, { type, handIdx: 0 })).toBe(all);
  });

  it("a plain double stays hidden, but a triple stays face up, with both options on", () => {
    const s = dealt(["2", "10", "3", "7", "4", "5", "K"]);
    const on = { ...s, settings: { ...s.settings, doubleFaceDown: true, tripleDown: true } };
    const tripled = run(on, { type: "TRIPLE", handIdx: 0 });
    expect([tripled.hands[0].cards.length, tripled.hands[0].hiddenCards.length, tripled.hands[0].bet]).toEqual([4, 0, 30]);
    expect(run(on, { type: "DOUBLE", handIdx: 0 }).hands[0].hiddenCards).toHaveLength(1);
  });

  it("a second REVEAL_HIDDEN changes nothing, and does not count the card twice", () => {
    const once = run(faceDown(["6", "10", "5", "7", "3"]), { type: "REVEAL_HIDDEN" });
    const twice = run(once, { type: "REVEAL_HIDDEN" });
    expect(twice.hands).toEqual(once.hands);
    expect([twice.seenIds, twice.runningCount]).toEqual([once.seenIds, once.runningCount]);
  });

  it("a reset or a new round never carries a hidden card over", () => {
    const s = faceDown(["6", "10", "5", "7", "3"]);
    expect(run(s, { type: "RESET_GAME", shoe: stackedShoe(["2"]), phase: GamePhases.NONE }).hands).toEqual([]);
    const { s: finished } = autoSteps(s);
    expect(finished.hands[0].hiddenCards).toEqual([]);
    const next = run(finished, { type: "CONTINUE" }, { type: "END_ROUND" }, { type: "ADD_BET", amount: 10 });
    expect(next.hands).toEqual([]);
    expect(run({ ...next, shoe: stackedShoe(["9", "10", "9", "7"]) }, { type: "DEAL" }).hands[0].hiddenCards).toEqual([]);
  });
});

describe("dealer and settlement steps", () => {
  it("runs reveal, steps, settle and results in order, then pays once", () => {
    let s = confirmBets(run(dealt(["10", "10", "9", "6", "K"]), { type: "STAND", handIdx: 0 }));
    const order = [];
    while (s.phase !== GamePhases.POST_ROUND) {
      order.push(nextAutoAction(s));
      s = run(s, { type: nextAutoAction(s) });
    }
    expect(order).toEqual(["DEALER_REVEAL", "DEALER_STEP", "SETTLE", "FINISH_RESULTS"]);
    expect(events(s).at(-1)).toEqual(settle(20));
  });

  it("goes straight to settling when the revealed dealer stands", () => {
    const s = run(dealt(["10", "10", "9", "7"]), { type: "STAND", handIdx: 0 }, { type: "DEALER_REVEAL" });
    expect(s.phase).toBe(GamePhases.SETTLING_HANDS);
    expect(s.dealer.cards).toHaveLength(2);
  });

  it("still settles a total loss, so the server closes the round", () => {
    const r = playRound({ cards: ["10", "10", "6", "7", "K"], actions: ["stand"] });
    expect(r.payout).toBe(0);
    expect(events(r.state).at(-1)).toEqual(settle(0));
  });

  it("has no automatic step while waiting for the player", () => {
    expect(nextAutoAction(initialGameState)).toBeNull();
    expect(nextAutoAction({ ...initialGameState, phase: GamePhases.POST_ROUND })).toBeNull();
    expect(nextAutoAction({ ...initialGameState, phase: GamePhases.END_ROUND })).toBe("END_ROUND");
  });
});

describe("the shuffle signal (#83): shoeSeq counts new shoes, shoeMid says the shoe ran out in a round", () => {
  it("starts at 0, and a new game's shoe is shoe 1 (made between rounds, not mid-round)", () => {
    expect([initialGameState.shoeSeq, initialGameState.shoeMid]).toEqual([0, false]);
    const s = started(["5"]);
    expect([s.shoeSeq, s.shoeMid]).toEqual([1, false]);
  });

  it("plain draws, bets and a round to its end change nothing", () => {
    const s = dealt(["10", "10", "9", "7"]);
    expect([s.shoeSeq, s.shoeMid]).toEqual([1, false]);
    const done = playRound({ cards: ["10", "10", "9", "7"] }).state;
    expect([done.shoeSeq, done.shoeMid]).toEqual([1, false]);
    expect(run(done, { type: "CONTINUE" }, { type: "END_ROUND" }).shoeSeq).toBe(1); // no cut card seen: the same shoe
  });

  it("the cut card's shuffle (Next hand after it was drawn) is a new shoe between rounds", () => {
    const finished = { ...playRound({ cards: ["10", "10", "9", "7"] }).state, cutCardFound: true };
    const s = run(finished, { type: "CONTINUE" }, { type: "END_ROUND", shoe: stackedShoe(["2", "3"]) });
    expect([s.shoeSeq, s.shoeMid]).toEqual([finished.shoeSeq + 1, false]);
  });

  it("a table setting with a new shoe (Rate of Play does not count) deals a new shoe, even from a round in progress", () => {
    const s = dealt(["10", "10", "9", "7"]);
    const decks = run(s, { type: "SET_SETTING", key: "deckCount", value: 3, shoe: stackedShoe(["2"]) });
    expect([decks.shoeSeq, decks.shoeMid]).toEqual([s.shoeSeq + 1, false]); // the table is reset first: it is between rounds again
    const speed = run(s, { type: "SET_SETTING", key: "playTimeout", value: 500 });
    expect(speed.shoeSeq).toBe(s.shoeSeq);
  });

  it("the shoe running out in the middle of a round is a new shoe flagged mid-round, so the board plays the short shuffle and the cards stay", () => {
    const shoe = [...stackedShoe(["10", "10"]), { id: "CUT-1", type: "cut" }, ...stackedShoe(["9"])];
    const s = run({ ...initialGameState, phase: GamePhases.PRE_DEAL, shoe }, { type: "ADD_BET", amount: 10 },
      { type: "DEAL", refill: () => stackedShoe(["7", "5"]) });
    expect([s.shoeSeq, s.shoeMid]).toEqual([1, true]);
    expect(s.hands[0].cards.length).toBeGreaterThan(0);
  });

  it("resetting to no game is not a shuffle to play mid-round", () => {
    const s = run(dealt(["10", "10", "9", "7"]), { type: "RESET_GAME", shoe: [], phase: GamePhases.NONE });
    expect(s.shoeMid).toBe(false);
  });
});

describe("end of round", () => {
  const finished = (settings = {}) => {
    const r = playRound({ cards: ["10", "10", "9", "7"] });
    return { ...r.state, settings: { ...r.state.settings, ...settings } };
  };

  it("continues only from POST_ROUND", () => {
    expect(run(finished(), { type: "CONTINUE" }).phase).toBe(GamePhases.END_ROUND);
    expect(run(initialGameState, { type: "CONTINUE" })).toBe(initialGameState);
  });

  it("clears the table for the next bet", () => {
    const s = run(finished(), { type: "CONTINUE" }, { type: "END_ROUND" });
    expect(s.phase).toBe(GamePhases.PRE_DEAL);
    expect(s.hands).toEqual([]);
    expect(s.betCircle).toBe(0);
  });

  it("re-places the last bet when the setting is on and it is affordable", () => {
    const s = run(finished({ resetInitialBet: true }), { type: "CONTINUE" }, { type: "END_ROUND" });
    expect(s.betCircle).toBe(10);
    expect(events(s).at(-1)).toEqual(local(-10));
    const poor = run(finished({ resetInitialBet: true }), { type: "CONTINUE" }, { type: "END_ROUND", credits: 5 });
    expect(poor.betCircle).toBe(0);
  });

  it("switches to a fresh shoe and resets the count once the cut card was seen", () => {
    const seenCut = { ...finished(), cutCardFound: true };
    const fresh = stackedShoe(["2", "3"]);
    const s = run(seenCut, { type: "CONTINUE" }, { type: "END_ROUND", shoe: fresh });
    expect(s.shoe).toBe(fresh);
    expect(s.cutCardFound).toBe(false);
    expect(s.runningCount).toBe(0);
  });
});

describe("shoe, count and purity", () => {
  it("never mutates the shoe in state, so a repeated reducer call gives the same result", () => {
    const s = run(started(["10", "10", "9", "7"]), { type: "ADD_BET", amount: 10 });
    const before = [...s.shoe];
    const a = run(s, { type: "DEAL" });
    const b = run(s, { type: "DEAL" });
    expect(s.shoe).toEqual(before);
    expect(a.hands).toEqual(b.hands);
  });

  it("counts visible cards once, and not the hidden hole card", () => {
    const s = dealt(["2", "K", "3", "4"]);
    expect(s.runningCount).toBe(1); // 2 (+1), K (-1), 3 (+1); the hole 4 is hidden
    const revealed = run(s, { type: "STAND", handIdx: 0 }, { type: "DEALER_REVEAL" });
    expect(revealed.runningCount).toBe(2);
  });

  it("notes the cut card and refills an empty shoe mid-round, restarting the count", () => {
    const shoe = [...stackedShoe(["10", "10"]), { id: "CUT-1", type: "cut" }, ...stackedShoe(["9"])];
    const s = run({ ...initialGameState, phase: GamePhases.PRE_DEAL, shoe }, { type: "ADD_BET", amount: 10 },
      { type: "DEAL", refill: () => stackedShoe(["7", "5"]) });
    expect(s.cutCardFound).toBe(true);
    expect(s.shoe.map((c) => c.rank)).toEqual(["5"]);
    // The three cards face up are the old shoe's: the new count starts at nothing, and takes the new shoe's 7 when it turns (#238 S4).
    expect([s.runningCount, s.seenIds]).toEqual([0, []]);
    const revealed = run(s, { type: "DEAL_DONE" }, { type: "STAND", handIdx: 0 }, { type: "DEALER_REVEAL" });
    expect([revealed.runningCount, revealed.seenValues]).toEqual([0, [7]]);
  });

  it("resetting refunds a bet still on the table, but not one in play", () => {
    const betting = run(started(["5"]), { type: "ADD_BET", amount: 10 });
    expect(events(run(betting, { type: "RESET_GAME", shoe: [], phase: GamePhases.NONE })).at(-1)).toEqual(local(10));
    const playing = dealt(["10", "10", "9", "7"]);
    const reset = run(playing, { type: "RESET_GAME", shoe: [], phase: GamePhases.NONE });
    expect(reset.creditEvents).toEqual(playing.creditEvents);
    expect(reset.phase).toBe(GamePhases.NONE);
  });

  it("a table setting with a new shoe resets to PRE_DEAL; others just change", () => {
    const s = dealt(["10", "10", "9", "7"]);
    const decks = run(s, { type: "SET_SETTING", key: "deckCount", value: 3, shoe: stackedShoe(["2"]) });
    expect(decks.settings.deckCount).toBe(3);
    expect(decks.phase).toBe(GamePhases.PRE_DEAL);
    expect(decks.hands).toEqual([]);
    const speed = run(s, { type: "SET_SETTING", key: "playTimeout", value: 500 });
    expect(speed.settings.playTimeout).toBe(500);
    expect(speed.hands).toBe(s.hands);
  });

  it("keeps only the last 20 credit events", () => {
    let s = started(["5"]);
    for (let i = 0; i < 25; i++) s = run(s, { type: "ADD_BET", amount: 1 });
    expect(s.creditEvents).toHaveLength(20);
    expect(s.creditEvents.at(-1).seq).toBe(25);
  });

  it("rejects unknown actions", () => {
    expect(() => gameReducer(initialGameState, { type: "NOPE" })).toThrow("Unknown game action NOPE");
  });
});

describe("saved settings (#36)", () => {
  const defaults = initialGameState.settings;

  it("keeps known keys of the right type and fills the rest from the defaults", () => {
    expect(sanitizeSettings({ v: 5, deckCount: 4, resetInitialBet: true, rigDeck: "x", bogus: 1 }))
      .toEqual({ ...defaults, deckCount: 4, resetInitialBet: true });
    expect(sanitizeSettings(undefined)).toEqual(defaults);
  });

  it("a saved triple down setting that is not a boolean falls back to off", () => {
    expect(sanitizeSettings({ tripleDown: "true", tripleDrawsOnBust: 1 })).toMatchObject({ tripleDown: false, tripleDrawsOnBust: false });
    expect(sanitizeSettings({ tripleDown: true, tripleDrawsOnBust: true })).toMatchObject({ tripleDown: true, tripleDrawsOnBust: true });
  });

  it("clamps and rounds numbers into range, but keeps maxSplitHands 0 (unlimited)", () => {
    expect(sanitizeSettings({ deckCount: 9, playTimeout: 10, maxSplitHands: 7 })).toMatchObject({ deckCount: 8, playTimeout: 250, maxSplitHands: 4 });
    expect(sanitizeSettings({ deckCount: 2.6, maxSplitHands: 0 })).toMatchObject({ deckCount: 3, maxSplitHands: 0 });
  });

  it("falls back to the default for a wrong type or an unknown dealer mode", () => {
    expect(sanitizeSettings({ includeCutCard: "yes", deckCount: "4", dealerHoleBehaviour: "drawAfter_noDraw21" }))
      .toMatchObject({ includeCutCard: true, deckCount: 6, dealerHoleBehaviour: defaults.dealerHoleBehaviour });
    expect(sanitizeSettings({ dealerHoleBehaviour: "drawAfter" }).dealerHoleBehaviour).toBe("drawAfter");
  });

  it("display settings (#79) default to green / emerald / dark with totals shown", () => {
    expect(defaults).toMatchObject({ feltTheme: "green", accent: "emerald", mode: "dark", showTotals: true });
    expect(sanitizeSettings(undefined)).toMatchObject({ feltTheme: "green", accent: "emerald", mode: "dark", showTotals: true });
  });

  it("keeps valid display settings and drops wrong values to the defaults (#79)", () => {
    expect(sanitizeSettings({ feltTheme: "red", accent: "orchid", mode: "system", showTotals: false }))
      .toMatchObject({ feltTheme: "red", accent: "orchid", mode: "system", showTotals: false });
    expect(sanitizeSettings({ feltTheme: "purple", accent: "teal", mode: "auto", showTotals: "no" }))
      .toMatchObject({ feltTheme: "green", accent: "emerald", mode: "dark", showTotals: true });
    expect(sanitizeSettings({ feltTheme: 1, accent: null, mode: ["dark"], showTotals: 0 }))
      .toMatchObject({ feltTheme: "green", accent: "emerald", mode: "dark", showTotals: true });
  });

  it("Table messages, Currency and Show keyboard shortcuts (L2-1, L2-2, L2-3) default to Hints, Auto and off, are display settings, and need no version bump", () => {
    expect(defaults).toMatchObject({ tableMessages: "hints", currency: "auto", showKeyHints: false });
    expect(sanitizeSettings(undefined)).toMatchObject({ tableMessages: "hints", currency: "auto", showKeyHints: false });
    expect(sanitizeSettings({ v: 1 })).toMatchObject({ tableMessages: "hints", currency: "auto", showKeyHints: false }); // an old save has no legacy value to restore
    for (const key of ["tableMessages", "currency", "showKeyHints"]) {
      expect(RESET_SETTINGS).not.toContain(key); // changing them never deals a new shoe
      expect(Object.keys(LEGACY_RULES)).not.toContain(key);
    }
    expect(SETTINGS_VERSION).toBe(5);
  });

  it("keeps valid Table messages, Currency and Show keyboard shortcuts values and drops anything else to the defaults (L2-1, L2-2, L2-3)", () => {
    for (const tableMessages of ["all", "hints", "results"]) expect(sanitizeSettings({ tableMessages }).tableMessages).toBe(tableMessages);
    for (const currency of ["auto", "USD", "GBP", "EUR"]) expect(sanitizeSettings({ currency }).currency).toBe(currency);
    expect(sanitizeSettings({ showKeyHints: true }).showKeyHints).toBe(true);
    expect(sanitizeSettings({ tableMessages: "everything", currency: "JPY", showKeyHints: "yes" })).toMatchObject({ tableMessages: "hints", currency: "auto", showKeyHints: false });
    expect(sanitizeSettings({ tableMessages: 1, currency: ["GBP"], showKeyHints: 1 })).toMatchObject({ tableMessages: "hints", currency: "auto", showKeyHints: false });
  });

  it("sound and haptics (#86) default to off, at volume 50, and are not table rules", () => {
    expect(defaults).toMatchObject({ soundOn: false, soundVolume: 50, hapticsOn: false });
    expect(sanitizeSettings(undefined)).toMatchObject({ soundOn: false, soundVolume: 50, hapticsOn: false });
    expect(sanitizeSettings({ v: 1 })).toMatchObject({ soundOn: false, soundVolume: 50, hapticsOn: false }); // an old save has no legacy value to restore
    expect(SETTING_RANGES.soundVolume).toEqual([0, 100]);
    for (const key of ["soundOn", "soundVolume", "hapticsOn"]) expect(RESET_SETTINGS).not.toContain(key); // changing them never deals a new shoe
  });

  it("keeps valid sound settings, clamps the volume and rounds it, and drops wrong types to the defaults (#86)", () => {
    // Sound is "coming soon" (#252): a saved true comes out false; the volume is kept for when it returns, and Vibration is untouched.
    expect(sanitizeSettings({ soundOn: true, soundVolume: 80, hapticsOn: true })).toMatchObject({ soundOn: false, soundVolume: 80, hapticsOn: true });
    expect(sanitizeSettings({ v: 5, soundOn: true }).soundOn).toBe(false);
    expect(sanitizeSettings({ soundOn: true, autoDeal: true, resetInitialBet: false })).toMatchObject({ soundOn: false, autoDeal: false });
    expect(sanitizeSettings({ soundOn: true, autoDeal: true, resetInitialBet: true })).toMatchObject({ soundOn: false, autoDeal: true });
    expect(sanitizeSettings({ soundVolume: 0 }).soundVolume).toBe(0); // 0 is a real volume, not "missing"
    expect(sanitizeSettings({ soundVolume: 100 }).soundVolume).toBe(100);
    expect(sanitizeSettings({ soundVolume: 250 }).soundVolume).toBe(100);
    expect(sanitizeSettings({ soundVolume: -20 }).soundVolume).toBe(0);
    expect(sanitizeSettings({ soundVolume: 33.6 }).soundVolume).toBe(34);
    expect(sanitizeSettings({ soundOn: "true", soundVolume: "80", hapticsOn: 1 })).toMatchObject({ soundOn: false, soundVolume: 50, hapticsOn: false });
    expect(sanitizeSettings({ soundOn: null, soundVolume: null, hapticsOn: [true] })).toMatchObject({ soundOn: false, soundVolume: 50, hapticsOn: false });
  });

  it("between rounds deals a new shoe when a table setting changed, otherwise just applies", () => {
    const table = gameReducer(initialGameState, { type: "START_GAME", shoe: stackedShoe(["2", "3"]) });
    const fresh = stackedShoe(["4", "5", "6"]);
    expect(gameReducer(table, { type: "LOAD_SETTINGS", saved: { deckCount: 3 }, shoe: fresh }).shoe).toBe(fresh);
    const sameTable = gameReducer(table, { type: "LOAD_SETTINGS", saved: { playTimeout: 500 }, shoe: fresh });
    expect([sameTable.shoe, sameTable.settings.playTimeout]).toEqual([table.shoe, 500]);
  });

  it("never resets a round in progress, or a table not started yet", () => {
    let s = gameReducer(initialGameState, { type: "START_GAME", shoe: stackedShoe(["10", "10", "9", "6", "K"]) });
    s = gameReducer(s, { type: "ADD_BET", amount: 10, credits: 100 });
    s = gameReducer(s, { type: "DEAL", refill: () => [] });
    const loaded = gameReducer(s, { type: "LOAD_SETTINGS", saved: { deckCount: 4 }, shoe: stackedShoe(["2"]) });
    expect([loaded.phase, loaded.hands, loaded.shoe, loaded.settings.deckCount]).toEqual([s.phase, s.hands, s.shoe, 4]);
    expect(gameReducer(initialGameState, { type: "LOAD_SETTINGS", saved: { deckCount: 4 }, shoe: stackedShoe(["2"]) }).shoe).toEqual([]);
  });
});

describe("server answers to bets (#23)", () => {
  const seqOf = (s, i) => s.pendingBets[i].seq;
  const rejectAt = (s, i) => run(s, { type: "BET_REJECTED", seq: seqOf(s, i) });
  const confirmAt = (s, i) => run(s, { type: "BET_CONFIRMED", seq: seqOf(s, i) });
  const tripleOn = (s) => ({ ...s, settings: { ...s.settings, tripleDown: true } });
  // 8 8 against a 10: the split gives the first hand a 3 and the split-off hand an 8, so both can act.
  const splitCards = ["8", "10", "8", "7", "3", "8", "K", "K", "K", "K"];
  const resplitCards = ["8", "10", "8", "7", "8", "8", "3", "K", "2", "K"];

  describe("hand tags and pending bets", () => {
    it("tags the dealt hand, and the opening bet waits for an answer with no hand tag", () => {
      const s = dealt(["10", "10", "9", "7"]);
      expect(s.hands.map((h) => h.tag)).toEqual([1]);
      expect(s.nextHandTag).toBe(2);
      expect(s.creditEvents.at(-1)).toMatchObject({ kind: "bet", newRound: true, handTag: null });
      expect(s.pendingBets).toEqual([{ seq: s.creditEvents.at(-1).seq, handTag: null, amount: 10, newRound: true }]);
    });

    it("a refused opening bet voids the round but its cards stay out of the shoe: the next deal draws different ones (L1-27, by design)", () => {
      const before = run(started(["10", "10", "9", "7", "2", "3", "4", "5", "6"]), { type: "ADD_BET", amount: 10 });
      const dealtRound = run(before, { type: "DEAL" });
      const seen = dealtRound.hands[0].cards.map((c) => c.id);
      const voided = rejectAt(dealtRound, 0);
      expect(voided.phase).toBe(GamePhases.PRE_DEAL);
      expect(voided.notice).toBe("The server refused your bet, so the round was cancelled.");
      expect(voided.shoe).toBe(dealtRound.shoe); // nothing is put back
      expect(voided.seenIds).toBe(dealtRound.seenIds); // the count keeps what was seen
      expect(voided.runningCount).toBe(dealtRound.runningCount);
      const again = run(voided, { type: "ADD_BET", amount: 10 }, { type: "DEAL" });
      expect(again.hands[0].cards.map((c) => c.id).some((id) => seen.includes(id))).toBe(false);
    });

    it("never reuses a tag across rounds", () => {
      const first = dealt(["10", "10", "9", "7"]);
      const next = run(first, { type: "RESET_GAME", shoe: stackedShoe(["9", "10", "8", "7"]), phase: GamePhases.PRE_DEAL },
        { type: "ADD_BET", amount: 10 }, { type: "DEAL" });
      expect(next.hands.map((h) => h.tag)).toEqual([2]);
    });

    it("double and triple bet events carry the tag of the hand that took the stake", () => {
      const doubled = run(dealt(["5", "10", "6", "7", "10"]), { type: "DOUBLE", handIdx: 0 });
      expect(doubled.creditEvents.at(-1)).toMatchObject({ amount: 10, newRound: false, handTag: 1 });
      expect(doubled.pendingBets.at(-1)).toEqual({ seq: doubled.creditEvents.at(-1).seq, handTag: 1, amount: 10, newRound: false });
      const tripled = run(tripleOn(dealt(["5", "10", "6", "7", "4", "5"])), { type: "TRIPLE", handIdx: 0 });
      expect(tripled.pendingBets.at(-1)).toMatchObject({ handTag: 1, amount: 20, newRound: false });
    });

    it("a split keeps the parent's tag on the first hand and gives the split-off hand a new one, which takes the stake", () => {
      const s = run(dealt(splitCards), { type: "SPLIT", handIdx: 0 });
      expect(s.hands.map((h) => h.tag)).toEqual([1, 2]);
      expect(s.nextHandTag).toBe(3);
      expect(s.pendingBets.map((b) => [b.handTag, b.amount, b.newRound])).toEqual([[null, 10, true], [2, 10, false]]);
    });

    it("a resplit gives yet another new tag, even though the hands moved along", () => {
      const s = run(dealt(resplitCards), { type: "SPLIT", handIdx: 0 }, { type: "SPLIT", handIdx: 0 });
      expect(s.hands.map((h) => h.tag)).toEqual([1, 3, 2]);
      expect(s.pendingBets.map((b) => b.handTag)).toEqual([null, 2, 3]);
      const stood = run(s, { type: "STAND", handIdx: 0 }, { type: "STAND", handIdx: 1 }, { type: "SPLIT", handIdx: 2 });
      expect(stood.hands.map((h) => h.tag)).toEqual([1, 3, 2, 4]);
      expect(stood.pendingBets.at(-1)).toMatchObject({ handTag: 4, amount: 10 });
    });

    it("a confirmed bet leaves pendingBets; an unknown or repeated answer changes nothing", () => {
      const s = run(dealt(splitCards), { type: "SPLIT", handIdx: 0 });
      const first = confirmAt(s, 0);
      expect(first.pendingBets.map((b) => b.handTag)).toEqual([2]);
      expect(first.hands).toBe(s.hands);
      expect(run(first, { type: "BET_CONFIRMED", seq: s.pendingBets[0].seq })).toBe(first);
      expect(run(first, { type: "BET_CONFIRMED", seq: 999 })).toBe(first);
      expect(confirmAt(first, 0).pendingBets).toEqual([]);
    });

    it("RESET_GAME and a resetting setting clear pendingBets; a setting that does not reset the table leaves them", () => {
      const s = dealt(["10", "10", "9", "7"]);
      expect(s.pendingBets).toHaveLength(1);
      expect(run(s, { type: "RESET_GAME", shoe: [], phase: GamePhases.NONE }).pendingBets).toEqual([]);
      expect(run(s, { type: "SET_SETTING", key: "deckCount", value: 3, shoe: stackedShoe(["2"]) }).pendingBets).toEqual([]);
      expect(run(s, { type: "SET_SETTING", key: "playTimeout", value: 500 }).pendingBets).toBe(s.pendingBets);
    });

    it("a late confirm or reject after a reset is ignored (RESET_GAME and a resetting setting)", () => {
      const s = run(dealt(splitCards), { type: "SPLIT", handIdx: 0 });
      const seqs = s.pendingBets.map((b) => b.seq);
      const resets = [
        run(s, { type: "RESET_GAME", shoe: stackedShoe(["9", "10", "8", "7"]), phase: GamePhases.PRE_DEAL }),
        run(s, { type: "SET_SETTING", key: "deckCount", value: 3, shoe: stackedShoe(["9", "10", "8", "7"]) }),
      ];
      for (const reset of resets) {
        for (const seq of seqs) {
          expect(run(reset, { type: "BET_CONFIRMED", seq })).toBe(reset);
          expect(run(reset, { type: "BET_REJECTED", seq })).toBe(reset);
        }
        expect(reset.phase).toBe(GamePhases.PRE_DEAL);
        expect(reset.notice).toBeNull();
      }
    });

    it("a late answer cannot change the next round either: its bets have other seq numbers", () => {
      const old = dealt(["10", "10", "9", "7"]);
      const oldSeq = old.pendingBets[0].seq;
      const reset = run(old, { type: "RESET_GAME", shoe: stackedShoe(["9", "10", "8", "7"]), phase: GamePhases.PRE_DEAL });
      const next = run(reset, { type: "ADD_BET", amount: 10 }, { type: "DEAL" });
      expect(next.pendingBets[0].seq).not.toBe(oldSeq);
      expect(run(next, { type: "BET_REJECTED", seq: oldSeq })).toBe(next);
      expect(run(next, { type: "BET_CONFIRMED", seq: oldSeq })).toBe(next);
    });
  });

  describe("a refused extra stake", () => {
    afterEach(() => setCurrency("USD"));

    it("the notice names the amount in the player's currency (L2-2)", () => {
      setCurrency("GBP");
      const doubled = run(dealt(["5", "10", "6", "7", "10"]), { type: "DOUBLE", handIdx: 0 });
      expect(rejectAt(doubled, 1).notice).toBe("The server refused £10 of your stake; that hand plays for less.");
    });

    it("a refused double keeps the cards, drops the bet by the double's amount and says so", () => {
      const doubled = run(dealt(["5", "10", "6", "7", "10"]), { type: "DOUBLE", handIdx: 0 });
      const s = rejectAt(doubled, 1);
      expect(s.hands[0].cards).toBe(doubled.hands[0].cards);
      expect(s.hands[0]).toMatchObject({ bet: 10, status: HandStatus.DONE, isDouble: true });
      expect(s.betCircle).toBe(10);
      expect(s.notice).toBe("The server refused $10 of your stake; that hand plays for less.");
      expect(s.pendingBets.map((b) => b.newRound)).toEqual([true]); // only the opening bet still waits
      expect(s.phase).toBe(doubled.phase);
      expect(s.creditEvents).toBe(doubled.creditEvents); // the shown balance is the provider's job
    });

    it("a refused triple drops the bet by two stakes", () => {
      const tripled = run(tripleOn(dealt(["5", "10", "6", "7", "4", "5"])), { type: "TRIPLE", handIdx: 0 });
      expect(tripled.hands[0].bet).toBe(30);
      const s = rejectAt(tripled, 1);
      expect(s.hands[0].bet).toBe(10);
      expect(s.betCircle).toBe(10);
      expect(s.notice).toContain("$20");
    });

    it("a refused split lowers the split-off hand only, and betCircle becomes the sum of the hand bets", () => {
      const split = run(dealt(splitCards), { type: "SPLIT", handIdx: 0 });
      expect(split.betCircle).toBe(20);
      const s = rejectAt(split, 1);
      expect(s.hands.map((h) => [h.tag, h.bet])).toEqual([[1, 10], [2, 0]]);
      expect(s.betCircle).toBe(10);
      expect(s.notice).not.toBeNull();
    });

    it("finds the hand by its tag when the hands have moved since the bet (two splits and a resplit)", () => {
      let s = run(dealt(resplitCards), { type: "SPLIT", handIdx: 0 }, { type: "SPLIT", handIdx: 0 });
      s = run(s, { type: "STAND", handIdx: 0 }, { type: "STAND", handIdx: 1 }, { type: "SPLIT", handIdx: 2 });
      expect(s.hands.map((h) => h.tag)).toEqual([1, 3, 2, 4]); // tag 2 sat at index 1 when its split bet was made
      expect(s.pendingBets.map((b) => b.handTag)).toEqual([null, 2, 3, 4]);

      const first = rejectAt(s, 1); // the first split's stake
      expect(first.hands.map((h) => [h.tag, h.bet])).toEqual([[1, 10], [3, 10], [2, 0], [4, 10]]);
      const both = run(first, { type: "BET_REJECTED", seq: seqOf(s, 2) }); // the second split's stake
      expect(both.hands.map((h) => [h.tag, h.bet])).toEqual([[1, 10], [3, 0], [2, 0], [4, 10]]);
      expect(both.betCircle).toBe(20);
      expect(both.pendingBets.map((b) => b.handTag)).toEqual([null, 4]);
    });

    it("ignores an answer for a bet that is not pending, and a second refusal of the same bet", () => {
      const doubled = run(dealt(["5", "10", "6", "7", "10"]), { type: "DOUBLE", handIdx: 0 });
      const once = rejectAt(doubled, 1);
      expect(run(once, { type: "BET_REJECTED", seq: doubled.pendingBets[1].seq })).toBe(once);
      expect(run(once, { type: "BET_REJECTED", seq: 999 })).toBe(once);
      const confirmed = confirmAt(doubled, 1);
      expect(run(confirmed, { type: "BET_REJECTED", seq: doubled.pendingBets[1].seq })).toBe(confirmed);
    });

    it("a refusal that arrives mid-turn leaves the other hands and the selection alone", () => {
      const split = run(dealt(splitCards), { type: "SPLIT", handIdx: 0 });
      const mid = run(split, { type: "HIT", handIdx: 0 });
      const s = rejectAt(mid, 1);
      expect(s.selectedHandIndex).toBe(mid.selectedHandIndex);
      expect(s.hands[0]).toBe(mid.hands[0]);
      expect(s.phase).toBe(mid.phase);
    });
  });

  describe("a refused opening bet", () => {
    it("voids the round back to betting, with nothing on the table, no settle and no refund event", () => {
      const doubled = run(dealt(["5", "10", "6", "7", "10"]), { type: "DOUBLE", handIdx: 0 });
      const s = rejectAt(doubled, 0);
      expect(s).toMatchObject({ phase: GamePhases.PRE_DEAL, betCircle: 0, hands: [], pendingBets: [], dealerRevealed: false, selectedHandIndex: 0 });
      expect(s.dealer.cards).toEqual([]);
      expect(s.dealerHole.cards).toEqual([]);
      expect(s.notice).toBe("The server refused your bet, so the round was cancelled.");
      expect(s.creditEvents).toBe(doubled.creditEvents); // no local refund: the chips never left the server balance
      expect(s.creditEvents.some((e) => e.kind === "settle")).toBe(false);
      expect(nextAutoAction(s)).toBeNull();
    });

    it("a later answer for a bet of the voided round is ignored", () => {
      const doubled = run(dealt(["5", "10", "6", "7", "10"]), { type: "DOUBLE", handIdx: 0 });
      const voided = rejectAt(doubled, 0);
      expect(run(voided, { type: "BET_REJECTED", seq: doubled.pendingBets[1].seq })).toBe(voided);
      expect(run(voided, { type: "BET_CONFIRMED", seq: doubled.pendingBets[1].seq })).toBe(voided);
    });

    it("lets the player bet and deal again, and the notice goes away with the new deal", () => {
      const voided = rejectAt(dealt(["10", "10", "9", "7"]), 0);
      const again = run({ ...voided, shoe: stackedShoe(["9", "10", "8", "7"]) }, { type: "ADD_BET", amount: 10 });
      expect(again.notice).not.toBeNull(); // still showing until the next deal
      expect(run(again, { type: "DEAL" }).notice).toBeNull();
    });
  });

  describe("settling waits for the server", () => {
    const settling = (s) => run(s, { type: "STAND", handIdx: 0 }, { type: "DEALER_REVEAL" });

    it("has no automatic step in SETTLING_HANDS while a bet is unanswered, then SETTLE once it clears", () => {
      const s = settling(dealt(["10", "10", "9", "7"]));
      expect(s.phase).toBe(GamePhases.SETTLING_HANDS);
      expect(nextAutoAction(s)).toBeNull();
      expect(nextAutoAction(confirmAt(s, 0))).toBe("SETTLE");
    });

    it("waits for a face-down reveal too, and it still reveals first once the bets are answered", () => {
      const base = dealt(["6", "10", "5", "7", "3"]);
      const s = run({ ...base, settings: { ...base.settings, doubleFaceDown: true } }, { type: "DOUBLE", handIdx: 0 }, { type: "DEALER_REVEAL" });
      expect(s.phase).toBe(GamePhases.SETTLING_HANDS);
      expect(nextAutoAction(s)).toBeNull();
      expect(nextAutoAction(confirmAt(s, 0))).toBeNull(); // the double's bet is still unanswered
      expect(nextAutoAction(confirmAt(confirmAt(s, 0), 0))).toBe("REVEAL_HIDDEN");
    });

    it("a refused bet also releases the wait, and the hand settles on the lower stake", () => {
      const doubled = run(dealt(["5", "10", "6", "7", "10"]), { type: "DOUBLE", handIdx: 0 }, { type: "DEALER_REVEAL" });
      const refused = confirmAt(rejectAt(doubled, 1), 0);
      expect(nextAutoAction(refused)).toBe("SETTLE");
      expect(run(refused, { type: "SETTLE" }).hands[0]).toMatchObject({ bet: 10, payout: 20 });
    });

    it("does not hold back the dealer's turn, only the settlement", () => {
      const s = run(dealt(["10", "10", "9", "7"]), { type: "STAND", handIdx: 0 });
      expect(s.pendingBets).toHaveLength(1);
      expect(nextAutoAction(s)).toBe("DEALER_REVEAL");
    });
  });

  describe("a hand with no stake left", () => {
    // Hand 2 (the split-off 8 8) has bet 0 after its split bet was refused; hand 1 is done.
    const unstaked = () => {
      const split = run(dealt(splitCards), { type: "SPLIT", handIdx: 0 });
      return tripleOn(run(rejectAt(split, 1), { type: "STAND", handIdx: 0 }));
    };

    it("cannot double, triple or split, even with plenty of credits", () => {
      const s = unstaked();
      expect(s.selectedHandIndex).toBe(1);
      expect(s.hands[1]).toMatchObject({ bet: 0, status: HandStatus.PLAYING });
      expect(s.hands[1].cards.map((c) => c.rank)).toEqual(["8", "8"]); // a pair, so a split would otherwise be fine
      for (const type of ["DOUBLE", "TRIPLE", "SPLIT"]) expect(run(s, { type, handIdx: 1, credits: 1e6 })).toBe(s);
    });

    it("can still hit and stand", () => {
      const s = unstaked();
      expect(run(s, { type: "HIT", handIdx: 1 }).hands[1].cards).toHaveLength(3);
      expect(run(s, { type: "STAND", handIdx: 1 }).phase).toBe(GamePhases.DEALER_TURN);
    });
  });

  describe("the notice", () => {
    it("is cleared by a reset, and by the end of the round", () => {
      const refused = playRound({ cards: ["5", "10", "6", "7", "K"], actions: ["double"], refuse: [1] }).state;
      expect(refused.notice).not.toBeNull();
      expect(refused.phase).toBe(GamePhases.POST_ROUND);
      expect(run(refused, { type: "RESET_GAME", shoe: [], phase: GamePhases.NONE }).notice).toBeNull();
      expect(run(refused, { type: "CONTINUE" }).notice).not.toBeNull();
      expect(run(refused, { type: "CONTINUE" }, { type: "END_ROUND" }).notice).toBeNull();
    });
  });
});

describe("auto deal (#88)", () => {
  const AUTO = { resetInitialBet: true, autoDeal: true };
  const withSettings = (state, settings) => ({ ...state, settings: { ...state.settings, ...settings } });
  // A round played to POST_ROUND (a $10 bet) with auto deal on unless `settings` says otherwise.
  const finished = (settings = AUTO) => withSettings(playRound({ cards: ["10", "10", "9", "7"] }).state, settings);
  // The same, with the rebet on the table and the DEAL step armed.
  const armed = (settings = AUTO) => run(finished(settings), { type: "CONTINUE" }, { type: "END_ROUND" });
  const poor = (state = finished()) => run(state, { type: "CONTINUE" }, { type: "END_ROUND", credits: 5 });

  describe("autoDealOn and nextAutoAction", () => {
    it("needs the setting, Reset Bet, and no pause", () => {
      expect(autoDealOn(initialGameState)).toBe(false);
      expect(autoDealOn(withSettings(initialGameState, { autoDeal: true }))).toBe(false); // ineffective without the rebet
      expect(autoDealOn(withSettings(initialGameState, { resetInitialBet: true }))).toBe(false);
      expect(autoDealOn(withSettings(initialGameState, AUTO))).toBe(true);
      expect(autoDealOn({ ...withSettings(initialGameState, AUTO), autoDealPaused: true })).toBe(false);
    });

    it("POST_ROUND continues by itself only while auto deal is on", () => {
      expect(nextAutoAction(finished())).toBe("CONTINUE");
      expect(nextAutoAction(finished({ autoDeal: false }))).toBeNull();
      expect(nextAutoAction(finished({ resetInitialBet: false }))).toBeNull();
      expect(nextAutoAction({ ...finished(), autoDealPaused: true })).toBeNull();
    });

    it("PRE_DEAL deals by itself only while a deal is pending", () => {
      expect(nextAutoAction(armed())).toBe("DEAL");
      expect(nextAutoAction({ ...armed(), autoDealPending: false })).toBeNull();
    });

    it("the whole chain is CONTINUE, END_ROUND, DEAL", () => {
      let s = { ...finished(), shoe: stackedShoe(["10", "10", "9", "7", "2"]) };
      const order = [];
      while (nextAutoAction(s) && s.phase !== GamePhases.DEALING) { order.push(nextAutoAction(s)); s = run(s, { type: nextAutoAction(s), auto: true }); }
      expect(order).toEqual(["CONTINUE", "END_ROUND", "DEAL"]);
      expect(s).toMatchObject({ phase: GamePhases.DEALING, autoDealPending: false });
    });
  });

  describe("END_ROUND", () => {
    it("arms the deal when the rebet is placed with auto deal on", () => {
      expect(armed()).toMatchObject({ phase: GamePhases.PRE_DEAL, betCircle: 10, autoDealPending: true, autoDealPaused: false, notice: null });
    });

    it("does not arm it with auto deal off, paused, or Reset Bet off", () => {
      expect(armed({ resetInitialBet: true, autoDeal: false })).toMatchObject({ betCircle: 10, autoDealPending: false });
      expect(run({ ...finished(), autoDealPaused: true }, { type: "CONTINUE" }, { type: "END_ROUND" })).toMatchObject({ betCircle: 10, autoDealPending: false });
      expect(armed({ resetInitialBet: false, autoDeal: true })).toMatchObject({ betCircle: 0, autoDealPending: false, autoDealPaused: false });
    });

    it("pauses with a notice when the rebet is not affordable, and places nothing", () => {
      const before = finished();
      const s = poor(before);
      expect(s).toMatchObject({ phase: GamePhases.PRE_DEAL, betCircle: 0, autoDealPending: false, autoDealPaused: true });
      expect(s.notice).toBe("Not enough credits to rebet $10: auto deal paused");
      expect(s.creditEvents).toEqual(before.creditEvents); // no rebet event
      expect(nextAutoAction(s)).toBeNull();
    });

    it("writes a four-digit bet with its thousands separator", () => {
      const s = run({ ...finished(), initialBet: 1500, initialSpots: [1500, 0, 0] }, { type: "CONTINUE" }, { type: "END_ROUND", credits: 1499 });
      expect(s.notice).toBe("Not enough credits to rebet $1,500: auto deal paused");
      expect(s.notice).toMatch(/^Not enough credits to rebet \$1\D?500: auto deal paused$/);
    });

    it("keeps the old behaviour with auto deal off: no notice, no pause", () => {
      for (const settings of [{ resetInitialBet: true, autoDeal: false }, { resetInitialBet: false, autoDeal: true }]) {
        expect(poor(finished(settings))).toMatchObject({ betCircle: 0, autoDealPending: false, autoDealPaused: false, notice: null });
      }
    });

    it("does not pause when nothing was bet in the round (initialBet 0)", () => {
      const s = run({ ...finished(), initialBet: 0, initialSpots: [0, 0, 0] }, { type: "CONTINUE" }, { type: "END_ROUND", credits: 0 });
      expect(s).toMatchObject({ autoDealPaused: false, notice: null, autoDealPending: false });
    });

    it("a paused game stays paused when the rebet is placed (nothing is armed)", () => {
      const s = run({ ...finished(), autoDealPaused: true }, { type: "CONTINUE" }, { type: "END_ROUND" });
      expect(s).toMatchObject({ autoDealPaused: true, autoDealPending: false, notice: null });
    });

    it("the notice and the pending deal survive the cut-card branch", () => {
      const fresh = stackedShoe(["2", "3"]);
      const cut = { ...finished(), cutCardFound: true };
      const broke = run(cut, { type: "CONTINUE" }, { type: "END_ROUND", credits: 5, shoe: fresh });
      expect(broke).toMatchObject({ shoe: fresh, cutCardFound: false, autoDealPaused: true, betCircle: 0 });
      expect(broke.notice).toBe("Not enough credits to rebet $10: auto deal paused");
      const rich = run(cut, { type: "CONTINUE" }, { type: "END_ROUND", shoe: fresh });
      expect(rich).toMatchObject({ shoe: fresh, cutCardFound: false, autoDealPending: true, betCircle: 10 });
    });
  });

  describe("DEAL", () => {
    it("an automatic deal goes through the same path as a manual one", () => {
      const stacked = { ...armed(), shoe: stackedShoe(["10", "10", "9", "7", "2"]) };
      const auto = run(stacked, { type: "DEAL", auto: true });
      expect(auto).toMatchObject({ phase: GamePhases.DEALING, initialBet: 10, autoDealPending: false });
      expect(auto).toEqual(run(stacked, { type: "DEAL" }));
      expect(events(auto).at(-1)).toEqual(bet(10, true, true));
      expect(auto.creditEvents.filter((e) => e.kind === "bet" && e.newRound)).toHaveLength(2); // round 1 and this one
    });

    it("a stale automatic DEAL with nothing pending changes nothing", () => {
      const s = { ...armed(), autoDealPending: false };
      expect(run(s, { type: "DEAL", auto: true })).toBe(s);
      expect(run({ ...s, shoe: stackedShoe(["10", "10", "9", "7"]) }, { type: "DEAL" }).phase).toBe(GamePhases.DEALING); // the player's own click still deals
    });

    it("a manual deal while one is pending deals once and clears the pending flag", () => {
      const s = run({ ...armed(), shoe: stackedShoe(["10", "10", "9", "7"]) }, { type: "DEAL" });
      expect(s).toMatchObject({ phase: GamePhases.DEALING, autoDealPending: false });
      expect(run(s, { type: "DEAL", auto: true })).toBe(s);
    });
  });

  describe("betting while a deal is pending", () => {
    it("an accepted ADD_BET or CLEAR_BET cancels it", () => {
      expect(run(armed(), { type: "ADD_BET", amount: 5 })).toMatchObject({ betCircle: 15, autoDealPending: false });
      expect(run(armed(), { type: "CLEAR_BET" })).toMatchObject({ betCircle: 0, autoDealPending: false });
    });

    it("a refused ADD_BET leaves it alone", () => {
      const s = armed();
      expect(run(s, { type: "ADD_BET", amount: 50, credits: 5 })).toBe(s);
      expect(s.autoDealPending).toBe(true);
    });
  });

  describe("PAUSE, CANCEL and RESUME", () => {
    it("PAUSE pauses and clears a pending deal", () => {
      expect(run(armed(), { type: "PAUSE_AUTO_DEAL" })).toMatchObject({ autoDealPaused: true, autoDealPending: false, betCircle: 10 });
      expect(nextAutoAction(run(finished(), { type: "PAUSE_AUTO_DEAL" }))).toBeNull(); // POST_ROUND waits for the click
    });

    it("PAUSE on a paused game with nothing pending returns the same state", () => {
      const s = run(armed(), { type: "PAUSE_AUTO_DEAL" });
      expect(run(s, { type: "PAUSE_AUTO_DEAL" })).toBe(s);
    });

    it("CANCEL drops a pending deal without pausing; with none it returns the same state", () => {
      expect(run(armed(), { type: "CANCEL_AUTO_DEAL" })).toMatchObject({ autoDealPending: false, autoDealPaused: false, betCircle: 10 });
      const idle = finished();
      expect(run(idle, { type: "CANCEL_AUTO_DEAL" })).toBe(idle);
    });

    it("RESUME clears the pause and the notice, and re-arms only with a bet on the table in PRE_DEAL", () => {
      const broke = poor();
      expect(broke.notice).not.toBeNull();
      expect(run(broke, { type: "RESUME_AUTO_DEAL" })).toMatchObject({ autoDealPaused: false, autoDealPending: false, notice: null }); // no bet: waits for the next round
      const paused = run(armed(), { type: "PAUSE_AUTO_DEAL" });
      expect(run(paused, { type: "RESUME_AUTO_DEAL" })).toMatchObject({ autoDealPaused: false, autoDealPending: true, betCircle: 10 });
      const resumed = run(run(finished(), { type: "PAUSE_AUTO_DEAL" }), { type: "RESUME_AUTO_DEAL" });
      expect(resumed).toMatchObject({ autoDealPaused: false, autoDealPending: false });
      expect(nextAutoAction(resumed)).toBe("CONTINUE"); // POST_ROUND carries on
    });

    it("RESUME arms nothing when auto deal is off", () => {
      const s = run({ ...armed({ resetInitialBet: true, autoDeal: false }), autoDealPaused: true }, { type: "RESUME_AUTO_DEAL" });
      expect(s).toMatchObject({ autoDealPending: false, autoDealPaused: false });
    });

    it("START_GAME (from no table) and RESET_GAME clear the pause and the pending deal", () => {
      const paused = run(armed(), { type: "PAUSE_AUTO_DEAL" });
      expect(run({ ...paused, phase: GamePhases.NONE }, { type: "START_GAME", shoe: stackedShoe(["2"]) })).toMatchObject({ autoDealPaused: false, autoDealPending: false });
      expect(run(paused, { type: "START_GAME", shoe: stackedShoe(["2"]) })).toBe(paused); // a started table is left alone (#196)
      expect(run(paused, { type: "RESET_GAME", shoe: [], phase: GamePhases.NONE })).toMatchObject({ autoDealPaused: false, autoDealPending: false });
      expect(run(armed(), { type: "RESET_GAME", shoe: [], phase: GamePhases.NONE })).toMatchObject({ autoDealPending: false });
    });
  });

  describe("settings changes", () => {
    it("SET_SETTING drops a pending deal when auto deal or Reset Bet is turned off, one key or several", () => {
      expect(run(armed(), { type: "SET_SETTING", key: "autoDeal", value: false }).autoDealPending).toBe(false);
      expect(run(armed(), { type: "SET_SETTING", key: "resetInitialBet", value: false }).autoDealPending).toBe(false);
      expect(run(armed(), { type: "SET_SETTING", values: { resetInitialBet: false, autoDeal: false } }).autoDealPending).toBe(false);
    });

    it("SET_SETTING keeps a pending deal for other changes (a new delay included)", () => {
      expect(run(armed(), { type: "SET_SETTING", key: "autoDealDelay", value: 500 })).toMatchObject({ autoDealPending: true, settings: { autoDealDelay: 500 } });
      expect(run(armed(), { type: "SET_SETTING", key: "playTimeout", value: 500 }).autoDealPending).toBe(true);
    });

    it("SET_SETTING of autoDeal clears the pause (enabling it must not need a Resume); other keys leave it", () => {
      const paused = { ...finished({ resetInitialBet: true, autoDeal: false }), autoDealPaused: true };
      expect(run(paused, { type: "SET_SETTING", key: "autoDeal", value: true }).autoDealPaused).toBe(false);
      expect(run(paused, { type: "SET_SETTING", values: { autoDeal: true, autoDealDelay: 500 } }).autoDealPaused).toBe(false);
      expect(run(paused, { type: "SET_SETTING", key: "autoDealDelay", value: 500 }).autoDealPaused).toBe(true);
    });

    it("SET_SETTING with a new shoe resets the table and its pending deal", () => {
      expect(run(armed(), { type: "SET_SETTING", key: "deckCount", value: 3, shoe: stackedShoe(["2"]) })).toMatchObject({ autoDealPending: false, betCircle: 0 });
    });

    it("LOAD_SETTINGS drops a pending deal the saved settings turn off, and keeps one they leave on", () => {
      const saved = { v: 1, ...armed().settings }; // the table rules stay the same, or the new shoe would reset the table
      expect(run(armed(), { type: "LOAD_SETTINGS", saved, shoe: [] }).autoDealPending).toBe(true);
      expect(run(armed(), { type: "LOAD_SETTINGS", saved: { ...saved, autoDeal: false }, shoe: [] }).autoDealPending).toBe(false);
      expect(run(armed(), { type: "LOAD_SETTINGS", saved: { ...saved, resetInitialBet: false }, shoe: [] }).autoDealPending).toBe(false); // no Reset Bet
    });
  });

  describe("saved settings", () => {
    it("defaults to off with a 3 second delay", () => {
      expect(initialGameState.settings).toMatchObject({ autoDeal: false, autoDealDelay: 3000 });
      expect(sanitizeSettings(undefined)).toMatchObject({ autoDeal: false, autoDealDelay: 3000 });
    });

    it("clamps and rounds the delay into 0-10000", () => {
      expect(sanitizeSettings({ autoDealDelay: 99999 }).autoDealDelay).toBe(10000);
      expect(sanitizeSettings({ autoDealDelay: -5 }).autoDealDelay).toBe(0);
      expect(sanitizeSettings({ autoDealDelay: 0 }).autoDealDelay).toBe(0);
      expect(sanitizeSettings({ autoDealDelay: 10000 }).autoDealDelay).toBe(10000);
      expect(sanitizeSettings({ autoDealDelay: 1234.6 }).autoDealDelay).toBe(1235);
      expect(SETTING_RANGES.autoDealDelay).toEqual([0, 10000]);
    });

    it("falls back to the defaults for the wrong type", () => {
      expect(sanitizeSettings({ autoDealDelay: "500", autoDeal: "true", resetInitialBet: true })).toMatchObject({ autoDealDelay: 3000, autoDeal: false });
    });

    it("keeps autoDeal only with Reset Bet on", () => {
      expect(sanitizeSettings({ autoDeal: true, resetInitialBet: true }).autoDeal).toBe(true);
      expect(sanitizeSettings({ autoDeal: true, resetInitialBet: false }).autoDeal).toBe(false);
      expect(sanitizeSettings({ autoDeal: true }).autoDeal).toBe(false);
    });
  });
});

describe("saved settings, versions 1 to 4 (#91): no silent payout change", () => {
  const vegas = initialGameState.settings;
  // What a table played like before #91: the values a `v: 1` object gets for the rule keys it does not have.
  const legacy = {
    dealerHitsSoft17: false, blackjackPayout: "3:2", doubleOn: "any", doubleAfterSplit: true, resplitAces: false, hitSplitAces: false,
    noHoleCardLoss: "all", deckCount: 2, maxSplitHands: 0, surrender: "none", insurance: false, splitDeal: "both",
  };

  it("exports the version and the legacy values", () => {
    expect(SETTINGS_VERSION).toBe(5);
    expect(LEGACY_RULES).toEqual(legacy);
  });

  it("the defaults are Vegas: 6 decks, H17, 3:2, any two cards, DAS, 4 hands, no resplit or hit of aces, original bet only", () => {
    expect(vegas).toMatchObject({
      deckCount: 6, dealerHitsSoft17: true, blackjackPayout: "3:2", doubleOn: "any", doubleAfterSplit: true, maxSplitHands: 4,
      resplitAces: false, hitSplitAces: false, noHoleCardLoss: "original", dealerHoleBehaviour: "drawEarly_Check",
    });
  });

  it.each([
    ["{} (a player who never saved)", {}],
    ["no version", { tripleDown: false }],
    ["v: 5 with nothing else", { v: 5 }],
    ["null", null],
    ["undefined", undefined],
    ["a future version", { v: 6 }],
    ["a version that is a string", { v: "1" }],
  ])("%s gets the Vegas defaults", (_name, saved) => {
    expect(sanitizeSettings(saved)).toEqual(vegas);
  });

  it("v: 1 with no rule keys gets the legacy rules, and nothing else changes", () => {
    expect(sanitizeSettings({ v: 1 })).toEqual({ ...vegas, ...legacy });
    expect(sanitizeSettings({ v: 1, playTimeout: 500, tripleDown: true })).toEqual({ ...vegas, ...legacy, playTimeout: 500, tripleDown: true });
  });

  it("v: 1 keeps a saved deck count and split limit, and fills the same keys only when they are missing", () => {
    expect(sanitizeSettings({ v: 1, deckCount: 3, maxSplitHands: 2 })).toMatchObject({ ...legacy, deckCount: 3, maxSplitHands: 2 });
    expect(sanitizeSettings({ v: 1, maxSplitHands: 0 })).toMatchObject({ maxSplitHands: 0, deckCount: 2 });
    expect(sanitizeSettings({ v: 1, deckCount: 5 }).deckCount).toBe(5);
  });

  it("a v: 1 EU table keeps S17 and the dealer blackjack taking everything", () => {
    const eu = sanitizeSettings({ v: 1, dealerHoleBehaviour: "drawAfter", dealerDrawsOnPlayerBlackjack: true, deckCount: 2 });
    expect(eu).toMatchObject({ dealerHoleBehaviour: "drawAfter", dealerHitsSoft17: false, noHoleCardLoss: "all", blackjackPayout: "3:2" });
  });

  it("a v: 2 EU table without the new keys gets Vegas values for them", () => {
    expect(sanitizeSettings({ v: 2, dealerHoleBehaviour: "drawAfter" })).toMatchObject({ dealerHitsSoft17: true, noHoleCardLoss: "original", deckCount: 6 });
  });

  it("valid rule values are kept in both versions", () => {
    const rules = { dealerHitsSoft17: true, blackjackPayout: "6:5", doubleOn: "10-11", doubleAfterSplit: false, resplitAces: true, hitSplitAces: true, noHoleCardLoss: "original" };
    expect(sanitizeSettings({ v: 2, ...rules })).toMatchObject(rules);
    expect(sanitizeSettings({ v: 1, ...rules })).toMatchObject(rules);
  });

  describe("wrong types and unknown values fall back", () => {
    const bad = { dealerHitsSoft17: "yes", blackjackPayout: "7:5", doubleOn: "none", doubleAfterSplit: 1, resplitAces: "no", hitSplitAces: null, noHoleCardLoss: 3, deckCount: "6", maxSplitHands: "4" };

    it("to the Vegas default for v: 5", () => {
      expect(sanitizeSettings({ v: 5, ...bad })).toEqual(vegas);
    });

    it("to the Vegas default for {}", () => {
      expect(sanitizeSettings(bad)).toEqual(vegas);
    });

    it("to the legacy value for v: 1", () => {
      expect(sanitizeSettings({ v: 1, ...bad })).toEqual({ ...vegas, ...legacy });
    });

    it("an unknown enum value and a wrong-type one fall back separately", () => {
      expect(sanitizeSettings({ v: 2, blackjackPayout: "6:5", doubleOn: "all" })).toMatchObject({ blackjackPayout: "6:5", doubleOn: "any" });
      expect(sanitizeSettings({ v: 1, noHoleCardLoss: "everything" }).noHoleCardLoss).toBe("all");
      expect(sanitizeSettings({ v: 2, noHoleCardLoss: "everything" }).noHoleCardLoss).toBe("original");
    });
  });

  it("clamps deckCount into 1-8 and keeps 3, 5 and 7", () => {
    expect(sanitizeSettings({ v: 2, deckCount: 0 }).deckCount).toBe(1);
    expect(sanitizeSettings({ v: 2, deckCount: 9 }).deckCount).toBe(8);
    expect(sanitizeSettings({ v: 2, deckCount: -4 }).deckCount).toBe(1);
    for (const n of [1, 2, 3, 4, 5, 6, 7, 8]) expect(sanitizeSettings({ v: 2, deckCount: n }).deckCount).toBe(n);
    expect(SETTING_RANGES.deckCount).toEqual([1, 8]);
  });

  it("maxSplitHands: 0 (no limit) is kept, 1 becomes 2, 9 becomes 4", () => {
    expect(sanitizeSettings({ v: 2, maxSplitHands: 0 }).maxSplitHands).toBe(0);
    expect(sanitizeSettings({ v: 2, maxSplitHands: 1 }).maxSplitHands).toBe(2);
    expect(sanitizeSettings({ v: 2, maxSplitHands: 9 }).maxSplitHands).toBe(4);
    expect(sanitizeSettings({ v: 2, maxSplitHands: 3 }).maxSplitHands).toBe(3);
  });

  it("drops unknown keys, and the version is not a setting", () => {
    const s = sanitizeSettings({ v: 5, bogus: 1, rigDeck: true });
    expect(s).toEqual(vegas);
    expect(s).not.toHaveProperty("v");
  });

  it("autoDeal is turned off without resetInitialBet, and kept with it", () => {
    expect(sanitizeSettings({ v: 2, autoDeal: true }).autoDeal).toBe(false);
    expect(sanitizeSettings({ v: 2, autoDeal: true, resetInitialBet: true }).autoDeal).toBe(true);
  });

  it("LOAD_SETTINGS between rounds applies the legacy rules of a v: 1 table and deals its shoe", () => {
    const fresh = stackedShoe(["4", "5"]);
    const loaded = gameReducer(started(["2", "3"]), { type: "LOAD_SETTINGS", saved: { v: 1 }, shoe: fresh });
    expect(loaded.settings).toMatchObject(legacy);
    expect(loaded.shoe).toBe(fresh);
  });

  it("LOAD_SETTINGS of {} keeps the Vegas defaults without touching the shoe", () => {
    const table = started(["2", "3"]);
    const loaded = gameReducer(table, { type: "LOAD_SETTINGS", saved: {} });
    expect(loaded.settings).toEqual(vegas);
    expect(loaded.shoe).toBe(table.shoe);
  });
});

describe("split aces (#91): the turn never rests on a finished hand", () => {
  const AA = ["A", "10", "A", "7"]; // A-A against 10-7 (hole 7)
  const table = (rules, cards) => run(started(cards), { type: "SET_SETTING", values: { ...LEGACY_RULES, blackjackPaysImmediately: false, ...rules } },
    { type: "ADD_BET", amount: 10 }, { type: "DEAL" }, { type: "DEAL_DONE" });
  const split = (s) => run(s, { type: "SPLIT", handIdx: s.selectedHandIndex });
  const onFinishedHand = (s) => s.phase === GamePhases.PLAYER_TURN && s.hands[s.selectedHandIndex].status === HandStatus.DONE;

  it("a split ace that gets an ace stays playing and may split again", () => {
    const s = split(table({ resplitAces: true, maxSplitHands: 4 }, [...AA, "A", "K"]));
    expect(s.hands.map((h) => [h.cards.map((c) => c.rank[0]).join(""), h.status])).toEqual([["aa", HandStatus.PLAYING], ["ak", HandStatus.DONE]]);
    expect(s.phase).toBe(GamePhases.PLAYER_TURN);
    expect(s.selectedHandIndex).toBe(0);
  });

  it("an ace pair at the hand limit is finished at once, so the turn moves on", () => {
    const s = split(table({ resplitAces: true, maxSplitHands: 2 }, [...AA, "A", "K"]));
    expect(s.hands.map((h) => h.status)).toEqual([HandStatus.DONE, HandStatus.DONE]);
    expect(s.phase).not.toBe(GamePhases.PLAYER_TURN);
  });

  it("every ace-split hand of the round is checked, not just the two made by this split", () => {
    // [A-A][A-A]; splitting the first at the limit (3) makes [A-K][A-K][A-A]: the old second hand can no longer split.
    const first = split(table({ resplitAces: true, maxSplitHands: 3 }, [...AA, "A", "A", "K", "K"]));
    expect(first.hands.map((h) => h.status)).toEqual([HandStatus.PLAYING, HandStatus.PLAYING]);
    const second = split(first);
    expect(second.hands).toHaveLength(3);
    expect(second.hands.map((h) => h.status)).toEqual([HandStatus.DONE, HandStatus.DONE, HandStatus.DONE]);
    expect(second.phase).not.toBe(GamePhases.PLAYER_TURN);
  });

  it("an ace hand that may still hit is not finished at the limit", () => {
    const s = split(table({ resplitAces: true, hitSplitAces: true, maxSplitHands: 2 }, [...AA, "A", "A"]));
    expect(s.hands.map((h) => h.status)).toEqual([HandStatus.PLAYING, HandStatus.PLAYING]);
    expect(s.phase).toBe(GamePhases.PLAYER_TURN);
  });

  it("walking a long ace round never leaves the selected hand finished during the player's turn", () => {
    let s = table({ resplitAces: true, maxSplitHands: 0 }, [...AA, "A", "A", "A", "K", "K", "K", "K", "K", "K"]);
    let handCount = 1;
    for (let i = 0; i < 12 && s.phase === GamePhases.PLAYER_TURN; i++) {
      expect(onFinishedHand(s)).toBe(false);
      const hand = s.hands[s.selectedHandIndex];
      const canSplitAgain = hand.cards.length === 2 && hand.cards[0].value === hand.cards[1].value;
      s = run(s, { type: canSplitAgain ? "SPLIT" : "STAND", handIdx: s.selectedHandIndex });
      handCount = s.hands.length;
    }
    expect(onFinishedHand(s)).toBe(false);
    expect(s.phase).not.toBe(GamePhases.PLAYER_TURN);
    expect(handCount).toBeGreaterThan(2);
  });

  it("HIT on an A-A that may only split or stand does nothing; with hitSplitAces it draws", () => {
    const s = split(table({ resplitAces: true, maxSplitHands: 0 }, [...AA, "A", "K", "5"]));
    expect(run(s, { type: "HIT", handIdx: 0 })).toBe(s);
    const hits = split(table({ resplitAces: true, hitSplitAces: true, maxSplitHands: 0 }, [...AA, "A", "K", "5"]));
    expect(run(hits, { type: "HIT", handIdx: 0 }).hands[0].cards).toHaveLength(3);
  });

  it("DOUBLE and TRIPLE on a split ace do nothing, even with hitSplitAces and every double rule on", () => {
    const s = split(table({ hitSplitAces: true, tripleDown: true, doubleAfterSplit: true }, [...AA, "5", "4", "3", "2"]));
    expect(s.hands[0].status).toBe(HandStatus.PLAYING);
    expect(run(s, { type: "DOUBLE", handIdx: 0 })).toBe(s);
    expect(run(s, { type: "TRIPLE", handIdx: 0 })).toBe(s);
  });
});

describe("SURRENDER (#91)", () => {
  const set = (s, values) => run(s, { type: "SET_SETTING", values });
  // The automatic steps to the end of the round; the server confirms the bets when settling waits for them.
  const finish = (state) => {
    let s = state;
    while (nextAutoAction(s) || s.pendingBets.length) s = nextAutoAction(s) ? run(s, { type: nextAutoAction(s) }) : confirmBets(s);
    return s;
  };
  // Vegas defaults: late surrender, US peek. 10-6 against a 6 with a king in the hole.
  const vegasHand = () => dealt(["10", "6", "6", "K", "5"]);
  // US no peek: the dealer's hole card is still hidden, so a late surrender against a ten waits.
  const waitingHand = () => run(set(started(["10", "K", "6", "5", "9"]), { dealerHoleBehaviour: "drawEarly_NoCheck", blackjackPaysImmediately: false }),
    { type: "ADD_BET", amount: 10 }, { type: "DEAL" }, { type: "DEAL_DONE" });

  describe("is ignored (the very same state comes back)", () => {
    it("outside PLAYER_TURN", () => {
      const pre = started(["10", "6", "6", "K"]);
      expect(run(pre, { type: "SURRENDER", handIdx: 0 })).toBe(pre);
      const dealingNow = dealing(["10", "6", "6", "K"]);
      expect(run(dealingNow, { type: "SURRENDER", handIdx: 0 })).toBe(dealingNow);
      const stood = run(vegasHand(), { type: "STAND", handIdx: 0 });
      expect(stood.phase).toBe(GamePhases.DEALER_TURN);
      expect(run(stood, { type: "SURRENDER", handIdx: 0 })).toBe(stood);
      expect(run(initialGameState, { type: "SURRENDER", handIdx: 0 })).toBe(initialGameState);
    });

    it("on a hand that is not the current one", () => {
      const s = vegasHand();
      expect(run(s, { type: "SURRENDER", handIdx: 1 })).toBe(s);
    });

    it("on a finished hand", () => {
      const s = vegasHand();
      const finished = { ...s, hands: [{ ...s.hands[0], status: HandStatus.DONE }] };
      expect(run(finished, { type: "SURRENDER", handIdx: 0 })).toBe(finished);
    });

    it("when the setting is none, or the hand has had a hit", () => {
      const off = set(vegasHand(), { surrender: "none" });
      expect(run(off, { type: "SURRENDER", handIdx: 0 })).toBe(off);
      const hit = run(dealt(["2", "6", "3", "K", "4"]), { type: "HIT", handIdx: 0 });
      expect(run(hit, { type: "SURRENDER", handIdx: 0 })).toBe(hit);
    });

    it("when earlyNoAce meets an ace", () => {
      // The rules are set before the deal (insurance off, so an ace up offers nothing and the hand is on the turn).
      const table = set(started(["10", "A", "6", "5"]), { surrender: "earlyNoAce", insurance: false });
      const s = run(table, { type: "ADD_BET", amount: 10 }, { type: "DEAL" }, { type: "DEAL_DONE" });
      expect(s.phase).toBe(GamePhases.PLAYER_TURN);
      expect(run(s, { type: "SURRENDER", handIdx: 0 })).toBe(s);
    });

    it("after a refused opening bet emptied the round", () => {
      const s = vegasHand();
      const voided = run(s, { type: "BET_REJECTED", seq: s.pendingBets[0].seq });
      expect(voided.hands).toEqual([]);
      expect(run(voided, { type: "SURRENDER", handIdx: 0 })).toBe(voided);
    });
  });

  describe("fixed at once", () => {
    it("ends the hand with result SURRENDER and moves to the dealer without drawing, booking or counting anything", () => {
      const before = vegasHand();
      const s = run(before, { type: "SURRENDER", handIdx: 0 });
      expect(s).toMatchObject({ phase: GamePhases.DEALER_TURN, selectedHandIndex: 0, betCircle: 10 });
      expect(s.hands[0]).toMatchObject({ surrendered: true, result: HandResult.SURRENDER, status: HandStatus.DONE, bet: 10 });
      expect(s.shoe).toBe(before.shoe);
      expect(s.creditEvents).toBe(before.creditEvents);
      expect(s.pendingBets).toBe(before.pendingBets);
      expect(s.runningCount).toBe(before.runningCount);
      expect(before.hands[0]).not.toHaveProperty("surrendered"); // the old state is untouched
    });

    it("is pure: StrictMode runs it twice with the same result", () => {
      const before = vegasHand();
      const action = { type: "SURRENDER", handIdx: 0, refill: outOfCards, credits: 1000 };
      expect(gameReducer(before, action)).toEqual(gameReducer(before, action));
    });

    it("then runs the automatic steps to the one settle of half the bet", () => {
      const s = finish(run(vegasHand(), { type: "SURRENDER", handIdx: 0 }));
      expect(events(s).filter((e) => e.kind === "settle")).toEqual([settle(5)]);
    });
  });

  describe("a waiting surrender (late, no hole card, ace or ten up)", () => {
    it("is DONE and flagged with result NONE, the dealer's turn, and no credit event", () => {
      const before = waitingHand();
      expect(before.phase).toBe(GamePhases.PLAYER_TURN);
      const s = run(before, { type: "SURRENDER", handIdx: 0 });
      expect(s.phase).toBe(GamePhases.DEALER_TURN);
      expect(s.hands[0]).toMatchObject({ surrendered: true, result: HandResult.NONE, status: HandStatus.DONE });
      expect(s.creditEvents).toBe(before.creditEvents);
    });

    it("the dealer reveals the hole and stops at two cards (10-5 is under 17), then the half is settled", () => {
      const s = finish(run(waitingHand(), { type: "SURRENDER", handIdx: 0 }));
      expect(s.dealer.cards).toHaveLength(2);
      expect(s.hands[0]).toMatchObject({ result: HandResult.SURRENDER, payout: 5 });
    });
  });
});

describe("surrender in saved settings (#91)", () => {
  const vegas = initialGameState.settings;
  const surrenderOf = (saved) => sanitizeSettings(saved).surrender;

  it("the default is late, so the default settings are Vegas with surrender", () => {
    expect(vegas.surrender).toBe("late");
    expect(vegas).toMatchObject(RULE_PRESETS.Vegas);
  });

  it("is a table rule: changing it deals a new shoe and resets the table", () => {
    expect(RESET_SETTINGS).toContain("surrender");
  });

  it.each([
    ["v: 1", { v: 1 }, "none"],
    ["v: 2 (saved before surrender existed)", { v: 2 }, "none"],
    ["v: 3", { v: 3 }, "late"],
    ["a future version", { v: 4 }, "late"],
    ["{}", {}, "late"],
    ["no version", { tripleDown: false }, "late"],
    ["a string version", { v: "1" }, "late"],
    ["a string 2", { v: "2" }, "late"],
    ["v: 0", { v: 0 }, "late"],
    ["a fractional version", { v: 1.5 }, "late"],
    ["null", null, "late"],
    ["undefined", undefined, "late"],
  ])("a missing key in %s gets %s", (_name, saved, expected) => {
    expect(surrenderOf(saved)).toBe(expected);
  });

  it.each([1, 2, 3])("a valid saved value is kept in v: %s", (v) => {
    for (const surrender of ["none", "late", "early", "earlyNoAce"]) expect(surrenderOf({ v, surrender })).toBe(surrender);
  });

  it.each([
    ["v: 1", 1, "none"], ["v: 2", 2, "none"], ["v: 3", 3, "late"], ["{}", undefined, "late"],
  ])("an unknown value or a wrong type falls back to the %s fill", (_name, v, expected) => {
    for (const surrender of ["sometimes", "", "LATE", 3, true, null, ["late"], { value: "late" }]) expect(surrenderOf({ v, surrender })).toBe(expected);
  });

  it("only surrender is filled by version 3: a v: 2 object keeps Vegas for its other missing keys", () => {
    const s = sanitizeSettings({ v: 2 });
    expect(s).toEqual({ ...vegas, surrender: "none", insurance: false, splitDeal: "both" });
  });

  it("LOAD_SETTINGS of a v: 2 object between rounds deals the new shoe: surrender went from late to none", () => {
    const table = gameReducer(initialGameState, { type: "START_GAME", shoe: stackedShoe(["2", "3"]) });
    const fresh = stackedShoe(["4", "5"]);
    const loaded = gameReducer(table, { type: "LOAD_SETTINGS", saved: { v: 2, ...RULE_PRESETS.Vegas, surrender: undefined }, shoe: fresh });
    expect(loaded.settings.surrender).toBe("none");
    expect(loaded.shoe).toBe(fresh);
  });

  it("LOAD_SETTINGS of the same surrender leaves the shoe alone; a changed one never resets a round in progress", () => {
    const table = gameReducer(initialGameState, { type: "START_GAME", shoe: stackedShoe(["2", "3"]) });
    expect(gameReducer(table, { type: "LOAD_SETTINGS", saved: { v: 5, surrender: "late" }, shoe: stackedShoe(["4"]) }).shoe).toBe(table.shoe);
    const round = dealt(["10", "6", "6", "K", "5"]);
    const loaded = gameReducer(round, { type: "LOAD_SETTINGS", saved: { v: 5, surrender: "none" }, shoe: stackedShoe(["4"]) });
    expect([loaded.phase, loaded.hands, loaded.shoe, loaded.settings.surrender]).toEqual([round.phase, round.hands, round.shoe, "none"]);
  });
});

describe("the insurance setting (#91)", () => {
  const vegas = initialGameState.settings;

  it("is on by default (Vegas), and a change to it is a table change", () => {
    expect(vegas.insurance).toBe(true);
    expect(RESET_SETTINGS).toContain("insurance");
  });

  it("LOAD_SETTINGS between rounds deals a new shoe when insurance changes, and never resets a round in progress", () => {
    const fresh = stackedShoe(["4", "5"]);
    const loaded = gameReducer(started(["2", "3"]), { type: "LOAD_SETTINGS", saved: { v: 4, insurance: false }, shoe: fresh });
    expect(loaded.settings.insurance).toBe(false);
    expect(loaded.shoe).toBe(fresh);
    const midRound = dealt(["10", "6", "9", "7"]);
    const kept = gameReducer(midRound, { type: "LOAD_SETTINGS", saved: { v: 4, insurance: false }, shoe: fresh });
    expect(kept.settings.insurance).toBe(false);
    expect(kept.shoe).toBe(midRound.shoe);
    expect(kept.phase).toBe(GamePhases.PLAYER_TURN);
  });

  it.each([
    ["v: 1", { v: 1 }, false],
    ["v: 2", { v: 2 }, false],
    ["v: 3 (the version before insurance)", { v: 3 }, false],
    ["v: 4", { v: 4 }, true],
    ["a future version", { v: 5 }, true],
    ["{} (never saved)", {}, true],
    ["no version", { tripleDown: false }, true],
    ["null", null, true],
    ["a version that is a string", { v: "3" }, true],
    ["v: 0", { v: 0 }, true],
  ])("a missing insurance key in %s becomes %s", (_name, saved, expected) => {
    expect(sanitizeSettings(saved).insurance).toBe(expected);
  });

  it.each([[1], ["yes"], [null], [[]]])("a wrong-type insurance (%j) falls back to the value for its version", (value) => {
    expect(sanitizeSettings({ v: 4, insurance: value }).insurance).toBe(true);
    expect(sanitizeSettings({ v: 3, insurance: value }).insurance).toBe(false);
  });

  it("a saved insurance value is kept at every version", () => {
    for (const v of [1, 2, 3, 4]) {
      expect(sanitizeSettings({ v, insurance: true }).insurance).toBe(true);
      expect(sanitizeSettings({ v, insurance: false }).insurance).toBe(false);
    }
  });

  it("an older save keeps its other rules while insurance is filled in off", () => {
    expect(sanitizeSettings({ v: 3, surrender: "early", dealerHitsSoft17: false })).toMatchObject({ surrender: "early", dealerHitsSoft17: false, insurance: false });
  });

  it("every preset has insurance on, and the defaults equal Vegas including insurance", () => {
    for (const name of Object.keys(RULE_PRESETS)) expect(RULE_PRESETS[name].insurance).toBe(true);
    expect(RULE_PRESETS.Vegas.insurance).toBe(vegas.insurance);
  });
});

describe("offers: the reducer (#91)", () => {
  const { OFFERS, PEEK, PLAYER_TURN, DEALER_TURN } = GamePhases;
  // Vegas defaults: peek, insurance on, late surrender. Player 10-6 against an ace; the hole card is a king (a dealer blackjack) unless said.
  const offered = (codes = ["10", "A", "6", "K", "5"], settings = {}, bet = 10) => {
    const table = started(codes);
    const set = Object.entries(settings).reduce((s, [key, value]) => run(s, { type: "SET_SETTING", key, value }), table);
    return run(set, { type: "ADD_BET", amount: bet }, { type: "DEAL" }, { type: "DEAL_DONE" });
  };
  const OPEN = { insurance: true, evenMoney: false, surrender: false, peek: true };

  it("DEAL_DONE stops at OFFERS when something is offered, and nothing is automatic there", () => {
    const s = offered();
    expect(s).toMatchObject({ phase: OFFERS, offers: OPEN });
    expect(nextAutoAction(s)).toBeNull();
    expect(s.hands[0].insurance).toBeUndefined();
  });

  it("DEAL_DONE goes straight to the turn when nothing is offered", () => {
    expect(offered(["10", "6", "9", "K", "5"])).toMatchObject({ phase: PLAYER_TURN, offers: null });
    expect(offered(["10", "A", "6", "K", "5"], { insurance: false })).toMatchObject({ phase: DEALER_TURN, offers: null }); // a peek found the blackjack at the deal
  });

  it("DEAL gives the balance to the offers: below half the bet, nothing is offered; no balance given counts as enough", () => {
    const poor = run(started(["10", "A", "6", "K"]), { type: "ADD_BET", amount: 10 }, { type: "DEAL", credits: 4 }, { type: "DEAL_DONE" });
    expect(poor.offers).toBeNull();
    expect(poor.phase).toBe(DEALER_TURN);
    const unknown = gameReducer(gameReducer(started(["10", "A", "6", "K"]), { type: "ADD_BET", amount: 10, credits: 1000 }), { type: "DEAL", refill: outOfCards });
    expect(unknown.offers).toMatchObject({ insurance: true });
  });

  describe("TAKE_INSURANCE", () => {
    it("books half the bet as a ledger bet (newRound false, not yet deducted, tagged side insurance) and closes the offer", () => {
      const s = run(offered(), { type: "TAKE_INSURANCE" });
      expect(s.hands[0]).toMatchObject({ insurance: 5, bet: 10 });
      expect(s.creditEvents.at(-1)).toMatchObject({ kind: "bet", amount: 5, newRound: false, alreadyDeducted: false, handTag: s.hands[0].tag, side: "insurance" });
      expect(s.pendingBets.at(-1)).toMatchObject({ amount: 5, newRound: false, side: "insurance", handTag: s.hands[0].tag });
      expect(s.betCircle).toBe(10); // the bet circle is the hand's stake only
      expect(s).toMatchObject({ phase: PEEK, offers: { ...OPEN, insurance: false } }); // offers kept while the peek is pending
    });

    it("an odd bet gives a half stake: $5 insures for 2.5", () => {
      const s = run(offered(undefined, {}, 5), { type: "TAKE_INSURANCE" });
      expect(s.hands[0].insurance).toBe(2.5);
      expect(s.creditEvents.at(-1)).toMatchObject({ amount: 2.5 });
    });

    it("is ignored when the balance is below the stake, equal to it is fine", () => {
      const s = offered();
      expect(run(s, { type: "TAKE_INSURANCE", credits: 4.99 })).toBe(s);
      expect(run(s, { type: "TAKE_INSURANCE", credits: 5 }).hands[0].insurance).toBe(5);
    });

    it("is ignored when insurance is not offered (a blackjack's even money, early surrender only) or already taken", () => {
      const evenMoney = offered(["A", "A", "K", "5"]);
      expect(run(evenMoney, { type: "TAKE_INSURANCE" })).toBe(evenMoney);
      const earlyOnly = offered(["10", "K", "6", "5"], { surrender: "early" });
      expect(earlyOnly.offers.insurance).toBe(false);
      expect(run(earlyOnly, { type: "TAKE_INSURANCE" })).toBe(earlyOnly);
      const taken = run(offered(["10", "A", "6", "K", "5"], { surrender: "early" }), { type: "TAKE_INSURANCE" });
      expect(taken.phase).toBe(OFFERS); // early surrender is still open
      expect(run(taken, { type: "TAKE_INSURANCE" })).toBe(taken);
    });
  });

  describe("EVEN_MONEY", () => {
    it("fixes a 1:1 win at once with no credit event, and goes on to the peek", () => {
      const before = offered(["A", "A", "K", "5"]);
      const s = run(before, { type: "EVEN_MONEY" });
      expect(s.hands[0]).toMatchObject({ result: HandResult.WIN, evenMoney: true, status: HandStatus.DONE });
      expect(s.creditEvents).toBe(before.creditEvents);
      expect(s.pendingBets).toBe(before.pendingBets);
      expect(s.phase).toBe(PEEK);
    });

    it("without a peek it goes to the dealer's turn (the hand is finished)", () => {
      const s = run(offered(["A", "A", "K", "5"], { dealerHoleBehaviour: "drawEarly_NoCheck", blackjackPaysImmediately: false }), { type: "EVEN_MONEY" });
      expect(s.phase).toBe(DEALER_TURN);
      expect(s.offers).toBeNull();
    });

    it("is ignored when not offered", () => {
      const insuranceOnly = offered();
      expect(run(insuranceOnly, { type: "EVEN_MONEY" })).toBe(insuranceOnly);
    });
  });

  describe("SURRENDER at the offers", () => {
    const early = (codes = ["10", "K", "6", "A", "5"], settings = {}) => offered(codes, { surrender: "early", insurance: false, ...settings });

    it("fixes the surrender at once, without a credit event, and ends the offers", () => {
      const before = early();
      const s = run(before, { type: "SURRENDER", handIdx: 0 });
      expect(s.hands[0]).toMatchObject({ surrendered: true, result: HandResult.SURRENDER, status: HandStatus.DONE });
      expect(s.creditEvents).toBe(before.creditEvents);
      expect(s.phase).toBe(PEEK);
    });

    it("leaves an open insurance offer open", () => {
      const s = run(offered(["10", "A", "6", "K", "5"], { surrender: "early" }), { type: "SURRENDER", handIdx: 0 });
      expect(s).toMatchObject({ phase: OFFERS, offers: { insurance: true, surrender: false } });
    });

    it("is ignored when no surrender is offered (the late kind is a move on the turn)", () => {
      const lateOnly = offered(["10", "A", "6", "K", "5"]); // insurance offered, surrender late
      expect(run(lateOnly, { type: "SURRENDER", handIdx: 0 })).toBe(lateOnly);
    });
  });

  describe("DECLINE_OFFERS", () => {
    it("closes every open offer, with no credit event: to the peek when it is deferred", () => {
      const before = offered(["10", "A", "6", "K", "5"], { surrender: "early" });
      const s = run(before, { type: "DECLINE_OFFERS" });
      expect(s).toMatchObject({ phase: PEEK, offers: { insurance: false, evenMoney: false, surrender: false, peek: true } });
      expect(s.creditEvents).toBe(before.creditEvents);
    });

    it("to the player's turn when there is no peek", () => {
      const s = run(offered(["10", "A", "6", "K", "5"], { dealerHoleBehaviour: "drawEarly_NoCheck" }), { type: "DECLINE_OFFERS" });
      expect(s).toMatchObject({ phase: PLAYER_TURN, offers: null });
    });

    it("to the dealer's turn when the first hand is already finished (a declined even money, no peek)", () => {
      const s = run(offered(["A", "A", "K", "5"], { dealerHoleBehaviour: "drawEarly_NoCheck", blackjackPaysImmediately: false }), { type: "DECLINE_OFFERS" });
      expect(s).toMatchObject({ phase: DEALER_TURN, offers: null });
      expect(s.hands[0].result).toBe(HandResult.NONE);
    });
  });

  describe("guards: every offer action outside OFFERS leaves the state alone", () => {
    const states = {
      "before the deal": started(["10", "A", "6", "K"]),
      "while dealing": run(started(["10", "A", "6", "K"]), { type: "ADD_BET", amount: 10 }, { type: "DEAL" }),
      "on the player's turn": offered(["10", "6", "9", "K", "5"]),
      "on the dealer's turn": offered(["A", "6", "K", "5", "5"]),
      "at the peek": run(offered(), { type: "DECLINE_OFFERS" }),
    };
    it.each(Object.keys(states))("%s", (name) => {
      const s = states[name];
      for (const type of ["TAKE_INSURANCE", "EVEN_MONEY", "DECLINE_OFFERS"]) expect(run(s, { type })).toBe(s);
      if (name !== "at the peek") expect(run(s, { type: "PEEK" })).toBe(s);
    });

    it("PEEK only runs in the PEEK phase; at OFFERS it does nothing", () => {
      const s = offered();
      expect(run(s, { type: "PEEK" })).toBe(s);
    });

    it("the offer actions do nothing after a refused opening bet emptied the round", () => {
      const s = offered();
      const voided = run(s, { type: "BET_REJECTED", seq: s.pendingBets[0].seq });
      expect(voided.offers).toBeNull();
      for (const type of ["TAKE_INSURANCE", "EVEN_MONEY", "DECLINE_OFFERS", "PEEK"]) expect(run(voided, { type })).toBe(voided);
    });

    it("RESET_GAME clears the offers; START_GAME leaves the live round alone", () => {
      const s = offered();
      expect(run(s, { type: "RESET_GAME", shoe: stackedShoe(["2"]), phase: GamePhases.PRE_DEAL }).offers).toBeNull();
      expect(run(s, { type: "START_GAME", shoe: stackedShoe(["2"]) })).toBe(s);
    });
  });

  describe("PEEK", () => {
    const peeking = (codes, settings = {}) => run(offered(codes, settings), { type: "DECLINE_OFFERS" });

    it("a dealer blackjack: the hole card moves into the dealer's hand, the hand is lost, the dealer's turn follows", () => {
      const s = run(peeking(["10", "A", "6", "K", "5"]), { type: "PEEK" });
      expect(s).toMatchObject({ phase: DEALER_TURN, offers: null });
      expect(s.dealer).toMatchObject({ isBlackjack: true, status: HandStatus.DONE });
      expect(s.dealer.cards).toHaveLength(2);
      expect(s.dealerHole.cards).toEqual([]);
      expect(s.hands[0]).toMatchObject({ result: HandResult.LOSE, status: HandStatus.DONE });
    });

    it("no dealer blackjack: the hole card stays put and the player's turn begins", () => {
      const before = peeking(["10", "A", "6", "5", "5"]);
      const s = run(before, { type: "PEEK" });
      expect(s).toMatchObject({ phase: PLAYER_TURN, offers: null });
      expect(s.dealer.cards).toHaveLength(1);
      expect(s.dealerHole).toEqual(before.dealerHole);
      expect(s.hands[0].status).toBe(HandStatus.PLAYING);
    });

    it("counts the revealed hole card, and only when it is revealed", () => {
      const before = peeking(["10", "A", "6", "K", "5"]);
      expect(run(before, { type: "PEEK" }).runningCount).toBe(before.runningCount - 1); // a king counts -1
      const quiet = peeking(["10", "A", "6", "5", "5"]);
      expect(run(quiet, { type: "PEEK" }).runningCount).toBe(quiet.runningCount); // a hidden 5 is not seen
    });

    it("skips an even-money hand: the dealer blackjack does not push it", () => {
      const s = run(offered(["A", "A", "K", "K"]), { type: "EVEN_MONEY" }, { type: "PEEK" });
      expect(s.dealer.isBlackjack).toBe(true);
      expect(s.hands[0]).toMatchObject({ result: HandResult.WIN, evenMoney: true });
    });

    it("skips a surrendered hand: the half is kept against a dealer blackjack", () => {
      const s = run(offered(["10", "K", "6", "A"], { surrender: "early", insurance: false }), { type: "SURRENDER", handIdx: 0 }, { type: "PEEK" });
      expect(s.dealer.isBlackjack).toBe(true);
      expect(s.hands[0]).toMatchObject({ result: HandResult.SURRENDER, surrendered: true });
      expect(s.phase).toBe(DEALER_TURN);
    });

    it("a player blackjack declined: pushed by a dealer blackjack, paid when there is none", () => {
      expect(run(peeking(["A", "A", "K", "K"]), { type: "PEEK" }).hands[0].result).toBe(HandResult.PUSH);
      const paid = run(peeking(["A", "A", "K", "5"]), { type: "PEEK" });
      expect(paid.hands[0].result).toBe(HandResult.WIN);
      expect(paid.phase).toBe(DEALER_TURN);
    });
  });

  describe("automatic steps", () => {
    it("OFFERS has no automatic step; PEEK has one, named PEEK", () => {
      expect(nextAutoAction({ phase: OFFERS, offers: OPEN })).toBeNull();
      expect(nextAutoAction({ phase: PEEK })).toBe("PEEK");
    });

    it("auto deal waits at OFFERS: nothing is armed, the offers are never declined for the player, no pause is set", () => {
      const table = run(started(["10", "A", "6", "K", "5"]), { type: "SET_SETTING", values: { resetInitialBet: true, autoDeal: true } }, { type: "ADD_BET", amount: 10 });
      const armed = { ...table, autoDealPending: true };
      expect(nextAutoAction(armed)).toBe("DEAL");
      const dealing = run(armed, { type: "DEAL", auto: true });
      expect(dealing.autoDealPending).toBe(false);
      const atOffers = run(dealing, { type: "DEAL_DONE" });
      expect(atOffers.phase).toBe(OFFERS);
      expect(nextAutoAction(atOffers)).toBeNull();
      expect(atOffers).toMatchObject({ autoDealPending: false, autoDealPaused: false });
      expect(run(atOffers, { type: "DEAL", auto: true })).toBe(atOffers);
      expect(run(atOffers, { type: "CANCEL_AUTO_DEAL" })).toBe(atOffers);
    });

    it("after the offers the round runs on its normal automatic steps and auto deal is armed by END_ROUND as usual", () => {
      const table = run(started(["10", "A", "6", "5", "5", "9", "9"]), { type: "SET_SETTING", values: { resetInitialBet: true, autoDeal: true } }, { type: "ADD_BET", amount: 10 }, { type: "DEAL" }, { type: "DEAL_DONE" });
      let s = run(table, { type: "DECLINE_OFFERS" });
      expect(nextAutoAction(s)).toBe("PEEK");
      s = run(s, { type: "PEEK" }, { type: "STAND", handIdx: 0 });
      while (nextAutoAction(s)) s = run(s, { type: nextAutoAction(s) });
      s = confirmBets(s);
      while (nextAutoAction(s) && s.phase !== GamePhases.PRE_DEAL) s = run(s, { type: nextAutoAction(s) });
      expect(s).toMatchObject({ phase: GamePhases.PRE_DEAL, autoDealPending: true, betCircle: 10 });
    });
  });

  it("only an insurance bet carries a side: every other pending bet keeps its exact shape", () => {
    const s = offered(["10", "A", "6", "K"]);
    expect(s.pendingBets).toEqual([{ seq: expect.any(Number), handTag: null, amount: 10, newRound: true }]);
    expect(run(s, { type: "TAKE_INSURANCE" }).pendingBets[1]).toEqual({ seq: expect.any(Number), handTag: s.hands[0].tag, amount: 5, newRound: false, side: "insurance" });
  });
});

describe("splitDeal (#133): the reducer", () => {
  const EIGHTS = ["8", "10", "8", "7"]; // 8-8 against 10-7 (hole 7)
  const table = (cards, rules = {}) => run(started(cards), { type: "SET_SETTING", values: { ...LEGACY_RULES, blackjackPaysImmediately: false, splitDeal: "one", ...rules } },
    { type: "ADD_BET", amount: 10 }, { type: "DEAL" }, { type: "DEAL_DONE" });
  const split = (s) => run(s, { type: "SPLIT", handIdx: s.selectedHandIndex });
  const reached = (cards, rules) => run(split(table(cards, rules)), { type: "STAND", handIdx: 0 }); // hand 0 stands: the turn reaches the waiting hand
  const rank = (h) => h.cards.map((c) => c.rank[0]).join("");

  describe("SPLIT in 'one'", () => {
    it("gives only the first hand its card: the split-off hand holds the moved card, waits, and is not DONE", () => {
      const before = table([...EIGHTS, "3", "K"]);
      const s = split(before);
      expect(s.hands.map(rank)).toEqual(["83", "8"]);
      expect(s.hands[0]).toMatchObject({ total: 11, status: HandStatus.PLAYING });
      expect(s.hands[0].awaitingCard).toBeUndefined();
      expect(s.hands[1]).toMatchObject({ awaitingCard: true, status: HandStatus.PLAYING, result: HandResult.NONE, isBlackjack: false, isBusted: false, total: 8, totals: [8], bet: 10, baseStake: 0 });
      expect(s.hands[1].cards[0].moved).toBe(true);
      expect(s.hands[1].tag).not.toBe(s.hands[0].tag);
      expect(s.shoe).toHaveLength(before.shoe.length - 1); // one card, not two
      expect(s.selectedHandIndex).toBe(0);
      expect(s.phase).toBe(GamePhases.PLAYER_TURN);
      expect(nextAutoAction(s)).toBeNull(); // the player is playing hand 0
      expect(events(s).at(-1)).toEqual(bet(10, false, false)); // the split stake is taken at the split
    });

    it("'both' still deals two cards and nothing waits", () => {
      const before = table([...EIGHTS, "3", "K"], { splitDeal: "both" });
      const s = split(before);
      expect(s.hands.map(rank)).toEqual(["83", "8k"]);
      expect(s.hands.some((h) => h.awaitingCard)).toBe(false);
      expect(s.shoe).toHaveLength(before.shoe.length - 2);
    });

    it("a first hand that finishes at once (A-K 21 from a split ace) hands the turn to the waiting hand", () => {
      const s = split(table(["A", "10", "A", "7", "K", "5"]));
      expect(s.hands.map((h) => h.status)).toEqual([HandStatus.DONE, HandStatus.PLAYING]);
      expect([s.phase, s.selectedHandIndex, nextAutoAction(s)]).toEqual([GamePhases.PLAYER_TURN, 1, "DEAL_SPLIT_CARD"]);
    });
  });

  describe("a hand waiting for its card", () => {
    const waiting = () => reached([...EIGHTS, "3", "K"], { tripleDown: true });

    it("is the selected hand, the phase stays PLAYER_TURN, and the next automatic step is DEAL_SPLIT_CARD", () => {
      const s = waiting();
      expect([s.phase, s.selectedHandIndex, s.hands[1].awaitingCard, nextAutoAction(s)]).toEqual([GamePhases.PLAYER_TURN, 1, true, "DEAL_SPLIT_CARD"]);
    });

    it("the dealer does not play: it is unrevealed, with its one card, and no dealer step is scheduled", () => {
      const s = waiting();
      expect([s.dealerRevealed, s.dealer.cards.length, s.dealerHole.cards.length]).toEqual([false, 1, 1]);
      expect(["DEALER_REVEAL", "DEALER_STEP", "SETTLE"]).not.toContain(nextAutoAction(s));
    });

    it.each(["HIT", "STAND", "DOUBLE", "TRIPLE", "SPLIT", "SURRENDER"])("%s is refused: the state is returned as it was", (type) => {
      const s = waiting();
      expect(run(s, { type, handIdx: 1 })).toBe(s);
    });

    it("an eight waiting alone is not offered a split either, even with every rule on", () => {
      const s = reached([...EIGHTS, "3", "K"], { tripleDown: true, doubleAfterSplit: true, maxSplitHands: 0 });
      expect(run(s, { type: "SPLIT", handIdx: 1 })).toBe(s);
    });

    it("actions on the hand being played are refused while the other waits only because it is not selected", () => {
      const s = split(table([...EIGHTS, "3", "K"]));
      expect(run(s, { type: "HIT", handIdx: 1 })).toBe(s); // the waiting hand is not the selected one
      expect(run(s, { type: "HIT", handIdx: 0 }).hands[0].cards).toHaveLength(3); // the first hand still plays
    });
  });

  describe("DEAL_SPLIT_CARD", () => {
    it("gives the waiting hand the next card and the player then acts on it", () => {
      const s = reached([...EIGHTS, "3", "K", "9"]);
      const before = s.shoe.length;
      const d = run(s, { type: "DEAL_SPLIT_CARD" });
      expect(rank(d.hands[1])).toBe("8k");
      expect(d.hands[1]).toMatchObject({ awaitingCard: false, total: 18, status: HandStatus.PLAYING, isSplit: true });
      expect(d.shoe).toHaveLength(before - 1);
      expect([d.phase, d.selectedHandIndex, nextAutoAction(d)]).toEqual([GamePhases.PLAYER_TURN, 1, null]);
      expect(d.creditEvents).toEqual(s.creditEvents); // no bet: the stake was taken at the split
      expect(run(d, { type: "HIT", handIdx: 1 }).hands[1].cards).toHaveLength(3);
    });

    it("a second DEAL_SPLIT_CARD does nothing: the hand no longer waits", () => {
      const d = run(reached([...EIGHTS, "3", "K", "9"]), { type: "DEAL_SPLIT_CARD" });
      expect(run(d, { type: "DEAL_SPLIT_CARD" })).toBe(d);
    });

    it("is ignored outside the player's turn, and when no hand waits or the selected hand does not exist", () => {
      expect(run(initialGameState, { type: "DEAL_SPLIT_CARD" })).toBe(initialGameState);
      const noWait = table([...EIGHTS, "3"]);
      expect(run(noWait, { type: "DEAL_SPLIT_CARD" })).toBe(noWait);
      const waiting = reached([...EIGHTS, "3", "K"]);
      expect(run({ ...waiting, phase: GamePhases.DEALER_TURN }, { type: "DEAL_SPLIT_CARD" }).hands[1].awaitingCard).toBe(true);
      const nobody = { ...waiting, selectedHandIndex: 9 };
      expect(run(nobody, { type: "DEAL_SPLIT_CARD" })).toBe(nobody);
      expect(nextAutoAction(nobody)).toBeNull();
    });

    it("a split ace that gets its card stands, and with nothing left to play the turn goes to the dealer", () => {
      const aces = split(table(["A", "10", "A", "7", "5", "9"]));
      expect(aces.hands.map((h) => h.status)).toEqual([HandStatus.DONE, HandStatus.PLAYING]);
      const d = run(aces, { type: "DEAL_SPLIT_CARD" });
      expect(d.hands.map((h) => [rank(h), h.status, !!h.awaitingCard])).toEqual([["a5", HandStatus.DONE, false], ["a9", HandStatus.DONE, false]]);
      expect([d.phase, d.selectedHandIndex, nextAutoAction(d)]).toEqual([GamePhases.DEALER_TURN, 0, "DEALER_REVEAL"]);
    });

    it("an ace pair at the hand limit is finished by the late ace, so the turn never rests on a finished hand", () => {
      const s = split(table(["A", "10", "A", "7", "A", "A", "5"], { resplitAces: true, maxSplitHands: 2 }));
      expect(s.hands.map((h) => [rank(h), h.status])).toEqual([["aa", HandStatus.DONE], ["a", HandStatus.PLAYING]]);
      const d = run(s, { type: "DEAL_SPLIT_CARD" });
      expect(d.hands.map((h) => [rank(h), h.status])).toEqual([["aa", HandStatus.DONE], ["aa", HandStatus.DONE]]);
      expect(d.phase).toBe(GamePhases.DEALER_TURN);
    });

    it("an ace pair under the limit stays in play to split again, and its card does not finish the other waiting hands", () => {
      // [A-A][A waiting] -> split the first -> [A-K][A waiting][A waiting]: the dead-ace check must skip both waiting hands.
      const first = split(table(["A", "10", "A", "7", "A", "K", "5", "9"], { resplitAces: true, maxSplitHands: 4 }));
      const second = split(first);
      expect(second.hands.map((h) => [rank(h), h.status, !!h.awaitingCard])).toEqual([["ak", HandStatus.DONE, false], ["a", HandStatus.PLAYING, true], ["a", HandStatus.PLAYING, true]]);
      expect([second.selectedHandIndex, nextAutoAction(second)]).toEqual([1, "DEAL_SPLIT_CARD"]);
      const one = run(second, { type: "DEAL_SPLIT_CARD" });
      expect([one.selectedHandIndex, one.hands[1].status, nextAutoAction(one)]).toEqual([2, HandStatus.DONE, "DEAL_SPLIT_CARD"]); // two waiting hands in a row
      const two = run(one, { type: "DEAL_SPLIT_CARD" });
      expect(two.hands.map(rank)).toEqual(["ak", "a5", "a9"]);
      expect(two.phase).toBe(GamePhases.DEALER_TURN);
    });

    it("blackJackOnSplit is read when the card arrives: on makes K-A a blackjack, off a plain 21", () => {
      const cards = ["K", "9", "K", "8", "5", "A"];
      for (const blackJackOnSplit of [true, false]) {
        const d = run(reached(cards, { blackJackOnSplit }), { type: "DEAL_SPLIT_CARD" });
        expect([d.hands[1].total, d.hands[1].isBlackjack, d.hands[1].status]).toEqual([21, blackJackOnSplit, HandStatus.DONE]);
      }
    });

    it("a refused split bet while the hand waits leaves it waiting; its card is still dealt", () => {
      const s = reached([...EIGHTS, "3", "K"]);
      const tag = s.hands[1].tag;
      const seq = s.pendingBets.find((b) => b.handTag === tag).seq;
      const refused = run(s, { type: "BET_REJECTED", seq });
      expect(refused.hands[1]).toMatchObject({ bet: 0, awaitingCard: true });
      expect(nextAutoAction(refused)).toBe("DEAL_SPLIT_CARD");
      expect(run(refused, { type: "DEAL_SPLIT_CARD" }).hands[1]).toMatchObject({ bet: 0, awaitingCard: false, total: 18 });
    });
  });

  describe("the count and the shoe", () => {
    it("the late card is counted when it is dealt, not before, and exactly once", () => {
      const s = reached([...EIGHTS, "3", "5", "9"]); // 8 8 10 (the 7 hole hidden) then 3: running count so far
      const late = s.hands[1].cards;
      expect(late).toHaveLength(1);
      const d = run(s, { type: "DEAL_SPLIT_CARD" });
      const card = d.hands[1].cards[1];
      expect(s.seenIds).not.toContain(card.id);
      expect(d.seenIds).toContain(card.id);
      expect(d.runningCount).toBe(s.runningCount + card.count); // the 5 counts +1
      expect(d.seenIds).toHaveLength(s.seenIds.length + 1);
      expect(new Set(d.seenIds).size).toBe(d.seenIds.length);
    });

    it("the moved card is counted once at the split (it was seen at the deal)", () => {
      const before = table([...EIGHTS, "3", "5"]);
      const after = split(before);
      expect(after.seenIds).toHaveLength(before.seenIds.length + 1); // only the new first-hand card
    });

    it("an empty shoe is refilled for the late draw, and the count restarts with the card it gave (#238 S4)", () => {
      const s = reached([...EIGHTS, "3"]); // the shoe is now empty
      expect(s.shoe).toHaveLength(0);
      const d = run(s, { type: "DEAL_SPLIT_CARD", refill: () => stackedShoe(["K", "2"]) });
      expect(rank(d.hands[1])).toBe("8k");
      expect(d.shoe.map((c) => c.rank)).toEqual(["2"]);
      expect(d.seenIds).toEqual([d.hands[1].cards[1].id]);
      expect(d.runningCount).toBe(-1);
    });

    it("the cut card is skipped and noted while drawing the late card", () => {
      const cut = { id: "CUT-1", type: "cut" };
      const s = reached([...EIGHTS, "3"]);
      const d = run({ ...s, shoe: [cut, ...stackedShoe(["K"])] }, { type: "DEAL_SPLIT_CARD" });
      expect([rank(d.hands[1]), d.cutCardFound]).toEqual(["8k", true]);
    });

    it("the shoe in the state is never mutated by the draw (StrictMode runs reducers twice)", () => {
      const s = reached([...EIGHTS, "3", "K", "9"]);
      const shoe = [...s.shoe];
      const a = run(s, { type: "DEAL_SPLIT_CARD" });
      const b = run(s, { type: "DEAL_SPLIT_CARD" });
      expect(s.shoe).toEqual(shoe);
      expect(rank(a.hands[1])).toBe(rank(b.hands[1]));
    });
  });

  describe("saved settings and the rule list", () => {
    const splitDealOf = (saved) => sanitizeSettings(saved).splitDeal;

    it("is a table rule (a change deals a new shoe), and a preset sets it", () => {
      expect(RESET_SETTINGS).toContain("splitDeal");
      expect(initialGameState.settings.splitDeal).toBe("one");
      for (const preset of Object.values(RULE_PRESETS)) expect(preset.splitDeal).toBe("one");
    });

    it.each([[1], [2], [3], [4]])("a v: %i object without it gets 'both' (the table paid out that way)", (v) => {
      expect(splitDealOf({ v })).toBe("both");
    });

    it.each([["{}", {}], ["no version", { tripleDown: true }], ["v: 5", { v: 5 }], ["null", null], ["undefined", undefined], ["a future version", { v: 6 }], ["a string version", { v: "1" }]])("%s gets 'one'", (_n, saved) => {
      expect(splitDealOf(saved)).toBe("one");
    });

    it("a value that was saved is kept, in either direction, at any version", () => {
      for (const v of [1, 4, 5]) for (const value of ["one", "both"]) expect(splitDealOf({ v, splitDeal: value })).toBe(value);
    });

    it("a wrong type or an unknown value falls back to the version's default", () => {
      for (const bad of ["x", "", 1, true, null, ["one"]]) {
        expect(splitDealOf({ v: 5, splitDeal: bad })).toBe("one");
        expect(splitDealOf({ v: 4, splitDeal: bad })).toBe("both");
        expect(splitDealOf({ splitDeal: bad })).toBe("one");
      }
    });

    it("LOAD_SETTINGS of an older table between rounds deals the new shoe: splitDeal went from one to both", () => {
      const table0 = gameReducer(initialGameState, { type: "START_GAME", shoe: stackedShoe(["2", "3"]) });
      const loaded = gameReducer(table0, { type: "LOAD_SETTINGS", saved: { v: 4 }, shoe: stackedShoe(["4"]) });
      expect(loaded.settings.splitDeal).toBe("both");
      expect(loaded.shoe).not.toBe(table0.shoe);
      expect(loaded.shoe.map((c) => c.rank)).toEqual(["4"]);
    });

    it("LOAD_SETTINGS of the same value leaves the shoe, and one that arrives mid-round never resets the round", () => {
      const table0 = gameReducer(initialGameState, { type: "START_GAME", shoe: stackedShoe(["2", "3"]) });
      expect(gameReducer(table0, { type: "LOAD_SETTINGS", saved: { v: 5, splitDeal: "one" }, shoe: stackedShoe(["4"]) }).shoe).toBe(table0.shoe);
      const round = reached([...EIGHTS, "3", "K"]);
      const loaded = gameReducer(round, { type: "LOAD_SETTINGS", saved: { v: 5, splitDeal: "both" }, shoe: stackedShoe(["4"]) });
      expect([loaded.phase, loaded.hands, loaded.shoe, loaded.settings.splitDeal]).toEqual([round.phase, round.hands, round.shoe, "both"]);
    });

    it("changing it with a new shoe (as the provider does) mid-round resets the table, so a waiting hand never meets the other rule", () => {
      const round = reached([...EIGHTS, "3", "K"]);
      const reset = run(round, { type: "SET_SETTING", key: "splitDeal", value: "both", shoe: stackedShoe(["2"]) });
      expect([reset.phase, reset.hands, reset.settings.splitDeal]).toEqual([GamePhases.PRE_DEAL, [], "both"]);
    });
  });
});

describe("betHistory and UNDO_BET (#82)", () => {
  const add = (...amounts) => amounts.map((amount) => ({ type: "ADD_BET", amount }));
  const betting = (...amounts) => run(started(["5"]), ...add(...amounts));
  const finishedRound = (settings = {}) => {
    const r = playRound({ cards: ["10", "10", "9", "7"] });
    return { ...r.state, settings: { ...r.state.settings, ...settings } };
  };

  it("starts empty, and ADD_BET pushes each amount in the order it was added", () => {
    expect(initialGameState.betHistory).toEqual([]);
    expect(betting(10, 5, 25).betHistory).toEqual([[10, 0, 0], [5, 0, 0], [25, 0, 0]]);
  });

  it("a refused ADD_BET (too poor, wrong phase) leaves the history alone", () => {
    const s = betting(10);
    expect(run(s, { type: "ADD_BET", amount: 50, credits: 5 }).betHistory).toEqual([[10, 0, 0]]);
    expect(run(initialGameState, { type: "ADD_BET", amount: 5 }).betHistory).toEqual([]);
  });

  it("UNDO_BET takes the last amount off the circle and gives it back locally, one at a time", () => {
    const s = run(betting(10, 5, 25), { type: "UNDO_BET" });
    expect([s.betCircle, s.betHistory]).toEqual([15, [[10, 0, 0], [5, 0, 0]]]);
    expect(events(s)).toEqual([local(-10), local(-5), local(-25), local(25)]);
    const none = run(s, { type: "UNDO_BET" }, { type: "UNDO_BET" });
    expect([none.betCircle, none.betHistory]).toEqual([0, []]);
    expect(events(none).slice(-2)).toEqual([local(5), local(10)]);
  });

  it("UNDO_BET with an empty history, or outside betting, changes nothing", () => {
    const s = started(["5"]);
    expect(run(s, { type: "UNDO_BET" })).toBe(s);
    expect(run(initialGameState, { type: "UNDO_BET" })).toBe(initialGameState);
    const dealtState = dealt(["10", "10", "9", "7"]);
    expect(run({ ...dealtState, betHistory: [10] }, { type: "UNDO_BET" }).betCircle).toBe(dealtState.betCircle); // wrong phase wins over a stale history
    expect(run({ ...dealtState, betHistory: [10] }, { type: "UNDO_BET" })).toEqual({ ...dealtState, betHistory: [10] });
  });

  it("UNDO_BET cancels a pending auto deal, like ADD_BET and CLEAR_BET", () => {
    const AUTO = { resetInitialBet: true, autoDeal: true };
    const armed = run(finishedRound(AUTO), { type: "CONTINUE" }, { type: "END_ROUND" });
    expect(armed.autoDealPending).toBe(true);
    expect(run(armed, { type: "UNDO_BET" })).toMatchObject({ betCircle: 0, betHistory: [], autoDealPending: false });
  });

  it("CLEAR_BET empties the history", () => {
    expect(run(betting(10, 5), { type: "CLEAR_BET" })).toMatchObject({ betCircle: 0, betHistory: [] });
  });

  it("DEAL clears the history, and the ledger still gets one opening bet of the whole circle (undo never reaches it)", () => {
    const s = run(started(["10", "10", "9", "7"]), ...add(25, 10, 5), { type: "UNDO_BET" }, { type: "DEAL" });
    expect(s.betHistory).toEqual([]);
    expect(s.initialBet).toBe(35);
    const ledger = s.creditEvents.filter((e) => e.kind === "bet");
    expect(ledger.map(withoutSeq)).toEqual([bet(35, true, true)]);
    expect(s.pendingBets).toHaveLength(1);
  });

  it("resetTable (a reset, a settings reset) clears the history and refunds the circle", () => {
    const s = betting(10, 5);
    const reset = run(s, { type: "RESET_GAME", shoe: stackedShoe(["5"]), phase: GamePhases.PRE_DEAL });
    expect([reset.betCircle, reset.betHistory]).toEqual([0, []]);
    expect(events(reset).at(-1)).toEqual(local(15));
  });

  it("a voided round (the server refuses the opening bet) clears the history", () => {
    const s = run(started(["10", "10", "9", "7"]), ...add(10, 5), { type: "DEAL" });
    const voided = run({ ...s, betHistory: [10, 5] }, { type: "BET_REJECTED", seq: s.pendingBets[0].seq });
    expect([voided.phase, voided.betCircle, voided.betHistory]).toEqual([GamePhases.PRE_DEAL, 0, []]);
  });

  it("a refused double (not the opening bet) leaves the history alone", () => {
    const s = run(dealt(["5", "10", "6", "7", "10"]), { type: "DOUBLE", handIdx: 0 });
    const refused = run({ ...s, betHistory: [7] }, { type: "BET_REJECTED", seq: s.pendingBets.at(-1).seq });
    expect(refused.betHistory).toEqual([7]);
  });

  it("END_ROUND seeds the history with the initial bet on an auto rebet, and leaves it empty otherwise", () => {
    const rebet = run(finishedRound({ resetInitialBet: true }), { type: "CONTINUE" }, { type: "END_ROUND" });
    expect([rebet.betCircle, rebet.betHistory]).toEqual([10, [[10, 0, 0]]]);
    const off = run(finishedRound(), { type: "CONTINUE" }, { type: "END_ROUND" });
    expect(off.betHistory).toEqual([]);
    const poor = run(finishedRound({ resetInitialBet: true }), { type: "CONTINUE" }, { type: "END_ROUND", credits: 5 });
    expect([poor.betCircle, poor.betHistory]).toEqual([0, []]);
  });

  it("an undone rebet leaves nothing to undo again, and the next ADD_BET starts a fresh history", () => {
    const rebet = run(finishedRound({ resetInitialBet: true }), { type: "CONTINUE" }, { type: "END_ROUND" });
    const undone = run(rebet, { type: "UNDO_BET" });
    expect(undone).toMatchObject({ betCircle: 0, betHistory: [] });
    expect(run(undone, { type: "UNDO_BET" })).toBe(undone);
    expect(run(undone, ...add(5)).betHistory).toEqual([[5, 0, 0]]);
  });
});

describe("SIGN_OUT (#195: nothing on the table follows the player into the next session)", () => {
  // Settings the defaults do not have, so "kept" cannot pass by falling back to initialGameState.
  const custom = (state) => ({ ...state, settings: { ...state.settings, feltTheme: "red", resetInitialBet: true, deckCount: 2 } });
  // Chips in the circle with a Rebet amount: a finished round with the auto rebet, then one more chip.
  const chipsInCircle = () => {
    const done = playRound({ cards: ["10", "10", "9", "7"] }).state;
    return run(custom(done), { type: "CONTINUE" }, { type: "END_ROUND" }, { type: "ADD_BET", amount: 90 });
  };
  const midRound = () => custom(dealt(["10", "10", "9", "7"], 100)); // the opening bet is still unanswered

  it.each([
    ["PRE_DEAL with chips in the circle", chipsInCircle, GamePhases.PRE_DEAL],
    ["mid-round", midRound, GamePhases.PLAYER_TURN],
  ])("from %s: a clean table with no credit event; settings and both counters are kept", (_, build, phase) => {
    const before = build();
    expect(before.phase).toBe(phase);
    expect(before.initialBet).toBeGreaterThan(0);
    expect(Math.min(before.creditSeq, before.shoeSeq)).toBeGreaterThan(0);

    const after = run(before, { type: "SIGN_OUT" });
    expect(after).toEqual({ ...initialGameState, settings: before.settings, creditSeq: before.creditSeq, shoeSeq: before.shoeSeq });
    expect(after).toMatchObject({ phase: GamePhases.NONE, betCircle: 0, betHistory: [], initialBet: 0, pendingBets: [], creditEvents: [], hands: [] });
    expect(after.settings).toBe(before.settings);

    const next = run(after, { type: "START_GAME", shoe: stackedShoe(["5"]) });
    expect(next.creditEvents).toEqual([]); // no refund into the new session
    expect(next.shoeSeq).toBe(before.shoeSeq + 1); // the board plays the new table's shuffle
    // the next bet's seq carries on, so GameProvider (which remembers the last applied seq) does not skip it
    expect(run(next, { type: "ADD_BET", amount: 5 }).creditEvents.map((e) => e.seq)).toEqual([before.creditSeq + 1]);
  });

  it.each(["BET_CONFIRMED", "BET_REJECTED"])("a late %s for the old session's bet changes nothing", (type) => {
    const before = midRound();
    const { seq } = before.pendingBets[0];
    const out = run(before, { type: "SIGN_OUT" });
    expect(run(out, { type, seq })).toBe(out);
    const next = run(out, { type: "START_GAME", shoe: stackedShoe(["10", "10", "9", "7"]) }, { type: "ADD_BET", amount: 10 }, { type: "DEAL" });
    expect(next.pendingBets).toHaveLength(1);
    expect(run(next, { type, seq })).toBe(next); // nor the new session's own pending bet
  });
});

describe("START_GAME only starts a table (#196)", () => {
  const start = { type: "START_GAME", shoe: stackedShoe(["2"]) };

  it.each(Object.values(GamePhases).filter((p) => p !== GamePhases.NONE))("changes nothing in %s", (phase) => {
    const s = { ...dealt(["10", "10", "9", "7"]), phase };
    expect(run(s, start)).toBe(s);
  });

  it("starts a table from NONE, including after RESET_GAME left none", () => {
    const left = run(dealt(["10", "10", "9", "7"]), { type: "RESET_GAME", shoe: stackedShoe(["5"]), phase: GamePhases.NONE });
    const next = run(left, start);
    expect(next).toMatchObject({ phase: GamePhases.PRE_DEAL, hands: [], betCircle: 0 });
    expect(next.shoe).toBe(start.shoe);
  });
});

describe("a refused payout (#196)", () => {
  const TEXT = "The server refused your $20 payout; it was not paid.";
  // A won round on the results screen: 19 against 16, the dealer draws a king and busts.
  const won = () => {
    let s = run(dealt(["10", "10", "9", "6", "K"]), { type: "STAND", handIdx: 0 });
    s = confirmBets(s);
    for (let i = 0; i < 10 && s.phase !== GamePhases.POST_ROUND; i++) s = run(s, { type: nextAutoAction(s) });
    expect(s.phase).toBe(GamePhases.POST_ROUND);
    return s;
  };
  const refused = (s, payout = 20) => run(s, { type: "BET_REJECTED", seq: s.creditEvents.at(-1).seq, payout });
  afterEach(() => setCurrency("USD"));

  it("sets a notice with the amount, takes the payout out of the session and the round's tip, and changes nothing else", () => {
    const s = won();
    expect(s.session).toMatchObject({ rounds: 1, net: 10, wins: 1, losses: 0 });
    expect(refused(s)).toEqual({ ...s, payoutNotice: TEXT, refusedPayout: 20, lastRound: null, session: { ...s.session, net: -10, wins: 0, losses: 1, streak: 0 } });
  });

  it("names the amount in the player's currency, to the cent", () => {
    setCurrency("GBP");
    expect(refused(won(), 12.5).payoutNotice).toBe("The server refused your £12.50 payout; it was not paid.");
  });

  it("says nothing for a refused settle of 0, or for a rejection with no payout and no such bet", () => {
    const s = won();
    expect(refused(s, 0)).toBe(s);
    expect(run(s, { type: "BET_REJECTED", seq: 999 })).toBe(s);
  });

  it("survives CONTINUE, the sweep, Resume, a bet, a table reset, and a Deal that is refused", () => {
    let s = refused(won());
    s = run(s, { type: "CONTINUE" });
    expect(s.payoutNotice).toBe(TEXT);
    s = run(s, { type: "END_ROUND", shoe: stackedShoe(["2"]) });
    expect(s).toMatchObject({ phase: GamePhases.PRE_DEAL, payoutNotice: TEXT });
    for (const action of [{ type: "RESUME_AUTO_DEAL" }, { type: "PAUSE_AUTO_DEAL" }, { type: "DEAL" }, { type: "ADD_BET", amount: 5 }]) {
      expect(run(s, action).payoutNotice, action.type).toBe(TEXT);
    }
    expect(run(s, { type: "RESET_GAME", shoe: stackedShoe(["2"]), phase: GamePhases.NONE }).payoutNotice).toBe(TEXT);
  });

  it("is cleared by the next deal and by sign-out", () => {
    const s = refused(won());
    const ready = run(s, { type: "CONTINUE" }, { type: "END_ROUND", shoe: stackedShoe(["2"]) }, { type: "ADD_BET", amount: 10 });
    expect(run({ ...ready, shoe: stackedShoe(["10", "10", "9", "7"]) }, { type: "DEAL" })).toMatchObject({ phase: GamePhases.DEALING, payoutNotice: null });
    expect(run(s, { type: "SIGN_OUT" }).payoutNotice).toBeNull();
  });
});

describe("a decided round is settled before the table is cleared (#238 S3)", () => {
  // 19 against 16 at the results step, under Vegas rules: the dealer drew a king and bust, and nothing is paid yet.
  const decided = (betting = null) => {
    let s = run(initialGameState, { type: "START_GAME", shoe: stackedShoe(["10", "10", "9", "6", "K"]) });
    s = run(s, { type: "SET_SETTING", values: RULE_PRESETS.Vegas }, { type: "SET_BETTING", plan: betting }, { type: "ADD_BET", amount: 10 }, { type: "DEAL" }, { type: "DEAL_DONE" });
    s = confirmBets(run(s, { type: "STAND", handIdx: 0 }));
    while (s.phase !== GamePhases.RESULTS) s = run(s, { type: nextAutoAction(s) });
    return s;
  };
  const settles = (s) => s.creditEvents.filter((e) => e.kind === "settle");
  const shoe = () => stackedShoe(["2"]);
  const LEAVES = {
    "Home": () => ({ type: "RESET_GAME", shoe: shoe(), phase: GamePhases.NONE }),
    "a saved table rule": () => ({ type: "SET_SETTING", values: RULE_PRESETS.Europe, shoe: shoe() }),
  };

  it.each(Object.keys(LEAVES))("%s during the results pays the win once, and a late results step pays nothing more", (how) => {
    const left = run(decided(), LEAVES[how]());
    expect(settles(left)).toEqual([expect.objectContaining({ amount: 20 })]);
    expect(left).toMatchObject({ hands: [], betCircle: 0, session: { rounds: 1, net: 10, wins: 1, losses: 0 } });
    expect(run(left, { type: "FINISH_RESULTS" })).toBe(left);
  });

  it("the round is filed under the rules it was played by, and the new ones hold after it", () => {
    const left = run(decided(), LEAVES["a saved table rule"]());
    expect(settles(left)[0].round.preset).toBe("Vegas");
    expect(left.settings).toMatchObject(RULE_PRESETS.Europe);
  });

  it("a round already paid is not settled again by leaving, or by a second results step", () => {
    const paid = run(decided(), { type: "FINISH_RESULTS" });
    expect(run(paid, { type: "FINISH_RESULTS" })).toBe(paid);
    for (const leave of Object.values(LEAVES)) {
      const left = run(paid, leave());
      expect(settles(left)).toHaveLength(1);
      expect(left.session).toBe(paid.session);
    }
  });

  it.each(Object.keys(LEAVES))("%s, then the server refuses that payout: the session and the betting step count one lost round", (how) => {
    const plan = PRESETS.find((p) => p.id === "martingale");
    const left = run(decided(plan), LEAVES[how]());
    expect(left.betStep).toBe(0);
    const refused = run(left, { type: "BET_REJECTED", seq: settles(left)[0].seq, payout: 20 });
    expect(refused).toMatchObject({ betStep: 1, refusedPayout: 20, session: { rounds: 1, net: -10, wins: 0, losses: 1 } });
  });

  it("a setting that keeps the table leaves the results step to its timer", () => {
    const s = run(decided(), { type: "SET_SETTING", key: "strategyHelp", value: "coach" });
    expect(s.phase).toBe(GamePhases.RESULTS);
    expect(settles(s)).toEqual([]);
  });
});

describe("an earlier round's late refusal never replaces this round's verdict (#196)", () => {
  const TEXT = "The server refused your $20 payout; it was not paid.";
  const late = { type: "BET_REJECTED", seq: 999, payout: 20 }; // the earlier round's settle: in no pendingBets
  const playing = () => confirmBets(dealt(["10", "10", "9", "7"]));
  // Stand, then every automatic step up to `phase`.
  const to = (s, phase) => {
    let next = s.phase === GamePhases.PLAYER_TURN ? run(s, { type: "STAND", handIdx: 0 }) : s;
    for (let i = 0; i < 10 && next.phase !== phase; i++) next = run(next, { type: nextAutoAction(next) });
    expect(next.phase).toBe(phase);
    return next;
  };

  it("one that arrives during play is marked old at SETTLE, and lasts through the results to the next betting step", () => {
    const during = run(playing(), late);
    expect(during).toMatchObject({ payoutNotice: TEXT, payoutNoticeOld: false }); // shown during play
    let s = to(during, GamePhases.RESULTS);
    expect(s).toMatchObject({ payoutNotice: TEXT, payoutNoticeOld: true });
    s = to(s, GamePhases.POST_ROUND);
    expect(s.payoutNoticeOld).toBe(true);
    s = run(s, { type: "CONTINUE" }, { type: "END_ROUND", shoe: stackedShoe(["2"]) });
    expect(s).toMatchObject({ phase: GamePhases.PRE_DEAL, payoutNotice: TEXT });
  });

  it("with no refusal at SETTLE nothing is old, and this round's own refusal is not old either", () => {
    const s = to(playing(), GamePhases.POST_ROUND);
    expect(s).toMatchObject({ payoutNotice: null, payoutNoticeOld: false });
    expect(run(s, late)).toMatchObject({ payoutNotice: TEXT, payoutNoticeOld: false });
  });

  it("this round's own refusal replaces an old one and is not old", () => {
    const s = to(run(playing(), { ...late, payout: 5 }), GamePhases.POST_ROUND);
    expect(s.payoutNoticeOld).toBe(true);
    expect(run(s, late)).toMatchObject({ payoutNotice: TEXT, payoutNoticeOld: false });
  });

  it("the next deal and sign-out clear the mark with the notice", () => {
    const old = to(run(playing(), late), GamePhases.POST_ROUND);
    const ready = run(old, { type: "CONTINUE" }, { type: "END_ROUND", shoe: stackedShoe(["2"]) }, { type: "ADD_BET", amount: 10 });
    expect(ready.payoutNoticeOld).toBe(true);
    expect(run({ ...ready, shoe: stackedShoe(["10", "10", "9", "7"]) }, { type: "DEAL" })).toMatchObject({ payoutNotice: null, payoutNoticeOld: false });
    expect(run(old, { type: "SIGN_OUT" })).toMatchObject({ payoutNotice: null, payoutNoticeOld: false });
  });
});

describe("the newest message wins the line (#196)", () => {
  const PAYOUT = "The server refused your $20 payout; it was not paid.";
  const late = { type: "BET_REJECTED", seq: 999, payout: 20 };

  it("a fresh payout refusal clears an earlier bet notice", () => {
    const s = dealt(["5", "10", "6", "7", "K"]);
    const doubled = run(confirmBets(s), { type: "DOUBLE", handIdx: 0 });
    const refusedDouble = run(doubled, { type: "BET_REJECTED", seq: doubled.pendingBets[0].seq });
    expect(refusedDouble.notice).toBe("The server refused $10 of your stake; that hand plays for less.");
    expect(run(refusedDouble, late)).toMatchObject({ notice: null, payoutNotice: PAYOUT });
  });

  it("a settle of 0 that is refused leaves the bet notice alone", () => {
    const s = { ...dealt(["10", "10", "9", "7"]), notice: "a bet notice" };
    expect(run(s, { ...late, payout: 0 })).toBe(s);
  });

  it("an old payout notice, then a refused opening bet: one line says both (#207)", () => {
    const s = run(dealt(["10", "10", "9", "7"]), late);
    const voided = run(s, { type: "BET_REJECTED", seq: s.pendingBets[0].seq });
    expect(voided).toMatchObject({ phase: GamePhases.PRE_DEAL, payoutNotice: PAYOUT, notice: "$20 payout refused, not paid. New bet refused: round cancelled." });
  });

  describe("END_ROUND with a rebet auto deal cannot afford", () => {
    const broke = (payoutNotice) => run({ ...dealt(["10", "10", "9", "7"]), phase: GamePhases.END_ROUND, payoutNotice, refusedPayout: payoutNotice ? 20 : 0,
      settings: { ...initialGameState.settings, resetInitialBet: true, autoDeal: true } }, { type: "END_ROUND", credits: 0, shoe: stackedShoe(["2"]) });

    it("says both over a refused payout, and still pauses (#207)", () => {
      expect(broke(PAYOUT)).toMatchObject({ notice: "$20 payout refused, not paid. Can't rebet $10: auto deal paused.", payoutNotice: PAYOUT, autoDealPaused: true, autoDealPending: false, betCircle: 0 });
    });

    it("says so when no payout was refused", () => {
      expect(broke(null)).toMatchObject({ notice: "Not enough credits to rebet $10: auto deal paused", autoDealPaused: true });
    });
  });
});

describe("a refused payout beside another notice (#207)", () => {
  const late = { type: "BET_REJECTED", seq: 999, payout: 20 };
  const PAYOUT = "The server refused your $20 payout; it was not paid.";
  const CANCELLED = "The server refused your bet, so the round was cancelled.";
  const BOTH = "$20 payout refused, not paid. Can't rebet $10: auto deal paused.";
  const BROKE = "Not enough credits to rebet $10: auto deal paused";
  const auto = { ...initialGameState.settings, resetInitialBet: true, autoDeal: true };
  const ended = () => ({ ...dealt(["10", "10", "9", "7"]), phase: GamePhases.END_ROUND, settings: auto });
  const endBroke = { type: "END_ROUND", credits: 0, shoe: stackedShoe(["2"]) };
  const refuseOpening = (s) => run(s, { type: "BET_REJECTED", seq: s.pendingBets.at(-1).seq });
  // A $5 chip and a deal, from a betting step.
  const dealAgain = (s) => run({ ...s, pendingBets: [], shoe: stackedShoe(["10", "10", "9", "7"]) }, { type: "ADD_BET", amount: 5 }, { type: "DEAL" });
  afterEach(() => setCurrency("USD"));

  it("a refused opening bet with no refused payout keeps the old wording", () => {
    expect(refuseOpening(dealt(["10", "10", "9", "7"])).notice).toBe(CANCELLED);
  });

  it("the combined cancel line clears with the next deal, and that round's refused bet reads as usual", () => {
    const voided = refuseOpening(run(dealt(["10", "10", "9", "7"]), late));
    expect(voided.notice).toBe("$20 payout refused, not paid. New bet refused: round cancelled.");
    const next = dealAgain(voided);
    expect(next).toMatchObject({ phase: GamePhases.DEALING, notice: null, payoutNotice: null, refusedPayout: 0 });
    expect(refuseOpening(next).notice).toBe(CANCELLED);
  });

  it("both amounts are in the player's currency, to the cent", () => {
    setCurrency("GBP");
    const s = run(ended(), endBroke, { ...late, payout: 1234567.5 });
    expect(s.notice).toBe("£1,234,567.50 payout refused, not paid. Can't rebet £10: auto deal paused.");
  });

  it("refusal first, then the unaffordable rebet: one line says both", () => {
    expect(run(ended(), late, endBroke)).toMatchObject({ notice: BOTH, payoutNotice: PAYOUT, autoDealPaused: true });
  });

  it("unaffordable rebet first, then the refusal: the same line", () => {
    const paused = run(ended(), endBroke);
    expect(paused).toMatchObject({ notice: BROKE, autoDealBroke: true });
    expect(run(paused, late)).toMatchObject({ notice: BOTH, payoutNotice: PAYOUT, payoutNoticeOld: false, autoDealPaused: true });
  });

  it("a chip bet in between does not lose the reason", () => {
    expect(run(ended(), endBroke, { type: "ADD_BET", amount: 5 }, late).notice).toBe(BOTH);
  });

  it("after Resume the line is clear, and a later refusal does not bring the pause reason back", () => {
    const resumed = run(ended(), endBroke, { type: "RESUME_AUTO_DEAL" });
    expect(resumed).toMatchObject({ notice: null, autoDealBroke: false, autoDealPaused: false });
    expect(run(resumed, late)).toMatchObject({ notice: null, payoutNotice: PAYOUT });
  });

  it.each([
    ["a deal", dealAgain],
    ["a table reset", (s) => run(s, { type: "RESET_GAME", shoe: stackedShoe(["2"]), phase: GamePhases.PRE_DEAL })],
    ["a rule change (new shoe)", (s) => run(s, { type: "SET_SETTING", key: "deckCount", value: 2, shoe: stackedShoe(["2"]) })],
    ["a sign-out", (s) => run(s, { type: "SIGN_OUT" })],
    ["turning auto deal off", (s) => run(s, { type: "SET_SETTING", key: "autoDeal", value: false })],
    ["turning auto deal on again", (s) => run(s, { type: "SET_SETTING", key: "autoDeal", value: true })],
  ])("%s forgets the unaffordable rebet", (_, step) => {
    const after = step(run(ended(), endBroke));
    expect(after.autoDealBroke).toBe(false);
    expect(run(after, late).notice).toBeNull();
  });

  it("a change to another setting keeps it", () => {
    const s = run(ended(), endBroke, { type: "SET_SETTING", key: "showTotals", value: false });
    expect(run(s, late).notice).toBe(BOTH);
  });

  it("a round that ends with an affordable rebet is not marked broke", () => {
    expect(run(ended(), { ...endBroke, credits: 1000 })).toMatchObject({ autoDealBroke: false, notice: null });
  });
});

describe("a refill in the middle of a round, with real shoes (#197)", () => {
  // Player 2h 3d, dealer 10s and a hidden 9c empty the old shoe. The first hit refills (4c); the second draws another 2h from the new shoe.
  const hitTwice = () => {
    const shoe = realCards(["2", "hearts"], ["10", "spades"], ["3", "diamonds"], ["9", "clubs"]);
    const s = run(initialGameState, { type: "START_GAME", shoe }, { type: "ADD_BET", amount: 10 }, { type: "DEAL" }, { type: "DEAL_DONE" });
    return run(s, { type: "HIT", handIdx: 0, refill: () => realCards(["4", "clubs"], ["2", "hearts"]) }, { type: "HIT", handIdx: 0 });
  };

  it("a face on the table can come again, but no two cards on the table share an id", () => {
    const s = hitTwice();
    expect(s.hands[0].cards.map((c) => `${c.rank} ${c.suit}`)).toEqual(["2 hearts", "3 diamonds", "4 clubs", "2 hearts"]);
    const ids = [...s.hands[0].cards, ...s.dealer.cards, ...s.dealerHole.cards].map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("the running count is the new shoe's alone (#238 S4): the repeated face counts, the old shoe's cards never do, turned later included", () => {
    const s = hitTwice();
    expect([s.runningCount, s.seenValues]).toEqual([2, [4, 2]]); // 4 +1, 2 +1; not the 2, 3 and 10 of the shoe before
    const revealed = run(s, { type: "STAND", handIdx: 0 }, { type: "DEALER_REVEAL" });
    expect(revealed.dealer.cards).toHaveLength(2);
    expect([revealed.runningCount, revealed.seenValues]).toEqual([2, [4, 2]]); // the old shoe's hole 9
  });

  it("a double face down when the shoe runs out is not counted when it turns; one drawn from the new shoe is", () => {
    const doubled = (extra, refill) => {
      const shoe = realCards(["6", "hearts"], ["10", "spades"], ["5", "diamonds"], ["2", "clubs"], ...extra);
      const s = run(initialGameState, { type: "START_GAME", shoe }, { type: "SET_SETTING", key: "doubleFaceDown", value: true }, { type: "ADD_BET", amount: 10 }, { type: "DEAL" }, { type: "DEAL_DONE" });
      let d = confirmBets(run(s, { type: "DOUBLE", handIdx: 0, refill }));
      const step = (type) => { d = run(d, { type, refill }); };
      while (nextAutoAction(d) !== "REVEAL_HIDDEN") step(nextAutoAction(d));
      step("REVEAL_HIDDEN");
      return d;
    };
    const fresh = () => realCards(["4", "clubs"], ["8", "hearts"], ["king", "hearts"], ["king", "clubs"]);
    const old = doubled([["ace", "hearts"]], fresh); // the ace empties the shoe; the dealer's 12 draws from the new one
    expect(old.seenValues).toEqual(old.dealer.cards.slice(2).map((c) => c.value));
    const drawn = doubled([], fresh); // the double itself is the refill's 4
    expect(drawn.seenValues).toEqual([...drawn.dealer.cards.slice(2).map((c) => c.value), 4]);
  });

  // A whole shoe's counts add up to 0, so at any moment the count is what is left in it, and face down from it, turned round.
  it("over many rounds dealt to the last card, the count and the odds' cards always match the shoe they come from", () => {
    const rng = mulberry32(238);
    let refills = 0;
    let ids;
    const refill = () => { refills++; const shoe = createShoe(1, false, rng); ids = new Set(shoe.map((c) => c.id)); return shoe; };
    let s = run(initialGameState, { type: "START_GAME", shoe: refill() }, { type: "SET_SETTING", values: { deckCount: 1, handSpots: 3, doubleFaceDown: true, includeCutCard: false } });
    const check = () => {
      const down = [...s.hands.flatMap((h) => h.hiddenCards), ...s.dealerHole.cards].filter((c) => ids.has(c.id));
      const unseen = [...s.shoe, ...down];
      expect(s.runningCount).toBe(-unseen.reduce((sum, c) => sum + c.count, 0) || 0);
      const values = Array(10).fill(0);
      for (const c of unseen) values[c.value - 2]++;
      expect(composition(1, s.seenValues)).toEqual(values);
    };
    for (let round = 0; round < 60; round++) {
      s = run(s, { type: "ADD_BET", spots: [10, 10, 10] }, { type: "DEAL", refill });
      for (let guard = 0; s.phase !== GamePhases.PRE_DEAL && guard < 200; guard++) {
        s = confirmBets(s);
        check();
        const move = ["HIT", "STAND", "DOUBLE", "SPLIT"][Math.floor(rng() * 4)];
        const auto = nextAutoAction(s) ?? (s.phase === GamePhases.OFFERS ? "DECLINE_OFFERS" : s.phase === GamePhases.POST_ROUND ? "CONTINUE" : null);
        s = run(s, { type: auto ?? move, handIdx: s.selectedHandIndex, refill });
      }
      check();
    }
    expect(refills).toBeGreaterThan(10);
  });
});

describe("multi-hand (#59): betting spots, rebet and the handSpots setting", () => {
  const { PRE_DEAL, DEALING, PLAYER_TURN } = GamePhases;
  const set = (key, value) => ({ type: "SET_SETTING", key, value });
  const chip = (amount, spot) => ({ type: "ADD_BET", amount, spot });
  // A table with 3 spots offered and the given chips down.
  const table = (amounts = [], cards = ["5"]) => run(started(cards), set("handSpots", 3), ...amounts.map((a, i) => chip(a, i)).filter((a) => a.amount > 0));
  const added = (before, after) => events(after).slice(before.creditEvents.length);
  const money = (s) => [s.betSpots, s.betCircle, s.betHistory];
  // The sum the shown balance moved by since the table started (local chip moves only).
  const localSum = (s) => s.creditEvents.filter((e) => e.kind === "local").reduce((sum, e) => sum + e.amount, 0);

  describe("ADD_BET (criterion 8)", () => {
    it("starts with three empty spots and one offered", () => {
      expect([initialGameState.settings.handSpots, initialGameState.betSpots, initialGameState.initialSpots]).toEqual([1, [0, 0, 0], [0, 0, 0]]);
      expect(SETTING_RANGES.handSpots).toEqual([1, 3]);
      expect(RESET_SETTINGS).not.toContain("handSpots");
      expect(Object.values(RULE_PRESETS).some((p) => "handSpots" in p)).toBe(false);
    });

    it("a chip goes on the spot named, spot 1 when none is named; betCircle is the total", () => {
      const s = run(table(), { type: "ADD_BET", amount: 5 }, chip(10, 2), chip(25, 1), chip(1, 2));
      expect(money(s)).toEqual([[5, 25, 11], 41, [[5, 0, 0], [0, 0, 10], [0, 25, 0], [0, 0, 1]]]);
      expect(events(s)).toEqual([local(-5), local(-10), local(-25), local(-1)]);
    });

    it.each([[1, 1], [1, 2], [2, 2], [3, 3], [3, -1]])("with %i spot(s) offered a chip on spot index %i is ignored", (handSpots, spot) => {
      const s = run(started(["5"]), set("handSpots", handSpots));
      expect(run(s, chip(10, spot))).toBe(s);
    });

    it("{ spots } adds an amount per spot as one history entry and one local event", () => {
      const before = table([5]);
      const s = run(before, { type: "ADD_BET", spots: [10, 0, 20] });
      expect(money(s)).toEqual([[15, 0, 20], 35, [[5, 0, 0], [10, 0, 20]]]);
      expect(added(before, s)).toEqual([local(-30)]);
      expect(s.pendingBets).toEqual([]); // the ledger sees nothing before the deal
    });

    it("{ spots } drops the spots that are not offered, and a short array is padded", () => {
      const two = run(started(["5"]), set("handSpots", 2));
      expect(money(run(two, { type: "ADD_BET", spots: [10, 20, 30] }))).toEqual([[10, 20, 0], 30, [[10, 20, 0]]]);
      expect(money(run(two, { type: "ADD_BET", spots: [10] }))).toEqual([[10, 0, 0], 10, [[10, 0, 0]]]);
    });

    it.each([[{ spots: [0, 0, 0] }], [{ spots: [] }], [{ amount: 0 }], [{ amount: -5, spot: 1 }], [{ amount: NaN }], [{}]])("%o adds nothing at all", (extra) => {
      const s = table([5]);
      expect(run(s, { type: "ADD_BET", ...extra })).toBe(s);
    });

    it("only spots that are not offered: a zero sum, so nothing", () => {
      const s = run(started(["5"]), set("handSpots", 1));
      expect(run(s, { type: "ADD_BET", spots: [0, 10, 10] })).toBe(s);
    });

    it("the balance must cover the whole sum, not each spot", () => {
      const s = table();
      expect(run(s, { type: "ADD_BET", spots: [10, 10, 10], credits: 29.99 })).toBe(s);
      expect(run(s, { type: "ADD_BET", spots: [10, 10, 10], credits: 30 }).betSpots).toEqual([10, 10, 10]);
    });

    it("the totals are kept to the cent", () => {
      const s = table([0.1, 0.2]);
      expect(s.betCircle).toBe(0.3);
      expect(run(s, { type: "UNDO_BET" }).betSpots).toEqual([0.1, 0, 0]);
      expect(run(s, { type: "ADD_BET", spots: [0.2, 0.1, 0] }).betSpots).toEqual([0.3, 0.3, 0]);
    });

    it("never mutates the earlier state's spots", () => {
      const s = table([5, 10]);
      run(s, chip(1, 0), { type: "UNDO_BET" }, { type: "CLEAR_BET" });
      expect(s.betSpots).toEqual([5, 10, 0]);
      expect(initialGameState.betSpots).toEqual([0, 0, 0]);
      expect(run(s, { type: "CLEAR_BET" }, chip(7, 1)).betSpots).toEqual([0, 7, 0]);
      expect(table().betSpots).toEqual([0, 0, 0]);
    });
  });

  describe("Undo and Clear", () => {
    it("UNDO_BET takes the last addition off the spot (or spots) it went to", () => {
      let s = run(table([5]), chip(10, 2), { type: "ADD_BET", spots: [5, 0, 10] }, chip(25, 1));
      const seen = [money(s).slice(0, 2)];
      while (s.betHistory.length) { s = run(s, { type: "UNDO_BET" }); seen.push(money(s).slice(0, 2)); }
      expect(seen).toEqual([[[10, 25, 20], 55], [[10, 0, 20], 30], [[5, 0, 10], 15], [[5, 0, 0], 5], [[0, 0, 0], 0]]);
      expect(localSum(s)).toBe(0);
      expect(events(s).slice(-3)).toEqual([local(15), local(10), local(5)]);
    });

    it("CLEAR_BET empties every spot and gives the whole sum back once", () => {
      const before = table([5, 10, 25]);
      const s = run(before, { type: "CLEAR_BET" });
      expect(money(s)).toEqual([[0, 0, 0], 0, []]);
      expect(added(before, s)).toEqual([local(40)]);
    });

    it("a reset refunds the sum once and empties every spot", () => {
      const before = table([5, 0, 25]);
      const s = run(before, { type: "RESET_GAME", shoe: stackedShoe(["5"]), phase: PRE_DEAL });
      expect(money(s)).toEqual([[0, 0, 0], 0, []]);
      expect(added(before, s)).toEqual([local(30)]);
    });
  });

  describe("the deal", () => {
    it("records the spots dealt, empties the spots, keeps the total in the circle and tags hands in table order", () => {
      const before = table([10, 0, 20], ["10", "10", "9", "9", "8", "7"]);
      const s = run(before, { type: "DEAL" });
      expect(s).toMatchObject({ phase: DEALING, betSpots: [0, 0, 0], initialSpots: [10, 0, 20], betCircle: 30, initialBet: 30, betHistory: [] });
      expect(s.hands.map((h) => [h.spot, h.tag, h.bet])).toEqual([[0, before.nextHandTag, 10], [2, before.nextHandTag + 1, 20]]);
      expect(s.nextHandTag).toBe(before.nextHandTag + 2);
      expect(s.seenIds).toHaveLength(5); // both hands and the up card; never the hole card
      expect(s.runningCount).toBe([...s.hands.flatMap((h) => h.cards), ...s.dealer.cards].reduce((n, c) => n + c.count, 0));
    });

    it("a refused double on the second spot lowers that hand only, and the circle with it", () => {
      const s = run(table([10, 10], ["10", "5", "10", "7", "6", "7", "9"]), { type: "DEAL" });
      const playing = run(confirmBets(s), { type: "DEAL_DONE" }, { type: "STAND", handIdx: 0 }, { type: "DOUBLE", handIdx: 1 });
      const refused = run(playing, { type: "BET_REJECTED", seq: playing.pendingBets.at(-1).seq });
      expect([refused.hands.map((h) => h.bet), refused.betCircle]).toEqual([[10, 10], 20]);
      expect(refused.notice).toBe("The server refused $10 of your stake; that hand plays for less.");
    });

    it("splitting asks for the balance of that hand's stake only, and counts hands of that spot only", () => {
      const s = run(table([10, 25], ["8", "8", "10", "8", "8", "7", "3", "4", "5"]), set("maxSplitHands", 2), { type: "DEAL" });
      const playing = run(confirmBets(s), { type: "DEAL_DONE" }, { type: "SPLIT", handIdx: 0 });
      expect(playing.hands.map((h) => h.spot)).toEqual([0, 0, 1]);
      const second = run(playing, { type: "STAND", handIdx: 0 }, { type: "DEAL_SPLIT_CARD" }, { type: "STAND", handIdx: 1 });
      expect([second.phase, second.selectedHandIndex]).toEqual([PLAYER_TURN, 2]);
      expect(run(second, { type: "SPLIT", handIdx: 2, credits: 24 })).toBe(second);
      const split = run(second, { type: "SPLIT", handIdx: 2, credits: 25 });
      expect(split.hands.map((h) => [h.spot, h.bet])).toEqual([[0, 10], [0, 10], [1, 25], [1, 25]]);
    });
  });

  describe("rebet (criterion 8)", () => {
    // A finished 3-spot round: every spot stood. amounts are the bets.
    const finished = (settings = {}, amounts = [10, 20, 30]) => {
      const r = playRound({ bets: amounts, cards: ["10", "10", "10", "10", "9", "9", "9", "7"] });
      return { ...r.state, settings: { ...r.state.settings, ...settings } };
    };
    const end = (s, credits = 1000) => run(s, { type: "CONTINUE" }, { type: "END_ROUND", credits });
    const AUTO = { resetInitialBet: true, autoDeal: true };

    it("puts each spot's last-dealt bet back as one addition", () => {
      const before = finished({ resetInitialBet: true });
      const s = end(before);
      expect(money(s)).toEqual([[10, 20, 30], 60, [[10, 20, 30]]]);
      expect(events(s).at(-1)).toEqual(local(-60));
      expect(money(run(s, { type: "UNDO_BET" }))).toEqual([[0, 0, 0], 0, []]);
    });

    it("keeps an empty middle spot empty", () => {
      const r = playRound({ bets: [10, 0, 30], cards: ["10", "10", "10", "9", "9", "7"] });
      const s = end({ ...r.state, settings: { ...r.state.settings, resetInitialBet: true } });
      expect(money(s)).toEqual([[10, 0, 30], 40, [[10, 0, 30]]]);
    });

    it("all or nothing: one cent short of the sum places no chip on any spot", () => {
      const before = finished({ resetInitialBet: true });
      const s = end(before, 59.99);
      expect(money(s)).toEqual([[0, 0, 0], 0, []]);
      expect(s.creditEvents).toEqual(before.creditEvents);
      expect(s.notice).toBeNull(); // auto deal off: no notice, as before
      expect(end(before, 60).betSpots).toEqual([10, 20, 30]);
    });

    it("auto deal unaffordable: the notice names the sum and it pauses", () => {
      const s = end(finished(AUTO), 59);
      expect(s).toMatchObject({ betCircle: 0, betSpots: [0, 0, 0], autoDealPending: false, autoDealPaused: true, autoDealBroke: true, notice: "Not enough credits to rebet $60: auto deal paused" });
    });

    it("a refused payout then the unaffordable rebet: one line with the sum", () => {
      const refused = run(finished(AUTO), { type: "BET_REJECTED", seq: 999, payout: 120 });
      expect(end(refused, 59).notice).toBe("$120 payout refused, not paid. Can't rebet $60: auto deal paused.");
    });

    it("the unaffordable rebet then a refused payout: the same line", () => {
      const broke = end(finished(AUTO), 59);
      expect(run(broke, { type: "BET_REJECTED", seq: 999, payout: 120 }).notice).toBe("$120 payout refused, not paid. Can't rebet $60: auto deal paused.");
    });

    it("auto deal rebets every spot and the automatic DEAL deals them all", () => {
      const armed = end(finished(AUTO));
      expect(armed).toMatchObject({ autoDealPending: true, betSpots: [10, 20, 30] });
      expect(nextAutoAction(armed)).toBe("DEAL");
      const dealt = run(armed, { type: "DEAL", auto: true, shoe: undefined, refill: () => stackedShoe(["10", "10", "10", "10", "9", "9", "9", "7"]) });
      expect(dealt.hands.map((h) => [h.spot, h.bet])).toEqual([[0, 10], [1, 20], [2, 30]]);
      expect(events(dealt).slice(-3).map((e) => [e.amount, e.newRound, e.side])).toEqual([[10, true, undefined], [20, false, "spot"], [30, false, "spot"]]);
    });

    it("Resume re-arms with chips left on any spot after the setting dropped one", () => {
      const s = run(end(finished(AUTO)), set("handSpots", 2));
      expect(s.autoDealPending).toBe(false);
      expect(run(s, { type: "PAUSE_AUTO_DEAL" }, { type: "RESUME_AUTO_DEAL" }).autoDealPending).toBe(true);
    });

    it("a cut card at the end of the round still puts every spot back, on the new shoe", () => {
      const s = run({ ...finished({ resetInitialBet: true }), cutCardFound: true }, { type: "CONTINUE" }, { type: "END_ROUND", shoe: stackedShoe(["5"]) });
      expect([s.betSpots, s.betCircle, s.seenIds, s.cutCardFound]).toEqual([[10, 20, 30], 60, [], false]);
    });

    it("an initialBet with no per-spot record rebets it on spot 1", () => {
      const s = end({ ...finished({ resetInitialBet: true }), initialSpots: [0, 0, 0], initialBet: 15 });
      expect(money(s)).toEqual([[15, 0, 0], 15, [[15, 0, 0]]]);
    });
  });

  describe("handSpots lowered before the deal (criterion 9)", () => {
    const WAYS = [
      ["SET_SETTING", (values) => ({ type: "SET_SETTING", values })],
      ["LOAD_SETTINGS", (values, s) => ({ type: "LOAD_SETTINGS", saved: { ...s.settings, v: SETTINGS_VERSION, ...values }, shoe: stackedShoe(["5"]) })],
    ];

    describe.each(WAYS)("by %s", (name, change) => {
      it("refunds the removed spots' chips once, keeps the others, empties the history and cancels a pending deal", () => {
        const before = { ...table([10, 20, 30]), autoDealPending: true, settings: { ...table().settings, resetInitialBet: true, autoDeal: true } };
        const s = run(before, change({ handSpots: 1 }, before));
        expect(s.settings.handSpots).toBe(1);
        expect(money(s)).toEqual([[10, 0, 0], 10, []]);
        expect(added(before, s)).toEqual([local(50)]);
        expect(s.autoDealPending).toBe(false);
        expect(s.shoe).toBe(before.shoe); // no new shoe
      });

      it("removed spots empty: nothing refunded, the history and a pending deal are kept", () => {
        const base = table([10, 20]);
        const before = { ...base, autoDealPending: true, settings: { ...base.settings, resetInitialBet: true, autoDeal: true } };
        const s = run(before, change({ handSpots: 2 }, before));
        expect(money(s)).toEqual([[10, 20, 0], 30, [[10, 0, 0], [0, 20, 0]]]);
        expect(s.creditEvents).toBe(before.creditEvents);
        expect(s.autoDealPending).toBe(true);
      });

      it("together with a table rule (a new shoe): every chip goes back exactly once", () => {
        const before = table([10, 20, 30]);
        const action = change({ handSpots: 1, deckCount: 2 }, before);
        const s = run(before, name === "SET_SETTING" ? { ...action, shoe: stackedShoe(["5"]) } : action);
        expect(money(s)).toEqual([[0, 0, 0], 0, []]);
        expect(added(before, s)).toEqual([local(50), local(10)]);
        expect(localSum(s)).toBe(0);
        expect(s.shoe).not.toBe(before.shoe);
      });

      it("with chips only on removed spots: refunded once even with a new shoe", () => {
        const before = table([0, 20, 30]);
        const action = change({ handSpots: 1, deckCount: 2 }, before);
        const s = run(before, name === "SET_SETTING" ? { ...action, shoe: stackedShoe(["5"]) } : action);
        expect(added(before, s)).toEqual([local(50)]);
        expect(localSum(s)).toBe(0);
      });

      it("raising it moves no chip", () => {
        const before = run(started(["5"]), chip(10, 0));
        const s = run(before, change({ handSpots: 3 }, before));
        expect(money(s)).toEqual(money(before));
        expect(s.creditEvents).toBe(before.creditEvents);
      });
    });
  });

  describe("handSpots changed during a round (criterion 9)", () => {
    const midRound = (settings = {}, amounts = [10, 20, 30]) => {
      const s = run(table(amounts, ["10", "10", "10", "10", "9", "9", "9", "7"]), ...Object.entries(settings).map(([k, v]) => set(k, v)), { type: "DEAL" });
      return run(confirmBets(s), { type: "DEAL_DONE" });
    };
    const finish = (s) => {
      let out = s;
      while (out.phase === PLAYER_TURN) out = run(out, { type: "STAND", handIdx: out.selectedHandIndex });
      while (nextAutoAction(out) && out.phase !== GamePhases.POST_ROUND) out = run(out, { type: nextAutoAction(out) });
      return out;
    };

    it.each(["SET_SETTING", "LOAD_SETTINGS"])("%s leaves the dealt hands and the money alone", (type) => {
      const before = midRound();
      const s = run(before, type === "SET_SETTING" ? set("handSpots", 1) : { type, saved: { ...before.settings, v: SETTINGS_VERSION, handSpots: 1 }, shoe: stackedShoe(["5"]) });
      expect([s.phase, s.hands, s.betCircle, s.creditEvents]).toEqual([PLAYER_TURN, before.hands, 60, before.creditEvents]);
      expect(s.settings.handSpots).toBe(1);
      const done = finish(s);
      expect(done.hands).toHaveLength(3);
      expect(done.creditEvents.at(-1)).toMatchObject({ kind: "settle", amount: 120 }); // all three 19s beat 17
    });

    it("the rebet drops the removed spots", () => {
      const done = finish(run(midRound({ resetInitialBet: true }), set("handSpots", 2)));
      const s = run(done, { type: "CONTINUE" }, { type: "END_ROUND" });
      expect(money(s)).toEqual([[10, 20, 0], 30, [[10, 20, 0]]]);
      expect(events(s).at(-1)).toEqual(local(-30));
    });

    it("the rebet is affordable when only the kept spots are: the removed ones are not counted", () => {
      const done = finish(run(midRound({ resetInitialBet: true }), set("handSpots", 1)));
      expect(run(done, { type: "CONTINUE" }, { type: "END_ROUND", credits: 10 }).betSpots).toEqual([10, 0, 0]);
    });

    it("every bet spot removed: nothing to rebet, which is not 'broke' (no notice, no pause)", () => {
      const done = finish(run(midRound({ resetInitialBet: true, autoDeal: true }, [0, 20, 30]), set("handSpots", 1)));
      const s = run(done, { type: "CONTINUE" }, { type: "END_ROUND", credits: 0 });
      expect(s).toMatchObject({ phase: PRE_DEAL, betCircle: 0, betSpots: [0, 0, 0], betHistory: [], notice: null, autoDealPaused: false, autoDealBroke: false, autoDealPending: false });
      expect(s.creditEvents).toEqual(done.creditEvents);
    });

    it("a late refused payout still names the amount auto deal could not rebet, after handSpots was lowered", () => {
      const r = playRound({ bets: [0, 20, 30], cards: ["10", "10", "10", "9", "9", "7"] });
      const broke = run({ ...r.state, settings: { ...r.state.settings, resetInitialBet: true, autoDeal: true } }, { type: "CONTINUE" }, { type: "END_ROUND", credits: 0 });
      const s = run(broke, { type: "SET_SETTING", key: "handSpots", value: 1 }, { type: "BET_REJECTED", seq: 999, payout: 100 });
      expect(s.notice).toBe("$100 payout refused, not paid. Can't rebet $50: auto deal paused.");
    });
  });

  describe("saved and signed-out state (criterion 9)", () => {
    it.each([[0, 1], [-4, 1], [1, 1], [2, 2], [3, 3], [4, 3], [99, 3], [2.4, 2], ["3", 1], [null, 1], [true, 1], [undefined, 1]])("a saved handSpots of %o loads as %i", (saved, want) => {
      expect(sanitizeSettings({ v: SETTINGS_VERSION, handSpots: saved }).handSpots).toBe(want);
    });

    it.each([1, 4, 5])("an older save (v %i) without it gets 1", (v) => {
      expect(sanitizeSettings({ v }).handSpots).toBe(1);
    });

    it("SIGN_OUT empties the spots and forgets the last deal's spots, with no credit event", () => {
      const dealtState = run(table([10, 20, 30], ["10", "10", "10", "10", "9", "9", "9", "7"]), { type: "DEAL" });
      for (const before of [table([10, 20, 30]), dealtState]) {
        const s = run(before, { type: "SIGN_OUT" });
        expect(s).toMatchObject({ betSpots: [0, 0, 0], initialSpots: [0, 0, 0], betCircle: 0, initialBet: 0, betHistory: [], hands: [], pendingBets: [], creditEvents: [] });
        expect(s.settings.handSpots).toBe(3);
      }
    });
  });
});
