// Betting strategies (#252 group 5), tested from the data design sections 1 and 3: the presets, every step rule, the reducer's step, the
// suggested bet, saved ids, kept drafts, the API client and the simulator.
import { describe, it, expect, vi, afterEach } from "vitest";
import { gameReducer, initialGameState, nextAutoAction, sanitizeSettings } from "../gameReducer";
import { RULE_PRESETS } from "../rulePresets";
import { GamePhases } from "../constants/gamePhases";
import { STRATEGIES } from "../strategy/recommend";
import { bettingChoices, cleanPlan, countBand, isPlanDirty, matchOf, nextStep, planBet, planDraftOf, planOf, planProblems, PRESETS, samePlan, smallestBet, validPlan } from "../strategy/betting";
import { suggestedBet, tipFor } from "../strategy/advice";
import { dropDraft, keepDraft, planDrafts, takeDraft } from "../strategy/savedDraft";
import { bettingNote, HOUSE_EDGE_NOTE } from "../ruleCatalog";
import { deleteBettingStrategy, getBettingStrategies, saveBettingStrategy } from "../playerEngine";
import { minimumBet, playRun } from "../sim/driver";
import { cleanParams } from "../sim/params";
import { runSimulation } from "../sim/summary";
import { runTitle } from "../sim/view";
import { stackedShoe, outOfCards } from "./stackedShoe";

