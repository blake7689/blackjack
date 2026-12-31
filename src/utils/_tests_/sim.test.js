// The simulator's pure side (#3, criteria 19 and 20): params, the driver over the real reducer, the stored summary and the worker's message.
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";
import { createShoe, mulberry32, cardsRemaining, shownTrueCount } from "../cards";
import { GamePhases } from "../constants/gamePhases";
import { initialGameState } from "../gameReducer";
import { houseEdge } from "../houseEdge";
import { simulate } from "../sim/simulate";
import { RULE_PRESETS } from "../rulePresets";
import { suggestedBet } from "../strategy/advice";
import { basicChart } from "../strategy/charts";
import { STANDARD_RULES } from "../strategy/deviations";
import { minimumBet, playRun, SERIES_POINTS } from "../sim/driver";
import { cleanParams, MAX_BANKROLL, MAX_BET, SIM_ROUNDS } from "../sim/params";
import { figures, fit, readSummary, runSimulation, SUMMARY_LIMIT } from "../sim/summary";
import { defaultName, differenceText, runTitle } from "../sim/view";

// Every action the driver gives the real reducer, with the state it was given to; only while `log.on`.
const log = vi.hoisted(() => ({ on: false, entries: [] }));
vi.mock("../gameReducer", async (original) => {
  const real = await original();
  return { ...real, gameReducer: (state, action) => { if (log.on) log.entries.push({ state, action }); return real.gameReducer(state, action); } };
});
const record = (run) => {
  log.entries = [];
  log.on = true;
  try { return { result: run(), entries: log.entries }; } finally { log.on = false; }
};
// A move the odds cannot price (the calculator has no figure for it); only while `unpriced.on`.
const unpriced = vi.hoisted(() => ({ on: false }));
vi.mock("../odds/cost", async (original) => {
  const real = await original();
  return { ...real, missCost: (...args) => (unpriced.on ? null : real.missCost(...args)) };
});
const of = (entries, type) => entries.filter((e) => e.action.type === type);
const tcOf = (state) => shownTrueCount(state.runningCount, cardsRemaining(state.shoe));

vi.setConfig({ testTimeout: 60_000 }); // whole simulator runs, several times slower under coverage
afterEach(() => vi.unstubAllGlobals());

const STRATEGY = { name: "Basic strategy", chart: null, deviations: false, betRamp: null };
const raw = (patch = {}) => ({ v: 1, rules: RULE_PRESETS.Vegas, spots: 1, rounds: 800, bankroll: 1_000_000, bet: 10, seed: 7, strategy: STRATEGY, ...patch });
const params = (patch) => cleanParams(raw(patch));
const custom = (letter = "S", patch) => ({ name: "Mine", chart: letter.repeat(340), deviations: false, betRamp: null, ...patch });
const DEV = { name: "Basic + deviations", chart: null, deviations: true, betRamp: "25:1,1,2,4,8" };

describe("a seeded shoe", () => {
  const faces = (shoe) => shoe.map((c) => `${c.type}${c.rank}${c.suit}`).join();
  it("is the same for the same seed, cut card included, and differs for another", () => {
    expect(faces(createShoe(2, true, mulberry32(5)))).toBe(faces(createShoe(2, true, mulberry32(5))));
    expect(faces(createShoe(2, true, mulberry32(6)))).not.toBe(faces(createShoe(2, true, mulberry32(5))));
  });
  it("gives numbers in [0, 1)", () => {
    const rng = mulberry32(0xffffffff);
    for (let i = 0; i < 1000; i++) { const n = rng(); expect(n >= 0 && n < 1).toBe(true); }
  });
});

