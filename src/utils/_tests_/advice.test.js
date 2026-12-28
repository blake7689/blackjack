// What the tip line says and which dock keys Coach rings (#3 phase 2; criteria 6-8). Rounds are dealt through the real reducer.
import { describe, it, expect } from "vitest";
import { gameReducer, initialGameState } from "../gameReducer";
import { RULE_PRESETS } from "../rulePresets";
import { STRATEGIES } from "../strategy/recommend";
import { basicChart } from "../strategy/charts";
import { describe as cellWords, tipFor } from "../strategy/advice";
import { PERCENT_NOTE, INSURANCE_NOTE, LATE_NOTE } from "../strategy/explain";
import { turnMoves } from "../odds/view";
import { answered } from "./askOdds";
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
  it("says the move without the hand, rings it, and gives a one-sentence why", () => {
    const t = tip(dealt(["6", "6", "5", "7"]));
    expect(t).toMatchObject({ text: "Double", rec: ["double"], whyName: "Why this move", label: null });
    expect(t.b).toBeUndefined(); // basic strategy itself
    expect(t.why).toBe("You have the edge here, so double your bet against a 6.");
    expect(t).not.toHaveProperty("announce"); // Coach is never announced
  });

  it("says only the move for soft hands and pairs", () => {
    expect(tip(dealt(["A", "9", "7", "7"])).text).toBe("Hit");
    expect(tip(dealt(["8", "10", "8", "7"], { rules: { surrender: "none" } })).text).toBe("Split");
    expect(tip(dealt(["A", "6", "A", "7"])).text).toBe("Split");
  });

  it("names soft hands and pairs in words (what Check's line says)", () => {
    expect(cellWords("s18v9", "hard ")).toBe("soft 18 vs 9");
    expect(cellWords("p8v10", "")).toBe("pair of 8s vs 10");
    expect(cellWords("pAv6", "")).toBe("pair of aces vs 6");
    expect(cellWords("h11v6", "hard ")).toBe("hard 11 vs 6");
    expect(cellWords("insurance", "")).toBe("insurance");
  });

  it("falls back when the player cannot afford the move", () => {
    const t = tip(dealt(["6", "6", "5", "7"]), { credits: 0 });
    expect(t).toMatchObject({ text: "Hit", rec: ["hit"], label: { kind: "blocked", text: "Can't double" } });
    expect(t.why).toContain("Doubling is the first choice here, but you can't right now.");
  });

  it("uses the displayed true count with deviations, never the shoe's order or the hole card", () => {
    const s = { ...dealt(["10", "10", "6", "7"], { strategy: "basic-dev", rules: { surrender: "none" } }), runningCount: 4 };
    expect(tip(s)).toMatchObject({ text: "Stand", rec: ["stand"], b: "differs", label: { kind: "count", text: "Count +4" } });
    expect(tip(s).why).toBe("The count is +4. From +1 up, stand here. Basic strategy would hit.");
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
    expect(tip(s).text).toBe("Spot 1: Double");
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
    expect(t.why).toBe("Insurance loses money unless the shoe is rich in tens.");
  });

  it("rings the offer the strategy takes, and says each answer", () => {
    const s = dealt(["10", "A", "6", "7"], { rules: { surrender: "early" } });
    expect(tip(s)).toMatchObject({ text: "No insurance · Surrender", rec: ["surrender"] });
    expect(tip(s).why).toBe("This hand loses so often that getting half back is the better deal.");
  });

  it("declines both when neither is worth it", () => {
    const s = dealt(["10", "10", "10", "7"], { rules: { surrender: "early" } });
    expect(tip(s)).toMatchObject({ text: "No surrender", rec: ["decline"] });
    expect(tip(dealt(["10", "A", "10", "7"], { rules: { surrender: "early" } }))).toMatchObject({ text: "No insurance · No surrender", rec: ["decline"] });
  });

  it("takes insurance on a rich count, unless the player cannot pay for it", () => {
    const s = { ...dealt(["10", "A", "7", "7"], { strategy: "basic-dev", rules: { surrender: "none" } }), runningCount: 3 };
    expect(tip(s)).toMatchObject({ text: "Take insurance", rec: ["insurance"] });
    expect(tip(s).why).toBe("The count is +3. From +3 up, insurance pays off. Basic strategy would not take insurance.");
    expect(tip(s)).toMatchObject({ b: "differs", label: { kind: "count", text: "Count +3" } });
    expect(tip(s, { credits: 5 })).toMatchObject({ text: "Take insurance", rec: ["insurance"] }); // exactly the stake
    expect(tip(s, { credits: 4.99 })).toMatchObject({ text: "No insurance", rec: ["decline"] });
    const refused = { ...s, hands: [{ ...s.hands[0], bet: 0 }] }; // the spot's stake was refused
    expect(tip(refused)).toMatchObject({ text: "No insurance", rec: ["decline"] });
  });

  it("answers even money, and names the spot asked", () => {
    const s = dealt(["A", "A", "K", "7"], { rules: { blackjackPaysImmediately: false } });
    expect(tip(s)).toMatchObject({ text: "No even money", rec: ["decline"] });
    expect(tip(s).why).toBe("Keeping your blackjack earns more over time than even money.");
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

// A player's own strategy (#3 phase 7): the chart is its own, so are the tip, the grading, the bet and, where it differs from basic, the why.
describe("a custom strategy", () => {
  const UPS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "A"];
  // Basic for Vegas with one letter changed. `row`: hard total - 5 (rows 0-15), soft total + 3, pair card + 22.
  const own = (row, up, code, patch) => {
    const chart = basicChart(vegas);
    const at = row * 10 + UPS.indexOf(up);
    return { id: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "Mine", chart: chart.slice(0, at) + code + chart.slice(at + 1), deviations: false, betRamp: null, ...patch };
  };
  const play = (codes, strategy, options) => run(dealt(codes, options), { type: "SET_STRATEGY", strategy });
  const HARD_11 = 6, HARD_16 = 11, PAIR_10 = 32; // a pair that may be split is played from its pair row (8 + 24)
  const HIT_11 = ["6", "6", "5", "7", "2", "10"]; // 11 vs 6, a 2 if hit

  it("is what Coach says and rings, with a why of its own where basic strategy would differ", () => {
    const t = tip(play(["6", "6", "5", "7"], own(HARD_11, "6", "S")));
    expect(t).toMatchObject({ text: "Stand", rec: ["stand"], b: "differs", label: { kind: "rule", text: "Your rule" } });
    expect(t.why).toBe("Your own chart says to stand here. Basic strategy would double.");
  });

  it("keeps basic strategy's why where the two agree", () => {
    const t = tip(play(["6", "6", "5", "7"], own(HARD_16, "10", "S")));
    expect(t).toMatchObject({ b: "same", label: null });
    expect(t.why).toBe("You have the edge here, so double your bet against a 6.");
  });

  it("gives the count's why when a deviation decides", () => {
    const s = { ...play(["10", "10", "6", "7"], own(PAIR_10, "2", "H", { deviations: true }), { rules: { surrender: "none" } }), runningCount: 4 };
    expect(tip(s).why).toBe("The count is +4. From +1 up, stand here. Basic strategy would hit.");
  });

  it.each([
    ["declines a surrender basic strategy takes", ["10", "10", "6", "7"], HARD_16, "H", "No surrender", "Your own chart says not to surrender here. Basic strategy would surrender."],
    ["takes a surrender basic strategy declines", ["10", "10", "10", "7"], PAIR_10, "R", "Surrender", "Your own chart says to surrender here. Basic strategy would not surrender."],
  ])("at early surrender it %s, and says so", (_, codes, row, code, text, why) => {
    const t = tip(play(codes, own(row, "10", code), { rules: { surrender: "early" } }));
    expect(t.text).toBe(text);
    expect(t).toMatchObject({ b: "differs", label: { kind: "rule", text: "Your rule" } });
    expect(t.why).toBe(why);
  });

  it("grades a move against its own chart in Check, and names itself on a miss", () => {
    const strategy = own(HARD_11, "6", "S", { name: "A very long strategy name" });
    const hit = act(play(HIT_11, strategy, { help: "check" }), "HIT");
    expect(tip(hit).text).toBe("A very long s…: Stand · 11 vs 6");
    expect(tip(hit).announce).toBe("Strategy miss. A very long strategy name says stand for 11 against 6.");
    const matched = act(play(HIT_11, strategy, { help: "check" }), "STAND");
    expect(tip(matched).text).toBe("");
  });

  it.each([["Fourteen chars", "Fourteen chars"], ["Exactly fifteen", "Exactly fifte…"], ["Twelve chars and more", "Twelve chars…"], ["\u{1F0A1}".repeat(15), `${"\u{1F0A1}".repeat(13)}…`]])(
    "shortens the name %s on the tip line by whole characters", (name, shown) => {
      const s = act(play(HIT_11, own(HARD_11, "6", "S", { name }), { help: "check" }), "HIT");
      expect(tip(s).text).toBe(`${shown}: Stand · 11 vs 6`);
    });

  it("suggests the bet of its own ramp, and none without one", () => {
    const strategy = own(HARD_11, "6", "S", { betRamp: "10:1,2,3,4,5" });
    expect(tip(between({ strategy, runningCount: 4 })).text).toBe("Suggested $40 · TC +4");
    expect(tip(between({ strategy: { ...strategy, betRamp: null }, runningCount: 4 })).text).toBe("");
  });
});

// Round 1 (#250): the suggestion never asks more of a spot than the balance covers over the spots in play.
describe("the suggested bet and the balance", () => {
  const ramp = (unit) => ({ ...STRATEGIES["basic-dev"], betRamp: `${unit}:1,1,1,1,1` });
  const line = ({ unit = 100, credits, spots = 1, circle = 0, chips }) => {
    const s = between({ strategy: ramp(unit), betCircle: circle });
    return tip({ ...s, settings: { ...s.settings, handSpots: spots, ...(chips && { chipValues: chips }) } }, { credits }).text;
  };

  it.each([
    ["is the ramp's own where it fits", { credits: 1000 }, "Suggested $100 · TC 0"],
    ["is the ramp's own when it takes the whole balance", { credits: 100 }, "Suggested $100 · TC 0"],
    ["is capped by the balance when that is below the unit", { credits: 40 }, "Suggested $40 · TC 0"],
    ["drops the cents a chip cannot make", { credits: 40.5 }, "Suggested $40 · TC 0"],
    ["is per spot above one, even uncapped", { credits: 1000, spots: 2 }, "Suggested $100 per spot · TC 0"],
    ["is capped by the balance over the spots in play", { credits: 250, spots: 3 }, "Suggested $83 per spot · TC 0"],
    ["counts chips already in the circles", { credits: 0, circle: 100 }, "Suggested $100 · TC 0"],
    ["counts them with what is left, over the spots", { credits: 50, circle: 100, spots: 2 }, "Suggested $75 per spot · TC 0"],
    ["holds while the whole balance is in the circle", { credits: 0, circle: 50 }, "Suggested $50 · TC 0"],
    ["is made of the rack's chosen chips", { unit: 500, credits: 199, chips: "25,100" }, "Suggested $175 · TC 0"],
    ["falls back to the largest chip that fits when none chosen does", { credits: 40, chips: "100" }, "Suggested $25 · TC 0"],
    ["is left out with no balance", { credits: 0 }, "TC 0"],
    ["is left out when a spot's share is under the smallest chip", { credits: 2, spots: 3 }, "TC 0"],
    ["is left out when the smallest chip the rack shows is more than a spot's share", { credits: 60, spots: 3, chips: "25,100" }, "TC 0"],
  ])("%s", (_, args, text) => {
    expect(line(args)).toBe(text);
  });

  it.each([["1,5,25", 1, 137], ["25,100", 1, 199], ["25,100", 3, 160], ["25,100", 3, 60], ["100", 2, 90]])(
    "holds still while chips are placed (rack %s, %i spots, %i)", (chips, spots, balance) => {
      const empty = line({ unit: 1000, credits: balance, spots, chips });
      for (let circle = 1; circle <= balance; circle++) expect(line({ unit: 1000, credits: balance - circle, circle, spots, chips })).toBe(empty);
    });

  it("says $0 where the ramp sits the count out", () => {
    expect(tip(between({ strategy: ramp(10), runningCount: 0 }), { credits: 0 }).text).toBe("TC 0");
    expect(tip(between({ strategy: { ...ramp(10), betRamp: "10:0,0,1,1,1" } }), { credits: 0 }).text).toBe("Suggested $0 · TC 0");
  });

  it("never suggests more than the balance covers over the spots in play", () => {
    for (const spots of [1, 2, 3]) for (const chips of ["1,5,25", "25,100", "100"]) for (let credits = 0; credits <= 400; credits += 3.5) {
      const shown = /Suggested \$([\d,.]+)/.exec(line({ unit: 1000, credits, spots, chips }));
      if (shown) expect(Number(shown[1].replace(/,/g, "")) * spots, `${spots} spots, chips ${chips}, balance ${credits}`).toBeLessThanOrEqual(credits);
    }
  });
});

// The Strategy help hint says "Coach shows the move first; Check flags misses" (#250): hold it to that.
describe("what the Strategy help hint promises", () => {
  it("Coach names the move before it is played; Check says nothing until a wrong one is", () => {
    const coach = dealt(["10", "10", "10", "9"]);
    expect(tip(coach)).toMatchObject({ text: "Stand", rec: ["stand"] });
    const check = dealt(["10", "10", "10", "9"], { help: "check" });
    expect(tip(check)).toMatchObject({ text: "", rec: [] });
    expect(tip(act(check, "HIT", { refill: () => stackedShoe(["A"]) })).text).toBe("Basic strategy: Stand · pair of 10s vs 10");
  });
});

// ---- the tip bar's "b", its one label and the "i"'s figure sentences (#252) ----
const UPS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "A"];
const allOf = (code, patch) => ({ id: "11111111-2222-3333-4444-555555555555", name: "Mine", chart: code.repeat(340), deviations: false, betRamp: null, ...patch });
const withStrategy = (codes, strategy, options) => run(dealt(codes, options), { type: "SET_STRATEGY", strategy });
const HARD_16_V_10 = ["10", "10", "6", "7"];