// what the simulator's table is told to do, and how each of its rounds ended
const log = vi.hoisted(() => ({ on: false, rounds: [] }));
vi.mock("../gameReducer", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    gameReducer: (state, action) => {
      if (log.on && action.type === "ADD_BET" && action.spots) log.rounds.push({ bet: action.spots[0] });
      if (log.on && action.type === "END_ROUND") log.rounds.at(-1).hands = state.hands;
      return actual.gameReducer(state, action);
    },
  };
});
afterEach(() => {
  log.on = false;
  log.rounds = [];
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const preset = (id) => PRESETS.find((p) => p.id === id);
const plan = (patch) => ({ id: "22222222-2222-4222-8222-222222222222", name: "Mine", unit: 10, maxBet: 1000, steps: "1,2,3", onWin: "next", onLoss: "first", atEnd: "first", count: null, ...patch });
const GUID = "0f8fad5b-d9cb-469f-a165-708677289501";

describe("the plans", () => {
  it("has the five presets of the design, to the figure", () => {
    expect(PRESETS.map(({ id, name, unit, maxBet, steps, onWin, onLoss, atEnd, count }) => [id, name, unit, maxBet, steps, onWin, onLoss, atEnd, count])).toEqual([
      ["flat", "Flat", 25, 25, "1", "stay", "stay", "stay", null],
      ["count", "Count spread", 25, 200, "1", "stay", "stay", "stay", "1,1,2,4,8"],
      ["martingale", "Martingale", 25, 800, "1,2,4,8,16,32", "first", "next", "first", null],
      ["paroli", "Paroli", 25, 100, "1,2,4", "next", "first", "first", null],
      ["1326", "1-3-2-6", 25, 150, "1,3,2,6", "next", "first", "first", null],
    ]);
    expect(matchOf(STRATEGIES.basic)).toEqual({ id: "strategy", name: "None" });
    expect(matchOf(STRATEGIES["basic-dev"])).toEqual({ id: "strategy", name: "Basic + deviations' own bets" });
    expect(matchOf({ name: "Mine", betRamp: "25:1,1,2,4,8" }).name).toBe("Mine's own bets");
    expect(matchOf({ name: "Aces", betRamp: "25:1,1,2,4,8" }).name).toBe("Aces' own bets");
    PRESETS.forEach((p) => expect(validPlan(p)).toBe(true));
  });

  it.each([
    ["first", 2, 0], ["first", 0, 0], ["stay", 1, 1], ["stay", 3, 3], ["back", 2, 1], ["back", 0, 0], ["next", 0, 1], ["next", 2, 3],
  ])("'%s' from step %i goes to %i, after a win and after a loss", (move, from, to) => {
    const p = plan({ steps: "1,2,3,4", onWin: move, onLoss: "stay" });
    expect(nextStep(p, from, 5)).toBe(to);
    expect(nextStep(plan({ steps: "1,2,3,4", onWin: "stay", onLoss: move }), from, -5)).toBe(to);
    expect(nextStep(p, from, 0)).toBe(from); // a push always stays
  });

  it("'next' on the last step starts again or stays, as atEnd says", () => {
    expect(nextStep(plan({ atEnd: "first" }), 2, 1)).toBe(0);
    expect(nextStep(plan({ atEnd: "stay" }), 2, 1)).toBe(2);
    expect(nextStep(plan({ steps: "5", atEnd: "first" }), 0, 1)).toBe(0);
    expect(nextStep(plan({ steps: "5", atEnd: "stay" }), 0, 1)).toBe(0);
    expect(nextStep(null, 4, 10)).toBe(4); // no plan
  });

  it("bets unit x step x count multiplier, never more than the maximum", () => {
    expect(planBet(plan(), 0, 9)).toBe(10);
    expect(planBet(plan(), 2, -9)).toBe(30);
    expect(planBet(plan(), 99, 0)).toBe(30); // a step past the end of a shortened plan
    expect(planBet(plan({ maxBet: 25 }), 2, 0)).toBe(25);
    const spread = plan({ count: "0,1,2,4,8", maxBet: 60 });
    expect([-3, 0, 1, 2, 3, 4, 5, 9].map((tc) => planBet(spread, 0, tc))).toEqual([0, 0, 0, 10, 20, 40, 60, 60]);
    expect([-3, 1, 2, 3, 4, 5, 9].map(countBand)).toEqual([0, 0, 1, 2, 3, 4, 4]);
  });

  it("knows its smallest bet, sitting out aside", () => {
    expect(smallestBet(preset("martingale"))).toBe(25);
    expect(smallestBet(plan({ steps: "4,2,9", count: "0,3,2,5,9" }))).toBe(40);
    expect(smallestBet(plan({ maxBet: 10, steps: "4" }))).toBe(10);
    expect(smallestBet(plan({ count: "0,0,0,0,0" }))).toBeNull();
  });

  it("compares plans by how they bet: a rename or a reload is no change", () => {
    const a = plan();
    expect(samePlan(a, { ...a, name: "Other", id: GUID })).toBe(true);
    expect(samePlan(a, { ...a, count: undefined })).toBe(true);
    for (const patch of [{ unit: 11 }, { maxBet: 999 }, { steps: "1,2" }, { onWin: "stay" }, { onLoss: "stay" }, { atEnd: "stay" }, { count: "1,1,1,1,1" }]) {
      expect(samePlan(a, { ...a, ...patch }), JSON.stringify(patch)).toBe(false);
    }
    expect(samePlan(null, null)).toBe(true);
    expect(samePlan(a, null)).toBe(false);
  });

  it("is valid only within the API's ranges", () => {
    for (const patch of [{}, { unit: 1, maxBet: 1 }, { unit: 99999, maxBet: 1000000 }, { steps: "999" }, { steps: "1,2,3,4,5,6,7,8,9,10" }, { count: "0,00,999,1,01" }, { count: undefined }]) {
      expect(validPlan(plan(patch)), JSON.stringify(patch)).toBe(true);
    }
    for (const patch of [
      { name: 3 }, { unit: 0 }, { unit: 100000 }, { unit: 1.5 }, { unit: "10" }, { maxBet: 9 }, { maxBet: 1000001 }, { steps: "0" }, { steps: "01" }, { steps: "1000" },
      { steps: "1,2,3,4,5,6,7,8,9,10,11" }, { steps: "1, 2" }, { steps: "" }, { steps: 1 }, { onWin: "up" }, { onLoss: undefined }, { atEnd: "back" },
      { count: "" }, { count: "1,1,1,1" }, { count: "1,1,1,1,1000" }, { count: 5 },
    ]) expect(validPlan(plan(patch)), JSON.stringify(patch)).toBe(false);
    expect(validPlan(null)).toBe(false);
    expect(cleanPlan({ ...plan({ name: "n".repeat(50) }), junk: 1, count: undefined })).toEqual({
      name: "n".repeat(40), unit: 10, maxBet: 1000, steps: "1,2,3", onWin: "next", onLoss: "first", atEnd: "first", count: null,
    });
  });

  it("is saved as a setting by id; an unknown one reads as Match my strategy", () => {
    const read = (bettingId) => sanitizeSettings({ v: 5, bettingId }).bettingId;
    for (const id of ["strategy", "flat", "count", "martingale", "paroli", "1326", GUID, GUID.toUpperCase()]) expect(read(id)).toBe(id);
    for (const id of ["", "Flat", "flat ", "xflat", "martingale2", "g".repeat(36), 7, null, undefined]) expect(read(id)).toBe("strategy");
    expect(initialGameState.settings.bettingId).toBe("strategy");
  });
});

describe("the editor's working copy", () => {
  it("goes to text and back, spaces around commas dropped, and is dirty only on a change to what is saved", () => {
    const saved = plan({ count: "0,1,2,4,8" });
    const draft = planDraftOf(saved, true);
    expect(draft).toMatchObject({ unit: "10", maxBet: "1000", byCount: true, count: ["0", "1", "2", "4", "8"] });
    expect(planOf(draft)).toEqual(saved);
    expect(isPlanDirty(draft)).toBe(false);
    expect(isPlanDirty({ ...draft, steps: " 1 , 2,3 " })).toBe(false);
    expect(isPlanDirty({ ...draft, unit: "11" })).toBe(true);
    expect(isPlanDirty({ ...draft, byCount: false })).toBe(true);
    expect(isPlanDirty(null)).toBe(false);
    const plain = planDraftOf(plan(), false);
    expect(plain).toMatchObject({ byCount: false, count: ["1", "1", "2", "4", "8"] });
    expect(planOf(plain).count).toBeNull();
  });

  it("names the fields that can't be saved", () => {
    const problems = (patch) => Object.entries(planProblems({ ...planDraftOf(plan(), true), ...patch })).filter(([, bad]) => bad).map(([key]) => key);
    expect(problems({})).toEqual([]);
    expect(problems({ unit: "0" })).toEqual(["unit"]);
    expect(problems({ unit: "1.5" })).toEqual(["unit"]);
    expect(problems({ unit: "100000" })).toEqual(["unit"]);
    expect(problems({ maxBet: "9" })).toEqual(["maxBet"]);
    expect(problems({ maxBet: "1000001" })).toEqual(["maxBet"]);
    expect(problems({ maxBet: "" })).toEqual(["maxBet"]);
    expect(problems({ unit: "", maxBet: "0" })).toEqual(["unit", "maxBet"]);
    expect(problems({ steps: "1,,2" })).toEqual(["steps"]);
    expect(problems({ byCount: true, count: ["1", "", "1", "1", "1"] })).toEqual(["count"]);
    expect(problems({ byCount: false, count: ["", "", "", "", ""] })).toEqual([]);
  });

  it("keeps a betting draft apart from the strategy one; a damaged one is dropped, and a log out drops both", () => {
    const draft = { ...planDraftOf(plan(), true), error: "x", note: "y" };
    planDrafts.keep("alice", draft);
    expect(planDrafts.take("alice")).toEqual({ ...draft, error: "", note: "" });
    expect(takeDraft("alice")).toBeNull();
    expect(planDrafts.take("alice")).not.toBeNull();
    expect(planDrafts.take("bob")).toBeNull();
    expect(sessionStorage.getItem("bj.bettingDraft")).toBeNull();
    for (const patch of [{ onWin: "up" }, { atEnd: "next" }, { count: ["1"] }, { count: [1, 1, 1, 1, 1] }, { unit: 10 }, { byCount: "yes" }, { exists: 1 }, { steps: null }]) {
      planDrafts.keep("alice", { ...draft, ...patch });
      expect(planDrafts.take("alice"), JSON.stringify(patch)).toBeNull();
    }
    sessionStorage.setItem("bj.bettingDraft", "{");
    expect(planDrafts.take("alice")).toBeNull();
    planDrafts.keep("alice", draft);
    keepDraft("alice", { id: "x" });
    dropDraft();
    expect(sessionStorage.length).toBe(0);
  });
});

describe("the API client", () => {
  const stub = (body, status = 200) => {
    const fetch = vi.fn(async () => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) }));
    vi.stubGlobal("fetch", fetch);
    return fetch;
  };

  it("reads the list, leaving out any row it could not bet by", async () => {
    const good = { id: GUID, updatedAt: "2026-12-28T10:00:00Z", ...cleanPlan(plan()) };
    const fetch = stub([good, { ...good, id: 7 }, { ...good, unit: 0 }, null, { ...good, count: "1" }]);
    expect(await getBettingStrategies()).toEqual([{ id: GUID, ...cleanPlan(plan()), updatedAt: "2026-12-28T10:00:00Z" }]); // the version it was read at, as it came (#256)
    expect(fetch.mock.calls[0][0]).toMatch(/\/player\/me\/betting-strategies$/);
    stub({ items: [] });
    await expect(getBettingStrategies()).rejects.toThrow("Unexpected answer");
  });

  it("saves with the id in the path only, and deletes by id", async () => {
    const fetch = stub({});
    await saveBettingStrategy(plan({ id: GUID }));
    await deleteBettingStrategy(GUID);
    const [[putUrl, put], [delUrl, del]] = fetch.mock.calls;
    expect(putUrl).toMatch(new RegExp(`/player/me/betting-strategies/${GUID}$`));
    expect(put.method).toBe("PUT");
    expect(JSON.parse(put.body)).toEqual(cleanPlan(plan()));
    expect(del.method).toBe("DELETE");
    expect(delUrl).toMatch(new RegExp(`/player/me/betting-strategies/${GUID}$`));
  });
});