describe("cleanParams", () => {
  it("keeps only the table rules of a settings object, resolves the chart and rounds money to cents", () => {
    const clean = params({ rules: { ...initialGameState.settings, ...RULE_PRESETS.Europe }, bet: 10.005, bankroll: 99.999 });
    expect(Object.keys(clean.rules).sort()).toEqual([...Object.keys(RULE_PRESETS.Vegas), "includeCutCard"].sort());
    expect(clean.strategy.chart).toBe(basicChart(clean.rules));
    expect(clean.bankroll).toBe(100);
    expect(clean.bet).toBe(10.01);
    expect(cleanParams(clean)).toEqual(clean); // cleaning twice changes nothing
  });

  it("accepts the limits", () => {
    for (const rounds of SIM_ROUNDS) expect(params({ rounds })).not.toBeNull();
    expect(params({ bankroll: MAX_BANKROLL, bet: MAX_BET, seed: 0xffffffff, spots: 3 })).not.toBeNull();
    expect(params({ seed: 0, bet: 0.01 })).not.toBeNull();
  });

  it.each([
    ["nothing", undefined], ["null", null], ["a string", "run"], ["a number", 5], ["an array", []],
    ["another version", raw({ v: 2 })], ["a string version", raw({ v: "1" })],
    ["no rules", raw({ rules: null })], ["rules as text", raw({ rules: "Vegas" })],
    ["no strategy", raw({ strategy: null })], ["a strategy as text", raw({ strategy: "basic" })],
    ["huge rounds", raw({ rounds: 1e12 })], ["rounds off the list", raw({ rounds: 801 })], ["rounds as text", raw({ rounds: "800" })],
    ["no spots", raw({ spots: 0 })], ["four spots", raw({ spots: 4 })], ["spots as text", raw({ spots: "1" })],
    ["no bankroll", raw({ bankroll: 0 })], ["a negative bankroll", raw({ bankroll: -5 })], ["a huge bankroll", raw({ bankroll: MAX_BANKROLL + 1 })],
    ["an endless bankroll", raw({ bankroll: Infinity })], ["a bankroll as text", raw({ bankroll: "1000" })], ["a NaN bankroll", raw({ bankroll: NaN })],
    ["a bet under a cent", raw({ bet: 0.001 })], ["a huge bet", raw({ bet: MAX_BET + 1 })], ["a null bet", raw({ bet: null })],
    ["a negative seed", raw({ seed: -1 })], ["a seed past 32 bits", raw({ seed: 2 ** 32 })], ["a fraction seed", raw({ seed: 1.5 })], ["no seed", raw({ seed: undefined })],
    ["a short chart", raw({ strategy: custom("S", { chart: "S".repeat(339) }) })], ["a chart with other letters", raw({ strategy: custom("X") })],
    ["a chart that is an array", raw({ strategy: custom("S", { chart: Array(340).fill("S") }) })],
    ["a ramp of four", raw({ strategy: custom("S", { betRamp: "25:1,2,3,4" }) })], ["a ramp with a huge unit", raw({ strategy: custom("S", { betRamp: "100000:1,1,1,1,1" }) })],
    ["a ramp that is not text", raw({ strategy: custom("S", { betRamp: 25 }) })],
  ])("rejects %s", (_, input) => expect(cleanParams(input)).toBeNull());

  it("cleans hostile rules and strategy fields rather than passing them on", () => {
    const clean = params({
      rules: { deckCount: 1e9, maxSplitHands: "lots", surrender: "always", dealerHitsSoft17: "yes", handSpots: 3, evil: "<img>" },
      strategy: { name: "n".repeat(500), chart: null, deviations: "yes", extra: 1 },
    });
    expect(clean.rules).not.toHaveProperty("evil");
    expect(clean.rules).not.toHaveProperty("handSpots");
    expect(clean.rules).toMatchObject({ deckCount: 8, maxSplitHands: 4, surrender: RULE_PRESETS.Vegas.surrender, dealerHitsSoft17: RULE_PRESETS.Vegas.dealerHitsSoft17 });
    expect(clean.strategy).toEqual({ name: "n".repeat(40), chart: basicChart(clean.rules), deviations: false, betRamp: null });
    expect(params({ strategy: {} }).strategy.name).toBe("");
  });

  // Saved params are client-written JSON and cleanParams runs while SavedRuns renders: a throw here takes the page down.
  it("does not throw on a name that JSON can make unprintable", () => {
    const hostile = JSON.parse(JSON.stringify(raw({ strategy: { name: { toString: 1, valueOf: 1 } } })));
    expect(() => cleanParams(hostile)).not.toThrow();
  });

  it("fits the server's 2000 characters at its longest", () => {
    const longest = params({
      rules: { ...RULE_PRESETS.Singapore, deckCount: 8, maxSplitHands: 4 }, spots: 3, rounds: 100000, bankroll: 999_999_999.99, bet: 999_999.99, seed: 0xffffffff,
      strategy: { name: "\u0001".repeat(40), chart: "q".repeat(340), deviations: false, betRamp: "99999:999,999,999,999,999" }, // control characters escape to 6 each
    });
    expect(longest.strategy.name).toHaveLength(40);
    expect(JSON.stringify(longest).length).toBeLessThanOrEqual(2000);
  });
});

describe("determinism (criterion 19)", () => {
  it("gives identical JSON for the same params and seed, without Math.random, and another seed differs", () => {
    const p = params({ strategy: DEV, bankroll: 100_000 });
    const first = JSON.stringify(runSimulation(p));
    vi.spyOn(Math, "random").mockImplementation(() => { throw new Error("Math.random in a run"); });
    expect(JSON.stringify(runSimulation(p))).toBe(first);
    expect(JSON.stringify(runSimulation({ ...p, seed: p.seed + 1 }))).not.toBe(first);
    vi.restoreAllMocks();
  });

  it("is reproduced by params stored as JSON and cleaned again, though the strategy was edited or deleted meanwhile", () => {
    const mine = custom("S", { betRamp: "10:1,1,2,4,8" });
    const p = params({ strategy: mine });
    const stored = JSON.stringify(p);
    const first = runSimulation(p);
    Object.assign(mine, { chart: "H".repeat(340), betRamp: null, name: "Changed" });
    expect(JSON.stringify(p)).toBe(stored);
    expect(p.strategy.chart).toBe("S".repeat(340));
    expect(runSimulation(cleanParams(JSON.parse(stored)))).toEqual(first);
  });

  it("replays the same shoes for basic strategy: the comparison is a basic run at the smallest bet", () => {
    const mine = runSimulation(params({ strategy: custom("S", { betRamp: "5:0,2,4,6,8" }) }));
    expect(mine.basic).toEqual(expect.objectContaining(runFigures(params({ bet: 10 })))); // 5 x 2, the smallest entry that is not 0
    const flat = runSimulation(params({ strategy: custom("S"), bet: 25 }));
    expect(flat.basic).toEqual(expect.objectContaining(runFigures(params({ bet: 25 }))));
  });
  const runFigures = (p) => {
    const { basic, cells, step, series, v, ...rest } = runSimulation(p);
    expect([basic, cells, v, step > 0, series.length > 0]).toEqual([null, [], 1, true, true]);
    return rest;
  };
});

