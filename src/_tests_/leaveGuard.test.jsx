import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent, act, waitFor, within } from "@testing-library/react";
import { BrowserRouter, Routes, Route, useNavigate } from "react-router-dom";
import { fakePlayer, fakeActions, testPlayer } from "./testUtils";
import { PlayerContext } from "../context/PlayerContext";
import { GameStateContext, GameActionsContext } from "../context/GameContext";
import Settings from "../pages/Settings";
import { initialGameState } from "../utils/gameReducer";
import { GamePhases } from "../utils/constants/gamePhases";
import { leaveGuard } from "../utils/leaveGuard";

// The browser's Back and Forward with unsaved changes (#256). Only a real BrowserRouter numbers its entries and hears popstate, so no MemoryRouter.
const game = { ...initialGameState, phase: GamePhases.PRE_DEAL };
let goTo, signOut;

function App() {
  const [player, setPlayer] = useState(testPlayer);
  const nav = useNavigate();
  goTo = (to) => act(() => nav(to));
  signOut = () => act(() => setPlayer(null));
  return (
    <PlayerContext.Provider value={fakePlayer({ player })}>
      <Routes>
        <Route path="/settings" element={<Settings />} />
        <Route path="*" element={<p>another page</p>} />
      </Routes>
    </PlayerContext.Provider>
  );
}

const at = () => window.location.pathname + window.location.hash;
const arrive = (where) => waitFor(() => expect(at()).toBe(where));
const traverse = (steps) => act(async () => { window.history.go(steps); });
const ask = () => screen.queryByRole("dialog", { name: "Discard your changes?" });
const asked = () => waitFor(() => expect(ask()).not.toBeNull());
const answer = (name) => fireEvent.click(within(ask()).getByRole("button", { name }));
const count = () => screen.getByRole("switch", { name: /^Show the count/ });
const unload = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
const dirty = () => {
  fireEvent.click(screen.getByRole("button", { name: /^Gameplay/ }));
  fireEvent.click(count());
};
// Still on Settings, its draft untouched.
const stayed = (was) => {
  expect(at()).toBe("/settings");
  expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();
  expect(count().checked).toBe(was);
  expect(screen.getByRole("region", { name: "Unsaved changes" })).toBeTruthy();
};

// The history so far: /game, then each of `path`.
async function visit(...path) {
  window.history.replaceState(null, "", "/game");
  render(
    <BrowserRouter>
      <GameActionsContext.Provider value={fakeActions()}>
        <GameStateContext.Provider value={game}><App /></GameStateContext.Provider>
      </GameActionsContext.Provider>
    </BrowserRouter>,
  );
  for (const to of path) await goTo(to);
}

beforeEach(() => { vi.spyOn(window.history, "go"); });
afterEach(() => vi.restoreAllMocks());

describe("Back and Forward with unsaved changes (#256)", () => {
  it("Back asks; Keep editing keeps the address, the page and the draft, and Discard goes where Back would have gone, once", async () => {
    await visit("/settings");
    dirty();
    const was = count().checked;
    await traverse(-1);
    await asked();
    stayed(was);
    answer("Keep editing");
    expect(ask()).toBeNull();
    stayed(was);

    await traverse(-1); // asked again, not once only
    await asked();
    window.history.go.mockClear();
    answer("Discard and leave");
    await arrive("/game");
    expect(await screen.findByText("another page")).toBeTruthy();
    expect(window.history.go).toHaveBeenCalledExactlyOnceWith(-1);
    expect(ask()).toBeNull();
  });

  it("Back a second time while it asks still stays", async () => {
    await visit("/settings");
    dirty();
    const was = count().checked;
    await traverse(-1);
    await asked();
    window.history.go.mockClear();
    await traverse(-1);
    await waitFor(() => expect(window.history.go).toHaveBeenCalledTimes(2)); // that Back and its undo
    await arrive("/settings");
    stayed(was);
    answer("Discard and leave");
    await arrive("/game");
  });

  it("two steps back ask once and Discard goes both of them", async () => {
    await visit("/stats", "/settings");
    dirty();
    const was = count().checked;
    await traverse(-2);
    await asked();
    stayed(was);
    answer("Discard and leave");
    await arrive("/game");
  });

  it("Forward asks too", async () => {
    await visit("/settings", "/stats");
    await traverse(-1);
    await arrive("/settings");
    await screen.findByRole("heading", { level: 1, name: "Settings" }); // the address moves before the page is drawn
    dirty();
    const was = count().checked;
    await traverse(1);
    await asked();
    stayed(was);
    answer("Discard and leave");
    await arrive("/stats");
  });

  it("a move within the same page does not ask, and the page it lands on still guards", async () => {
    await visit("/settings", "/settings#chips");
    fireEvent.click(screen.getByRole("button", { name: /^Gameplay/ }));
    fireEvent.click(count());
    const was = count().checked;
    await traverse(-1);
    await arrive("/settings");
    expect(ask()).toBeNull();
    stayed(was);
    await traverse(-1);
    await asked();
    stayed(was);
  });

  it("an entry the router did not make is left alone: there is no way to undo it", async () => {
    await visit("/settings");
    dirty();
    window.history.go.mockClear();
    act(() => { window.dispatchEvent(new PopStateEvent("popstate", { state: null })); });
    expect(window.history.go).not.toHaveBeenCalled();
    expect(ask()).toBeNull();
  });

  it("with nothing unsaved, Back just goes", async () => {
    await visit("/settings");
    expect(leaveGuard.ask).toBeNull();
    await traverse(-1);
    await arrive("/game");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("once signed out there is nothing to lose: no question on Back and no warning on reload", async () => {
    await visit("/settings");
    dirty();
    expect(unload()).toBe(true);
    await signOut();
    expect(leaveGuard.ask).toBeNull();
    expect(unload()).toBe(false);
    await traverse(-1);
    await arrive("/game");
  });
});