// ---- the reducer's step ----

const vegas = RULE_PRESETS.Vegas;
const run = (s, ...actions) => actions.reduce((state, a) => gameReducer(state, { refill: outOfCards, credits: 1000, ...a }), s);
const WIN = ["10", "10", "10", "7"]; // player 20, dealer 17
const LOSS = ["10", "10", "7", "10"]; // player 17, dealer 20
const PUSH = ["10", "10", "10", "10"];
const table = (p, settings) => {
  let s = run(initialGameState, { type: "START_GAME", shoe: stackedShoe(["2"]) });
  s = run(s, { type: "SET_SETTING", values: { ...vegas, ...settings } });
  return run(s, { type: "SET_BETTING", plan: p });
};
// Bets 10 and plays one round from these cards, up to the deal step.
function start(state, cards) {
  let s = run({ ...state, shoe: stackedShoe(cards) }, { type: "ADD_BET", amount: 10 }, { type: "DEAL" });
  s = s.pendingBets.reduce((acc, { seq }) => run(acc, { type: "BET_CONFIRMED", seq }), s);
  return run(s, { type: "DEAL_DONE" });
}
function settle(state) {
  let s = state;
  while (s.phase !== GamePhases.POST_ROUND) {
    if (s.phase === GamePhases.PLAYER_TURN) s = run(s, { type: "STAND", handIdx: s.selectedHandIndex });
    else if (nextAutoAction(s)) s = run(s, { type: nextAutoAction(s) });
    else s = run(s, { type: "BET_CONFIRMED", seq: s.pendingBets[0].seq });
  }
  return s;
}
const play = (state, cards) => run(settle(start(state, cards)), { type: "CONTINUE" }, { type: "END_ROUND" });

