// What the tip line says and which dock keys Coach rings (#3 phase 2; criteria 6-8). Rounds are dealt through the real reducer.
import { describe, it, expect } from "vitest";
import { gameReducer, initialGameState, nextAutoAction } from "../gameReducer";
import { RULE_PRESETS } from "../rulePresets";
import { STRATEGIES, UNLOADED } from "../strategy/recommend";
import { basicChart } from "../strategy/charts";
import { describe as cellWords, tipFor } from "../strategy/advice";
import { INSURANCE_NOTE, LATE_NOTE } from "../strategy/explain";
import { turnMoves } from "../odds/view";
import { answered } from "./askOdds";
import { GamePhases } from "../constants/gamePhases";
import { stackedShoe, outOfCards } from "./stackedShoe";

import { PRESETS } from "../strategy/betting";
const run = (state, ...actions) => actions.reduce((s, a) => gameReducer(s, { refill: outOfCards, credits: 1000, ...a }), state);
const vegas = RULE_PRESETS.Vegas;
// The round as if dealt with another strategy: the one chosen at the deal is in force for the whole round (#256).
const dealtWith = (s, strategy) => ({ ...s, strategy, roundStrategy: strategy });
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
// Stands every hand still to play and takes the automatic steps up to the settle.
function finish(state) {
  let s = state;
  while (s.phase !== GamePhases.POST_ROUND) {
    if (s.phase === GamePhases.PLAYER_TURN && !nextAutoAction(s)) s = act(s, "STAND");
    else if (nextAutoAction(s)) s = run(s, { type: nextAutoAction(s) });
    else s = run(s, { type: "BET_CONFIRMED", seq: s.pendingBets[0].seq });
  }
  return s;
}
const roundLine = (state) => tip(finish(state)).text;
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
    expect(t.why).toBe("You have the edge: double against a 6.");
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
    expect(t.why).toContain("Doubling is best here, but not possible now.");
  });

  it("uses the displayed true count with deviations, never the shoe's order or the hole card", () => {
    const s = { ...dealt(["10", "10", "6", "7"], { strategy: "basic-dev", rules: { surrender: "none" } }), runningCount: 4 };
    expect(tip(s)).toMatchObject({ text: "Stand", rec: ["stand"], b: "differs", label: { kind: "count", text: "Count +4" } });
    expect(tip(s).why).toBe("At count +1 or more, stand. Basic strategy says hit.");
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

  it("is the move alone with several spots, offered or left over from the deal", () => {
    let s = dealt(["6", "10", "6", "5", "7", "7"], { bets: [10, 10] });
    expect(tip(s).text).toBe("Double");
    s = act(s, "STAND");
    expect(tip(s).text).toMatch(/^(Hit|Stand|Double|Split|Surrender)$/);
    expect(tip({ ...s, settings: { ...s.settings, handSpots: 1 } }).text).toBe(tip(s).text);
  });
});

describe("Coach at the offers", () => {
  it("names the offer answer and rings No thanks to decline insurance", () => {
    const t = tip(dealt(["10", "A", "7", "7"], { rules: { surrender: "none" } }));
    expect(t).toMatchObject({ text: "No insurance", rec: ["decline"] });
    expect(t.why).toBe("Insurance loses money unless many tens are left.");
  });

  it("rings the offer the strategy takes, and says each answer", () => {
    const s = dealt(["10", "A", "6", "7"], { rules: { surrender: "early" } });
    expect(tip(s)).toMatchObject({ text: "No insurance · Surrender", rec: ["surrender"] });
    expect(tip(s).why).toBe("You'd lose this often, so taking half back is better.");
  });

  it("declines both when neither is worth it", () => {
    const s = dealt(["10", "10", "10", "7"], { rules: { surrender: "early" } });
    expect(tip(s)).toMatchObject({ text: "No surrender", rec: ["decline"] });
    expect(tip(dealt(["10", "A", "10", "7"], { rules: { surrender: "early" } }))).toMatchObject({ text: "No insurance · No surrender", rec: ["decline"] });
  });

  it("takes insurance on a rich count, unless the player cannot pay for it", () => {
    const s = { ...dealt(["10", "A", "7", "7"], { strategy: "basic-dev", rules: { surrender: "none" } }), runningCount: 3 };
    expect(tip(s)).toMatchObject({ text: "Take insurance", rec: ["insurance"] });
    expect(tip(s).why).toBe("Insurance pays off from count +3. Basic strategy says not to take insurance.");
    expect(tip(s)).toMatchObject({ b: "differs", label: { kind: "count", text: "Count +3" } });
    expect(tip(s, { credits: 5 })).toMatchObject({ text: "Take insurance", rec: ["insurance"] }); // exactly the stake
    expect(tip(s, { credits: 4.99 })).toMatchObject({ text: "No insurance", rec: ["decline"] });
    const refused = { ...s, hands: [{ ...s.hands[0], bet: 0 }] }; // the spot's stake was refused
    expect(tip(refused)).toMatchObject({ text: "No insurance", rec: ["decline"] });
  });

  it("answers even money, and each spot asked without naming it", () => {
    const s = dealt(["A", "A", "K", "7"], { rules: { blackjackPaysImmediately: false } });
    expect(tip(s)).toMatchObject({ text: "No even money", rec: ["decline"] });
    expect(tip(s).why).toBe("On average, your blackjack earns more without it.");
    const rich = { ...dealtWith(s, STRATEGIES["basic-dev"]), runningCount: 3 };
    expect(tip(rich)).toMatchObject({ text: "Take even money", rec: ["evenMoney"] });
    const two = dealt(["10", "10", "A", "7", "7", "7"], { bets: [10, 10], rules: { surrender: "none" } });
    expect(tip(two).text).toBe("No insurance");
    expect(tip(run(two, { type: "DECLINE_OFFERS" })).text).toBe("No insurance");
  });
});

