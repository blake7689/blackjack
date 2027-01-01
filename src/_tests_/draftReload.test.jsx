import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act } from "@testing-library/react";
import { fakeActions } from "./testUtils";
import { PlayerContext } from "../context/PlayerContext";
import { GameActionsContext } from "../context/GameContext";
import { StrategyProvider } from "../providers/StrategyProvider";
import { useBetting, useStrategies } from "../hooks/useStrategies";
import { guardImport } from "../utils/lazyReload";
import { initialGameState } from "../utils/gameReducer";
import { STRATEGIES } from "../utils/strategy/recommend";
import { basicChart } from "../utils/strategy/charts";
import { draftOf } from "../utils/strategy/draft";
import { planDraftOf } from "../utils/strategy/betting";
import { planDrafts, strategyDrafts } from "../utils/strategy/savedDraft";

// A kept editor draft and the automatic chunk reload (#256): it is handed back after the reload, so it must not stand in its way.
vi.mock("../utils/playerEngine", () => ({ getStrategies: () => Promise.resolve([]), getBettingStrategies: () => Promise.resolve([]) }));

const ID = "0f8fad5b-d9cb-469f-a165-708677289501";
const strategyDraft = { ...draftOf({ id: ID, name: "Mine", chart: basicChart(initialGameState.settings), deviations: false, betRamp: null }, true), name: "Edited" };
const planDraft = { ...planDraftOf({ id: ID, name: "Ladder", unit: 10, maxBet: 100, steps: "1,2", onWin: "next", onLoss: "first", atEnd: "first", count: null }, true), name: "Edited" };

const warns = (mark) => { const e = Object.assign(new Event("beforeunload", { cancelable: true }), mark); window.dispatchEvent(e); return e.defaultPrevented; };
const leaving = () => warns(); // the browser's own question
const reloadAsked = () => warns({ autoReload: true }); // lazyReload's

let ctx;
function Probe() {
  ctx = { strategy: useStrategies(), betting: useBetting() };
  return null;
}
async function mount() {
  render(
    <PlayerContext.Provider value={{ player: { userName: "alice" } }}>
      <GameActionsContext.Provider value={fakeActions()}>
        <StrategyProvider strategyId="basic" active={STRATEGIES.basic} bettingId="strategy" betting={null} dispatch={vi.fn()}><Probe /></StrategyProvider>
      </GameActionsContext.Provider>
    </PlayerContext.Provider>,
  );
  await act(async () => {});
}
const edit = (kind, draft) => act(() => ctx[kind].setDraft(draft));
const blockWrites = () => vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });

beforeEach(() => sessionStorage.clear());
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// The reload test comes last: once lazyReload has reloaded, the module says so for good (as a page on its way out).
describe("a kept draft and the chunk reload (#256)", () => {
  it.each([
    ["strategy", strategyDraft, "bj.strategyDraft"],
    ["betting", planDraft, "bj.bettingDraft"],
  ])("a %s draft warns the player's own leave, and objects to the reload only when its kept copy is not this draft", async (kind, draft, key) => {
    await mount();
    expect([leaving(), reloadAsked()]).toEqual([false, false]);
    edit(kind, draft);
    expect([leaving(), reloadAsked()]).toEqual([true, false]);

    blockWrites(); // the next edit cannot be written: the copy is an older one
    edit(kind, { ...draft, name: "Edited again" });
    expect([leaving(), reloadAsked()]).toEqual([true, true]);
    vi.restoreAllMocks();
    edit(kind, { ...draft, name: "And again" });
    expect(reloadAsked()).toBe(false);

    sessionStorage.removeItem(key); // no copy at all
    expect([leaving(), reloadAsked()]).toEqual([true, true]);

    edit(kind, null);
    expect([leaving(), reloadAsked()]).toEqual([false, false]);
  });

  it("one draft kept and the other not: the reload stays blocked", async () => {
    await mount();
    edit("strategy", strategyDraft);
    blockWrites();
    edit("betting", planDraft);
    expect(reloadAsked()).toBe(true);
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    expect(await guardImport(() => Promise.reject(new Error("gone")), () => "stuck")()).toBe("stuck");
    expect(reload).not.toHaveBeenCalled();
  });

  it("drafts restored at sign-in let the chunk reload go ahead, and the browser is not made to ask as it goes", async () => {
    strategyDrafts.keep("alice", strategyDraft);
    planDrafts.keep("alice", planDraft);
    await mount();
    expect([ctx.strategy.dirty, ctx.betting.dirty, leaving()]).toEqual([true, true, true]);
    let asked;
    const reload = vi.fn(() => { asked = leaving(); }); // what the browser would ask, as location.reload() makes it
    vi.stubGlobal("location", { ...window.location, reload });
    guardImport(() => Promise.reject(new Error("gone")), () => "stuck")();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(asked).toBe(false);
  });

  it("warns about a draft again once a reload was asked and the page is still there (#260)", async () => {
    sessionStorage.clear(); // the reload before this one is not used up
    await mount();
    edit("strategy", strategyDraft);
    edit("betting", planDraft);
    let asked;
    const reload = vi.fn(() => { asked = leaving(); }); // the browser asks, then something stops the reload
    vi.stubGlobal("location", { ...window.location, reload });
    guardImport(() => Promise.reject(new Error("gone")), () => "stuck")();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(asked).toBe(false);
    await vi.waitFor(() => expect(leaving()).toBe(true));
  });
});
