// The one analysis worker (#15): made once, merged answers for the very same request only, and a game that carries on without it.
// Each test loads the hook afresh, as it remembers a failure.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, screen, fireEvent } from "@testing-library/react";
import { RULE_PRESETS } from "../utils/rulePresets";
import { gameReducer, initialGameState } from "../utils/gameReducer";
import { stackedShoe, outOfCards, confirmBets } from "../utils/_tests_/stackedShoe";

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

const made = [];
class FakeWorker {
  constructor() { this.sent = []; this.terminated = false; made.push(this); }
  postMessage(job) { this.sent.push(job); }
  terminate() { this.terminated = true; }
}
const load = () => import("../hooks/useAnalysis");
const REQUEST = JSON.stringify({ type: "hand", n: 1 });
const OTHER = JSON.stringify({ type: "hand", n: 2 });
async function hook(request = REQUEST) {
  const mod = await load();
  return { ...mod, ...renderHook((r) => mod.useAnalysis(r), { initialProps: request }) };
}

describe("useAnalysis", () => {
  beforeEach(() => { made.length = 0; vi.stubGlobal("Worker", FakeWorker); });
  const answer = (id, result) => act(() => made[0].onmessage({ data: { id, result } }));

  it("asks nothing and makes no worker without a request", async () => {
    const { result } = await hook(null);
    expect(result.current).toBeNull();
    expect(made).toEqual([]);
  });

  it("makes one worker, merges the answers to a request, and drops an earlier request's late answer", async () => {
    const { result, rerender, unmount } = await hook();
    const [first] = made[0].sent;
    answer(first.id, { stand: 1 });
    answer(first.id, { split: 2 });
    expect(result.current).toEqual({ stand: 1, split: 2 });
    rerender(OTHER);
    expect(result.current).toBeNull(); // the last answer was to another question
    const second = made[0].sent[1];
    expect(second.id).toBeGreaterThan(first.id);
    answer(first.id, { stand: 9 });
    expect(result.current).toBeNull();
    answer(second.id, { hit: 3 });
    expect(result.current).toEqual({ hit: 3 }); // nothing carried over from the first
    rerender(null);
    expect(result.current).toBeNull();
    unmount();
    expect(made).toHaveLength(1);
  });

  it("gives a worker that fails one chance only", async () => {
    const { result, rerender, startWorker } = await hook();
    const worker = made[0];
    act(() => worker.onerror(new Event("error")));
    expect(worker.terminated).toBe(true);
    rerender(OTHER);
    expect(result.current).toBeNull();
    expect(startWorker()).toBeNull();
    expect(made).toHaveLength(1);
  });

  it("carries on where a Worker cannot be made, and does not try again", async () => {
    let tries = 0;
    vi.stubGlobal("Worker", class { constructor() { tries += 1; throw new Error("blocked"); } });
    const { result, rerender, startWorker } = await hook();
    expect(result.current).toBeNull();
    rerender(OTHER);
    expect(startWorker()).toBeNull();
    expect(tries).toBe(1);
  });
});

describe("the table with no working worker", () => {
  const run = (state, ...actions) => actions.reduce((s, a) => gameReducer(s, { refill: outOfCards, credits: 1000, ...a }), state);
  function dealt() {
    let s = run(initialGameState, { type: "START_GAME", shoe: stackedShoe(["10", "6", "4", "9"]) });
    s = run(s, { type: "SET_SETTING", values: { ...RULE_PRESETS.Vegas, showOdds: true } }, { type: "ADD_BET", amount: 10 }, { type: "DEAL" });
    return { ...run(confirmBets(s), { type: "DEAL_DONE" }), seenIds: ["x"] };
  }

  it.each([["there is no Worker at all", undefined], ["the worker errors", FakeWorker]])("plays on with places and no figures when %s", async (_, Stub) => {
    made.length = 0;
    vi.stubGlobal("Worker", Stub);
    const { default: GameBoard } = await import("../components/GameBoard/GameBoard");
    const { PlayerContext } = await import("../context/PlayerContext");
    const { GameStateContext, GameActionsContext } = await import("../context/GameContext");
    const { fakePlayer, fakeActions } = await import("./testUtils");
    const { MemoryRouter } = await import("react-router-dom");
    const { render } = await import("@testing-library/react");
    const actions = fakeActions();
    const view = render(
      <MemoryRouter><PlayerContext.Provider value={fakePlayer({ player: { userName: "t", credits: 1000 } })}><GameActionsContext.Provider value={actions}>
        <GameStateContext.Provider value={dealt()}><GameBoard /></GameStateContext.Provider>
      </GameActionsContext.Provider></PlayerContext.Provider></MemoryRouter>);
    if (Stub) act(() => made[0].onerror(new Event("error")));
    const small = [...view.container.querySelectorAll(".key.odds small")];
    expect(small.length).toBeGreaterThan(0);
    expect(small.every((s) => s.textContent === "·")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Hit" }));
    expect(actions.hit).toHaveBeenCalledWith(0);
  });
});