describe("the \"b\" (#252)", () => {
  it("is not there with basic strategy, at a turn or an offer", () => {
    expect(tip(dealt(HARD_16_V_10)).b).toBeUndefined();
    expect(tip(dealt(["10", "A", "7", "7"])).b).toBeUndefined();
  });

  it("is \"same\" for any other strategy that agrees with basic here, with no label of its own", () => {
    const t = tip(dealt(["6", "6", "5", "7"], { strategy: "basic-dev" }));
    expect(t).toMatchObject({ b: "same", label: null });
  });

  it("is \"differs\" at an offer when any one answer differs, and is never grey without its label", () => {
    const t = tip(withStrategy(["10", "A", "6", "7"], allOf("H"), { rules: { surrender: "early" } }));
    expect(t).toMatchObject({ text: "No insurance · No surrender", b: "differs", label: { kind: "rule", text: "Your rule" } });
    expect(t.why).toBe("Your own chart says not to surrender here. Basic strategy would surrender.");
  });

  it("every grey \"b\" over every up card, hand and chart letter has a label", () => {
    let grey = 0;
    for (const letter of "HSDdPpRrq") for (const up of UPS) for (const hand of [["10", "6"], ["8", "8"], ["A", "7"], ["6", "5"], ["5", "5"]]) {
      const t = tip(withStrategy([hand[0], up, hand[1], "7"], allOf(letter)));
      if (t.b !== "differs") continue;
      grey += 1;
      expect(t.label, `${letter} ${hand} v ${up}`).not.toBeNull();
      expect(["rule", "count"]).toContain(t.label.kind);
    }
    expect(grey).toBeGreaterThan(100);
  });
});