// "Post Round Tips" (stored "check"): nothing while the hand is played, one line once it is over (#252).
describe("Post Round Tips", () => {
  const check = (codes, options) => dealt(codes, { help: "check", ...options });

  it("says nothing before or after a move", () => {
    const s = check(["10", "10", "6", "7"], { rules: { surrender: "none" } });
    expect(tip(s)).toEqual({ text: "", rec: [] });
    expect(tip(act(s, "HIT", { refill: () => stackedShoe(["2"]) }))).toEqual({ text: "", rec: [] });
    expect(tip(act(s, "STAND"))).toEqual({ text: "", rec: [] }); // a move that differs, the dealer still to play
  });

  it("names a move that differs once the round is over, and words the announcement apart from the line", () => {
    const s = finish(act(check(["10", "10", "6", "7"], { rules: { surrender: "none" } }), "STAND"));
    const line = "Worth knowing. Next time: hit 16 against a 10.";
    expect(tip(s)).toEqual({ text: line, rec: [], announce: `Round tip: ${line}`, announceKey: 1 });
  });

  it("never rings a key", () => {
    expect(tip(check(["6", "6", "5", "7"])).rec).toEqual([]);
  });

  it("an offer miss: insurance taken is named after the round", () => {
    const s = run(check(["10", "A", "7", "7"], { rules: { surrender: "none" } }), { type: "TAKE_INSURANCE" });
    expect(roundLine(run(s, { type: "PEEK" }))).toMatch(/say no to insurance\.$/);
  });

  it("No thanks: the miss among the offers it closed is the one named", () => {
    const s = run(check(["10", "A", "6", "7"], { rules: { surrender: "early" } }), { type: "DECLINE_OFFERS" });
    expect(roundLine(run(s, { type: "PEEK" }))).toMatch(/surrender 16 against an ace\.$/); // insurance matched, surrender did not
    const rich = check(["10", "A", "10", "7"], { strategy: "basic-dev", rules: { surrender: "early" } });
    const declined = run({ ...rich, runningCount: 9 }, { type: "DECLINE_OFFERS" });
    expect(roundLine(run(declined, { type: "PEEK" }))).toMatch(/take insurance\.$/); // the first of the closed offers that differs
  });
});

