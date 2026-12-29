// The odds behind every decision (#252): GameProvider asks the worker at each one (odds and help off too), the round keeps the answers by
// question, and nothing waits for one. The worker is a fake that records what it is asked and answers only when a test says so.
// Each test loads the modules afresh, as useAnalysis keeps its one worker (and its failure) in the module.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, cleanup, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { stackedShoe, outOfCards } from "../utils/_tests_/stackedShoe";
import { gameReducer, initialGameState, sanitizeSettings } from "../utils/gameReducer";
import { analyse } from "../utils/odds/analysis";
import { finishAnimations } from "./testUtils";
import { oddsRequest } from "../utils/odds/view";
import { GamePhases } from "../utils/constants/gamePhases";

vi.mock("../utils/playerEngine", () => ({ getSettings: () => Promise.resolve({}), saveSettings: () => Promise.resolve(), getStrategies: () => new Promise(() => {}) }));
vi.mock("../utils/api", () => ({ getToken: () => null }));
const shoes = vi.hoisted(() => []);
vi.mock("../utils/cards", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createShoe: (...args) => (shoes.length ? shoes.shift() : actual.createShoe(...args)) };
});

let workers;
class FakeWorker {
  constructor() { this.sent = []; workers.push(this); }
  postMessage(job) { this.sent.push(job); }
  terminate() { this.terminated = true; }
}
const answer = (worker, id, result) => act(() => worker.onmessage({ data: { id, result } }));
const tick = (n = 1) => { for (let i = 0; i < n; i += 1) act(() => { vi.advanceTimersByTime(1000); }); };

beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); workers = []; shoes.length = 0; vi.stubGlobal("Worker", FakeWorker); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

// The provider (and, with `board`, the real table) on a signed-out game at /game. Cards: player, up, player, hole, then hits.
async function table(codes, { board = false } = {}) {
  const { GameProvider } = await import("../providers/GameProvider");
  const { PlayerContext } = await import("../context/PlayerContext");
  const { useGameState, useGameActions } = await import("../hooks/useGame");
  const { default: GameBoard } = await import("../components/GameBoard/GameBoard");
  shoes.push(stackedShoe(codes));
  const ctx = {};
  function Probe() { ctx.state = useGameState(); ctx.actions = useGameActions(); return board && ctx.state.phase !== GamePhases.NONE ? <GameBoard /> : null; }
  const player = { player: null, getCredits: () => 1000, applyCreditEvent: vi.fn((event, report) => { if (event.kind === "bet") report(event.seq, "confirmed"); }) };
  const view = render(<MemoryRouter initialEntries={["/game"]}><PlayerContext.Provider value={player}><GameProvider><Probe /></GameProvider></PlayerContext.Provider></MemoryRouter>);
  return { ctx, player, ...view };
}
const deal = (ctx) => {
  act(() => { ctx.actions.startGame(); });
  act(() => { ctx.actions.addBet(10); });
  act(() => { ctx.actions.deal(); });
  tick();
};
const settled = (player) => player.applyCreditEvent.mock.calls.filter(([e]) => e.kind === "settle");
const HAND = ["10", "6", "4", "9", "2", "K"]; // 14 v 6, a 2 if hit