describe("the one label, the first that applies: count, your rule, can't, close call (#252)", () => {
  // every legal move level, so the call is always close
  const level = (s) => {
    const next = answered(s);
    const [request, answer] = Object.entries(next.answers)[0];
    const moves = Object.fromEntries(turnMoves(next, 1000).map(([move]) => [move, 0.1]));
    return { ...next, answers: { [request]: { ...answer, ...moves } } };
  };
  const near = (s, gap) => {
    const next = level(s);
    const [request, answer] = Object.entries(next.answers)[0];
    return { ...next, answers: { [request]: { ...answer, [tip(s).rec[0]]: 0.1 + gap } } };
  };

  it("is Close call where the two best average returns are under 2% of the bet apart, either way round", () => {
    const s = dealt(["6", "6", "5", "7"]);
    expect(tip(near(s, 0.019)).label).toEqual({ kind: "close", text: "Close call" });
    expect(tip(near(s, -0.019)).label).toEqual({ kind: "close", text: "Close call" });
    expect(tip(near(s, 0.021)).label).toBeNull();
    expect(tip(near(s, -0.021)).label).toBeNull();
    // "nearly" only where the other move averages less than the suggested one; level or more is "just as good"
    const other = "Close call: (hitting|standing|doubling|splitting|surrendering|tripling) is";
    expect(tip(near(s, 0.019)).why).toMatch(new RegExp(`${other} nearly as good\\.`));
    expect(tip(near(s, 0)).why).toMatch(new RegExp(`${other} just as good\\.`));
    expect(tip(near(s, -0.019)).why).toMatch(new RegExp(`${other} just as good\\.`));
  });

  it("is not judged until every legal move has its figure (Split comes second)", () => {
    const s = dealt(["8", "10", "8", "7"], { rules: { surrender: "none" } });
    expect(tip(answered(s, 1)).label).toBeNull();
  });

  it("count beats your rule, can't and close call", () => {
    const s = { ...dealt(["10", "10", "6", "7"], { strategy: "basic-dev", rules: { surrender: "none" } }), runningCount: 4 };
    expect(tip(level(s))).toMatchObject({ b: "differs", label: { kind: "count" } });
  });

  it("your rule beats can't and close call", () => {
    // "d" is double, else stand: with no credits it stands where basic hits, and the double it wanted is out of reach
    const s = withStrategy(HARD_16_V_10, allOf("d"), { rules: { surrender: "none" } });
    const t = tip(level(s), { credits: 0 });
    expect(t).toMatchObject({ text: "Stand", b: "differs", label: { kind: "rule", text: "Your rule" } });
    expect(t.why).not.toContain("you can't right now");
    expect(t.why).not.toContain("Close call");
  });

  it("can't beats close call, and only one of their sentences is said", () => {
    const s = dealt(["6", "6", "5", "7"]);
    const t = tip(level(s), { credits: 0 });
    expect(t.label).toEqual({ kind: "blocked", text: "Can't double" });
    expect(t.why).toContain("Doubling is the first choice here");
    expect(t.why).not.toContain("Close call");
  });

  it.each([["split", ["8", "10", "8", "7"], {}], ["surrender", ["10", "10", "2", "6", "4"], {}]])("says Can't %s", (move, codes) => {
    let s = dealt(codes, { rules: { surrender: move === "split" ? "none" : "late" } });
    if (move === "surrender") s = act(s, "HIT"); // a third card: surrender is gone
    expect(tip(s, { credits: 0 }).label).toEqual({ kind: "blocked", text: `Can't ${move}` });
  });

  it("an offer close to even says so, unless it cannot be paid for", () => {
    const s = dealt(["10", "A", "7", "7"], { rules: { surrender: "none" } });
    const even = answered(s);
    const [request, answer] = Object.entries(even.answers)[0];
    const close = { ...even, answers: { [request]: { ...answer, insurance: -0.01 } } };
    expect(tip(close).label).toEqual({ kind: "close", text: "Close call" });
    expect(tip(close).why).toContain("Close call: taking insurance is nearly as good.");
    expect(tip(close, { credits: 4 }).label).toBeNull();
  });
});