describe("between rounds", () => {
  const played = { rounds: 1, net: 0, wins: 0, losses: 0 };
  const session = (decisions, misses) => tip(between({ session: { ...played, decisions, misses } })).text;

  it("shows the session once a round has been settled, the correct moves rounded as Analytics does", () => {
    expect(tip(between({ session: { ...initialGameState.session, decisions: 4, misses: 1 } })).text).toBe(""); // no round yet
    expect(session(0, 0)).toBe("Session $0 · 0 won, 0 lost");
    expect(session(2, 0)).toBe("Session $0 · 0 won, 0 lost · 100% correct moves");
    expect(session(4, 1)).toBe("Session $0 · 0 won, 0 lost · 75% correct moves");
    expect(session(3, 1)).toBe("Session $0 · 0 won, 0 lost · 67% correct moves");
    expect(session(37, 3)).toBe("Session $0 · 0 won, 0 lost · 92% correct moves");
    expect(session(200, 1)).toBe("Session $0 · 0 won, 0 lost · 99% correct moves");
    const sofar = { rounds: 10, net: 75, wins: 6, losses: 4, decisions: 100, misses: 8 };
    const text = "Session +$75 · 6 won, 4 lost · 92% correct moves";
    expect(tip(between({ session: sofar, phase: GamePhases.END_ROUND })).text).toBe(text);
    expect(tip(between({ session: sofar }, "check"))).toEqual({ text, rec: [], lines: [text.split(" · ")] });
    expect(tip(between({ session: { ...sofar, net: -1234.5 } }, "check")).text).toMatch(/^Session -\$1,234\.50 · /);
  });

  const ramp = { ...STRATEGIES["basic-dev"], id: "own-ramp", betRamp: "10:1,2,3,4,5" };
  it.each([[-3, "$10"], [0, "$10"], [1, "$10"], [2, "$20"], [3, "$30"], [4, "$40"], [5, "$50"], [11, "$50"]])(
    "Coach with a ramp at TC %i suggests %s", (count, bet) => {
      expect(tip(between({ strategy: ramp, runningCount: count })).text).toBe(`Suggested bet ${bet}`);
    });

  it("the built-in deviations ramp is 1, 1, 2, 4, 8 of the table's unit (#260)", () => {
    const at = (betUnit) => (count) => tip(between({ strategy: STRATEGIES["basic-dev"], betUnit, runningCount: count })).text.split(" · ")[0];
    expect([1, 2, 3, 4, 5].map(at(25))).toEqual(["$25", "$25", "$50", "$100", "$200"].map((bet) => `Suggested bet ${bet}`));
    expect([1, 2, 3, 4, 5].map(at(10))).toEqual(["$10", "$10", "$20", "$40", "$80"].map((bet) => `Suggested bet ${bet}`));
  });

  it("uses the true count, not the running one, and puts the suggestion on its own row under the session", () => {
    const shoe = stackedShoe(Array(104).fill("7")); // two decks left
    const t = tip(between({ strategy: ramp, shoe, runningCount: 6, session: { ...played, decisions: 1, misses: 0 } }));
    expect(t.lines).toEqual([["Session $0", "0 won, 0 lost", "100% correct moves"], ["Suggested bet $30"]]);
    expect(t.text).toBe(t.lines.flat().join(" · "));
  });

  it("suggests nothing without a ramp, outside Coach, or once the round is being swept", () => {
    expect(tip(between({ runningCount: 4 })).text).toBe("");
    expect(tip(between({ strategy: ramp, runningCount: 4 }, "check")).text).toBe("");
    expect(tip(between({ strategy: ramp, runningCount: 4, phase: GamePhases.END_ROUND })).text).toBe("");
  });
});