describe("the step in the reducer", () => {
  it("moves once per settled round, by the round's net", () => {
    const martingale = preset("martingale");
    let s = table(martingale);
    const seen = [];
    for (const cards of [LOSS, LOSS, PUSH, LOSS, WIN, LOSS]) {
      s = play(s, cards);
      seen.push(s.betStep);
    }
    expect(seen).toEqual([1, 2, 2, 3, 0, 1]);
  });

  it("counts insurance in the round's net: a paid insurance on a lost hand is a push", () => {
    let s = { ...table(preset("martingale")), betStep: 2 };
    s = start(s, ["10", "ace", "9", "king"]);
    s = run(s, { type: "TAKE_INSURANCE", handIdx: 0 });
    s = s.pendingBets.reduce((acc, { seq }) => run(acc, { type: "BET_CONFIRMED", seq }), s);
    s = settle(s);
    expect(s.hands[0].result).toBe("Lose");
    expect(s.session.net).toBe(0);
    expect(s.betStep).toBe(2);
  });

  it("a forfeited round counts as lost in the session but, never settled, leaves the step", () => {
    let s = play(play(table(preset("martingale")), WIN), LOSS);
    expect([s.betStep, s.session.losses]).toEqual([1, 1]);
    s = start(s, LOSS);
    const left = run(s, { type: "RESET_GAME", shoe: stackedShoe(["2"]) });
    expect([left.betStep, left.session.losses]).toEqual([1, 2]);
    expect(run(left, { type: "RESET_GAME", shoe: stackedShoe(["2"]) }).session.losses).toBe(2); // nothing on the table: nothing forfeited
  });

  it("a refused payout moves the step as the lost round it was, unless the plan changed since", () => {
    const mine = plan({ onWin: "first", onLoss: "next" });
    const s = settle(start({ ...table(mine), betStep: 1 }, WIN));
    const refused = { type: "BET_REJECTED", seq: s.creditEvents.at(-1).seq, payout: 20 };
    expect([s.betStep, run(s, refused).betStep]).toEqual([0, 2]);
    expect(run(s, { ...refused, seq: refused.seq - 1 }).betStep).toBe(0); // an earlier round's: this step stays
    expect(run(s, { type: "SET_BETTING", plan: { ...mine, unit: 20 } }, refused).betStep).toBe(0);
  });

  it("starts again when the plan changes how it bets, not when it is reloaded or renamed", () => {
    const mine = plan({ onLoss: "next" });
    const s = play(table(mine), LOSS);
    expect(s.betStep).toBe(1);
    expect(run(s, { type: "SET_BETTING", plan: { ...mine, name: "Renamed" } }).betStep).toBe(1);
    expect(run(s, { type: "SET_BETTING", plan: { ...mine, unit: 20 } }).betStep).toBe(0);
    expect(run(s, { type: "SET_BETTING", plan: preset("flat") }).betStep).toBe(0);
    expect(run(s, { type: "SET_BETTING", plan: null }).betStep).toBe(0);
  });

  it("is cleared by sign-out", () => {
    const s = play(table(preset("martingale")), LOSS);
    const out = run(s, { type: "SIGN_OUT" });
    expect([out.betting, out.betStep]).toEqual([null, 0]);
  });

  it("stays at 0 with no plan", () => {
    const s = play(table(null), LOSS);
    expect(s.betStep).toBe(0);
  });
});

