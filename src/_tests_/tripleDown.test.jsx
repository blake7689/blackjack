// A triple down's two cards are dealt in one commit (#252): the dealer's turn waits until both have landed. The real GameProvider and GameBoard under
// StrictMode, as the dev build runs them: it re-runs each new card's effect, which once planned the two flights again, behind the dealer's timer.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { StrictMode } from "react";
import { GameProvider } from "../providers/GameProvider";
import GameBoard from "../components/GameBoard/GameBoard";
import { PlayerContext } from "../context/PlayerContext";
import { useGameState, useGameActions } from "../hooks/useGame";
import { GamePhases } from "../utils/constants/gamePhases";
import { stackedShoe } from "../utils/_tests_/stackedShoe";
import { queue } from "../utils/cardAnimation";
import { fakePlayer } from "./testUtils";

const shoes = [];
vi.mock("../utils/cards", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createShoe: vi.fn((...args) => (shoes.length ? shoes.shift() : actual.createShoe(...args))) };
});

const tick = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => { vi.useFakeTimers(); shoes.length = 0; });
afterEach(() => vi.useRealTimers());

async function sit(codes, spots = 1) {
  shoes.push(stackedShoe(codes));
  const ctx = {};
  const Probe = () => { ctx.state = useGameState(); ctx.actions = useGameActions(); return null; };
  const player = fakePlayer({ player: null, getCredits: () => 1000, applyCreditEvent: vi.fn((e, report) => { if (e.kind === "bet") report(e.seq, "confirmed"); }) });
  render(
    <StrictMode>
      <MemoryRouter initialEntries={["/game"]}>
        <PlayerContext.Provider value={player}><GameProvider><Probe /><GameBoard /></GameProvider></PlayerContext.Provider>
      </MemoryRouter>
    </StrictMode>,
  );
  act(() => ctx.actions.startGame());
  act(() => { ctx.actions.changeSettings({ tripleDown: true, handSpots: spots }); });
  await tick(20_000); // the opening shuffle
  for (let spot = 0; spot < spots; spot++) act(() => ctx.actions.addBet(10, spot));
  act(() => ctx.actions.deal());
  await tick(20_000);
  return ctx;
}

// The player's last move: the triple. Returns when its two cards are face up, what they reserved, and when the dealer first did anything.
async function triple(ctx) {
  const turns = []; // the flying copies' turns, with when each began
  const original = Element.prototype.animate;
  vi.spyOn(Element.prototype, "animate").mockImplementation(function record(frames, options) {
    if (this.matches(".fly-copy > .fly-inner")) turns.push({ end: performance.now() + options.duration });
    return original.call(this, frames, options);
  });
  const hand = ctx.state.selectedHandIndex;
  act(() => ctx.actions.triple(hand));
  expect(ctx.state.hands[hand].cards).toHaveLength(4);
  const reserved = queue.free;
  while (!ctx.state.dealerRevealed) await tick(10);
  const started = performance.now();
  await tick(20_000);
  vi.mocked(Element.prototype.animate).mockRestore();
  return { turns, reserved, started };
}

const check = ({ turns, reserved, started }) => {
  expect(turns.length).toBeGreaterThanOrEqual(2);
  expect(started).toBeGreaterThanOrEqual(reserved);
  expect(started).toBeGreaterThanOrEqual(turns[1].end); // the second of the player's two cards: the dealer's own turn over later
};

describe("triple down: the dealer starts only after the player's cards have landed (#252)", () => {
  it("on the only hand", async () => {
    const ctx = await sit(["5", "10", "6", "7", "2", "3"]);
    check(await triple(ctx));
  });

  it("on the last split hand", async () => {
    const ctx = await sit(["8", "6", "8", "10", "10", "3", "2", "4", "10"]);
    act(() => ctx.actions.split(0));
    await tick(20_000);
    act(() => ctx.actions.stand(0));
    await tick(20_000);
    expect([ctx.state.phase, ctx.state.selectedHandIndex, ctx.state.hands[1].total]).toEqual([GamePhases.PLAYER_TURN, 1, 11]);
    check(await triple(ctx));
  });

  it("on the last of several spots", async () => {
    const ctx = await sit(["10", "5", "6", "9", "6", "10", "2", "3", "10"], 2);
    act(() => ctx.actions.stand(0));
    await tick(20_000);
    expect([ctx.state.phase, ctx.state.selectedHandIndex, ctx.state.hands[1].total]).toEqual([GamePhases.PLAYER_TURN, 1, 11]);
    check(await triple(ctx));
  });
});