describe("a run never touches money or the live game (criterion 19)", () => {
  it("calls nothing and leaves the reducer's starting state alone", () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const before = structuredClone(initialGameState);
    const { entries } = record(() => runSimulation(params({ strategy: DEV, spots: 2 })));
    expect(fetch).not.toHaveBeenCalled();
    expect(initialGameState).toEqual(before);
    // the settle (with its round summary and session accuracy) is never made: nothing to send
    expect(of(entries, "FINISH_RESULTS")).toEqual([]);
    expect(entries.length).toBeGreaterThan(800);
  });
});

describe("the driver's rules", () => {
  it("bets the ramp at the shown true count, and a flat bet without one", () => {
    const ramp = "10:1,2,3,4,8";
    const rules = { ...RULE_PRESETS.Vegas, deckCount: 1 };
    const { entries } = record(() => playRun(params({ rules, strategy: custom("S", { betRamp: ramp }) })));
    const bets = of(entries, "ADD_BET");
    expect(bets).toHaveLength(800);
    for (const { state, action } of bets) expect(action.spots[0]).toBe(suggestedBet(ramp, tcOf(state)));
    expect(new Set(bets.map((e) => e.action.spots[0])).size).toBeGreaterThan(2);
    const flat = record(() => playRun(params({ rules, bet: 7 }))).entries;
    expect(new Set(of(flat, "ADD_BET").map((e) => e.action.spots[0]))).toEqual(new Set([7]));
  });

  it("deals a ramp's 0 entry without counting it", () => {
    const ramp = "10:0,1,1,1,1";
    const { result: tally, entries } = record(() => playRun(params({ bankroll: 1000, strategy: custom("S", { betRamp: ramp }), rules: { ...RULE_PRESETS.Vegas, deckCount: 1 } })));
    const counted = of(entries, "ADD_BET").filter((e) => tcOf(e.state) >= 2).length;
    expect(tally.dealt).toBe(800);
    expect(counted).toBeGreaterThan(0);
    expect(tally.rounds).toBe(counted);
    expect(tally.staked).toBe(10 * counted);
    expect(tally.hands).toBe(counted);
  });

  it("is over when the ramp is all zeros, with no money and no expected value", () => {
    const summary = runSimulation(params({ strategy: custom("S", { betRamp: "0:1,1,1,1,1" }) }));
    expect(summary).toMatchObject({ dealt: 800, rounds: 0, hands: 0, net: 0, staked: 0, ev: null, ci: null, sd: null, brokeAt: null });
    expect(minimumBet(params({ strategy: custom("S", { betRamp: "0:1,1,1,1,1" }), bet: 3 }))).toBe(3);
    expect(minimumBet(params({ strategy: custom("S", { betRamp: "99999:999,999,999,999,999" }) }))).toBe(MAX_BET);
  });

  it("is broke before the first round when the bankroll cannot cover every spot", () => {
    for (const p of [params({ bankroll: 5 }), params({ bankroll: 25, spots: 3 })]) {
      expect(playRun(p)).toMatchObject({ brokeAt: 0, dealt: 0, rounds: 0, net: 0, series: [] });
    }
    const summary = runSimulation(params({ bankroll: 5 }));
    expect(summary).toMatchObject({ brokeAt: 0, net: 0, rounds: 0, evRounds: 800, series: [] }); // the expected value still covers the run
    expect(readSummary(summary)).toEqual(summary);
  });

  it("goes broke mid run, never loses more than the bankroll, and never bets more than is left", () => {
    const p = params({ bankroll: 130, strategy: custom("H", { betRamp: "10:1,5,5,5,5" }), rules: { ...RULE_PRESETS.Vegas, deckCount: 1 } });
    const { result: tally, entries } = record(() => playRun(p));
    expect(tally.brokeAt).toBeGreaterThan(0);
    expect(tally.brokeAt).toBeLessThan(800);
    expect(tally.dealt).toBe(tally.brokeAt);
    expect(tally.net).toBeGreaterThanOrEqual(-130);
    expect(tally.net).toBeLessThan(-120); // under 10 left
    expect(tally.series.at(-1)).toBe(Math.round(tally.net));
    for (const { action } of of(entries, "ADD_BET")) expect(action.spots[0]).toBeLessThanOrEqual(130 + tally.net + 1000);
  });

  it("gives the same expected value whether or not the bankroll lasted", () => {
    const poor = runSimulation(params({ bankroll: 30 }));
    const rich = runSimulation(params({ bankroll: MAX_BANKROLL }));
    expect(poor.brokeAt).not.toBeNull();
    expect(poor.rounds).toBeLessThan(800);
    for (const key of ["ev", "ci", "sd", "evRounds"]) expect(poor[key]).toBe(rich[key]);
  });

  // The two tables (#238): `full` and `differences` must be exactly an endless-bankroll run, however and whenever the money got in the way.
  const ramped = (ramp, deviations = true) => custom("S", { chart: null, betRamp: ramp, deviations });
  const oneDeck = { ...RULE_PRESETS.Vegas, deckCount: 1 };
  it.each([
    ["a flat bet that runs out", { bankroll: 100 }],
    ["a bet of odd cents", { bankroll: 25, bet: 7.77, rules: { ...RULE_PRESETS.Europe, deckCount: 1 }, strategy: DEV }],
    ["three spots, sat-out rounds and insurance, short of money", { spots: 3, bankroll: 600, seed: 11, rules: { ...RULE_PRESETS.Europe, deckCount: 1 }, strategy: ramped("10:0,1,2,4,8") }],
    ["a capped bet in a run that lasts", { bankroll: 600, seed: 2, rules: oneDeck, strategy: ramped("5:1,2,4,8,40") }],
    ["no second stake for doubles and splits", { spots: 2, bankroll: 40, rules: { ...RULE_PRESETS.Vegas, surrender: "early" }, strategy: custom("D") }],
    ["a chart that splits and doubles, no cut card", { spots: 3, bankroll: 90, rules: { ...oneDeck, includeCutCard: false }, strategy: custom("P") }],
    ["broke before the first round", { bankroll: 5, strategy: ramped("10:0,0,1,2,8") }],
    // the two seeds below each need one of the driver's `bound` checks and no other
    ["only a split, then a double, short of money", { spots: 3, bankroll: 60, seed: 2, strategy: custom("D", { chart: "D".repeat(240) + "P".repeat(100) }) }],
    ["only a capped bet on a blackjack, with nothing to decide", { bankroll: 100, seed: 16, strategy: ramped("10:50,1,50,50,50", false) }],
  ])("has the samples of an endless bankroll with %s", (_, patch) => {
    for (const seed of [patch.seed ?? 7, 1234]) {
      const p = params({ ...patch, seed });
      const opts = { basic: basicChart(p.rules) };
      const poor = playRun(p, opts);
      const endless = playRun({ ...p, bankroll: Infinity }, opts);
      expect(poor.full).toEqual({ rounds: endless.rounds, net: endless.net, squares: endless.squares });
      expect([...poor.differences].sort()).toEqual([...endless.differences].sort());
      expect(poor.net).not.toBe(endless.net); // the bankroll did change the session: the case is a real one
    }
  });

  // Figures taken from the driver before #238 (1bbd3d7^): the session as played must not have moved.
  // Then no standard figure against an ace, nor 12 v 6, was played where the dealer hits soft 17: the capped run leaves them out.
  const asThen = STANDARD_RULES.split(",").filter((rule) => !/vA|h12v6/.test(rule)).join(",");
  it.each([
    ["broke, flat bet", { bankroll: 100 },
      { rounds: 42, dealt: 42, hands: 42, net: -100, staked: 420, wins: 14, losses: 23, pushes: 5, blackjacks: 0, drawdown: 100, brokeAt: 42 }, [11, -100]],
    ["broke, three spots and a ramp that sits out", { spots: 3, bankroll: 600, seed: 11, rules: { ...RULE_PRESETS.Europe, deckCount: 1 }, strategy: ramped("10:0,1,2,4,8") },
      { rounds: 18, dealt: 96, hands: 56, net: -599.99, staked: 2184.99, wins: 15, losses: 36, pushes: 5, blackjacks: 3, drawdown: 699.99, brokeAt: 96 }, [24, -600]],
    ["capped but never broke", { bankroll: 600, seed: 2, rules: oneDeck, strategy: { ...ramped("5:1,2,4,8,40"), countRules: asThen } },
      { rounds: 800, dealt: 800, hands: 820, net: -497.5, staked: 13372.5, wins: 366, losses: 395, pushes: 59, blackjacks: 40, drawdown: 2240, brokeAt: null }, [200, -497]],
  ])("keeps the session as it was: %s", (_, patch, figuresThen, [points, last]) => {
    const tally = playRun(params(patch));
    expect(tally).toMatchObject(figuresThen);
    expect([tally.series.length, tally.series.at(-1)]).toEqual([points, last]);
  });

  // the four rules left out of the capped run above are played today: the same run with the whole list is another session
  it("plays the H17 figures where the dealer hits soft 17", () => {
    const run = (countRules) => playRun(params({ bankroll: 600, seed: 2, rules: oneDeck, strategy: { ...ramped("5:1,2,4,8,40"), ...countRules } }));
    expect(oneDeck.dealerHitsSoft17).toBe(true);
    expect(run().net).not.toBe(run({ countRules: asThen }).net);
  });

  it("covers the whole length in the summary's EV, SD, differences and comparison, and in the progress", () => {
    const patch = { spots: 3, strategy: custom("S") };
    const seen = [];
    const poor = runSimulation(params({ ...patch, bankroll: 5 }), (share) => seen.push(share));
    const rich = runSimulation(params({ ...patch, bankroll: MAX_BANKROLL }));
    expect(poor).toMatchObject({ brokeAt: 0, rounds: 0, net: 0, evRounds: 800 });
    expect(poor.cells).toEqual(rich.cells);
    for (const key of ["ev", "ci", "sd", "evRounds"]) {
      expect(poor[key], key).toBe(rich[key]);
      expect(poor.basic[key], `basic ${key}`).toBe(rich.basic[key]);
    }
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(seen.at(-1)).toBe(1);
    expect(seen.length).toBeGreaterThan(50);
  });

  it("reads a run saved before the expected value covered every round", () => {
    const { evRounds, ...old } = runSimulation(params({ bankroll: 100 }));
    expect(evRounds).toBe(800);
    expect(readSummary(old).evRounds).toBe(old.rounds);
  });

  it("plays three spots, each with the bet", () => {
    const { result: tally, entries } = record(() => playRun(params({ spots: 3 })));
    for (const { action } of of(entries, "ADD_BET")) expect(action.spots).toEqual([10, 10, 10]);
    expect(of(entries, "DEAL")[0].state.betSpots).toEqual([10, 10, 10]);
    expect(tally.staked).toBe(30 * 800);
    expect(tally.hands).toBeGreaterThanOrEqual(3 * 800);
    expect(tally.wins + tally.losses + tally.pushes).toBe(tally.hands);
  });

  it("takes insurance and even money only on the count, with a deviation strategy", () => {
    const europe = { ...RULE_PRESETS.Europe, deckCount: 1 };
    const { entries } = record(() => playRun(params({ rules: europe, strategy: { ...DEV, betRamp: null }, rounds: 100000 })));
    for (const type of ["TAKE_INSURANCE", "EVEN_MONEY"]) {
      const taken = of(entries, type);
      expect(taken.length, type).toBeGreaterThan(0);
      for (const { state } of taken) expect(tcOf(state)).toBeGreaterThanOrEqual(3);
    }
    expect(of(entries, "DECLINE_OFFERS").length).toBeGreaterThan(0);
    const basic = record(() => playRun(params({ rules: europe, rounds: 10000 }))).entries;
    expect([...of(basic, "TAKE_INSURANCE"), ...of(basic, "EVEN_MONEY")]).toEqual([]);
    expect(of(basic, "DECLINE_OFFERS").length).toBeGreaterThan(0);
  });

  it("surrenders early on the turn in Singapore (no peek), and at the offers in a peek game", () => {
    const turn = record(() => playRun(params({ rules: RULE_PRESETS.Singapore }))).entries;
    expect(of(turn, "SURRENDER").length).toBeGreaterThan(0);
    expect(of(turn, "SURRENDER").every((e) => e.state.phase === GamePhases.PLAYER_TURN)).toBe(true);
    const peek = record(() => playRun(params({ rules: { ...RULE_PRESETS.Vegas, surrender: "early" } }))).entries;
    expect(of(peek, "SURRENDER").some((e) => e.state.phase === GamePhases.OFFERS)).toBe(true);
  });

  it("does not take insurance it cannot pay for, when an earlier spot's insurance took the money", () => {
    // 35 on three spots of 10: one side bet of 5 can be paid, a second cannot
    const rules = { ...RULE_PRESETS.Europe, deckCount: 1 };
    let short = 0;
    for (let seed = 0; seed < 300 && short === 0; seed++) {
      const { entries } = record(() => playRun(params({ rules, seed, spots: 3, bankroll: 35, strategy: { ...DEV, betRamp: null } })));
      const round = entries.slice(0, entries.findIndex((e) => e.action.type === "END_ROUND") + 1);
      expect(of(round, "TAKE_INSURANCE").length).toBeLessThanOrEqual(1);
      if (of(round, "TAKE_INSURANCE").length === 1) short += of(round, "DECLINE_OFFERS").length;
    }
    expect(short).toBeGreaterThan(0);
  });

  it.each(Object.keys(RULE_PRESETS))("plays every move letter under %s without stalling", (preset) => {
    for (const letter of "HSDdPpRrq") {
      const rules = { ...RULE_PRESETS[preset], deckCount: letter < "a" ? 1 : 6, includeCutCard: letter !== "q" };
      const tally = playRun(params({ rules, spots: 3, bankroll: 500, strategy: custom(letter, { deviations: letter > "a" }) }), { basic: basicChart(rules) });
      expect(tally.net).toBeGreaterThanOrEqual(-500);
      expect(tally.wins + tally.losses + tally.pushes).toBe(tally.hands);
    }
  });

  it("throws rather than loop for ever when a move does nothing", () => {
    // only a params object that skipped cleanParams gets here: with no spots nothing can be bet, so DEAL does nothing
    expect(() => playRun({ ...params(), spots: 0 })).toThrow(/did nothing/);
  });

  it("lands near the house edge over 20,000 rounds of basic strategy", () => {
    const p = params({ bet: 1 });
    const { ev, ci } = figures(playRun({ ...p, rounds: 20000, bankroll: Infinity }), 1);
    expect(Math.abs(-ev - houseEdge(p.rules))).toBeLessThanOrEqual(2 * ci);
  });
});