describe("a close call at the offers (#252)", () => {
  const tweak = (s, patch) => {
    const next = answered(s);
    const [request, answer] = Object.entries(next.answers)[0];
    return { ...next, answers: { [request]: { ...answer, ...patch(next, answer) } } };
  };

  it.each([
    ["even money against playing on", 1.01, "Close call: taking even money is nearly as good."],
    ["playing on just behind", 0.99, "Close call: taking even money is just as good."],
    ["both the same", 1, "Close call: taking even money is just as good."],
  ])("%s", (_, declineEvenMoney, sentence) => {
    const s = tweak(dealt(["A", "A", "K", "7"], { rules: { blackjackPaysImmediately: false } }), () => ({ declineEvenMoney }));
    expect(tip(s).label).toEqual({ kind: "close", text: "Close call" });
    expect(tip(s).why).toContain(sentence);
  });

  it("is no close call where even money is well behind", () => {
    const s = tweak(dealt(["A", "A", "K", "7"], { rules: { blackjackPaysImmediately: false } }), () => ({ declineEvenMoney: 1.04 }));
    expect(tip(s).label).toBeNull();
  });

  // surrender against playing on: (1 - natural) x the best move - natural, within 2% of the bet of -0.5
  it.each([
    ["surrender suggested, playing on close behind", ["10", "10", "6", "7"], -0.51, "Close call: playing on is nearly as good."],
    ["playing on suggested, surrender close behind", ["10", "10", "10", "7"], -0.49, "Close call: surrendering is nearly as good."],
    ["surrender suggested, playing on averaging more", ["10", "10", "6", "7"], -0.49, "Close call: playing on is just as good."],
    ["playing on suggested, surrender averaging more", ["10", "10", "10", "7"], -0.51, "Close call: surrendering is just as good."],
  ])("early surrender: %s", (_, codes, on, sentence) => {
    const level = () => ({ natural: 0, stand: on, hit: on - 1, double: on - 1, split: on - 1 });
    const s = tweak(dealt(codes, { rules: { surrender: "early" } }), level);
    expect(tip(s).label).toEqual({ kind: "close", text: "Close call" });
    expect(tip(s).why).toContain(sentence);
  });

  it("is not judged for early surrender until playing on is known (Split still to come)", () => {
    const s = dealt(["8", "10", "8", "7"], { rules: { surrender: "early" } });
    expect(tip(answered(s, 1)).label).toBeNull();
  });
});