// ---- the suggested bet on the tip line ----

const between = (extra = {}, settings = {}) => ({
  ...initialGameState, phase: GamePhases.PRE_DEAL, shoe: stackedShoe(["2"]), settings: { ...initialGameState.settings, strategyHelp: "coach", ...settings }, ...extra,
});
const line = (state, credits = 100000) => tipFor(state, { credits, busy: false }).text;
const bet = (text) => Number(/Suggested bet \$([\d,.]+)/.exec(text)?.[1].replace(/,/g, "") ?? NaN);

describe("the suggested bet", () => {
  it("is the plan's bet at its step, in place of the strategy's own ramp", () => {
    const martingale = preset("martingale");
    expect([0, 1, 5].map((betStep) => line(between({ betting: martingale, betStep })))).toEqual(["Suggested bet $25", "Suggested bet $50", "Suggested bet $800"]);
    expect(line(between({ betting: martingale, strategy: STRATEGIES["basic-dev"], betStep: 2 }))).toBe("Suggested bet $100");
  });

  it("keeps today's ramp suggestion with no plan, whatever the step", () => {
    const state = between({ strategy: STRATEGIES["basic-dev"], betStep: 4, runningCount: 5 });
    expect(line(state)).toBe("Suggested bet $200");
    expect(line(between({ strategy: STRATEGIES.basic }))).toBe("");
  });

  it("follows the count for a plan that bets by it, and sits out at 0", () => {
    expect(line(between({ betting: preset("count"), runningCount: 3 }))).toBe("Suggested bet $50");
    expect(line(between({ betting: plan({ count: "0,1,1,1,1" }) }))).toBe("Suggested: sit out");
    expect(line(between({ betting: preset("flat"), runningCount: 9 }))).toBe("Suggested bet $25");
  });

  it("is said by Coach alone, and only before the deal", () => {
    expect(line(between({ betting: preset("flat") }, { strategyHelp: "check" }))).toBe("");
    expect(line(between({ betting: preset("flat"), phase: GamePhases.END_ROUND }))).toBe("");
    expect(tipFor(between({ betting: preset("flat") }, { strategyHelp: "off" }), { credits: 100, busy: false })).toBeNull();
  });

  it("counts the chips already in the circle as still there to bet", () => {
    expect(line(between({ betting: preset("flat"), betCircle: 20, betSpots: [20, 0, 0] }), 5)).toBe("Suggested bet $25");
  });

  // Never past the balance, whatever the plan, the step, the count, the spots and the rack's chips.
  it("never passes the balance, over every spot, and is left out when no chip fits", () => {
    const racks = [initialGameState.settings.chipValues, "25,100", "5,25,100", "100,500,1000", "10"];
    const plans = [...PRESETS, plan({ unit: 7, maxBet: 100000, steps: "1,13,999", count: "1,3,5,7,999" })];
    const over = [];
    let none = 0;
    for (const chipValues of racks) {
      for (const handSpots of [1, 2, 3]) {
        for (const balance of [0.5, 1, 3, 9.99, 24, 25, 26, 60, 75, 99, 101, 333.5, 799, 2000]) {
          for (const p of plans) {
            for (const betStep of [0, 2, 5]) {
              for (const runningCount of [0, 4, 9]) {
                const text = line(between({ betting: p, betStep, runningCount }, { handSpots, chipValues }), balance);
                const each = bet(text);
                if (Number.isNaN(each)) none += 1;
                else {
                  if (each * handSpots > balance + 1e-9 || each > p.maxBet) over.push({ chipValues, handSpots, balance, plan: p.name, betStep, runningCount, text });
                  if (handSpots > 1 && each) expect(text).toContain("per spot");
                }
              }
            }
          }
        }
      }
    }
    expect(over.slice(0, 3)).toEqual([]);
    expect(none).toBeGreaterThan(0);
    expect(line(between({ betting: preset("martingale"), betStep: 5 }, { handSpots: 3, chipValues: "25,100" }), 60)).toBe("");
    expect(line(between({ betting: preset("martingale"), betStep: 5 }, { handSpots: 3, chipValues: "25,100" }), 250)).toBe("Suggested bet $75 per spot");
  });
});