describe("the summary", () => {
  it("lists what a custom chart does differently, dearest first, at most ten; basic and basic + deviations have none", () => {
    const summary = runSimulation(params({ strategy: custom("S") }));
    expect(summary.cells).toHaveLength(10);
    const weight = summary.cells.map(([, , , times, cost]) => times * (cost ?? 0));
    expect(weight).toEqual([...weight].sort((a, b) => b - a));
    for (const [cell, move, basic, times, cost] of summary.cells) {
      expect(cell).toMatch(/^[hsp](\d+|A)v(\d+|A)$/);
      expect(move).not.toBe(basic);
      expect(times).toBeGreaterThan(0);
      expect(cost).toBeGreaterThan(0);
    }
    expect(runSimulation(params()).cells).toEqual([]);
    expect(runSimulation(params({ strategy: DEV })).cells).toEqual([]);
  });

  it("lists a difference the odds cannot price, with no cost", () => {
    unpriced.on = true;
    const { cells } = runSimulation(params({ strategy: custom("S") }));
    unpriced.on = false;
    expect(cells).toHaveLength(10);
    expect(cells.every((row) => row[4] === null)).toBe(true);
  });

  it("counts the early surrender offer a chart turns down", () => {
    const rules = { ...RULE_PRESETS.Vegas, surrender: "early" };
    // the chart for these rules with no surrender in it
    const chart = basicChart(params({ rules }).rules).replace(/[Rr]/g, "H").replace(/q/g, "P");
    const { cells } = runSimulation(params({ rules, strategy: custom("H", { chart }) }));
    expect(cells.some(([, move, basic]) => move === "decline" && basic === "surrender")).toBe(true);
  });

  it("compares everything but plain basic strategy", () => {
    expect(runSimulation(params()).basic).toBeNull();
    expect(runSimulation(params({ strategy: custom("S", { chart: basicChart(RULE_PRESETS.Vegas) }) })).basic).toBeNull();
    for (const strategy of [DEV, { ...STRATEGY, deviations: true }, { ...STRATEGY, betRamp: "10:1,1,1,1,1" }, custom("S")]) {
      expect(runSimulation(params({ strategy })).basic).not.toBeNull();
    }
  });

  it("reports rising progress to 1, about a hundred times, over both passes", () => {
    for (const strategy of [STRATEGY, custom("S")]) {
      const seen = [];
      runSimulation(params({ strategy }), (share) => seen.push(share));
      expect(seen).toEqual([...seen].sort((a, b) => a - b));
      expect(seen.at(-1)).toBe(1);
      expect(seen.length).toBeGreaterThan(50);
      expect(seen.length).toBeLessThanOrEqual(101);
    }
  });

  it("has figures that agree with each other", () => {
    const s = runSimulation(params({ spots: 2 }));
    expect(s.wins + s.losses + s.pushes).toBe(s.hands);
    expect(s.ev).toBeCloseTo((s.net / s.rounds / 2) * 100, 1);
    expect(s.series).toHaveLength(SERIES_POINTS);
    expect(s.step).toBe(4);
    expect(s.series.at(-1)).toBe(Math.round(s.net));
    expect(figures({ rounds: 1, net: 5, squares: 25, brokeAt: null }, 1)).toMatchObject({ ev: 500, sd: null, ci: null });
  });

  it("fits 4000 characters in the worst case the caps allow, keeping the line's last point", () => {
    // Real run at the largest bet, bankroll, ramp and spots with a custom chart: 200 points, 10 rows and the comparison.
    const real = runSimulation(params({ spots: 3, bankroll: MAX_BANKROLL, bet: MAX_BET, seed: 0xffffffff, strategy: custom("S", { betRamp: "99999:999,999,999,999,999" }) }));
    expect(real.basic).not.toBeNull();
    expect(real.cells).toHaveLength(10);
    expect(JSON.stringify(real).length).toBeLessThanOrEqual(SUMMARY_LIMIT);

    // And longer numbers than any run can reach: every figure negative with cents, 200 points of thirteen digits.
    const big = -2_400_000_000_000.55;
    const one = Object.fromEntries(["rounds", "dealt", "hands", "net", "staked", "wins", "losses", "pushes", "blackjacks", "drawdown", "brokeAt", "evRounds", "ev", "ci", "sd"].map((k) => [k, big]));
    const worst = { v: 1, ...one, basic: one, cells: Array(10).fill(["p10v10", "surrender", "surrender", 2400000, -123.4567]), step: 500, series: Array.from({ length: 200 }, (_, i) => -1_000_000_000_000 - i) };
    expect(JSON.stringify(worst).length).toBeGreaterThan(SUMMARY_LIMIT);
    const fitted = fit(worst);
    expect(JSON.stringify(fitted).length).toBeLessThanOrEqual(SUMMARY_LIMIT);
    expect(fitted.series.at(-1)).toBe(worst.series.at(-1));
    expect(fitted.step).toBe(1000);
    expect(fitted.series[0]).toBe(worst.series[1]); // the point at 2 x the old step
    expect(readSummary(fitted)).toEqual({ ...fitted, cells: fitted.cells.map((row) => [row[0], "surrender", "surrender", row[3], row[4]]) });
  });
});