// Before the deal the first row is what happened and the second what to bet (#252 round 2): the round's tip no longer hides the bet.
describe("the two rows before the deal", () => {
  const ramp = { ...STRATEGIES["basic-dev"], id: "own-ramp", betRamp: "10:1,2,3,4,5" };
  // a round played with Coach, then the next betting step, the round's tip still kept (auto deal)
  const swept = (extra) => {
    const done = finish(act(dealt(["10", "10", "9", "7"], { rules: { resetInitialBet: true, autoDeal: true } }), "STAND"));
    return { ...run(done, { type: "CONTINUE" }, { type: "END_ROUND", shoe: stackedShoe(["2"]) }), strategy: ramp, ...extra };
  };

  it("shows the last round's tip first and the suggested bet under it", () => {
    const s = swept();
    expect([s.phase, !!s.lastRound]).toEqual([GamePhases.PRE_DEAL, true]);
    const t = tip(s);
    expect(t.lines).toHaveLength(2);
    expect(t.lines[0]).toEqual(expect.any(String));
    expect(t.lines[1]).toEqual(["Suggested bet $10"]);
    expect(t.text).toBe(`${t.lines[0]} · Suggested bet $10`);
    expect(t.announce).toBe(`Round tip: ${t.lines[0]}`); // the bet is not announced with it
    // the sweep and the results: the tip alone, no bet yet
    expect(tip({ ...s, phase: GamePhases.END_ROUND }).lines).toEqual([t.lines[0]]);
    expect(tip({ ...s, phase: GamePhases.POST_ROUND }).text).toBe(t.lines[0]);
    // Post Round Tips has the tip and never a bet
    expect(tip({ ...s, settings: { ...s.settings, strategyHelp: "check" } }).lines).toEqual([t.lines[0]]);
    // no tip left: the session takes the first row
    expect(tip({ ...s, lastRound: null }).lines).toEqual([["Session +$10", "1 won, 0 lost", "100% correct moves"], ["Suggested bet $10"]]);
  });

  it("never says a run of rounds or the count", () => {
    for (const runningCount of [-4, 0, 7]) {
      for (const s of [swept({ runningCount }), swept({ runningCount, lastRound: null })]) expect(tip(s).text).not.toMatch(/in a row|\bcount\b/i);
    }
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
  const play = (codes, strategy, options) => dealtWith(dealt(codes, options), strategy);
  const HARD_11 = 6, HARD_16 = 11, PAIR_10 = 32; // a pair that may be split is played from its pair row (8 + 24)
  const HIT_11 = ["6", "6", "5", "7", "2", "10"]; // 11 vs 6, a 2 if hit

  it("is what Coach says and rings, with a why of its own where basic strategy would differ", () => {
    const t = tip(play(["6", "6", "5", "7"], own(HARD_11, "6", "S")));
    expect(t).toMatchObject({ text: "Stand", rec: ["stand"], b: "differs", label: { kind: "rule", text: "Your rule" } });
    expect(t.why).toBe("Your chart says stand. Basic strategy says double.");
  });

  it("keeps basic strategy's why where the two agree", () => {
    const t = tip(play(["6", "6", "5", "7"], own(HARD_16, "10", "S")));
    expect(t).toMatchObject({ b: "same", label: null });
    expect(t.why).toBe("You have the edge: double against a 6.");
  });

  it("gives the count's why when a deviation decides", () => {
    const s = { ...play(["10", "10", "6", "7"], own(PAIR_10, "2", "H", { deviations: true }), { rules: { surrender: "none" } }), runningCount: 4 };
    expect(tip(s).why).toBe("At count +1 or more, stand. Basic strategy says hit.");
  });

  it.each([
    ["declines a surrender basic strategy takes", ["10", "10", "6", "7"], HARD_16, "H", "No surrender", "Your chart says not to surrender. Basic strategy says surrender."],
    ["takes a surrender basic strategy declines", ["10", "10", "10", "7"], PAIR_10, "R", "Surrender", "Your chart says surrender. Basic strategy says not to surrender."],
  ])("at early surrender it %s, and says so", (_, codes, row, code, text, why) => {
    const t = tip(play(codes, own(row, "10", code), { rules: { surrender: "early" } }));
    expect(t.text).toBe(text);
    expect(t).toMatchObject({ b: "differs", label: { kind: "rule", text: "Your rule" } });
    expect(t.why).toBe(why);
  });

  it("grades a move against its own chart in the round's line", () => {
    const strategy = own(HARD_11, "6", "S", { name: "A very long strategy name" });
    const hit = act(play(HIT_11, strategy, { help: "check" }), "HIT");
    expect(roundLine(hit)).toMatch(/stand on 11 against a 6( if you can't double)?\.$/);
    const matched = act(play(HIT_11, strategy, { help: "check" }), "STAND");
    expect(roundLine(matched)).not.toContain("11 against");
  });

  it("suggests the bet of its own ramp, and none without one", () => {
    const strategy = own(HARD_11, "6", "S", { betRamp: "10:1,2,3,4,5" });
    expect(tip(between({ strategy, runningCount: 4 })).text).toBe("Suggested bet $40");
    expect(tip(between({ strategy: { ...strategy, betRamp: null }, runningCount: 4 })).text).toBe("");
  });
});

// Round 1 (#250): the suggestion never asks more of a spot than the balance covers over the spots in play.
describe("the suggested bet and the balance", () => {
  const ramp = (unit) => ({ ...STRATEGIES["basic-dev"], id: "own-ramp", betRamp: `${unit}:1,1,1,1,1` });
  const line = ({ unit = 100, credits, spots = 1, circle = 0, chips }) => {
    const s = between({ strategy: ramp(unit), betCircle: circle });
    return tip({ ...s, settings: { ...s.settings, handSpots: spots, ...(chips && { chipValues: chips }) } }, { credits }).text;
  };

  it.each([
    ["is the ramp's own where it fits", { credits: 1000 }, "Suggested bet $100"],
    ["is the ramp's own when it takes the whole balance", { credits: 100 }, "Suggested bet $100"],
    ["is capped by the balance when that is below the unit", { credits: 40 }, "Suggested bet $40"],
    ["drops the cents a chip cannot make", { credits: 40.5 }, "Suggested bet $40"],
    ["is per spot above one, even uncapped", { credits: 1000, spots: 2 }, "Suggested bet $100 per spot"],
    ["is capped by the balance over the spots in play", { credits: 250, spots: 3 }, "Suggested bet $83 per spot"],
    ["counts chips already in the circles", { credits: 0, circle: 100 }, "Suggested bet $100"],
    ["counts them with what is left, over the spots", { credits: 50, circle: 100, spots: 2 }, "Suggested bet $75 per spot"],
    ["holds while the whole balance is in the circle", { credits: 0, circle: 50 }, "Suggested bet $50"],
    ["is made of the rack's chosen chips", { unit: 500, credits: 199, chips: "25,100" }, "Suggested bet $175"],
    ["is made of those chips when the balance covers it too", { unit: 15, credits: 1000, chips: "10,25" }, "Suggested bet $10"],
    ["is the most they can make, not only the biggest chip first", { unit: 30, credits: 1000, chips: "10,25" }, "Suggested bet $30"],
    ["is left out when it is under the smallest chip shown", { unit: 10, credits: 1000, chips: "25,100" }, ""],
    ["falls back to the largest chip that fits when none chosen does", { credits: 40, chips: "100" }, "Suggested bet $25"],
    ["is left out with no balance", { credits: 0 }, ""],
    ["is left out when a spot's share is under the smallest chip", { credits: 2, spots: 3 }, ""],
    ["is left out when the smallest chip the rack shows is more than a spot's share", { credits: 60, spots: 3, chips: "25,100" }, ""],
  ])("%s", (_, args, text) => {
    expect(line(args)).toBe(text);
  });

  it.each([["1,5,25", 1, 137], ["25,100", 1, 199], ["25,100", 3, 160], ["25,100", 3, 60], ["100", 2, 90]])(
    "holds still while chips are placed (rack %s, %i spots, %i)", (chips, spots, balance) => {
      const empty = line({ unit: 1000, credits: balance, spots, chips });
      for (let circle = 1; circle <= balance; circle++) expect(line({ unit: 1000, credits: balance - circle, circle, spots, chips })).toBe(empty);
    });

  it("says $0 where the ramp sits the count out", () => {
    expect(tip(between({ strategy: ramp(10), runningCount: 0 }), { credits: 0 }).text).toBe("");
    expect(tip(between({ strategy: { ...ramp(10), betRamp: "10:0,0,1,1,1" } }), { credits: 0 }).text).toBe("Suggested: sit out");
  });

  it("never suggests more than the balance covers over the spots in play", () => {
    let suggested = 0;
    for (const spots of [1, 2, 3]) for (const chips of ["1,5,25", "25,100", "100"]) for (let credits = 0; credits <= 400; credits += 3.5) {
      const shown = /Suggested bet \$([\d,.]+)/.exec(line({ unit: 1000, credits, spots, chips }));
      suggested += shown ? 1 : 0;
      if (shown) expect(Number(shown[1].replace(/,/g, "")) * spots, `${spots} spots, chips ${chips}, balance ${credits}`).toBeLessThanOrEqual(credits);
    }
    expect(suggested).toBeGreaterThan(500);
  });
});

// The Strategy help choices (#250, #252): hold them to what they say.
describe("what the Strategy help choices promise", () => {
  it("Coach names the move before it is played; Post Round Tips says nothing until the round is over", () => {
    const coach = dealt(["10", "10", "10", "9"]);
    expect(tip(coach)).toMatchObject({ text: "Stand", rec: ["stand"] });
    const check = dealt(["10", "10", "10", "9"], { help: "check" });
    expect(tip(check)).toMatchObject({ text: "", rec: [] });
    const hit = act(check, "HIT", { refill: () => stackedShoe(["A"]) });
    expect(tip(hit)).toMatchObject({ text: "", rec: [] });
    expect(roundLine(hit)).toMatch(/next time,? stand on (10s|20) against a 10\.$/);
  });
});

// ---- the tip bar's "b", its one label and the "i"'s figure sentences (#252) ----
const UPS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "A"];
const allOf = (code, patch) => ({ id: "11111111-2222-3333-4444-555555555555", name: "Mine", chart: code.repeat(340), deviations: false, betRamp: null, ...patch });
const withStrategy = (codes, strategy, options) => dealtWith(dealt(codes, options), strategy);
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
    expect(t.why).toBe("Your chart says not to surrender. Basic strategy says surrender.");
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
    expect(tip(near(s, 0.019)).label).toEqual({ kind: "close", text: "Nearly even odds" });
    expect(tip(near(s, -0.019)).label).toEqual({ kind: "close", text: "Nearly even odds" });
    expect(tip(near(s, 0.021)).label).toBeNull();
    expect(tip(near(s, -0.021)).label).toBeNull();
    // one sentence, true whichever of the two averages more, naming the suggestion as still the suggestion
    const note = /Nearly even odds: (hitting|standing|doubling|splitting|surrendering|tripling) does about as well on average\. (Hitting|Standing|Doubling|Splitting|Surrendering) is still the suggestion\./;
    for (const gap of [0.019, 0, -0.019]) expect(tip(near(s, gap)).why).toMatch(note);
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
    expect(t.why).not.toContain("not possible now");
    expect(t.why).not.toContain("Nearly even");
  });

  it("can't beats close call, and only one of their sentences is said", () => {
    const s = dealt(["6", "6", "5", "7"]);
    const t = tip(level(s), { credits: 0 });
    expect(t.label).toEqual({ kind: "blocked", text: "Can't double" });
    expect(t.why).toContain("Doubling is best here");
    expect(t.why).not.toContain("Nearly even");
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
    expect(tip(close).label).toEqual({ kind: "close", text: "Nearly even odds" });
    expect(tip(close).why).toContain("Nearly even odds: taking insurance does about as well on average. Saying no is still the suggestion.");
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
    ["even money against playing on", 1.01, "Nearly even odds: taking even money does about as well on average. Keeping your blackjack is still the suggestion."],
    ["playing on just behind", 0.99, "Nearly even odds: taking even money does about as well on average. Keeping your blackjack is still the suggestion."],
    ["both the same", 1, "Nearly even odds: taking even money does about as well on average. Keeping your blackjack is still the suggestion."],
  ])("%s", (_, declineEvenMoney, sentence) => {
    const s = tweak(dealt(["A", "A", "K", "7"], { rules: { blackjackPaysImmediately: false } }), () => ({ declineEvenMoney }));
    expect(tip(s).label).toEqual({ kind: "close", text: "Nearly even odds" });
    expect(tip(s).why).toContain(sentence);
  });

  it("is no close call where even money is well behind", () => {
    const s = tweak(dealt(["A", "A", "K", "7"], { rules: { blackjackPaysImmediately: false } }), () => ({ declineEvenMoney: 1.04 }));
    expect(tip(s).label).toBeNull();
  });

  // surrender against playing on: (1 - natural) x the best move - natural, within 2% of the bet of -0.5
  it.each([
    ["surrender suggested, playing on close behind", ["10", "10", "6", "7"], -0.51, "Nearly even odds: playing on does about as well on average. Surrendering is still the suggestion."],
    ["playing on suggested, surrender close behind", ["10", "10", "10", "7"], -0.49, "Nearly even odds: surrendering does about as well on average. Playing on is still the suggestion."],
    ["surrender suggested, playing on averaging more", ["10", "10", "6", "7"], -0.49, "Nearly even odds: playing on does about as well on average. Surrendering is still the suggestion."],
    ["playing on suggested, surrender averaging more", ["10", "10", "10", "7"], -0.51, "Nearly even odds: surrendering does about as well on average. Playing on is still the suggestion."],
  ])("early surrender: %s", (_, codes, on, sentence) => {
    const level = () => ({ natural: 0, stand: on, hit: on - 1, double: on - 1, split: on - 1 });
    const s = tweak(dealt(codes, { rules: { surrender: "early" } }), level);
    expect(tip(s).label).toEqual({ kind: "close", text: "Nearly even odds" });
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

  // what a percentage means is said once, under Settings > Show odds (oddsNote), no longer in every "i"
  it("adds nothing about what a percentage is where there is nothing else to say", () => {
    const shown = tip(odds(["6", "6", "5", "7"])).why;
    expect(shown).toBe(tip(dealt(["6", "6", "5", "7"])).why);
    expect(shown).not.toMatch(/percent|chance to win/i);
  });

  it("says another move wins more often where it does but earns less, with the two chances", () => {
    const soft = odds(["A", "6", "8", "7"]);
    const { win, double, stand } = stored(soft);
    expect(double).toBeGreaterThan(stand);
    expect(win.stand).toBeGreaterThan(win.double);
    expect(tip(soft).why).toContain(`Stand wins more often (${pct(win.stand)} vs ${pct(win.double)}), but Double earns more.`);
  });

  it("gives the figures as the dock does: a near certainty is 99%, and no more often than another 99% (#238)", () => {
    const soft = odds(["A", "6", "8", "7"]);
    const [[request, answer]] = Object.entries(soft.answers);
    const why = (win) => tip({ ...soft, answers: { [request]: { ...answer, win: { ...answer.win, ...win } } } }).why;
    expect(why({ stand: 0.997, double: 0.4 })).toContain("Stand wins more often (99% vs 40%)");
    expect(why({ stand: 0.997, double: 0.99, hit: 0.4 })).not.toContain("wins more often");
  });

  it("of two moves shown at the same percentage it names the one that earns more (#238)", () => {
    const soft = odds(["A", "6", "8", "7"]);
    const [[request, answer]] = Object.entries(soft.answers);
    const why = (ev) => tip({ ...soft, answers: { [request]: { ...answer, ...ev, win: { ...answer.win, stand: 0.424, hit: 0.416, double: 0.39 } } } }).why;
    expect(why({ double: 0.1, stand: -0.2, hit: -0.1 })).toContain("Hit wins more often (42% vs 39%)");
    expect(why({ double: 0.1, stand: -0.1, hit: -0.2 })).toContain("Stand wins more often (42% vs 39%)");
  });

  it("calls Split's chance \"about\" there too", () => {
    const pair = odds(["6", "7", "6", "7"]);
    const { win } = stored(pair);
    expect(tip(pair).why).toContain(`Split wins more often (about ${pct(win.split)} vs ${pct(win.hit)}), but Hit earns more.`);
  });

  it("says so too where the chart's move is not the best one for these cards", () => {
    const s = dealtWith(odds(["10", "6", "10", "7"]), allOf("H"));
    const { win } = stored(s);
    expect(tip(s).why).toContain(`Stand wins more often (${pct(win.stand)} vs ${pct(win.hit)}) and earns more with these cards.`);
  });

  it("says nothing of the kind where the suggested move wins as often as any", () => {
    expect(tip(odds(["10", "6", "10", "7"])).why).not.toContain("wins more often");
  });

  it("Coach off: the \"i\" is \"About these figures\", about the best average return, and there with Post Round Tips too", () => {
    for (const help of ["off", "check"]) {
      const t = tip(odds(["A", "6", "8", "7"], { help }));
      expect(t).toMatchObject({ text: "", rec: [], whyName: "About these figures" });
      expect(t.why).toMatch(/^Stand wins more often \(\d+% vs \d+%\), but Double earns more\.$/);
      expect(t).not.toHaveProperty("b");
      expect(t).not.toHaveProperty("label");
    }
    expect(tip(odds(["A", "6", "8", "7"], { help: "off" }), { busy: true })).toBeNull(); // GameBoard keeps the line with empty words
    expect(tip(dealt(["A", "6", "8", "7"], { help: "off" }))).toBeNull();
  });

  it("has no \"i\" with nothing to say: before the answer is in, or where the best move also wins most", () => {
    for (const s of [dealt(["9", "6", "9", "7"], { help: "off", rules: { showOdds: true } }), odds(["10", "6", "10", "7"], { help: "off" })]) expect(tip(s)).toBeNull();
    expect(tip(odds(["10", "6", "10", "7"], { help: "check" }))).toEqual({ text: "", rec: [] });
  });

  it("insurance alone: says what its figure is, and only that", () => {
    expect(tip(odds(["10", "A", "7", "7"], { help: "off", rules: { surrender: "none" } })).why).toBe(INSURANCE_NOTE);
    expect(tip(odds(["10", "A", "7", "7"], { rules: { surrender: "none" } })).why).toContain(INSURANCE_NOTE);
  });

  it("insurance with surrender: still says what the insurance figure is", () => {
    expect(tip(odds(["10", "A", "6", "7"], { help: "off", rules: { surrender: "early" } })).why).toBe(INSURANCE_NOTE);
  });

  it("even money: the sure win is set against playing on, which earns more", () => {
    const s = odds(["A", "A", "K", "7"], { help: "off", rules: { blackjackPaysImmediately: false } });
    const { win } = stored(s);
    expect(tip(s).why).toBe(`Even money wins more often (100% vs ${pct(win.declineEvenMoney)}), but playing on earns more.`);
  });

  it("even money: where it is also the better average there is nothing to set against it", () => {
    const s = odds(["A", "A", "K", "7"], { help: "off", rules: { blackjackPaysImmediately: false } });
    const [request, answer] = Object.entries(s.answers)[0];
    expect(tip({ ...s, answers: { [request]: { ...answer, declineEvenMoney: 0.9 } } })).toBeNull();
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
    expect(tip(s).why).not.toContain("not possible now");
  });
});

describe("a split hand's tip is about the hand being played (#252)", () => {
  it("is the move alone, with no spot or hand number", () => {
    // spot 1: 3, 3; spot 2: 8, 8; the dealer shows 2. Split cards: 9 to hand 1, king to hand 2, then spot 2's 5 and 4
    let s = dealt(["3", "8", "2", "3", "8", "7", "9", "K", "5", "4"], { bets: [10, 10] });
    expect(tip(s).text).toBe("Split");
    s = act(s, "SPLIT");
    expect(tip(s).text).toBe("Hit");
    s = act(s, "STAND");
    s = run(s, { type: nextAutoAction(s) }); // hand 2's card
    expect(tip(s).text).toBe("Stand");
    s = act(s, "STAND");
    expect(tip(s).text).toBe("Split");
    s = act(s, "SPLIT");
    expect(tip(s).text).toMatch(/^[A-Z][a-z]+$/);
  });

  it("is the move of the hand being played after a split with one spot", () => {
    let s = act(dealt(["3", "2", "3", "7", "9", "K"]), "SPLIT");
    expect(tip(s).text).toBe("Hit");
    s = act(s, "STAND");
    s = run(s, { type: nextAutoAction(s) });
    expect(tip(s).text).toBe("Stand");
  });
});

describe("Bet suggestions switched off (#252)", () => {
  const off = { ...initialGameState.settings, strategyHelp: "coach", suggestBets: false };

  it("Coach suggests no bet, from the strategy's ramp or a betting strategy", () => {
    for (const extra of [{ strategy: STRATEGIES["basic-dev"] }, { betting: PRESETS[0] }]) {
      expect(tip(between(extra)).text).toMatch(/^Suggested bet /);
      expect(tip(between({ ...extra, settings: off })).text).toBe("");
    }
  });
});

// The chosen saved strategy's list failed to load: nothing can be tipped, and the line says why.
describe("a chosen strategy that cannot be loaded (#256)", () => {
  const NOTE = "Couldn't load your strategy. No tips yet, still trying.";
  const HAND = ["10", "10", "6", "7"];
  const said = (state) => tipFor(state, { credits: 1000, busy: false, failed: true });
  const unloaded = (s) => dealtWith(s, UNLOADED);

  it.each(["coach", "check"])("with %s, says so before the deal, in the round and after it, and rings no key", (help) => {
    const playing = unloaded(dealt(HAND, { help }));
    expect(said(playing)).toMatchObject({ text: NOTE, rec: [] });
    expect(said(between({ strategy: UNLOADED }, help))).toMatchObject({ text: NOTE, rec: [] });
    expect(said(finish(playing))).toMatchObject({ text: NOTE, rec: [] });
  });

  it("says nothing while the list is only loading, on a built-in, or with help off", () => {
    const playing = unloaded(dealt(HAND));
    expect(tipFor(playing, { credits: 1000, busy: false }).text).toBe("");
    expect(said(dealt(HAND))).toEqual(tip(dealt(HAND)));
    expect(said(dealt(HAND)).text).not.toBe(NOTE);
    expect(said(unloaded(dealt(HAND, { help: "off" })))).toBeNull();
  });

  it("says nothing once a built-in is chosen, even in the round dealt while the list was out", () => {
    const switched = { ...unloaded(dealt(HAND)), strategy: STRATEGIES.basic };
    expect(said(switched).text).toBe("");
  });
});