describe("what the pickers say", () => {
  it("states that win and loss systems leave the house edge alone", () => {
    expect(HOUSE_EDGE_NOTE).toContain("don't change the house edge");
  });

  it.each(["flat", "count", "martingale", "paroli", "1326"])("states the %s preset's own figures", (id) => {
    const p = preset(id);
    const note = bettingNote(p, STRATEGIES.basic);
    const steps = p.steps.split(",").map((n) => Number(n) * p.unit);
    expect(note).toContain(`$${p.unit}`);
    if (id === "count") [2, 4, 8].forEach((x) => expect(note).toContain(`$${x * p.unit}`));
    else if (id === "martingale") expect(note).toContain(`$${steps.at(-1)}`);
    else steps.forEach((amount) => expect(note).toContain(`$${amount}`));
  });

  it("describes a saved plan, and says when the suggestion needs Coach", () => {
    const note = bettingNote(plan({ count: "1,1,2,4,8", onLoss: "back" }), STRATEGIES.basic);
    expect(note).toBe("Unit $10, steps 1-2-3, at most $1,000 a spot. After a win: the next step. After a loss: one step back. Past the last step it starts again. Times 1, 1, 2, 4, 8 for true counts of 1 or less, 2, 3, 4, and 5 or more.");
    expect(bettingNote(plan({ atEnd: "stay", onWin: "stay", onLoss: "next" }), STRATEGIES.basic)).toContain("Past the last step it stays there.");
    expect(bettingNote(plan({ onWin: "first", onLoss: "stay" }), STRATEGIES.basic)).not.toContain("Past the last step");
    expect(bettingNote(plan({ steps: "4" }), STRATEGIES.basic)).toBe("Unit $10, step 4, at most $1,000 a spot.");
    const MATCH = matchOf(STRATEGIES.basic);
    expect(bettingNote(MATCH, STRATEGIES["basic-dev"])).toBe("Suggests your strategy's own bet for the true count.");
    expect(bettingNote(MATCH, STRATEGIES.basic)).toBe("Your strategy sets no bet, so none is suggested.");
    expect(bettingNote(MATCH, STRATEGIES.basic, "off")).not.toContain("Coach");
    expect(bettingNote(MATCH, STRATEGIES["basic-dev"], "off")).toContain("shows with Coach on");
    expect(bettingNote(preset("flat"), STRATEGIES.basic, "check")).toContain("shows with Coach on");
    expect(bettingNote(preset("flat"), STRATEGIES.basic, "coach")).not.toContain("Coach");
    // Bet suggestions off: the bets alone, and that they are off, whatever Strategy help says
    expect(bettingNote(MATCH, STRATEGIES["basic-dev"], "coach", false)).toBe("Your strategy's own bet for the true count. Bet suggestions are off.");
    expect(bettingNote(MATCH, STRATEGIES.basic, "coach", false)).toBe("Your strategy sets no bet. Bet suggestions are off.");
    expect(bettingNote(preset("flat"), STRATEGIES.basic, "off", false)).toBe("$25 every round. Bet suggestions are off.");
  });
});