describe("the two workers' imports (#238)", () => {
  // The files a module loads through its relative imports (source text only: no bundler).
  const loaded = (entry) => {
    const seen = new Set();
    const visit = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      for (const [, spec] of readFileSync(file, "utf8").matchAll(/(?:from|import)\s*["'](\.[^"']+)["']/g)) {
        const base = resolve(dirname(file), spec);
        const found = ["", ".js", ".jsx"].map((ext) => base + ext).find((f) => existsSync(f) && statSync(f).isFile());
        if (found) visit(found);
      }
    };
    visit(resolve("src/utils", entry)); // vitest runs from the repo root
    return [...seen].map((f) => relative(resolve("src/utils"), f).replaceAll("\\", "/"));
  };

  it("Show odds' worker loads neither the simulator nor the game reducer", () => {
    const files = loaded("odds/analysis.worker.js");
    expect(files).toContain("odds/odds.js");
    expect(files.filter((f) => /^sim\/|gameReducer|gameEngine|playerEngine/.test(f))).toEqual([]);
  });

  it("the simulator's worker loads the simulator, apart from the odds worker", () => {
    const files = loaded("sim/sim.worker.js");
    expect(files).toEqual(expect.arrayContaining(["sim/simulate.js", "sim/summary.js", "sim/driver.js"]));
    expect(files).not.toContain("odds/analysis.worker.js");
    expect(files).not.toContain("odds/analysis.js");
  });
});

