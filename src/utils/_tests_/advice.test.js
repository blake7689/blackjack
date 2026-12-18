// What the tip line says and which dock keys Coach rings (#3 phase 2; criteria 6-8). Rounds are dealt through the real reducer.
import { describe, it, expect } from "vitest";
import { gameReducer, initialGameState } from "../gameReducer";
import { RULE_PRESETS } from "../rulePresets";
import { STRATEGIES } from "../strategy/recommend";
import { tipFor } from "../strategy/advice";
import { GamePhases } from "../constants/gamePhases";
import { stackedShoe, outOfCards } from "./stackedShoe";

const run = (state, ...actions) => actions.reduce((s, a) => gameReducer(s, { refill: outOfCards, credits: 1000, ...a }), state);
const vegas = RULE_PRESETS.Vegas;
// A dealt round past the deal step. Cards: each spot's first, up, each spot's second, hole.
function dealt(codes, { help = "coach", strategy = "basic", rules = {}, bets = [10] } = {}) {
  let s = run(initialGameState, { type: "START_GAME", shoe: stackedShoe(codes) });
  s = run(s, { type: "SET_SETTING", values: { ...vegas, handSpots: bets.length, strategyHelp: help, strategyId: strategy, ...rules } });
  s = run(s, { type: "SET_STRATEGY", strategy: STRATEGIES[strategy] });
  bets.forEach((amount, spot) => { s = run(s, { type: "ADD_BET", amount, spot }); });
  s = run(s, { type: "DEAL" });
  s = s.pendingBets.reduce((acc, { seq }) => run(acc, { type: "BET_CONFIRMED", seq }), s);
  return run(s, { type: "DEAL_DONE" });
}
const act = (s, type, more) => run(s, { type, handIdx: s.selectedHandIndex, ...more });
const tip = (s, { credits = 1000, busy = false } = {}) => tipFor(s, { credits, busy });
// A state between rounds, with help on. A one-card shoe is one deck left, so the true count is the running count.
const between = (extra = {}, help = "coach") => ({ ...initialGameState, phase: GamePhases.PRE_DEAL, shoe: stackedShoe(["2"]), settings: { ...initialGameState.settings, strategyHelp: help }, ...extra });

describe("help off", () => {
  it("has nothing to say at any phase", () => {
    expect(tip(dealt(["6", "6", "5", "7"], { help: "off" }))).toBeNull();
    expect(tip(between({ session: { decisions: 3, misses: 1 } }, "off"))).toBeNull();
  });
});

describe("Coach on your turn", () => {
  it("says the move and the hand, rings it, and gives a one-sentence why", () => {
    const t = tip(dealt(["6", "6", "5", "7"]));
    expect(t).toMatchObject({ text: "Double · hard 11 vs 6", rec: ["double"] });
    expect(t.why).toBe("You're likely to finish ahead, so get more money in against a 6.");
    expect(t).not.toHaveProperty("announce"); // Coach is never announced
  });

  it("names soft hands and pairs", () => {
    expect(tip(dealt(["A", "9", "7", "7"])).text).toBe("Hit · soft 18 vs 9");
    expect(tip(dealt(["8", "10", "8", "7"], { rules: { surrender: "none" } })).text).toBe("Split · pair of 8s vs 10");
    expect(tip(dealt(["A", "6", "A", "7"])).text).toBe("Split · pair of aces vs 6");
  });

  it("falls back when the player cannot afford the move", () => {
    expect(tip(dealt(["6", "6", "5", "7"]), { credits: 0 })).toMatchObject({ text: "Hit · hard 11 vs 6", rec: ["hit"] });
  });

  it("uses the displayed true count with deviations, never the shoe's order or the hole card", () => {
    const s = { ...dealt(["10", "10", "6", "7"], { strategy: "basic-dev", rules: { surrender: "none" } }), runningCount: 4 };
    expect(tip(s)).toMatchObject({ text: "Stand · hard 16 vs 10", rec: ["stand"] });
    expect(tip(s).why).toBe("Count +4: the shoe is rich enough in tens to stand.");
    expect(tip({ ...s, runningCount: 0 })).toMatchObject({ rec: ["hit"] });
    const shoe = stackedShoe(["2", "A", "5", "K", "9"]);
    const doctored = { ...s, shoe, dealerHole: { cards: stackedShoe(["A"]) } };
    expect(tip(doctored)).toEqual(tip({ ...doctored, shoe: [...shoe].reverse(), dealerHole: { cards: stackedShoe(["5"]) } }));
  });

  it("changes its key when the hand changes, so an open why bubble closes", () => {
    const s = dealt(["2", "6", "3", "7", "2"]);
    const next = act(s, "HIT");
    expect(tip(next).key).not.toBe(tip(s).key);
  });

  it("is quiet while cards fly, while the dealer plays and while a split hand waits for its card", () => {
    const s = dealt(["8", "6", "8", "7", "10", "3"]);
    expect(tip(s, { busy: true })).toEqual({ text: "", rec: [] });
    expect(tip({ ...s, phase: GamePhases.DEALER_TURN })).toEqual({ text: "", rec: [] });
    expect(tip({ ...s, phase: GamePhases.POST_ROUND })).toEqual({ text: "", rec: [] });
    const split = act(act(s, "SPLIT"), "STAND"); // the second hand is selected, still on one card
    expect(split.hands[split.selectedHandIndex].awaitingCard).toBe(true);
    expect(tip(split)).toEqual({ text: "", rec: [] });
  });

  it("starts with the spot when there are several, offered or left over from the deal", () => {
    let s = dealt(["6", "10", "6", "5", "7", "7"], { bets: [10, 10] });
    expect(tip(s).text).toBe("Spot 1: Double · hard 11 vs 6");
    s = act(s, "STAND");
    expect(tip(s).text).toMatch(/^Spot 2: /);
    // lowering the setting mid-round keeps the prefix while spot 2's hand is on the table
    expect(tip({ ...s, settings: { ...s.settings, handSpots: 1 } }).text).toMatch(/^Spot 2: /);
  });
});

