// The further Overview figures (#252 group 5, design section 4): the real /stats page, playerEngine and api.js (only fetch is fake), and the
// two new fields of the settle's round, `dealerUp` and `mistakeCost`, through the real reducer.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, fireEvent, act } from "@testing-library/react";
import { renderUI } from "./testUtils";
import Stats from "../pages/Stats/Stats";
import { setCurrency } from "../utils/money";
import { dealerCards } from "../utils/stats";
import { gameReducer, initialGameState, nextAutoAction } from "../utils/gameReducer";
import { RULE_PRESETS } from "../utils/rulePresets";
import { GamePhases } from "../utils/constants/gamePhases";
import { stackedShoe, outOfCards } from "../utils/_tests_/stackedShoe";

let server; // (params) => the stats body
let asked; // the stats requests' params
const reply = (body) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
const OLD = { rounds: 40, hands: 44, wins: 20, losses: 18, pushes: 6, blackjacks: 2, stake: 1000, net: -50, decisions: 90, misses: 4, daily: [] };
const NEW = {
  biggestWin: 75, biggestLoss: 100, bestStreak: 4, mistakeCost: 6.5, mistakeCostRounds: 3, missRounds: 3,
  dealer: [{ up: 2, rounds: 5, stake: 50, net: 10 }, { up: 6, rounds: 3, stake: 30, net: 6 }, { up: 10, rounds: 10, stake: 100, net: 0 }, { up: 11, rounds: 4, stake: 40, net: -20 }],
};