describe("fit's thinning (#238)", () => {
  // `pad` makes the summary too long to store whatever the line holds; the series is what is thinned.
  const over = (length, patch) => ({ v: 1, dealt: 1000, step: 10, pad: "x".repeat(SUMMARY_LIMIT), series: Array.from({ length }, (_, i) => i), ...patch });

  it("leaves a summary that fits alone", () => {
    const small = { v: 1, step: 10, series: [1, 2, 3] };
    expect(fit(small)).toBe(small);
  });

  it("keeps an odd-length line's odd indexes and its last point, on the doubled step", () => {
    const fitted = fit(over(201, { pad: "x".repeat(SUMMARY_LIMIT - 400) })); // thins once and fits
    expect(fitted.step).toBe(20);
    expect(fitted.series).toHaveLength(101);
    fitted.series.slice(0, -1).forEach((value, j) => expect(value).toBe(2 * j + 1)); // point j is the original point 2j + 1: round (2j + 2) * 10
    expect(fitted.series.at(-1)).toBe(200); // the last point stays, at round min((200 + 1) * 10, dealt)
  });

  it("keeps an even-length line's odd indexes, the last of them the line's last", () => {
    const fitted = fit(over(200, { pad: "x".repeat(SUMMARY_LIMIT - 400) }));
    expect(fitted.step).toBe(20);
    expect(fitted.series).toEqual(Array.from({ length: 100 }, (_, j) => 2 * j + 1));
  });

  it("keeps each point at the round it was at: min((i + 1) * step, dealt)", () => {
    const at = (summary) => summary.series.map((_, i) => Math.min((i + 1) * summary.step, summary.dealt));
    const line = over(201, { dealt: 1995, pad: "x".repeat(SUMMARY_LIMIT - 400) }); // the last point (index 200) is at dealt, not 2010
    const fitted = fit(line);
    const was = at(line);
    fitted.series.forEach((value, j) => expect(Math.min((j + 1) * fitted.step, fitted.dealt)).toBe(was[value]));
  });

  it("thins a line of 2 to its last point, and a line of 3 down to its last, in two halvings", () => {
    expect(fit(over(2))).toMatchObject({ step: 20, series: [1] });
    expect(fit(over(3))).toMatchObject({ step: 40, series: [2] });
  });

  it("never goes below one point", () => {
    expect(fit(over(1))).toMatchObject({ step: 10, series: [0] });
  });
});