describe("Coach at the offers", () => {
  it("names the offer answer and rings No thanks to decline insurance", () => {
    const t = tip(dealt(["10", "A", "7", "7"], { rules: { surrender: "none" } }));
    expect(t).toMatchObject({ text: "No insurance", rec: ["decline"] });
    expect(t.why).toBe("Insurance loses money unless the shoe is rich in tens, so say no.");
  });

  it("rings the offer the strategy takes, and says each answer", () => {
    const s = dealt(["10", "A", "6", "7"], { rules: { surrender: "early" } });
    expect(tip(s)).toMatchObject({ text: "No insurance · Surrender", rec: ["surrender"] });
    expect(tip(s).why).toBe("This hand loses so often that keeping half your bet is the better deal.");
  });

  it("declines both when neither is worth it", () => {
    const s = dealt(["10", "10", "10", "7"], { rules: { surrender: "early" } });
    expect(tip(s)).toMatchObject({ text: "No surrender", rec: ["decline"] });
    expect(tip(dealt(["10", "A", "10", "7"], { rules: { surrender: "early" } }))).toMatchObject({ text: "No insurance · No surrender", rec: ["decline"] });
  });

  it("takes insurance on a rich count, unless the player cannot pay for it", () => {
    const s = { ...dealt(["10", "A", "7", "7"], { strategy: "basic-dev", rules: { surrender: "none" } }), runningCount: 3 };
    expect(tip(s)).toMatchObject({ text: "Take insurance", rec: ["insurance"] });
    expect(tip(s).why).toBe("Count +3: the shoe is rich enough in tens to take insurance.");
    expect(tip(s, { credits: 5 })).toMatchObject({ text: "Take insurance", rec: ["insurance"] }); // exactly the stake
    expect(tip(s, { credits: 4.99 })).toMatchObject({ text: "No insurance", rec: ["decline"] });
    const refused = { ...s, hands: [{ ...s.hands[0], bet: 0 }] }; // the spot's stake was refused
    expect(tip(refused)).toMatchObject({ text: "No insurance", rec: ["decline"] });
  });

  it("answers even money, and names the spot asked", () => {
    const s = dealt(["A", "A", "K", "7"], { rules: { blackjackPaysImmediately: false } });
    expect(tip(s)).toMatchObject({ text: "No even money", rec: ["decline"] });
    expect(tip(s).why).toBe("Even money gives up value over time, so keep your blackjack.");
    const rich = { ...s, strategy: STRATEGIES["basic-dev"], runningCount: 3 };
    expect(tip(rich)).toMatchObject({ text: "Take even money", rec: ["evenMoney"] });
    const two = dealt(["10", "10", "A", "7", "7", "7"], { bets: [10, 10], rules: { surrender: "none" } });
    expect(tip(two).text).toBe("Spot 1: No insurance");
    expect(tip(run(two, { type: "DECLINE_OFFERS" })).text).toBe("Spot 2: No insurance");
  });
});