// ---- the simulator ----

const BASIC = { name: "Basic strategy", chart: null, deviations: false, betRamp: null };
const raw = (betting, patch) => ({ v: 1, rules: vegas, spots: 1, rounds: 800, bankroll: 1_000_000, bet: 10, seed: 7, strategy: BASIC, betting, ...patch });
const params = (betting, patch) => cleanParams(raw(betting, patch));

describe("the simulator", () => {
  it("keeps the plan without its id, drops the strategy's ramp, and refuses a bad plan", () => {
    const cleaned = params(plan(), { strategy: { ...BASIC, betRamp: "25:1,1,2,4,8" } });
    expect(cleaned.betting).toEqual(cleanPlan(plan()));
    expect(cleaned.strategy.betRamp).toBeNull();
    for (const betting of [null, undefined]) expect("betting" in params(betting)).toBe(false);
    expect(params(plan({ unit: 0 }))).toBeNull();
    expect(params("martingale")).toBeNull();
    expect(runTitle(cleaned)).toContain("Mine");
    expect(runTitle(params(null))).not.toContain("undefined");
  });

  it("bets flat like a flat stake, and the count spread like the same ramp", () => {
    expect(playRun(params(preset("flat")))).toEqual(playRun(params(null, { bet: 25 })));
    expect(playRun(params(preset("count")))).toEqual(playRun(params(null, { strategy: { ...BASIC, betRamp: "25:1,1,2,4,8" } })));
  });

  // The design's Martingale, worked by hand beside the driver: double after a loss, 25 after a win or the sixth loss, a push holds.
  it("moves its own step after each round, by the round's net", () => {
    log.on = true;
    playRun(params(preset("martingale")));
    log.on = false;
    expect(log.rounds).toHaveLength(800);
    let step = 0;
    const wrong = [];
    log.rounds.forEach((round, i) => {
      const wanted = 25 * 2 ** step;
      if (round.bet !== wanted) wrong.push({ i, wanted, got: round.bet });
      const net = round.hands.reduce((sum, h) => sum + h.payout - h.bet - (h.insurance ?? 0), 0);
      if (net > 0) step = 0;
      else if (net < 0) step = step === 5 ? 0 : step + 1;
    });
    expect(wrong).toEqual([]);
    expect(Math.max(...log.rounds.map((r) => r.bet))).toBeGreaterThanOrEqual(400);
  });

  it("never bets past the bankroll, and its endless table keeps its own step", () => {
    log.on = true;
    const small = playRun(params(preset("martingale"), { bankroll: 300 }));
    log.on = false;
    expect(Math.min(0, ...small.series, small.net)).toBeGreaterThanOrEqual(-300);
    const endless = playRun(params(preset("martingale"), { bankroll: 1_000_000_000 }));
    expect(small.full).toEqual(endless.full);
  });

  it.each(PRESETS.map((p) => p.id))("replays %s from the same seed to the same figures", (id) => {
    expect(playRun(params(preset(id)))).toEqual(playRun(params(preset(id))));
  });

  it("uses the plan's smallest bet, else the flat one, and finishes a plan that always sits out", () => {
    expect(minimumBet(params(preset("martingale")))).toBe(25);
    const never = params(plan({ count: "0,0,0,0,0" }));
    expect(minimumBet(never)).toBe(10);
    const tally = playRun(never);
    expect([tally.dealt, tally.rounds, tally.net]).toEqual([800, 0, 0]);
  });

  it("compares a betting run with basic strategy at a flat smallest bet, even with a plain strategy", () => {
    const summary = runSimulation(params(preset("martingale")));
    expect(summary.basic).not.toBeNull();
    expect(summary.basic.staked).toBe(25 * summary.basic.rounds);
    expect(summary.staked).toBeGreaterThan(summary.basic.staked);
    expect(runSimulation(params(preset("flat"))).basic).not.toBeNull();
  });
});