describe("readSummary", () => {
  it("reads nothing but a version 1 summary", () => {
    for (const bad of [null, undefined, "x", 1, [], {}, { v: 2 }, { v: "1" }]) expect(readSummary(bad)).toBeNull();
  });

  it("gives numbers and short strings only, whatever was stored", () => {
    const read = readSummary({
      v: 1, rounds: "many", net: null, ev: "2", ci: Infinity, sd: {}, brokeAt: "x", step: -4, basic: "no",
      cells: [null, "abc", [{ evil: 1 }, "x".repeat(50), 7, "9", "cost"], ...Array(20).fill(["h16v10", "stand", "hit", 1, 0.1])],
      series: [1, "2", null, ...Array(500).fill(3)],
    });
    expect(read).toMatchObject({ rounds: 0, net: 0, ev: null, ci: null, sd: null, brokeAt: null, step: 1, basic: null });
    expect(read.cells).toHaveLength(10);
    expect(read.cells[0]).toEqual(["", "", "", 0, null]);
    expect(read.cells[2]).toEqual(["", "x".repeat(12), "", 0, null]);
    expect(read.series).toHaveLength(200);
    expect(read.series.slice(0, 4)).toEqual([1, 0, 0, 3]);
    expect(readSummary({ v: 1, series: "1,2", cells: {}, basic: {} })).toMatchObject({ series: [], cells: [], basic: { net: 0, ev: null } });
  });
});