describe("the \"i\"'s sentences about the figures (#252)", () => {
  const odds = (codes, options = {}) => answered(dealt(codes, { ...options, rules: { showOdds: true, ...options.rules } }));
  const pct = (p) => `${Math.round(p * 100)}%`;
  const stored = (s) => Object.values(s.answers)[0];

  it("says what the percentages are with Show odds, not without", () => {
    expect(tip(odds(["6", "6", "5", "7"])).why.endsWith(PERCENT_NOTE)).toBe(true);
    expect(tip(dealt(["6", "6", "5", "7"])).why).not.toContain("Percentages");
  });

  it("says another move wins more often where it does but earns less, with the two chances", () => {
    const soft = odds(["A", "6", "8", "7"]);
    const { win, double, stand } = stored(soft);
    expect(double).toBeGreaterThan(stand);
    expect(win.stand).toBeGreaterThan(win.double);
    expect(tip(soft).why).toContain(`Stay wins more often (${pct(win.stand)} vs ${pct(win.double)}), but Double earns more on average.`);
  });

  it("calls Split's chance \"about\" there too", () => {
    const pair = odds(["6", "7", "6", "7"]);
    const { win } = stored(pair);
    expect(tip(pair).why).toContain(`Split wins more often (about ${pct(win.split)} vs ${pct(win.hit)}), but Hit earns more on average.`);
  });

  it("says so too where the chart's move is not the best one for these cards", () => {
    const s = run(odds(["10", "6", "10", "7"]), { type: "SET_STRATEGY", strategy: allOf("H") });
    const { win } = stored(s);
    expect(tip(s).why).toContain(`Stay wins more often (${pct(win.stand)} vs ${pct(win.hit)}) and, with these cards, earns more too.`);
  });

  it("says nothing of the kind where the suggested move wins as often as any", () => {
    expect(tip(odds(["10", "6", "10", "7"])).why).not.toContain("wins more often");
  });

  it("Coach off: the \"i\" is \"About these figures\", about the best average return, and there with Post Round Tips too", () => {
    for (const help of ["off", "check"]) {
      const t = tip(odds(["A", "6", "8", "7"], { help }));
      expect(t).toMatchObject({ text: "", rec: [], whyName: "About these figures" });
      expect(t.why).toContain("but Double earns more on average. " + PERCENT_NOTE);
      expect(t).not.toHaveProperty("b");
      expect(t).not.toHaveProperty("label");
    }
    expect(tip(odds(["A", "6", "8", "7"], { help: "off" }), { busy: true })).toBeNull(); // GameBoard keeps the line with empty words
    expect(tip(dealt(["A", "6", "8", "7"], { help: "off" }))).toBeNull();
  });

  it("before the answer is in, says only what the figures are", () => {
    const t = tip(dealt(["9", "6", "9", "7"], { help: "off", rules: { showOdds: true } }));
    expect(t.why).toBe(PERCENT_NOTE);
  });

  it("insurance alone: says what its figure is, not \"your chance to win\"", () => {
    for (const help of ["off", "coach"]) {
      const why = tip(odds(["10", "A", "7", "7"], { help, rules: { surrender: "none" } })).why;
      expect(why).toContain(INSURANCE_NOTE);
      expect(why).not.toContain(PERCENT_NOTE);
    }
  });

  it("insurance with surrender: says both", () => {
    const why = tip(odds(["10", "A", "6", "7"], { help: "off", rules: { surrender: "early" } })).why;
    expect(why).toContain(PERCENT_NOTE);
    expect(why).toContain(INSURANCE_NOTE);
  });

  it("even money: the sure win is set against playing on, which earns more", () => {
    const s = odds(["A", "A", "K", "7"], { help: "off", rules: { blackjackPaysImmediately: false } });
    const { win } = stored(s);
    expect(tip(s).why).toBe(`Even money wins more often (100% vs ${pct(win.declineEvenMoney)}), but playing on earns more on average. ${PERCENT_NOTE}`);
  });

  it("even money: where it is also the better average there is nothing to set against it", () => {
    const s = odds(["A", "A", "K", "7"], { help: "off", rules: { blackjackPaysImmediately: false } });
    const [request, answer] = Object.entries(s.answers)[0];
    expect(tip({ ...s, answers: { [request]: { ...answer, declineEvenMoney: 0.9 } } }).why).toBe(PERCENT_NOTE);
  });

  it.each([["10"], ["A"]])("late surrender with no peek against %s warns that it loses all to a blackjack, with or without Show odds", (up) => {
    const rules = { surrender: "late", dealerHoleBehaviour: "drawAfter" };
    const s = dealt(["10", up, "6", "7"], { rules });
    const t = s.phase === GamePhases.OFFERS ? tip(run(s, { type: "DECLINE_OFFERS" })) : tip(s);
    expect(t.why).toContain(LATE_NOTE);
    expect(tip(dealt(["10", "6", "6", "7"], { rules })).why).not.toContain(LATE_NOTE);
    expect(tip(dealt(["10", "10", "6", "7"], { rules: { surrender: "late" } })).why).not.toContain(LATE_NOTE); // peek game
  });
});

describe("no \"Can't surrender\" once an offered early surrender was declined (#252)", () => {
  it.each([["before a card", []], ["after a hit", ["HIT"]]])("%s", (_, moves) => {
    // 10,4 against a ten, then a 2: basic strategy's surrender hand, with the offer refused and the peek done
    let s = act(act(dealt(["10", "10", "4", "7", "2"], { rules: { surrender: "early" } }), "DECLINE_OFFERS"), "PEEK");
    for (const move of moves) s = act(s, move);
    expect(s.phase).toBe(GamePhases.PLAYER_TURN);
    expect(tip(s).label?.kind).not.toBe("blocked");
    expect(tip(s).why).not.toContain("you can't right now");
  });
});