// Basic + deviations has no "own bets" entry: its ramp is the Count spread preset, so that is the choice shown (#252).
describe("bettingChoices", () => {
  const ids = (choices) => choices.options.map((p) => p.id);
  const PRESET_IDS = PRESETS.map((p) => p.id);
  const dev = STRATEGIES["basic-dev"];
  const count = PRESETS.find((p) => p.id === "count");

  it("shows Count spread for Basic + deviations on its own bets or an id with no plan, and any picked plan", () => {
    for (const value of ["strategy", "gone", "count"]) {
      const choices = bettingChoices(dev, PRESETS, value);
      expect([ids(choices), choices.chosen.id]).toEqual([PRESET_IDS, "count"]);
    }
    expect(bettingChoices(dev, PRESETS, "paroli").chosen.id).toBe("paroli");
  });

  it("keeps None for basic strategy and own bets for a player's ramp", () => {
    expect(bettingChoices(STRATEGIES.basic, PRESETS, "strategy").chosen).toEqual({ id: "strategy", name: "None" });
    const mine = { id: "11111111-2222-3333-4444-555555555555", name: "Mine", betRamp: "25:1,1,2,4,8" };
    const choices = bettingChoices(mine, PRESETS, "gone");
    expect([ids(choices), choices.chosen.name]).toEqual([["strategy", ...PRESET_IDS], "Mine's own bets"]);
  });

  it("bets exactly what Basic + deviations' ramp suggests, at every count and step", () => {
    for (let tc = -10; tc <= 10; tc++) for (let step = 0; step < 6; step++) expect(planBet(count, step, tc), `count ${tc}`).toBe(suggestedBet(dev.betRamp, tc));
  });
});