describe("words", () => {
  it("title a run by strategy, rules and length", () => {
    expect(runTitle(params())).toBe("Basic strategy · Vegas · 10 hours");
    expect(runTitle(params({ rules: { ...RULE_PRESETS.Vegas, deckCount: 1 }, rounds: 100000 }))).toBe("Basic strategy · Custom rules · 100,000 rounds");
  });

  it("keep a run's name to 60 units without half an emoji", () => {
    const name = defaultName({ ...params(), strategy: { name: "x".repeat(59) + "\u{1F0CF}" } });
    expect(name).toBe("x".repeat(59));
    expect(defaultName(params())).toBe("Basic strategy · Vegas · 10 hours");
  });

  it("describe a difference, with a cost only when there is one", () => {
    expect(differenceText(["h16v10", "stand", "hit", 4120, 0.031])).toBe("Hard 16 vs 10 · Stand instead of Hit · 4,120× · ≈ −3% of the bet each");
    for (const cost of [0, -0.2, 0.004, null]) expect(differenceText(["h16v10", "surrender", "decline", 1, cost])).toBe("Hard 16 vs 10 · Surrender instead of Decline · 1×");
  });
});

describe("the worker's simulate message", () => {
  it("posts progress and then the summary, each with the message's id", () => {
    const posted = [];
    simulate({ id: 9, params: params() }, (m) => posted.push(m));
    expect(posted.every((m) => m.id === 9)).toBe(true);
    expect(posted.at(-1).result.summary).toEqual(runSimulation(params()));
    expect(posted[0].result.progress).toBeGreaterThan(0);
  });

  it("answers invalid params with an error and runs nothing", () => {
    const posted = [];
    simulate({ id: 1, params: raw({ rounds: 1e9 }) }, (m) => posted.push(m));
    expect(posted).toEqual([{ id: 1, result: { error: "invalid" } }]);
  });

  it("the worker file passes messages through", async () => {
    const posted = [];
    const self = { postMessage: (m) => posted.push(m) };
    vi.stubGlobal("self", self);
    await import("../sim/sim.worker.js");
    self.onmessage({ data: { id: 2, type: "simulate", params: raw({ rounds: 1e9 }) } });
    expect(posted).toEqual([{ id: 2, result: { error: "invalid" } }]);
    vi.unstubAllGlobals();
  });
});

// #252: the simulator takes even money on a blackjack paid 6:5, as Coach does, with any strategy and at any count.
describe("even money on a blackjack that pays 6:5", () => {
  const rules = (blackjackPayout) => ({ ...RULE_PRESETS.Vegas, blackjackPayout, blackjackPaysImmediately: false });
  const answers = (blackjackPayout, strategy) => {
    const { entries } = record(() => playRun(params({ rules: rules(blackjackPayout), rounds: 10000, strategy })));
    return entries.filter((e) => e.state.phase === GamePhases.OFFERS && e.state.offers.evenMoney).map((e) => e.action.type);
  };

  it.each([["basic strategy", STRATEGY], ["a player's own chart", custom("S")]])("is taken every time it is offered by %s", (_, strategy) => {
    const made = answers("6:5", strategy);
    expect(made.length).toBeGreaterThan(5);
    expect(new Set(made)).toEqual(new Set(["EVEN_MONEY"]));
  });

  it("is still declined at 3:2", () => {
    const made = answers("3:2", STRATEGY);
    expect(made.length).toBeGreaterThan(5);
    expect(new Set(made)).toEqual(new Set(["DECLINE_OFFERS"]));
  });
});

describe("the simulator's decisions carry no odds question (#252)", () => {
  it("logs its choices with no `request`: the simulator never builds one", () => {
    const { entries } = record(() => playRun(params()));
    const made = entries.flatMap((e) => e.state.decisions);
    expect(made.length).toBeGreaterThan(0);
    expect(made.filter((d) => d.request !== undefined)).toEqual([]);
  });
});