describe("GameProvider asks at every decision", () => {
  it("with odds and help off: one question per decision, each decision keeping its question and stake", async () => {
    const { ctx } = await table(HAND);
    expect(ctx.state.settings).toMatchObject({ showOdds: false, strategyHelp: "off" });
    expect(workers).toHaveLength(0); // no table yet
    act(() => { ctx.actions.startGame(); });
    expect(workers).toHaveLength(1); // started with the table, before there is anything to ask
    expect(workers[0].sent).toEqual([]);
    act(() => { ctx.actions.addBet(10); });
    act(() => { ctx.actions.deal(); });
    tick();
    expect(workers[0].sent.map((j) => [j.type, j.hand.cards.length])).toEqual([["hand", 2]]);
    const first = oddsRequest(ctx.state);
    expect(ctx.state.answers).toEqual({ [first]: {} });
    act(() => { ctx.actions.hit(0); });
    const second = oddsRequest(ctx.state);
    expect(second).not.toBe(first);
    expect(workers[0].sent.map((j) => j.hand.cards.length)).toEqual([2, 3]);
    act(() => { ctx.actions.stand(0); });
    expect(ctx.state.decisions.map((d) => [d.action, d.request, d.stake])).toEqual([["hit", first, 10], ["stand", second, 10]]);
    tick(8);
    expect(workers[0].sent).toHaveLength(2); // the dealer's turn asks nothing
  });

  it("settles without waiting for any answer, then stores the late ones by question, Split's part merging in", async () => {
    const { ctx, player } = await table(HAND);
    deal(ctx);
    const first = oddsRequest(ctx.state);
    act(() => { ctx.actions.stand(0); });
    tick(10);
    expect(settled(player)).toHaveLength(1);
    expect(ctx.state.phase).not.toBe(GamePhases.PLAYER_TURN);
    const [{ id }] = workers[0].sent;
    answer(workers[0], id, { dealerBust: 0.4, stand: -0.1, win: { stand: 0.4 } });
    answer(workers[0], id, { split: 0.2, win: { split: 0.5 } });
    expect(ctx.state.answers[first]).toEqual({ dealerBust: 0.4, stand: -0.1, split: 0.2, win: { stand: 0.4, split: 0.5 } });
  });

  it("keeps a finished round's answers until the next deal, which clears them; an answer that late is dropped", async () => {
    const { ctx } = await table(HAND);
    deal(ctx);
    const first = oddsRequest(ctx.state);
    act(() => { ctx.actions.stand(0); });
    for (let i = 0; i < 20 && ctx.state.phase !== GamePhases.PRE_DEAL; i += 1) {
      if (ctx.state.phase === GamePhases.POST_ROUND) act(() => { ctx.actions.continueRound(); });
      else tick();
    }
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    expect(Object.keys(ctx.state.answers)).toEqual([first]);
    act(() => { ctx.actions.addBet(10); });
    act(() => { ctx.actions.deal(); });
    expect(ctx.state.answers[first]).toBeUndefined();
    answer(workers[0], workers[0].sent[0].id, { dealerBust: 0.4, win: {} });
    expect(ctx.state.answers[first]).toBeUndefined();
  });

  it("asks the offers as their own question, and the decision there keeps it", async () => {
    const { ctx } = await table(["10", "A", "7", "7"]);
    deal(ctx);
    expect(ctx.state.phase).toBe(GamePhases.OFFERS);
    const asked = oddsRequest(ctx.state);
    expect(workers[0].sent.map((j) => j.type)).toEqual(["offers"]);
    act(() => { ctx.actions.takeInsurance(); });
    expect(ctx.state.decisions).toMatchObject([{ action: "insurance", request: asked, stake: 10 }]);
  });

  it.each([["there is no Worker at all"], ["the worker fails"]])("plays the round to its end when %s", async (how) => {
    if (how === "there is no Worker at all") vi.stubGlobal("Worker", undefined);
    const { ctx, player } = await table(HAND);
    deal(ctx);
    if (workers[0]) act(() => workers[0].onerror(new Event("error")));
    act(() => { ctx.actions.hit(0); });
    act(() => { ctx.actions.stand(0); });
    tick(10);
    expect(settled(player)).toHaveLength(1);
    expect(workers.length).toBe(how === "the worker fails" ? 1 : 0); // never started again
  });

  it.each([["there is no Worker at all"], ["the worker fails"]])("the table keeps places and no figures, and its keys work, when %s", async (how) => {
    if (how === "there is no Worker at all") vi.stubGlobal("Worker", undefined);
    const { ctx, container } = await table(HAND, { board: true });
    act(() => { ctx.actions.startGame(); });
    act(() => { ctx.actions.changeSetting("showOdds", true); });
    act(() => { ctx.actions.addBet(10); });
    act(() => { ctx.actions.deal(); });
    tick(8);
    if (workers[0]) act(() => workers[0].onerror(new Event("error")));
    const small = [...container.querySelectorAll(".key.odds small")];
    expect(small.length).toBeGreaterThan(0);
    expect(small.every((s) => s.textContent === "\u00a0")).toBe(true);
    act(() => { finishAnimations(); });
    tick();
    fireEvent.click(screen.getByRole("button", { name: "Hit" }));
    expect(ctx.state.hands[0].cards).toHaveLength(3);
  });

  it("the table shows an answer as soon as it lands, from the round's state", async () => {
    const { ctx, container } = await table(HAND, { board: true });
    act(() => { ctx.actions.startGame(); });
    act(() => { ctx.actions.changeSetting("showOdds", true); });
    act(() => { ctx.actions.addBet(10); });
    act(() => { ctx.actions.deal(); });
    tick(8);
    const [job] = workers[0].sent;
    analyse(job, ({ id, result }) => answer(workers[0], id, result));
    act(() => { finishAnimations(); });
    tick();
    const stay = screen.getByRole("button", { name: /^Stand/ });
    expect(stay.querySelector("small").textContent).toMatch(/^\d+% to win$/);
    expect(container.querySelector(".tip-bust").textContent).toMatch(/^Dealer busts \d+%$/);
  });
});

describe("the reducer's stored answers", () => {
  const asked = () => gameReducer(initialGameState, { type: "ODDS_ASKED", request: "q" });

  it("adds a question once, and drops an answer to one it never asked", () => {
    const state = asked();
    expect(state.answers).toEqual({ q: {} });
    expect(gameReducer(state, { type: "ODDS_ASKED", request: "q" })).toBe(state);
    expect(gameReducer(state, { type: "ODDS_ANSWER", request: "other", result: { stand: 1 } })).toBe(state);
  });

  it("merges the parts of an answer, the chances too, without changing the state it had", () => {
    const state = asked();
    const one = gameReducer(state, { type: "ODDS_ANSWER", request: "q", result: { stand: 1, win: { stand: 0.5 } } });
    const two = gameReducer(one, { type: "ODDS_ANSWER", request: "q", result: { split: 2 } });
    expect(two.answers.q).toEqual({ stand: 1, split: 2, win: { stand: 0.5 } });
    expect(state.answers).toEqual({ q: {} });
  });

  it.each([["SIGN_OUT"], ["RESET_GAME"]])("%s clears them", (type) => {
    const started = gameReducer(initialGameState, { type: "START_GAME", shoe: stackedShoe(["2"]) });
    const state = gameReducer(started, { type: "ODDS_ASKED", request: "q" });
    expect(gameReducer(state, { type, shoe: stackedShoe(["2"]), refill: outOfCards }).answers).toEqual({});
  });

  it("keeps the Suggested move setting to its two values", () => {
    expect(initialGameState.settings.moveHint).toBe("underline");
    expect(sanitizeSettings({ v: 5, moveHint: "tipbar" }).moveHint).toBe("tipbar");
    for (const bad of ["dots", "", 3, null]) expect(sanitizeSettings({ v: 5, moveHint: bad }).moveHint ?? "underline").toBe("underline");
  });
});