beforeEach(() => {
  setCurrency("USD");
  asked = [];
  server = () => ({ ...OLD, ...NEW });
  vi.stubGlobal("fetch", vi.fn(async (url) => {
    const { pathname, searchParams } = new URL(url, "http://api.test");
    if (!pathname.endsWith("/stats")) return reply({ items: [], nextBefore: null });
    asked.push(Object.fromEntries(searchParams));
    return reply(server(Object.fromEntries(searchParams)));
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

const flush = () => act(async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); });
const show = async () => {
  renderUI(<Stats />, { path: "/stats#overview", player: { getShoeKey: () => "key" } });
  await flush();
};
const body = () => document.getElementById("sec-overview");
const tiles = () => Object.fromEntries([...body().querySelectorAll(".tile")].map((t) => [t.querySelector("dt").textContent, t.querySelector("dd")]));
// The figure alone, and the words under it.
const figure = (label) => [...tiles()[label].childNodes].filter((n) => n.nodeName !== "SMALL").map((n) => n.textContent).join("");
const notes = (label) => [...tiles()[label].querySelectorAll("small")].map((s) => s.textContent);
const text = () => body().textContent;

describe("the further Overview figures", () => {
  it("shows each figure from the stats for the range", async () => {
    await show();
    expect([figure("Total bet"), figure("Average bet"), figure("Return per $100 bet")]).toEqual(["$1,000", "$25", "$95"]);
    expect(figure("Best winning streak")).toBe("4 rounds");
    expect(figure("Biggest win")).toContain("$75");
    expect(figure("Biggest win")).toContain("+");
    expect(figure("Biggest loss")).toContain("-$100");
    // the best return is shared by 2 and 6: both named, with their rounds together
    expect(figure("Best dealer card")).toBe("2, 6");
    expect(notes("Best dealer card")).toEqual(["$120 back per $100 bet, 8 rounds"]);
    expect(figure("Worst dealer card")).toBe("Ace");
    expect(notes("Worst dealer card")).toEqual(["$50 back per $100 bet, 4 rounds"]);
    expect(figure("What mistakes cost")).toBe("$6.50");
    expect(notes("What mistakes cost")[0]).toBe("Estimate over 3 rounds with mistakes.");
    expect(notes("What mistakes cost")[1]).toContain("Not money taken from you.");
    expect(text()).toContain("The dealer card is on record for 22 of 40 rounds.");
    expect(text()).toContain("10 includes J, Q and K.");
  });

  it("follows the chosen range and rules", async () => {
    server = (params) => ({ ...OLD, ...NEW, bestStreak: params.preset ? 9 : params.from ? 7 : 4 });
    await show();
    fireEvent.change(screen.getByLabelText("Range"), { target: { value: "7" } });
    await flush();
    expect(asked.at(-1).from).toBeTruthy();
    expect(figure("Best winning streak")).toBe("7 rounds");
    fireEvent.change(screen.getByLabelText("Rules"), { target: { value: "Europe" } });
    await flush();
    expect(asked.at(-1).preset).toBe("Europe");
    expect(figure("Best winning streak")).toBe("9 rounds");
  });

  it("says None for no win, loss or streak, and 'round' for one", async () => {
    server = () => ({ ...OLD, ...NEW, rounds: 1, biggestWin: 0, biggestLoss: 0, bestStreak: 0 });
    await show();
    expect([figure("Biggest win"), figure("Biggest loss"), figure("Best winning streak")]).toEqual(["None", "None", "None"]);
    server = () => ({ ...OLD, ...NEW, bestStreak: 1 });
    fireEvent.change(screen.getByLabelText("Range"), { target: { value: "7" } });
    await flush();
    expect(figure("Best winning streak")).toBe("1 round");
  });

  it.each([
    ["no missed move", { missRounds: 0, mistakeCost: 0, mistakeCostRounds: 0 }, "No mistakes", null],
    ["no move to grade", { missRounds: 0, mistakeCost: 0, mistakeCostRounds: 0, decisions: 0, misses: 0 }, "—", "No moves to grade."],
    ["no estimate at all", { missRounds: 2, mistakeCost: 0, mistakeCostRounds: 0 }, "Not known", "No estimate for the 2 rounds with mistakes."],
    ["an estimate for some", { missRounds: 3, mistakeCost: 2, mistakeCostRounds: 1 }, "$2", "Estimate for 1 of 3 rounds with mistakes; the others have no estimate."],
    ["one round", { missRounds: 1, mistakeCost: 0, mistakeCostRounds: 1 }, "$0", "Estimate over 1 round with mistakes."],
  ])("mistake cost with %s", async (_, patch, value, note) => {
    server = () => ({ ...OLD, ...NEW, ...patch });
    await show();
    expect(figure("What mistakes cost")).toBe(value);
    expect(notes("What mistakes cost")[0] ?? null).toBe(note);
    // the "what is this" line goes with an estimate only
    expect(text().includes("Not money taken from you.")).toBe(patch.mistakeCostRounds > 0);
  });

  const NOTHING_LOST = "On the cards seen, your moves were worth about as much as the strategy's, or more.";
  it.each([
    ["a cost of $0 with mistakes priced says why", { missRounds: 2, mistakeCost: 0, mistakeCostRounds: 2 }, true],
    ["a cost above $0 does not", { missRounds: 2, mistakeCost: 0.01, mistakeCostRounds: 2 }, false],
    ["nothing priced does not", { missRounds: 2, mistakeCost: 0, mistakeCostRounds: 0 }, false],
    ["no mistakes does not", { missRounds: 0, mistakeCost: 0, mistakeCostRounds: 0 }, false],
  ])("%s (#256 D7)", async (_, patch, shown) => {
    server = () => ({ ...OLD, ...NEW, ...patch });
    await show();
    expect(notes("What mistakes cost").includes(NOTHING_LOST)).toBe(shown);
  });

  it.each([
    ["no card on record", []],
    ["one card only", [{ up: 6, rounds: 40, stake: 1000, net: -50 }]],
    ["every card level", [{ up: 6, rounds: 2, stake: 20, net: 10 }, { up: 7, rounds: 4, stake: 40, net: 20 }]],
    ["only rounds with nothing staked", [{ up: 6, rounds: 2, stake: 0, net: 0 }]],
  ])("has no best or worst dealer card with %s, and says so", async (_, dealer) => {
    server = () => ({ ...OLD, ...NEW, dealer });
    await show();
    expect(tiles()["Best dealer card"]).toBeUndefined();
    expect(tiles()["Worst dealer card"]).toBeUndefined();
    expect(text()).toContain("Best and worst dealer card: nothing to compare yet.");
  });

  it("with an API from before the change, leaves the new figures out rather than showing zeros", async () => {
    server = () => OLD;
    await show();
    expect([figure("Total bet"), figure("Average bet"), figure("Return per $100 bet")]).toEqual(["$1,000", "$25", "$95"]);
    expect(Object.keys(tiles())).toEqual(["Net", "Rounds", "Hands", "Accuracy", "Total bet", "Average bet", "Return per $100 bet"]);
    expect(text()).not.toMatch(/dealer card|mistakes cost/i);
  });

  it("leaves the bet figures out when nothing was staked", async () => {
    server = () => ({ ...OLD, ...NEW, stake: 0, net: 0 });
    await show();
    expect(tiles()["Total bet"]).toBeUndefined();
    expect(tiles()["Average bet"]).toBeUndefined();
    expect(tiles()["Return per $100 bet"]).toBeUndefined();
  });

  it("shows nothing but the invitation with no round", async () => {
    server = () => ({ ...OLD, ...NEW, rounds: 0, dealer: [] });
    await show();
    expect(body().querySelector(".tile")).toBeNull();
  });

  it("says that history is kept for 365 days, and cannot be read as 'only 12 rounds'", async () => {
    await show();
    expect(document.body.textContent).toContain("365 days");
  });
});

describe("dealerCards", () => {
  it("ranks by return per money bet, not by money", () => {
    const found = dealerCards([{ up: 2, rounds: 100, stake: 1000, net: 50 }, { up: 3, rounds: 1, stake: 10, net: 10 }, { up: 4, rounds: 1, stake: 10, net: -10 }]);
    expect(found.best).toMatchObject({ ups: [3], rate: 1, rounds: 1 });
    expect(found.worst).toMatchObject({ ups: [4], rate: -1 });
    expect(found.covered).toBe(102);
    expect(dealerCards(undefined)).toBeNull();
    expect(dealerCards([])).toBeNull();
  });
});

// ---- what a settle sends ----

const vegas = RULE_PRESETS.Vegas;
const run = (s, ...actions) => actions.reduce((state, a) => gameReducer(state, { refill: outOfCards, credits: 1000, ...a }), s);
function dealt(codes, rules = {}) {
  let s = run(initialGameState, { type: "START_GAME", shoe: stackedShoe(codes) });
  s = run(s, { type: "SET_SETTING", values: { ...vegas, ...rules } }, { type: "ADD_BET", amount: 10 }, { type: "DEAL" });
  s = s.pendingBets.reduce((acc, { seq }) => run(acc, { type: "BET_CONFIRMED", seq }), s);
  return run(s, { type: "DEAL_DONE" });
}
// The odds worker's answer to the question the next decision will ask.
function act_(state, type, values) {
  const next = run(state, { type, handIdx: state.selectedHandIndex });
  if (!values) return next;
  const { request } = next.decisions.at(-1);
  return run(next, { type: "ODDS_ASKED", request }, { type: "ODDS_ANSWER", request, result: values });
}
const settleRound = (state) => {
  let s = state;
  while (s.phase !== GamePhases.POST_ROUND) {
    if (s.phase === GamePhases.PLAYER_TURN && !nextAutoAction(s)) s = run(s, { type: "STAND", handIdx: s.selectedHandIndex });
    else if (nextAutoAction(s)) s = run(s, { type: nextAutoAction(s) });
    else s = run(s, { type: "BET_CONFIRMED", seq: s.pendingBets[0].seq });
  }
  return { state: s, round: s.creditEvents.at(-1).round };
};

describe("the settle's round", () => {
  it("carries the dealer's up card as a number, the ace as 11 and a face card as 10", () => {
    for (const [up, value] of [["ace", 11], ["king", 10], ["7", 7], ["2", 2]]) {
      let s = dealt(["10", up === "ace" ? "A" : up === "king" ? "K" : up, "9", "8", "8", "8"], { surrender: "none" });
      while (s.phase === GamePhases.OFFERS) s = run(s, { type: "DECLINE_OFFERS", handIdx: 0 });
      while (s.phase === GamePhases.PEEK) s = run(s, { type: "PEEK" });
      expect(settleRound(s).round.dealerUp, up).toBe(value);
    }
  });

  // 10,6 v 10: basic strategy surrenders
  const SIXTEEN = ["10", "10", "6", "8"];

  it("sends 0 when no move was missed, with no odds answer needed", () => {
    const { round } = settleRound(run(dealt(SIXTEEN), { type: "SURRENDER", handIdx: 0 }));
    expect([round.misses, round.mistakeCost]).toEqual([0, 0]);
  });

  it("prices a missed move from that decision's own answer, rounded to the cent", () => {
    const { round } = settleRound(act_(dealt(SIXTEEN), "STAND", { stand: -0.5403, surrender: -0.5 }));
    expect([round.misses, round.mistakeCost]).toEqual([1, 0.4]);
  });

  it("never counts a mistake as a gain", () => {
    const { round } = settleRound(act_(dealt(SIXTEEN), "STAND", { stand: -0.4, surrender: -0.5 }));
    expect([round.misses, round.mistakeCost]).toEqual([1, 0]);
  });

  it("charges a wrong double on the stake it was made with, not the doubled one", () => {
    const { round } = settleRound(act_(dealt([...SIXTEEN, "2"]), "DOUBLE", { double: -1.3, surrender: -0.5 }));
    expect(round.mistakeCost).toBe(8);
  });

  it("leaves the cost out for the whole round when one missed move has no value, and settles without waiting", () => {
    let s = act_(dealt([...SIXTEEN, "2", "3"]), "HIT", { hit: -0.6, surrender: -0.5 }); // priced
    s = act_(s, "HIT"); // 18: should stand, and no answer yet
    const { round, state } = settleRound(s);
    expect(round.misses).toBe(2);
    expect("mistakeCost" in round).toBe(false);
    expect(state.creditEvents.at(-1).kind).toBe("settle");
    // nor with half an answer
    expect("mistakeCost" in settleRound(act_(dealt(SIXTEEN), "STAND", { stand: -0.5 })).round).toBe(false);
  });

  it("prices insurance taken against declining at 0", () => {
    let s = dealt(["10", "A", "7", "7"], { surrender: "none" });
    s = act_(s, "TAKE_INSURANCE", { insurance: -0.08 });
    s = s.pendingBets.reduce((acc, { seq }) => run(acc, { type: "BET_CONFIRMED", seq }), s);
    s = run(s, { type: "PEEK" });
    const { round } = settleRound(s);
    expect([round.misses, round.mistakeCost]).toEqual([1, 0.8]);
  });
});