describe("Check", () => {
  const check = (codes, options) => dealt(codes, { help: "check", ...options });

  it("says nothing before a move, or after a matching one", () => {
    const s = check(["10", "10", "6", "7"], { rules: { surrender: "none" } });
    expect(tip(s)).toEqual({ text: "", rec: [], announce: "" });
    expect(tip(act(s, "HIT", { refill: () => stackedShoe(["2"]) }))).toEqual({ text: "", rec: [], announce: "" });
  });

  it("shows a move that differs, and words the announcement apart from the line", () => {
    const s = act(check(["10", "10", "6", "7"], { rules: { surrender: "none" } }), "STAND");
    expect(tip(s)).toEqual({
      text: "Basic strategy: Hit · 16 vs 10", rec: [],
      announce: "Strategy miss. Basic strategy says hit for 16 against 10.", announceKey: 1,
    });
    expect(tip({ ...s, phase: GamePhases.POST_ROUND }).text).toBe("Basic strategy: Hit · 16 vs 10"); // until the next decision
  });

  it("never rings a key", () => {
    expect(tip(check(["6", "6", "5", "7"])).rec).toEqual([]);
  });

  it("starts with the spot when there are several", () => {
    const s = act(check(["10", "10", "10", "6", "6", "7"], { bets: [10, 10], rules: { surrender: "none" } }), "STAND");
    expect(tip(s).text).toBe("Spot 1: Basic strategy: Hit · 16 vs 10");
    expect(tip(s).announce).toBe("Strategy miss on spot 1. Basic strategy says hit for 16 against 10.");
  });

  it("an offer miss: taking insurance says No insurance, with no hand", () => {
    const s = run(check(["10", "A", "7", "7"], { rules: { surrender: "none" } }), { type: "TAKE_INSURANCE" });
    expect(tip(s)).toMatchObject({ text: "Basic strategy: No insurance", announce: "Strategy miss. Basic strategy says no insurance." });
  });

  it("No thanks shows the miss among the offers it closed", () => {
    const s = run(check(["10", "A", "6", "7"], { rules: { surrender: "early" } }), { type: "DECLINE_OFFERS" });
    expect(tip(s).text).toBe("Basic strategy: Surrender · 16 vs A"); // insurance matched, surrender did not
    const rich = check(["10", "A", "10", "7"], { strategy: "basic-dev", rules: { surrender: "early" } });
    const declined = run({ ...rich, runningCount: 9 }, { type: "DECLINE_OFFERS" });
    expect(tip(declined).text).toBe("Basic + deviations: Take insurance"); // the first of the closed offers that differs
  });
});

describe("between rounds", () => {
  const session = (decisions, misses) => tip(between({ session: { decisions, misses } })).text;

  it("shows the session's accuracy, rounded down, once there is a decision", () => {
    expect(session(0, 0)).toBe("");
    expect(session(2, 0)).toBe("Session 100% · 0 misses");
    expect(session(4, 1)).toBe("Session 75% · 1 miss");
    expect(session(37, 3)).toBe("Session 91% · 3 misses");
    expect(session(200, 1)).toBe("Session 99% · 1 miss");
    expect(tip(between({ session: { decisions: 4, misses: 1 }, phase: GamePhases.END_ROUND })).text).toBe("Session 75% · 1 miss");
    expect(tip(between({ session: { decisions: 4, misses: 1 } }, "check"))).toEqual({ text: "Session 75% · 1 miss", rec: [], announce: "" });
  });

  const ramp = { ...STRATEGIES["basic-dev"], betRamp: "10:1,2,3,4,5" };
  it.each([[-3, "$10", "-3"], [0, "$10", "0"], [1, "$10", "+1"], [2, "$20", "+2"], [3, "$30", "+3"], [4, "$40", "+4"], [5, "$50", "+5"], [11, "$50", "+11"]])(
    "Coach with a ramp at TC %i suggests %s", (count, bet, shown) => {
      expect(tip(between({ strategy: ramp, runningCount: count })).text).toBe(`Suggested ${bet} · TC ${shown}`);
    });

  it("the built-in deviations ramp is 25 x 1, 1, 2, 4, 8 units", () => {
    const at = (count) => tip(between({ strategy: STRATEGIES["basic-dev"], runningCount: count })).text.split(" · ")[0];
    expect([1, 2, 3, 4, 5].map(at)).toEqual(["Suggested $25", "Suggested $25", "Suggested $50", "Suggested $100", "Suggested $200"]);
  });

  it("uses the true count, not the running one, and adds the suggestion after the accuracy", () => {
    const shoe = stackedShoe(Array(104).fill("7")); // two decks left
    expect(tip(between({ strategy: ramp, shoe, runningCount: 6, session: { decisions: 1, misses: 0 } })).text).toBe("Session 100% · 0 misses · Suggested $30 · TC +3");
  });

  it("suggests nothing without a ramp, outside Coach, or once the round is being swept", () => {
    expect(tip(between({ runningCount: 4 })).text).toBe("");
    expect(tip(between({ strategy: ramp, runningCount: 4 }, "check")).text).toBe("");
    expect(tip(between({ strategy: ramp, runningCount: 4, phase: GamePhases.END_ROUND })).text).toBe("");
  });
});
