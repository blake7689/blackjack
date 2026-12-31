import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act, screen, fireEvent, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { NavButtons } from "./testUtils";
import { GameStateContext, GameActionsContext } from "../context/GameContext";
import { GamePhases } from "../utils/constants/gamePhases";
import { PlayerProvider } from "../providers/PlayerProvider";
import { usePlayer } from "../hooks/usePlayer";
import * as engine from "../utils/playerEngine";
import * as api from "../utils/api";

vi.mock("../utils/playerEngine", () => ({
  getMe: vi.fn(), loginPlayer: vi.fn(), registerPlayer: vi.fn(), updateProfile: vi.fn(), changePassword: vi.fn(),
  deleteMe: vi.fn(), logoutPlayer: vi.fn(), placeBet: vi.fn(), settleRound: vi.fn(), topUp: vi.fn(),
}));
vi.mock("../utils/api", () => ({ getToken: vi.fn(), setUnauthorizedHandler: vi.fn(), COLD_START_TIMEOUT_MS: 90000 }));

const player = { userName: "tester", email: "t@example.com", firstName: "T", lastName: "E", credits: 1000 };

// A promise the test resolves or rejects when it chooses, to control the ledger's timing.
function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function setup() {
  const ctx = {};
  function Probe() {
    Object.assign(ctx, usePlayer());
    return null;
  }
  const utils = render(<PlayerProvider><Probe /></PlayerProvider>);
  return { ctx, ...utils };
}

async function signedIn() {
  const result = setup();
  await act(async () => { await result.ctx.login({}); });
  return result;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// An API error as api.js throws it: the status tells a definite refusal from no answer at all.
const refusal = (status, message = "refused") => Object.assign(new Error(message), { status });

// Lets queued ledger calls and their follow-ups finish.
const settleQueue = () => act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve(); });

beforeEach(() => {
  vi.clearAllMocks();
  api.getToken.mockReturnValue(null);
  engine.loginPlayer.mockResolvedValue(player);
  engine.registerPlayer.mockResolvedValue(player);
  engine.getMe.mockResolvedValue(player);
});
afterEach(() => vi.useRealTimers());

describe("session", () => {
  it("restores a session from a stored token after a refresh", async () => {
    api.getToken.mockReturnValue("tok");
    const { ctx } = setup();
    await settleQueue();
    expect(ctx.player).toEqual(player);
  });

  it("waits out a slow restore on a cold API start instead of signing the player out (#75)", async () => {
    vi.useFakeTimers();
    api.getToken.mockReturnValue("tok");
    engine.getMe.mockImplementationOnce(() => new Promise((resolve) => setTimeout(() => resolve(player), 60000)));
    const { ctx } = setup();
    await act(async () => { await vi.advanceTimersByTimeAsync(59000); });
    expect(ctx.player).toBeNull();
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(ctx.player).toEqual(player);
    expect(engine.getMe).toHaveBeenCalledWith(90000);
  });

  it("says it is restoring until the saved session answers, whatever the answer", async () => {
    api.getToken.mockReturnValue("tok");
    const gate = deferred();
    engine.getMe.mockReturnValueOnce(gate.promise);
    const { ctx } = setup();
    expect(ctx.restoring).toBe(true);
    await act(async () => { gate.reject(refusal(401)); });
    expect(ctx.restoring).toBe(false);
    expect(ctx.player).toBeNull();
    api.getToken.mockReturnValue("tok");
    const ok = setup();
    await settleQueue();
    expect(ok.ctx.restoring).toBe(false);
    expect(ok.ctx.player).toEqual(player);
  });

  it("is not restoring without a stored token", () => {
    const { ctx } = setup();
    expect(ctx.restoring).toBe(false);
  });

  it("stays signed out without a token, or when the stored token has expired", async () => {
    const { ctx } = setup();
    await settleQueue();
    expect(engine.getMe).not.toHaveBeenCalled();
    expect(ctx.player).toBeNull();

    api.getToken.mockReturnValue("expired");
    engine.getMe.mockImplementationOnce(async () => {
      await null; // the answer comes after the first render
      api.setUnauthorizedHandler.mock.lastCall[0](); // as request() does with a 401
      throw new Error("401");
    });
    const second = setup();
    await settleQueue();
    expect(second.ctx.player).toBeNull();
    expect(second.ctx.notice).toBeNull(); // nobody was signed in, so nobody was signed out (#238)
  });

  it("ignores a late restore after logging out meanwhile", async () => {
    api.getToken.mockReturnValue("tok");
    const me = deferred();
    engine.getMe.mockReturnValueOnce(me.promise);
    const { ctx } = setup();

    act(() => ctx.logout()); // logged out meanwhile
    await act(async () => { me.resolve(player); });
    await settleQueue();

    expect(ctx.player).toBeNull();
  });

  it("signs out when a signed-in request gets 401, and unhooks on unmount", async () => {
    const { ctx, unmount } = await signedIn();
    const handler = api.setUnauthorizedHandler.mock.calls[0][0];
    act(() => handler());
    expect(ctx.player).toBeNull();
    unmount();
    expect(() => api.setUnauthorizedHandler.mock.calls.at(-1)[0]()).not.toThrow();
  });
});

describe("account", () => {
  it("logs in, registers, and logs out", async () => {
    const { ctx } = setup();
    await act(async () => { await ctx.addPlayer({ userName: "tester" }); });
    expect(ctx.player).toEqual(player);
    act(() => ctx.logout());
    expect(engine.logoutPlayer).toHaveBeenCalled();
    expect(ctx.player).toBeNull();
  });

  it("updates the profile but keeps the balance shown locally", async () => {
    const { ctx } = await signedIn();
    act(() => ctx.applyCreditEvent({ kind: "local", amount: -10 }));
    engine.updateProfile.mockResolvedValue({ ...player, firstName: "New" });

    await act(async () => { await ctx.updatePlayer({ firstName: "New" }); });

    expect(ctx.player).toMatchObject({ firstName: "New", credits: 990 });
  });

  it("passes password changes through and signs out after deleting", async () => {
    const { ctx } = await signedIn();
    await act(async () => { await ctx.changePassword("old", "new"); });
    expect(engine.changePassword).toHaveBeenCalledWith("old", "new", "tester");
    await act(async () => { await ctx.deletePlayer("my-password"); });
    expect(engine.deleteMe).toHaveBeenCalledWith("my-password");
    expect(engine.logoutPlayer).toHaveBeenCalledOnce(); // drops the token (#212)
    expect(ctx.player).toBeNull();
  });

  it("a refused delete rejects and stays signed in (BlackJackAPI#71)", async () => {
    const { ctx } = await signedIn();
    engine.deleteMe.mockRejectedValue(refusal(400, "Incorrect password."));
    await act(async () => { await expect(ctx.deletePlayer("wrong")).rejects.toThrow("Incorrect password."); });
    expect(ctx.player).toEqual(player);
  });

  it("a refused profile change in the same session rejects, so the page can show why (#212)", async () => {
    const { ctx } = await signedIn();
    engine.updateProfile.mockRejectedValue(refusal(400, "That username is taken."));
    await act(async () => { await expect(ctx.updatePlayer({ userName: "taken" })).rejects.toThrow("That username is taken."); });
    expect(ctx.player).toEqual(player);
  });

  it("passes the password with a profile change, and does not keep it on the player (BlackJackAPI#71)", async () => {
    const { ctx } = await signedIn();
    engine.updateProfile.mockResolvedValue({ ...player, userName: "renamed" });
    await act(async () => { await ctx.updatePlayer({ userName: "renamed", currentPassword: "my-password" }); });
    expect(engine.updateProfile).toHaveBeenCalledWith({ userName: "renamed", currentPassword: "my-password" });
    expect(ctx.player).not.toHaveProperty("currentPassword");
  });
});

describe("credits", () => {
  it("ignores credit events when signed out, and tells the game they are done so it never waits", () => {
    const { ctx } = setup();
    const report = vi.fn();
    act(() => ctx.applyCreditEvent({ seq: 1, kind: "local", amount: -10 }, report));
    act(() => ctx.applyCreditEvent({ seq: 2, kind: "bet", amount: 10, newRound: true, alreadyDeducted: true, handTag: null }, report));
    act(() => ctx.applyCreditEvent({ seq: 3, kind: "settle", amount: 20 }, report));
    expect(ctx.getCredits()).toBe(0);
    expect(report.mock.calls).toEqual([[1, "confirmed"], [2, "confirmed"], [3, "confirmed"]]);
    expect(engine.placeBet).not.toHaveBeenCalled();
    expect(engine.settleRound).not.toHaveBeenCalled();
  });

  it("moves chips locally, then stakes them on the server without moving the balance twice", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    engine.placeBet.mockResolvedValue({ credits: 990, openStake: 10 });

    act(() => ctx.applyCreditEvent({ seq: 1, kind: "local", amount: -10 }, report));
    expect(ctx.getCredits()).toBe(990);
    act(() => ctx.applyCreditEvent({ seq: 2, kind: "bet", amount: 10, newRound: true, alreadyDeducted: true, handTag: null }, report));
    expect(ctx.getCredits()).toBe(990);
    await settleQueue();

    expect(engine.placeBet).toHaveBeenCalledWith(10, true, expect.stringMatching(UUID), expect.stringMatching(UUID));
    expect(ctx.player.credits).toBe(990);
    expect(report).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledWith(2, "confirmed");
  });

  it("takes a double at once, then shows the server's answer", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    engine.placeBet.mockResolvedValue({ credits: 980, openStake: 20 });

    act(() => ctx.applyCreditEvent({ seq: 4, kind: "bet", amount: 10, newRound: false, alreadyDeducted: false, handTag: 1 }, report));
    expect(ctx.getCredits()).toBe(990);
    expect(ctx.creditChange.delta).toBe(-10);
    await settleQueue();

    expect(engine.placeBet).toHaveBeenCalledWith(10, false, expect.stringMatching(UUID), undefined);
    expect(ctx.player.credits).toBe(980);
    expect(report).toHaveBeenCalledWith(4, "confirmed");
  });

  it("sends ledger calls one at a time, and keeps chips placed meanwhile", async () => {
    const { ctx } = await signedIn();
    const bet = deferred();
    engine.placeBet.mockReturnValue(bet.promise);
    engine.settleRound.mockResolvedValue({ credits: 1015, openStake: 0 });

    act(() => ctx.applyCreditEvent({ seq: 1, kind: "bet", amount: 10, newRound: true, alreadyDeducted: false, handTag: null }, vi.fn()));
    act(() => ctx.applyCreditEvent({ seq: 2, kind: "settle", amount: 25 }, vi.fn()));
    await settleQueue();
    expect(engine.settleRound).not.toHaveBeenCalled();
    expect(ctx.getCredits()).toBe(1015);

    // Chips for the next round go down while the server is still answering.
    act(() => ctx.applyCreditEvent({ seq: 3, kind: "local", amount: -5 }, vi.fn()));
    await act(async () => { bet.resolve({ credits: 990, openStake: 10 }); });
    await settleQueue();

    expect(engine.settleRound).toHaveBeenCalledWith(25, expect.stringMatching(UUID), undefined, expect.stringMatching(UUID)); // no summary on the event, none sent
    expect(ctx.player.credits).toBe(1010); // server 1015 - 5 still on the table
  });

  it("reloads the balance from the server after a refused ledger call, and tells the game it was refused", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx } = await signedIn();
    const report = vi.fn();
    engine.placeBet.mockRejectedValueOnce(refusal(400, "Insufficient credits."));
    engine.getMe.mockResolvedValueOnce({ ...player, credits: 1000 });

    act(() => ctx.applyCreditEvent({ seq: 7, kind: "bet", amount: 10, newRound: false, alreadyDeducted: false, handTag: 1 }, report));
    expect(ctx.getCredits()).toBe(990);
    await settleQueue();

    expect(ctx.player.credits).toBe(1000);
    expect(error).toHaveBeenCalledWith("Ledger call refused; the game drops it", 7);
    expect(report).toHaveBeenCalledOnce();
    expect(report).toHaveBeenCalledWith(7, "rejected");
    error.mockRestore();
  });

  it("gives a refused bet's stake back on screen even when the balance reload fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx } = await signedIn();
    engine.placeBet.mockRejectedValueOnce(refusal(400, "insufficient"));
    engine.getMe.mockRejectedValueOnce(new Error("offline"));

    act(() => ctx.applyCreditEvent({ seq: 1, kind: "bet", amount: 50, newRound: false, alreadyDeducted: false }, vi.fn()));
    await settleQueue();

    expect(ctx.player.credits).toBe(1000);
    error.mockRestore();
  });

  it("logs when reloading the balance also fails, and does not touch the balance if signed out meanwhile", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx } = await signedIn();
    engine.settleRound.mockRejectedValueOnce(refusal(422, "no open round"));
    engine.getMe.mockRejectedValueOnce(new Error("still offline"));

    act(() => ctx.applyCreditEvent({ seq: 1, kind: "settle", amount: 0 }, vi.fn()));
    await settleQueue();
    expect(error).toHaveBeenCalledWith("Reloading the balance failed", expect.any(Error));

    const bet = deferred();
    engine.placeBet.mockReturnValueOnce(bet.promise);
    act(() => ctx.applyCreditEvent({ seq: 2, kind: "bet", amount: 10, newRound: true, alreadyDeducted: false, handTag: null }, vi.fn()));
    await settleQueue(); // the call is on its way
    act(() => ctx.logout());
    await act(async () => { bet.reject(refusal(400, "refused")); });
    await settleQueue();
    expect(ctx.player).toBeNull();
    error.mockRestore();
  });

  it("ignores a balance answer that arrives after signing out, and tells the game it is done", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    const bet = deferred();
    engine.placeBet.mockReturnValueOnce(bet.promise);

    act(() => ctx.applyCreditEvent({ seq: 3, kind: "bet", amount: 10, newRound: true, alreadyDeducted: false, handTag: null }, report));
    await settleQueue(); // the call is on its way
    act(() => ctx.logout());
    await act(async () => { bet.resolve({ credits: 990, openStake: 10 }); });
    await settleQueue();

    expect(ctx.player).toBeNull();
    expect(report).toHaveBeenCalledWith(3, "confirmed");
  });

  it("ignores a balance reload that answers after signing out", async () => {
    const { ctx } = await signedIn();
    const reload = deferred();
    engine.placeBet.mockRejectedValueOnce(refusal(400, "refused"));
    engine.getMe.mockReturnValueOnce(reload.promise);

    act(() => ctx.applyCreditEvent({ seq: 4, kind: "bet", amount: 10, newRound: true, alreadyDeducted: false, handTag: null }, vi.fn()));
    await settleQueue(); // the refusal started the reload, which waits for its answer
    expect(engine.getMe).toHaveBeenCalledTimes(1);
    act(() => { ctx.logout(); });
    await act(async () => { reload.resolve({ ...player, credits: 5000 }); });
    await settleQueue();
    expect(ctx.player).toBeNull();
    expect(ctx.getCredits()).toBe(0);
  });

  it("shows the last change as a badge that fades, and none for a zero change", async () => {
    const { ctx } = await signedIn();
    engine.settleRound.mockResolvedValue({ credits: 1000, openStake: 0 });
    vi.useFakeTimers();
    act(() => ctx.applyCreditEvent({ seq: 1, kind: "settle", amount: 0 }, vi.fn()));
    expect(ctx.creditChange).toBeNull();
    act(() => ctx.applyCreditEvent({ seq: 2, kind: "local", amount: 20 }, vi.fn()));
    expect(ctx.creditChange).toEqual({ delta: 20, seq: 1 });
    act(() => ctx.applyCreditEvent({ seq: 3, kind: "local", amount: 20 }, vi.fn()));
    expect(ctx.creditChange).toEqual({ delta: 20, seq: 2 });
    act(() => { vi.advanceTimersByTime(3000); }); // 2.6 s on show and 400 ms of fade (TopBar)
    expect(ctx.creditChange).toBeNull();
  });

  describe("the badge shows every real change of the balance (#83)", () => {
    const badge = (ctx) => ctx.creditChange?.delta ?? null;

    it("a bet placed (by hand, Rebet, 2x or the automatic rebet when a new round re-places it): -amount at once, before the server answers", async () => {
      const { ctx } = await signedIn();
      for (const amount of [25, 10, 20]) {
        act(() => ctx.applyCreditEvent({ seq: 1, kind: "local", amount: -amount }, vi.fn()));
        expect(badge(ctx)).toBe(-amount);
      }
      expect(ctx.creditChange.seq).toBe(3); // each one a new badge
    });

    it("a double, a split or the insurance (a bet that goes straight to the server): -amount; the opening bet's move to the server shows no second badge", async () => {
      const { ctx } = await signedIn();
      engine.placeBet.mockResolvedValue({ credits: 990, openStake: 10 });
      act(() => ctx.applyCreditEvent({ seq: 1, kind: "local", amount: -10 }, vi.fn()));
      act(() => ctx.applyCreditEvent({ seq: 2, kind: "bet", amount: 10, newRound: true, alreadyDeducted: true, handTag: null }, vi.fn()));
      expect(ctx.creditChange).toEqual({ delta: -10, seq: 1 }); // the local one only
      engine.placeBet.mockResolvedValue({ credits: 980, openStake: 20 });
      act(() => ctx.applyCreditEvent({ seq: 3, kind: "bet", amount: 10, newRound: false, alreadyDeducted: false, handTag: "h1" }, vi.fn()));
      expect(ctx.creditChange).toEqual({ delta: -10, seq: 2 });
      await settleQueue();
    });

    it("a win shows +the payout and a push +the stake back; a loss shows nothing, and takes an older badge away", async () => {
      const { ctx } = await signedIn();
      engine.settleRound.mockResolvedValue({ credits: 1000, openStake: 0 });
      act(() => ctx.applyCreditEvent({ seq: 1, kind: "settle", amount: 50 }, vi.fn()));
      expect(badge(ctx)).toBe(50);
      act(() => ctx.applyCreditEvent({ seq: 2, kind: "settle", amount: 25 }, vi.fn()));
      expect(badge(ctx)).toBe(25);
      act(() => ctx.applyCreditEvent({ seq: 3, kind: "settle", amount: 0 }, vi.fn()));
      expect(badge(ctx)).toBeNull();
      await settleQueue();
    });

    it("the settle reaches the ledger and the balance at once, with no timer run: the balance's count-up is a display tween that never delays it", async () => {
      const { ctx } = await signedIn();
      engine.settleRound.mockResolvedValue({ credits: 1020, openStake: 0 });
      vi.useFakeTimers(); // no clock runs from here
      act(() => ctx.applyCreditEvent({ seq: 1, kind: "settle", amount: 20 }, vi.fn()));
      expect(ctx.player.credits).toBe(1020); // the real balance, at once
      await settleQueue();
      expect(engine.settleRound).toHaveBeenCalledTimes(1);
    });
  });

  it("a settled loss (a change of nothing) takes an older badge away", async () => {
    const { ctx } = await signedIn();
    engine.settleRound.mockResolvedValue({ credits: 1000, openStake: 0 });
    act(() => ctx.applyCreditEvent({ seq: 1, kind: "local", amount: -20 }, vi.fn()));
    expect(ctx.creditChange.delta).toBe(-20);
    act(() => ctx.applyCreditEvent({ seq: 2, kind: "settle", amount: 0 }, vi.fn()));
    expect(ctx.creditChange).toBeNull();
  });
});

// A payout sent and not yet answered (#252 round 2): a reload, a closed tab or a log out can still lose it, so the page warns until then.
describe("a payout still being sent", () => {
  const guarded = () => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; };
  const settle = (ctx, seq, amount = 25) => act(() => ctx.applyCreditEvent({ seq, kind: "settle", amount }, vi.fn()));

  it.each([
    ["is answered", (gate) => gate.resolve({ credits: 1025, openStake: 0 })],
    ["is refused", (gate) => gate.reject(refusal(422))],
  ])("guards the page until it %s", async (_, end) => {
    const { ctx } = await signedIn();
    const gate = deferred();
    engine.settleRound.mockReturnValue(gate.promise);
    expect([ctx.hasUnpaidPayout(), guarded()]).toEqual([false, false]);
    settle(ctx, 1);
    await settleQueue();
    expect([ctx.hasUnpaidPayout(), guarded()]).toEqual([true, true]);
    await act(async () => { end(gate); });
    await settleQueue();
    expect([ctx.hasUnpaidPayout(), guarded()]).toEqual([false, false]);
  });

  // Auto deal can send and be paid for a round behind an open Log out dialog: its words follow (#252).
  it.each([
    ["answered", (gate) => gate.resolve({ credits: 1025, openStake: 0 })],
    ["refused", (gate) => gate.reject(refusal(422))],
  ])("changes an open Log out dialog's words when a payout is sent, and back when it is %s", async (_, end) => {
    const ctx = {};
    const Probe = () => { Object.assign(ctx, usePlayer()); return null; };
    render(
      <MemoryRouter>
        <PlayerProvider>
          <GameActionsContext.Provider value={{ getPhase: () => "", resetGame: vi.fn() }}>
            <GameStateContext.Provider value={{ phase: GamePhases.NONE }}><Probe /><NavButtons /></GameStateContext.Provider>
          </GameActionsContext.Provider>
        </PlayerProvider>
      </MemoryRouter>,
    );
    await act(async () => { await ctx.login({}); });
    const gate = deferred();
    engine.settleRound.mockReturnValue(gate.promise);
    fireEvent.click(screen.getByRole("button", { name: "Nav Log out" }));
    const words = () => { const dialog = screen.getByRole("dialog", { name: "Log out?" }); return document.getElementById(dialog.getAttribute("aria-describedby")).textContent; };
    const stays = "Your balance stays on your account.";
    expect(words()).toBe(stays);
    // Outside act, so React renders when it would in the browser: after the answer's microtasks, the unpaid count among them.
    globalThis.IS_REACT_ACT_ENVIRONMENT = false;
    try {
      ctx.applyCreditEvent({ seq: 1, kind: "settle", amount: 25 }, vi.fn());
      await vi.waitFor(() => expect(words()).toBe("A payout is still being sent. It will be sent when you sign in again, if you don't reload or close this page first."));
      end(gate);
      await vi.waitFor(() => expect(words()).toBe(stays));
    } finally {
      globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    }
  });

  it("stays guarded while an unknown outcome is retried", async () => {
    vi.useFakeTimers();
    const { ctx } = await signedIn();
    engine.settleRound.mockRejectedValueOnce(refusal(500)).mockResolvedValue({ credits: 1025, openStake: 0 });
    settle(ctx, 1);
    await settleQueue();
    expect([ctx.hasUnpaidPayout(), guarded()]).toEqual([true, true]);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(engine.settleRound).toHaveBeenCalledTimes(2);
    expect([ctx.hasUnpaidPayout(), guarded()]).toEqual([false, false]);
  });

  it("guards until the last of two is answered, and not for a lost round's nothing", async () => {
    const { ctx } = await signedIn();
    const [first, second, nothing] = [deferred(), deferred(), deferred()];
    engine.settleRound.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(nothing.promise);
    settle(ctx, 1);
    settle(ctx, 2);
    await act(async () => { first.resolve({ credits: 1000, openStake: 0 }); });
    await settleQueue();
    expect([ctx.hasUnpaidPayout(), guarded()]).toEqual([true, true]);
    await act(async () => { second.resolve({ credits: 1000, openStake: 0 }); });
    await settleQueue();
    expect(guarded()).toBe(false);
    settle(ctx, 3, 0);
    await settleQueue();
    expect(engine.settleRound).toHaveBeenCalledTimes(3); // sent, and still unanswered
    expect([ctx.hasUnpaidPayout(), guarded()]).toEqual([false, false]);
  });

  it("keeps only the guard at sign-out, and a late answer leaves the next sign-in's count right", async () => {
    const { ctx } = await signedIn();
    const late = deferred();
    const resent = deferred();
    const next = deferred();
    engine.settleRound.mockReturnValueOnce(late.promise).mockReturnValueOnce(resent.promise).mockReturnValueOnce(next.promise);
    settle(ctx, 1);
    await settleQueue();
    act(() => { ctx.logout(); });
    expect([ctx.hasUnpaidPayout(), guarded()]).toEqual([false, true]); // nothing of this session's, but one is kept (#256)
    await act(async () => { await ctx.login({}); });
    settle(ctx, 2);
    await act(async () => { late.resolve({ credits: 1, openStake: 0 }); });
    await settleQueue();
    expect([ctx.hasUnpaidPayout(), guarded()]).toEqual([true, true]);
    await act(async () => { resent.resolve({ credits: 1025, openStake: 0 }); });
    await settleQueue();
    expect([ctx.hasUnpaidPayout(), guarded()]).toEqual([true, true]); // the new one is still out
    await act(async () => { next.resolve({ credits: 1025, openStake: 0 }); });
    await settleQueue();
    expect([ctx.hasUnpaidPayout(), guarded()]).toEqual([false, false]);
  });

  // The hidden top-up asks with `true` (#256): the shown balance may be under the server's while any bet or settle is unanswered.
  it.each([
    ["a bet", engine.placeBet, { seq: 1, kind: "bet", amount: 10, newRound: true, alreadyDeducted: false, handTag: null }],
    ["a lost round's settle of nothing", engine.settleRound, { seq: 1, kind: "settle", amount: 0 }],
  ])("asked for any call, says so while %s is unanswered, answered or refused; asked for payouts only, never", async (_, mock, event) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { ctx } = await signedIn();
    for (const end of [(gate) => gate.resolve({ credits: 990, openStake: 0 }), (gate) => gate.reject(refusal(422))]) {
      const gate = deferred();
      mock.mockReturnValueOnce(gate.promise);
      expect(ctx.hasUnpaidPayout(true)).toBe(false);
      act(() => ctx.applyCreditEvent(event, vi.fn()));
      await settleQueue();
      expect([ctx.hasUnpaidPayout(true), ctx.hasUnpaidPayout(), guarded()]).toEqual([true, false, false]);
      await act(async () => { end(gate); });
      await settleQueue();
      expect(ctx.hasUnpaidPayout(true)).toBe(false);
    }
  });

  it("asked for any call, says so while a kept payout is being re-sent", async () => {
    const { ctx } = await signedIn();
    const [late, resent] = [deferred(), deferred()];
    engine.settleRound.mockReturnValueOnce(late.promise).mockReturnValueOnce(resent.promise);
    settle(ctx, 1);
    await settleQueue();
    act(() => { ctx.logout(); });
    expect(ctx.hasUnpaidPayout(true)).toBe(false); // kept, not out
    await act(async () => { await ctx.login({}); });
    await act(async () => { late.resolve({ credits: 1025, openStake: 0 }); }); // the old session's call: the re-send behind it goes out
    await settleQueue();
    expect(engine.settleRound).toHaveBeenCalledTimes(2);
    expect([ctx.hasUnpaidPayout(true), ctx.hasUnpaidPayout()]).toEqual([true, true]);
    await act(async () => { resent.resolve({ credits: 1025, openStake: 0 }); });
    await settleQueue();
    expect([ctx.hasUnpaidPayout(true), ctx.hasUnpaidPayout()]).toEqual([false, false]);
  });

  it("takes its guard with it when the provider goes", async () => {
    const { ctx, unmount } = await signedIn();
    engine.settleRound.mockReturnValue(new Promise(() => {}));
    settle(ctx, 1);
    await settleQueue();
    expect(guarded()).toBe(true);
    unmount();
    expect(guarded()).toBe(false);
  });
});

describe("ledger retries and refusals (#23)", () => {
  // Moves the fake clock, then lets every follow-up promise of the queue finish.
  const tick = (ms) => act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
  const betEvent = (seq, extra = {}) => ({ seq, kind: "bet", amount: 10, newRound: false, alreadyDeducted: false, handTag: 1, ...extra });
  const openingBet = (seq) => betEvent(seq, { newRound: true, alreadyDeducted: true, handTag: null });
  const chips = (seq) => ({ seq, kind: "local", amount: -10 }); // the chips go to the table before the deal
  let error;

  beforeEach(() => {
    vi.useFakeTimers();
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => error.mockRestore());

  it("makes one requestId per bet or settle event, different for each", async () => {
    const { ctx } = await signedIn();
    engine.placeBet.mockResolvedValue({ credits: 990 });
    engine.settleRound.mockResolvedValue({ credits: 990 });
    act(() => ctx.applyCreditEvent(openingBet(1), vi.fn()));
    act(() => ctx.applyCreditEvent(betEvent(2), vi.fn()));
    act(() => ctx.applyCreditEvent({ seq: 3, kind: "settle", amount: 20 }, vi.fn()));
    await tick(0);

    const ids = [engine.placeBet.mock.calls[0][2], engine.placeBet.mock.calls[1][2], engine.settleRound.mock.calls[0][1]];
    ids.forEach((id) => expect(id).toMatch(UUID));
    expect(new Set(ids).size).toBe(3);
  });

  it("a bet that fails once and then succeeds is charged once: the retry carries the same requestId", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    // A server that applies each requestId once and replays its answer; the first answer is lost on the way back.
    const server = { credits: 1000, applied: new Map(), lostAnswers: 1 };
    engine.placeBet.mockImplementation(async (amount, _newRound, requestId) => {
      if (!server.applied.has(requestId)) {
        server.credits -= amount;
        server.applied.set(requestId, { credits: server.credits, openStake: amount });
      }
      if (server.lostAnswers-- > 0) throw new TypeError("Failed to fetch");
      return server.applied.get(requestId);
    });

    act(() => ctx.applyCreditEvent(betEvent(5), report));
    await tick(0);
    expect(engine.placeBet).toHaveBeenCalledTimes(1);
    expect(ctx.reconnecting).toBe(true);
    expect(report).not.toHaveBeenCalled();
    expect(ctx.getCredits()).toBe(990); // shown as taken while the answer is unknown

    await tick(1000);
    expect(engine.placeBet).toHaveBeenCalledTimes(2);
    expect(engine.placeBet.mock.calls[1][2]).toBe(engine.placeBet.mock.calls[0][2]);
    expect(server.credits).toBe(990); // charged once
    expect(server.applied.size).toBe(1);
    expect(ctx.player.credits).toBe(990);
    expect(ctx.reconnecting).toBe(false);
    expect(report.mock.calls).toEqual([[5, "confirmed"]]);
  });

  it("an unknown outcome (5xx, network error, timeout) retries at 1, 2, 4, 8 s then every 8 s with Reconnecting, and is never refused", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    const failures = [refusal(503), new TypeError("Failed to fetch"), new DOMException("timed out", "TimeoutError"), refusal(500)];
    let n = 0;
    engine.placeBet.mockImplementation(async () => { throw failures[n++ % failures.length]; });

    act(() => ctx.applyCreditEvent(betEvent(1), report));
    await tick(0);
    const calls = () => engine.placeBet.mock.calls.length;
    expect([calls(), ctx.reconnecting]).toEqual([1, true]);
    // elapsed 0 s, 1, 3, 7, 15, 23, 31, 39: the attempts come at exactly these times
    for (const [wait, expected] of [[999, 1], [1, 2], [1999, 2], [1, 3], [3999, 3], [1, 4], [7999, 4], [1, 5], [7999, 5], [1, 6], [8000, 7], [8000, 8]]) {
      await tick(wait);
      expect(calls()).toBe(expected);
    }
    expect(new Set(engine.placeBet.mock.calls.map((c) => c[2])).size).toBe(1); // always the same requestId
    expect(report).not.toHaveBeenCalled(); // never refused, however long it takes
    expect(ctx.reconnecting).toBe(true);
    expect(ctx.getCredits()).toBe(990);
    expect(error).not.toHaveBeenCalled();

    engine.placeBet.mockResolvedValue({ credits: 990, openStake: 10 }); // the server is back
    await tick(8000);
    expect(report.mock.calls).toEqual([[1, "confirmed"]]);
    expect([ctx.reconnecting, ctx.player.credits]).toEqual([false, 990]);
  });

  it("408 and 429 are treated as no answer too", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    engine.placeBet.mockRejectedValueOnce(refusal(408)).mockRejectedValueOnce(refusal(429)).mockResolvedValue({ credits: 990 });
    act(() => ctx.applyCreditEvent(betEvent(1), report));
    await tick(0);
    expect(ctx.reconnecting).toBe(true);
    await tick(3000);
    expect(report.mock.calls).toEqual([[1, "confirmed"]]);
  });

  it("a 409 is retried 4 times (1, 2, 4, 8 s) and then refused, without showing Reconnecting", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    engine.placeBet.mockRejectedValue(refusal(409, "request in progress"));
    engine.getMe.mockResolvedValue({ ...player, credits: 1000 });

    act(() => ctx.applyCreditEvent(betEvent(9), report));
    await tick(0);
    for (const [wait, expected] of [[1000, 2], [2000, 3], [4000, 4], [8000, 5]]) {
      expect(report).not.toHaveBeenCalled();
      expect(ctx.reconnecting).toBe(false);
      await tick(wait - 1);
      expect(engine.placeBet).toHaveBeenCalledTimes(expected - 1);
      await tick(1);
      expect(engine.placeBet).toHaveBeenCalledTimes(expected);
    }
    expect(report.mock.calls).toEqual([[9, "rejected"]]);
    expect(new Set(engine.placeBet.mock.calls.map((c) => c[2])).size).toBe(1);
    expect(ctx.player.credits).toBe(1000); // the optimistic stake is undone: the balance came back from the server
    await tick(60000);
    expect(engine.placeBet).toHaveBeenCalledTimes(5);
  });

  it("a 409 that clears is confirmed", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    engine.placeBet.mockRejectedValueOnce(refusal(409)).mockResolvedValue({ credits: 990 });
    act(() => ctx.applyCreditEvent(betEvent(1), report));
    await tick(1000);
    expect(report.mock.calls).toEqual([[1, "confirmed"]]);
  });

  it.each([[400], [422], [403]])("a %i refuses the bet at once: no retry, balance reloaded, game told", async (status) => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    engine.placeBet.mockRejectedValue(refusal(status));
    engine.getMe.mockResolvedValue({ ...player, credits: 1000 });
    act(() => ctx.applyCreditEvent(betEvent(1), report));
    await tick(0);
    await tick(60000);
    expect(engine.placeBet).toHaveBeenCalledTimes(1);
    expect(report.mock.calls).toEqual([[1, "rejected"]]);
    expect(ctx.player.credits).toBe(1000);
    expect(ctx.reconnecting).toBe(false);
  });

  it("a refused settle reloads the balance and reports the refusal", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    engine.settleRound.mockRejectedValue(refusal(422, "Request id reused for a different request."));
    engine.getMe.mockResolvedValue({ ...player, credits: 1000 });
    act(() => ctx.applyCreditEvent({ seq: 4, kind: "settle", amount: 20 }, report));
    expect(ctx.getCredits()).toBe(1020);
    await tick(0);
    expect(report.mock.calls).toEqual([[4, "rejected"]]);
    expect(ctx.player.credits).toBe(1000);
  });

  it("a 401 signs out as today and reports confirmed, so the round never freezes", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    engine.placeBet.mockImplementation(async () => {
      api.setUnauthorizedHandler.mock.calls[0][0](); // what api.js does on a 401 to a signed-in request
      throw refusal(401);
    });
    act(() => ctx.applyCreditEvent(betEvent(1), report));
    await tick(0);
    expect(engine.placeBet).toHaveBeenCalledTimes(1);
    expect(ctx.player).toBeNull();
    expect(report.mock.calls).toEqual([[1, "confirmed"]]);
    expect(engine.getMe).not.toHaveBeenCalled();
    expect(ctx.reconnecting).toBe(false);
  });

  it("a 401 while retrying stops the retries and reports confirmed", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    engine.placeBet.mockRejectedValueOnce(refusal(502)).mockImplementation(async () => {
      api.setUnauthorizedHandler.mock.calls[0][0]();
      throw refusal(401);
    });
    act(() => ctx.applyCreditEvent(betEvent(1), report));
    await tick(1000);
    expect(report.mock.calls).toEqual([[1, "confirmed"]]);
    expect(ctx.reconnecting).toBe(false);
    await tick(30000);
    expect(engine.placeBet).toHaveBeenCalledTimes(2);
  });

  it("the queue stays serial: a retrying bet holds back the settle behind it until it is confirmed", async () => {
    const { ctx } = await signedIn();
    const order = [];
    engine.placeBet.mockRejectedValueOnce(refusal(503)).mockImplementation(async () => { order.push("bet"); return { credits: 980 }; });
    engine.settleRound.mockImplementation(async () => { order.push("settle"); return { credits: 1020 }; });
    act(() => ctx.applyCreditEvent(betEvent(1), vi.fn()));
    act(() => ctx.applyCreditEvent({ seq: 2, kind: "settle", amount: 40 }, vi.fn()));
    await tick(0);
    await tick(999);
    expect(engine.settleRound).not.toHaveBeenCalled();
    await tick(1);
    expect(order).toEqual(["bet", "settle"]);
    expect(ctx.player.credits).toBe(1020);
  });

  describe("after a refused opening bet", () => {
    it("later queued bets of that round are reported refused without being sent, and their stakes are undone", async () => {
      const { ctx } = await signedIn();
      const report = vi.fn();
      engine.placeBet.mockRejectedValue(refusal(400, "Insufficient credits."));
      engine.getMe.mockResolvedValue({ ...player, credits: 1000 });

      act(() => ctx.applyCreditEvent({ seq: 1, kind: "local", amount: -10 }, report));
      act(() => ctx.applyCreditEvent(openingBet(2), report));
      act(() => ctx.applyCreditEvent(betEvent(3), report)); // a double
      act(() => ctx.applyCreditEvent(betEvent(4, { amount: 20 }), report)); // and a split, say
      expect(ctx.getCredits()).toBe(960);
      await tick(0);

      expect(engine.placeBet).toHaveBeenCalledTimes(1);
      expect(report.mock.calls).toEqual([[2, "rejected"], [3, "rejected"], [4, "rejected"]]);
      expect(ctx.player.credits).toBe(1000); // the chips were never taken and the later stakes are undone
      expect(ctx.getCredits()).toBe(1000);
    });

    it("also rejects a bet that is queued after the refusal was handled, until the next round's opening bet", async () => {
      const { ctx } = await signedIn();
      const report = vi.fn();
      engine.placeBet.mockRejectedValueOnce(refusal(400)).mockResolvedValue({ credits: 980, openStake: 20 });
      engine.getMe.mockResolvedValue({ ...player, credits: 1000 });
      act(() => ctx.applyCreditEvent(chips(0), report));
      act(() => ctx.applyCreditEvent(openingBet(1), report));
      await tick(0);
      act(() => ctx.applyCreditEvent(betEvent(2), report));
      await tick(0);
      expect(engine.placeBet).toHaveBeenCalledTimes(1);
      expect(report.mock.calls).toEqual([[1, "rejected"], [2, "rejected"]]);
      expect(ctx.player.credits).toBe(1000);

      // the next round starts with a new opening bet, which clears the flag
      act(() => ctx.applyCreditEvent(chips(0), report));
      act(() => ctx.applyCreditEvent(openingBet(3), report));
      act(() => ctx.applyCreditEvent(betEvent(4), report));
      await tick(0);
      expect(engine.placeBet).toHaveBeenCalledTimes(3);
      expect(report.mock.calls.slice(2)).toEqual([[3, "confirmed"], [4, "confirmed"]]);
    });

    it("a settle is still sent (the flag only stops stakes), and a refused newRound:false bet does not set it", async () => {
      const { ctx } = await signedIn();
      const report = vi.fn();
      engine.placeBet.mockRejectedValueOnce(refusal(400)).mockResolvedValue({ credits: 990 });
      engine.settleRound.mockResolvedValue({ credits: 1000 });
      engine.getMe.mockResolvedValue({ ...player, credits: 1000 });
      act(() => ctx.applyCreditEvent(betEvent(1), report)); // a double refused: the round goes on
      act(() => ctx.applyCreditEvent(betEvent(2), report));
      act(() => ctx.applyCreditEvent({ seq: 3, kind: "settle", amount: 20 }, report));
      await tick(0);
      expect(engine.placeBet).toHaveBeenCalledTimes(2);
      expect(engine.settleRound).toHaveBeenCalledOnce();
      expect(report.mock.calls).toEqual([[1, "rejected"], [2, "confirmed"], [3, "confirmed"]]);
    });

    it("stops quietly if the player signs out before a skipped bet's turn", async () => {
      const { ctx } = await signedIn();
      const report = vi.fn();
      const opening = deferred();
      engine.placeBet.mockReturnValueOnce(opening.promise);
      act(() => ctx.applyCreditEvent(chips(0), report));
      act(() => ctx.applyCreditEvent(openingBet(1), report));
      act(() => ctx.applyCreditEvent(betEvent(2), report));
      await tick(0); // the opening bet is on its way
      act(() => ctx.logout());
      await act(async () => { opening.reject(refusal(400)); });
      await tick(0);
      expect(engine.placeBet).toHaveBeenCalledTimes(1);
      expect(report).toHaveBeenCalledWith(2, "confirmed"); // dropped, not refused
      expect(ctx.player).toBeNull();
    });
  });

  describe("when the player changes", () => {
    it("drops a queued call, reporting confirmed, if the token changed before its turn", async () => {
      const { ctx } = await signedIn();
      const report = vi.fn();
      const first = deferred();
      api.getToken.mockReturnValue("token-a");
      engine.placeBet.mockReturnValueOnce(first.promise).mockResolvedValue({ credits: 1 });
      act(() => ctx.applyCreditEvent(betEvent(1), report));
      act(() => ctx.applyCreditEvent(betEvent(2), report));
      await tick(0); // the first call is on its way
      engine.loginPlayer.mockResolvedValue(player);
      await act(async () => { await ctx.login({}); }); // somebody else signed in
      await act(async () => { first.resolve({ credits: 990 }); });
      await tick(0);

      expect(engine.placeBet).toHaveBeenCalledOnce(); // A's second bet is never charged to B
      expect(report.mock.calls).toEqual([[1, "confirmed"], [2, "confirmed"]]);
      expect(ctx.player.credits).toBe(player.credits); // neither answer was applied to the new player
    });

    it("stops retrying and reports confirmed when the token changes while it waits", async () => {
      const { ctx } = await signedIn();
      const report = vi.fn();
      api.getToken.mockReturnValue("token-a");
      engine.placeBet.mockRejectedValue(refusal(503));
      act(() => ctx.applyCreditEvent(betEvent(1), report));
      await tick(0);
      expect(ctx.reconnecting).toBe(true);
      engine.loginPlayer.mockResolvedValue(player);
      await act(async () => { await ctx.login({}); }); // the token changed: a new sign-in
      await tick(1000);
      expect(engine.placeBet).toHaveBeenCalledTimes(1);
      expect(report.mock.calls).toEqual([[1, "confirmed"]]);
      expect(ctx.reconnecting).toBe(false);
    });

    it("stops retrying when the player signs out while it waits", async () => {
      const { ctx } = await signedIn();
      const report = vi.fn();
      engine.placeBet.mockRejectedValue(refusal(503));
      act(() => ctx.applyCreditEvent(betEvent(1), report));
      await tick(0);
      act(() => ctx.logout());
      await tick(1000);
      await tick(30000);
      expect(engine.placeBet).toHaveBeenCalledTimes(1);
      expect(report.mock.calls).toEqual([[1, "confirmed"]]);
    });

    // BUG (source, PlayerProvider.enqueue / ledgerCall): a definite refusal (4xx) skips the shouldStop check, so A's
    // answer arriving after B signed in still runs `pendingRef -= optimistic` on B's session and shows B a wrong balance.
    it("a refusal for the previous player's call, arriving after somebody else signed in, leaves the new balance alone", async () => {
      const { ctx } = await signedIn();
      const bet = deferred();
      api.getToken.mockReturnValue("token-a");
      engine.placeBet.mockReturnValueOnce(bet.promise);
      act(() => ctx.applyCreditEvent(betEvent(1), vi.fn())); // A's double: -10 optimistic
      await tick(0); // the call is on its way
      act(() => ctx.logout());
      api.getToken.mockReturnValue("token-b");
      engine.loginPlayer.mockResolvedValue({ ...player, userName: "other", credits: 500 });
      await act(async () => { await ctx.login({}); });
      await act(async () => { bet.reject(refusal(400)); });
      await tick(0);

      engine.settleRound.mockResolvedValue({ credits: 500 });
      act(() => ctx.applyCreditEvent({ seq: 2, kind: "settle", amount: 0 }, vi.fn()));
      await tick(0);
      expect(ctx.player.credits).toBe(500);
    });
  });

  it("exposes reconnecting only while a call has no answer", async () => {
    const { ctx } = await signedIn();
    expect(ctx.reconnecting).toBe(false);
    engine.placeBet.mockRejectedValueOnce(refusal(500)).mockResolvedValue({ credits: 990 });
    act(() => ctx.applyCreditEvent(betEvent(1), vi.fn()));
    await tick(0);
    expect(ctx.reconnecting).toBe(true);
    await tick(1000);
    expect(ctx.reconnecting).toBe(false);
  });
});

describe("password change keeps the session (#171)", () => {
  const betEvent = (seq) => ({ seq, kind: "bet", amount: 10, newRound: false, alreadyDeducted: false, handTag: 1 });

  it("a change that signs in again keeps the player, the balance and what is on the table, and shows no notice", async () => {
    const { ctx } = await signedIn();
    act(() => ctx.applyCreditEvent({ seq: 1, kind: "local", amount: -10 }, vi.fn())); // 10 chips on the circle
    engine.changePassword.mockResolvedValue(false);

    await act(async () => { await ctx.changePassword("old", "new-pass1"); });

    expect(engine.changePassword).toHaveBeenCalledWith("old", "new-pass1", "tester");
    expect(ctx.player).toMatchObject({ userName: "tester", credits: 990 });
    expect(ctx.notice).toBeNull();
    expect(engine.logoutPlayer).not.toHaveBeenCalled();
  });

  it("a ledger bet queued behind another is still sent after the token swap (same session)", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    const first = deferred();
    api.getToken.mockReturnValue("token-old");
    engine.placeBet.mockReturnValueOnce(first.promise).mockResolvedValue({ credits: 980 });
    act(() => ctx.applyCreditEvent(betEvent(1), report));
    act(() => ctx.applyCreditEvent(betEvent(2), report));
    await settleQueue(); // the first call is on its way, the second waits behind it

    api.getToken.mockReturnValue("token-new"); // the password change swapped the token
    engine.changePassword.mockResolvedValue(false);
    await act(async () => { await ctx.changePassword("old", "new-pass1"); });
    await act(async () => { first.resolve({ credits: 990 }); });
    await settleQueue();

    expect(engine.placeBet).toHaveBeenCalledTimes(2);
    expect(report.mock.calls).toEqual([[1, "confirmed"], [2, "confirmed"]]);
    expect(ctx.player.credits).toBe(980);
  });

  it("a failed silent sign-in signs the player out and leaves a notice for the Login page", async () => {
    const { ctx } = await signedIn();
    engine.changePassword.mockResolvedValue(true);

    await act(async () => { await ctx.changePassword("old", "new-pass1"); });

    expect(ctx.player).toBeNull();
    expect(ctx.notice).toMatch(/password was changed, but we could not sign you in again/);
  });

  it("a failed silent sign-in drops the calls still queued (the player is gone)", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    const first = deferred();
    engine.placeBet.mockReturnValueOnce(first.promise).mockResolvedValue({ credits: 1 });
    act(() => ctx.applyCreditEvent(betEvent(1), report));
    act(() => ctx.applyCreditEvent(betEvent(2), report));
    await settleQueue();
    engine.changePassword.mockResolvedValue(true);
    await act(async () => { await ctx.changePassword("old", "new-pass1"); });
    await act(async () => { first.resolve({ credits: 990 }); });
    await settleQueue();

    expect(engine.placeBet).toHaveBeenCalledOnce();
    expect(ctx.player).toBeNull();
  });

  it("a refused change throws, and the player stays signed in with no notice", async () => {
    const { ctx } = await signedIn();
    engine.changePassword.mockRejectedValue(refusal(400, "Incorrect password."));

    await expect(act(async () => { await ctx.changePassword("wrong", "new-pass1"); })).rejects.toThrow("Incorrect password.");

    expect(ctx.player).toMatchObject({ userName: "tester" });
    expect(ctx.notice).toBeNull();
  });

  it("the notice stays through a plain sign-out and is cleared by the next sign-in or sign-up", async () => {
    const { ctx } = await signedIn();
    engine.changePassword.mockResolvedValue(true);
    await act(async () => { await ctx.changePassword("old", "new-pass1"); });
    act(() => ctx.logout());
    expect(ctx.notice).not.toBeNull();

    await act(async () => { await ctx.login({}); });
    expect(ctx.notice).toBeNull();

    act(() => ctx.logout());
    await act(async () => { await ctx.changePassword("old", "new-pass1"); }); // signed out: still sets the notice, harmless
    expect(ctx.notice).not.toBeNull();
    await act(async () => { await ctx.addPlayer({}); });
    expect(ctx.notice).toBeNull();
  });

  it("logging out, or in as someone else, still drops a queued call", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    const first = deferred();
    api.getToken.mockReturnValue("token-a");
    engine.placeBet.mockReturnValueOnce(first.promise).mockResolvedValue({ credits: 1 });
    act(() => ctx.applyCreditEvent(betEvent(1), report));
    act(() => ctx.applyCreditEvent(betEvent(2), report));
    await settleQueue();
    act(() => ctx.logout());
    await act(async () => { await ctx.login({}); }); // even the same account and the same token is a new session
    await act(async () => { first.resolve({ credits: 990 }); });
    await settleQueue();

    expect(engine.placeBet).toHaveBeenCalledOnce();
    expect(report.mock.calls).toEqual([[1, "confirmed"], [2, "confirmed"]]);
  });

  it("a top-up in flight across the token swap still succeeds (same session)", async () => {
    vi.useFakeTimers();
    const { ctx } = await signedIn();
    const call = deferred();
    api.getToken.mockReturnValue("token-old");
    engine.topUp.mockReturnValue(call.promise);
    const out = {};
    act(() => { ctx.topUp("dummy-code-123").then((res) => { out.res = res; }); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    api.getToken.mockReturnValue("token-new");
    engine.changePassword.mockResolvedValue(false);
    await act(async () => { await ctx.changePassword("old", "new-pass1"); });
    await act(async () => { call.resolve({ credits: 10000 }); await vi.advanceTimersByTimeAsync(0); });

    expect(out.res).toEqual({ ok: true });
    expect(ctx.player.credits).toBe(10000);
  });

  it("a session restore still applies after the token swap, but not after a sign-in", async () => {
    api.getToken.mockReturnValue("tok");
    const me = deferred();
    engine.getMe.mockReturnValueOnce(me.promise);
    const { ctx } = setup();
    api.getToken.mockReturnValue("tok-new"); // swapped meanwhile
    await act(async () => { me.resolve(player); });
    await settleQueue();
    expect(ctx.player).toEqual(player);

    const late = deferred();
    engine.getMe.mockReturnValueOnce(late.promise);
    const second = setup();
    engine.loginPlayer.mockResolvedValue({ ...player, userName: "other" });
    await act(async () => { await second.ctx.login({}); });
    await act(async () => { late.resolve(player); });
    await settleQueue();
    expect(second.ctx.player.userName).toBe("other");
  });
});

describe("hidden top-up (#90)", () => {
  const CODE = "dummy-code-123"; // an arbitrary stand-in; the real code is never written in this repo
  const tick = (ms) => act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
  // Starts a top-up and returns the promise's eventual answer in `out.res`.
  const submit = (ctx, code = CODE) => {
    const out = {};
    act(() => { ctx.topUp(code).then((res) => { out.res = res; }); });
    return out;
  };
  let error, log;

  beforeEach(() => {
    vi.useFakeTimers();
    error = vi.spyOn(console, "error").mockImplementation(() => {});
    log = vi.spyOn(console, "log").mockImplementation(() => {});
  });
  afterEach(() => { error.mockRestore(); log.mockRestore(); });

  it("a right code sets the balance from the answer (plus chips still on the table) and getCredits is fresh", async () => {
    const { ctx } = await signedIn();
    act(() => ctx.applyCreditEvent({ seq: 1, kind: "local", amount: -10 }, vi.fn())); // 10 chips on the circle
    engine.topUp.mockResolvedValue({ credits: 10050 });
    const out = submit(ctx);
    await tick(0);
    expect(out.res).toEqual({ ok: true });
    expect(ctx.player.credits).toBe(10040);
    expect(ctx.getCredits()).toBe(10040);
    expect(engine.topUp).toHaveBeenCalledOnce();
    expect(engine.topUp).toHaveBeenCalledWith(CODE, expect.stringMatching(UUID));
    expect(ctx.reconnecting).toBe(false);
  });

  it.each([400, 403, 422])("a %i is a refusal: not ok, not locked, the balance is reloaded and nothing is logged", async (status) => {
    const { ctx } = await signedIn();
    engine.topUp.mockRejectedValue(refusal(status, "That didn't work."));
    engine.getMe.mockResolvedValue({ ...player, credits: 777 });
    const out = submit(ctx);
    await tick(0);
    expect(out.res).toEqual({ ok: false, locked: false, retryAfter: undefined });
    expect(engine.topUp).toHaveBeenCalledOnce();
    expect(ctx.player.credits).toBe(777);
    expect(error).not.toHaveBeenCalled(); // the game's "ledger call refused" log is for bets and settles
  });

  it("a 429 is a lockout: answered once, never retried, with the Retry-After", async () => {
    const { ctx } = await signedIn();
    engine.topUp.mockRejectedValue(Object.assign(refusal(429), { retryAfter: "600" }));
    const out = submit(ctx);
    await tick(60_000);
    expect(out.res).toEqual({ ok: false, locked: true, retryAfter: "600" });
    expect(engine.topUp).toHaveBeenCalledOnce();
    expect(ctx.reconnecting).toBe(false);
  });

  it("a 429 without a Retry-After is still a lockout", async () => {
    const { ctx } = await signedIn();
    engine.topUp.mockRejectedValue(Object.assign(refusal(429), { retryAfter: null }));
    const out = submit(ctx);
    await tick(0);
    expect(out.res).toEqual({ ok: false, locked: true, retryAfter: null });
  });

  it.each([
    ["network error", () => new Error("Failed to fetch")],
    ["500", () => refusal(500)],
    ["408", () => refusal(408)],
  ])("an unknown outcome (%s) retries with the SAME requestId and shows Reconnecting until it answers", async (_, failure) => {
    const { ctx } = await signedIn();
    engine.topUp.mockRejectedValueOnce(failure()).mockRejectedValueOnce(failure()).mockResolvedValue({ credits: 10000 });
    const out = submit(ctx);
    await tick(0);
    expect(ctx.reconnecting).toBe(true);
    expect(out.res).toBeUndefined();
    await tick(1000);
    expect(ctx.reconnecting).toBe(true);
    await tick(2000);
    expect(out.res).toEqual({ ok: true });
    expect(ctx.reconnecting).toBe(false);
    expect(ctx.player.credits).toBe(10000);
    const ids = engine.topUp.mock.calls.map((c) => c[1]);
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(1);
    expect(ids[0]).toMatch(UUID);
  });

  it("a retry that ends in a refusal resolves not ok", async () => {
    const { ctx } = await signedIn();
    engine.topUp.mockRejectedValueOnce(refusal(503)).mockRejectedValue(refusal(400));
    const out = submit(ctx);
    await tick(1000);
    expect(out.res).toEqual({ ok: false, locked: false, retryAfter: undefined });
  });

  it("each submit makes its own requestId", async () => {
    const { ctx } = await signedIn();
    engine.topUp.mockRejectedValueOnce(refusal(400)).mockResolvedValue({ credits: 10000 });
    submit(ctx);
    await tick(0);
    submit(ctx);
    await tick(0);
    const [a, b] = engine.topUp.mock.calls.map((c) => c[1]);
    expect(a).toMatch(UUID);
    expect(b).toMatch(UUID);
    expect(a).not.toBe(b);
  });

  it("waits its turn in the ledger queue behind a bet that is still retrying", async () => {
    const { ctx } = await signedIn();
    engine.placeBet.mockRejectedValueOnce(refusal(500)).mockResolvedValue({ credits: 990 });
    engine.topUp.mockResolvedValue({ credits: 10000 });
    act(() => ctx.applyCreditEvent({ seq: 1, kind: "bet", amount: 10, newRound: true, alreadyDeducted: false, handTag: 1 }, vi.fn()));
    const out = submit(ctx);
    await tick(0);
    expect(engine.topUp).not.toHaveBeenCalled();
    await tick(1000);
    expect(engine.topUp).toHaveBeenCalledOnce();
    expect(out.res).toEqual({ ok: true });
  });

  it("does nothing, and says not ok, when the player is signed out", async () => {
    const { ctx } = setup();
    const out = submit(ctx);
    await tick(0);
    expect(out.res).toEqual({ ok: false, locked: false, retryAfter: undefined });
    expect(engine.topUp).not.toHaveBeenCalled();
  });

  it("drops a top-up still queued when the player signs out meanwhile, without calling the server", async () => {
    const { ctx } = await signedIn();
    const bet = deferred();
    engine.placeBet.mockReturnValue(bet.promise);
    act(() => ctx.applyCreditEvent({ seq: 1, kind: "bet", amount: 10, newRound: true, alreadyDeducted: false, handTag: 1 }, vi.fn()));
    const out = submit(ctx);
    act(() => ctx.logout());
    bet.resolve({ credits: 990 });
    await tick(0);
    expect(out.res).toEqual({ ok: false, locked: false, retryAfter: undefined });
    expect(engine.topUp).not.toHaveBeenCalled();
  });

  describe("a top-up answered after the player changed", () => {
    const notOk = { ok: false, locked: false, retryAfter: undefined };

    it("sign-out while in flight, then a 200: not ok, no badge, nothing applied", async () => {
      const { ctx } = await signedIn();
      const call = deferred();
      api.getToken.mockReturnValue("token-a");
      engine.topUp.mockReturnValue(call.promise);
      const out = submit(ctx);
      await tick(0); // the call is on its way
      expect(engine.topUp).toHaveBeenCalledOnce();
      act(() => ctx.logout());
      await act(async () => { call.resolve({ credits: 10000 }); });
      await tick(0);
      expect(out.res).toEqual(notOk);
      expect(ctx.player).toBeNull();
      expect(ctx.creditChange).toBeNull();
    });

    it("another player signing in while in flight (token changed), then a 200: not ok, no badge, their balance untouched", async () => {
      const { ctx } = await signedIn();
      const call = deferred();
      api.getToken.mockReturnValue("token-a");
      engine.topUp.mockReturnValue(call.promise);
      const out = submit(ctx);
      await tick(0);
      act(() => ctx.logout());
      api.getToken.mockReturnValue("token-b");
      engine.loginPlayer.mockResolvedValue({ ...player, userName: "other", credits: 500 });
      await act(async () => { await ctx.login({}); });
      await act(async () => { call.resolve({ credits: 10000 }); });
      await tick(0);
      expect(out.res).toEqual(notOk);
      expect(ctx.player.credits).toBe(500);
      expect(ctx.creditChange).toBeNull();
    });

    it("the same player and token: ok, with the badge", async () => {
      const { ctx } = await signedIn(); // 1000
      const call = deferred();
      api.getToken.mockReturnValue("token-a");
      engine.topUp.mockReturnValue(call.promise);
      const out = submit(ctx);
      await tick(0);
      await act(async () => { call.resolve({ credits: 10000 }); });
      await tick(0);
      expect(out.res).toEqual({ ok: true });
      expect(ctx.player.credits).toBe(10000);
      expect(ctx.creditChange.delta).toBe(9000);
    });
  });

  it("a refused bet and a refused settle still log the refusal (only the top-up is quiet)", async () => {
    const { ctx } = await signedIn();
    engine.placeBet.mockRejectedValue(refusal(400));
    act(() => ctx.applyCreditEvent({ seq: 3, kind: "bet", amount: 10, newRound: true, alreadyDeducted: false, handTag: 1 }, vi.fn()));
    await tick(0);
    expect(error).toHaveBeenCalledWith("Ledger call refused; the game drops it", 3);
    engine.settleRound.mockRejectedValue(refusal(422));
    act(() => ctx.applyCreditEvent({ seq: 4, kind: "settle", amount: 20 }, vi.fn()));
    await tick(0);
    expect(error).toHaveBeenCalledWith("Ledger call refused; the game drops it", 4);
    expect(error).toHaveBeenCalledTimes(2);
  });

  it("a refused (400) and a locked (429) top-up log nothing at all", async () => {
    const { ctx } = await signedIn();
    engine.topUp.mockRejectedValueOnce(refusal(400)).mockRejectedValueOnce(Object.assign(refusal(429), { retryAfter: "60" }));
    for (let i = 0; i < 2; i++) { submit(ctx); await tick(0); }
    expect(engine.topUp).toHaveBeenCalledTimes(2);
    expect(error).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  describe("credit-change badge", () => {
    it("a confirmed top-up shows +delta equal to the rise in the displayed balance", async () => {
      engine.loginPlayer.mockResolvedValue({ ...player, credits: 40 });
      const { ctx } = await signedIn();
      expect(ctx.player.credits).toBe(40);
      engine.topUp.mockResolvedValue({ credits: 10040 });
      const out = submit(ctx);
      await tick(0);
      expect(out.res).toEqual({ ok: true });
      expect(ctx.player.credits).toBe(10040);
      expect(ctx.creditChange.delta).toBe(10000);
    });

    it("counts only the top-up when chips are on the table (delta = answer - before, not the raw answer)", async () => {
      const { ctx } = await signedIn(); // 1000
      act(() => ctx.applyCreditEvent({ seq: 1, kind: "local", amount: -10 }, vi.fn())); // displayed 990
      engine.topUp.mockResolvedValue({ credits: 10990 });
      submit(ctx);
      await tick(0);
      expect(ctx.player.credits).toBe(10980);
      expect(ctx.creditChange.delta).toBe(ctx.player.credits - 990);
      expect(ctx.creditChange.delta).toBe(9990);
    });

    it("shows no badge for a refused, a locked or a signed-out top-up", async () => {
      const { ctx } = await signedIn();
      engine.topUp.mockRejectedValueOnce(refusal(400)).mockRejectedValueOnce(Object.assign(refusal(429), { retryAfter: "60" }));
      submit(ctx); await tick(0);
      submit(ctx); await tick(0);
      expect(ctx.creditChange).toBeNull();
      const bet = deferred();
      engine.placeBet.mockReturnValue(bet.promise);
      act(() => ctx.applyCreditEvent({ seq: 1, kind: "bet", amount: 10, newRound: true, alreadyDeducted: false, handTag: 1 }, vi.fn()));
      const betBadge = ctx.creditChange; // the bet's own -10 badge, shown at once
      const out = submit(ctx); // dropped: signs out while queued
      act(() => ctx.logout());
      bet.resolve({ credits: 990 });
      await tick(0);
      expect(out.res.ok).toBe(false);
      expect(ctx.creditChange).toBe(betBadge); // no top-up badge followed it
    });

    it("a top-up that changes nothing shows no badge", async () => {
      const { ctx } = await signedIn();
      engine.topUp.mockResolvedValue({ credits: 1000 });
      const out = submit(ctx);
      await tick(0);
      expect(out.res).toEqual({ ok: true });
      expect(ctx.creditChange).toBeNull();
    });

    it("a retry after an unknown outcome gives one badge, measured from the balance just before the send that worked", async () => {
      const { ctx } = await signedIn(); // 1000
      engine.topUp.mockRejectedValueOnce(new Error("Failed to fetch")).mockResolvedValue({ credits: 10000 });
      const out = submit(ctx);
      await tick(0);
      expect(ctx.reconnecting).toBe(true);
      act(() => ctx.applyCreditEvent({ seq: 1, kind: "local", amount: -10 }, vi.fn())); // displayed 990 while waiting
      await tick(1000);
      expect(out.res).toEqual({ ok: true });
      expect(ctx.player.credits).toBe(9990);
      expect(ctx.creditChange).toEqual({ delta: 9000, seq: 2 }); // seq 2: the local -10 badge came first
    });
  });

  it("never logs the typed code, whatever the outcome", async () => {
    const { ctx } = await signedIn();
    engine.topUp.mockRejectedValueOnce(refusal(400)).mockRejectedValueOnce(Object.assign(refusal(429), { retryAfter: "60" })).mockResolvedValue({ credits: 1 });
    for (let i = 0; i < 3; i++) { submit(ctx); await tick(0); }
    expect(engine.topUp).toHaveBeenCalledTimes(3);
    [error, log].forEach((spy) => expect(JSON.stringify(spy.mock.calls)).not.toContain(CODE));
  });
});

describe("a throw inside a queued ledger step (#100)", () => {
  const betEvent = (seq) => ({ seq, kind: "bet", amount: 10, newRound: false, alreadyDeducted: false, handTag: 1 });
  let error;
  beforeEach(() => {
    // A queue that is still stuck leaves unused once-answers behind; clear them so one failure does not leak into the next test.
    [engine.placeBet, engine.settleRound, engine.topUp].forEach((m) => m.mockReset());
    engine.getMe.mockReset().mockResolvedValue(player);
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => error.mockRestore());

  it("a bet answered 200 with no body is reported confirmed once, the balance is re-read, and the next bet still runs", async () => {
    const { ctx } = await signedIn();
    const first = vi.fn();
    const second = vi.fn();
    engine.placeBet.mockResolvedValueOnce(null).mockResolvedValueOnce({ credits: 1080 }); // api.js turns an empty body into null
    engine.getMe.mockResolvedValueOnce({ ...player, credits: 1100 });

    act(() => ctx.applyCreditEvent(betEvent(1), first));
    act(() => ctx.applyCreditEvent(betEvent(2), second));
    await settleQueue();

    expect(first.mock.calls).toEqual([[1, "confirmed"]]);
    expect(engine.getMe).toHaveBeenCalledOnce(); // the re-read after the throw (login does not call getMe)
    expect(engine.placeBet).toHaveBeenCalledTimes(2); // the queue kept running
    expect(second.mock.calls).toEqual([[2, "confirmed"]]);
    expect(ctx.player.credits).toBe(1080); // second answer + nothing unsent or pending: the first stake's pending was released
  });

  it("a settle answered with no body is reported confirmed once, the balance is re-read, and the next settle still runs", async () => {
    const { ctx } = await signedIn();
    const first = vi.fn();
    const second = vi.fn();
    engine.settleRound.mockResolvedValueOnce(null).mockResolvedValueOnce({ credits: 1030 });
    engine.getMe.mockResolvedValueOnce({ ...player, credits: 1020 });

    act(() => ctx.applyCreditEvent({ seq: 1, kind: "settle", amount: 20 }, first));
    act(() => ctx.applyCreditEvent({ seq: 2, kind: "settle", amount: 10 }, second));
    await settleQueue();

    expect(first.mock.calls).toEqual([[1, "confirmed"]]);
    expect(engine.getMe).toHaveBeenCalledOnce();
    expect(second.mock.calls).toEqual([[2, "confirmed"]]);
    expect(ctx.player.credits).toBe(1030);
  });

  it("reports the failed call to the game even when the balance re-read fails too", async () => {
    const { ctx } = await signedIn();
    const first = vi.fn();
    const second = vi.fn();
    engine.placeBet.mockResolvedValueOnce(null).mockResolvedValueOnce({ credits: 990 });
    engine.getMe.mockRejectedValueOnce(new Error("offline"));

    act(() => ctx.applyCreditEvent(betEvent(1), first));
    act(() => ctx.applyCreditEvent(betEvent(2), second));
    await settleQueue();

    expect(first.mock.calls).toEqual([[1, "confirmed"]]);
    expect(second.mock.calls).toEqual([[2, "confirmed"]]);
  });

  it("a top-up answered with no body still resolves, and a bet queued behind it still runs", async () => {
    const { ctx } = await signedIn();
    const out = {};
    const report = vi.fn();
    engine.topUp.mockResolvedValueOnce(null);
    engine.placeBet.mockResolvedValueOnce({ credits: 990 });

    act(() => { ctx.topUp("dummy-code-123").then((res) => { out.res = res; }); });
    act(() => ctx.applyCreditEvent(betEvent(1), report));
    await settleQueue();

    expect(out.res).toEqual({ ok: true }); // it did not hang, and the server applied it
    expect(engine.placeBet).toHaveBeenCalledOnce();
    expect(report.mock.calls).toEqual([[1, "confirmed"]]);
    expect(ctx.player.credits).toBe(990);
  });

  it("a throw on the refused path (the refusal log throws) reports rejected once, and the next bet still runs", async () => {
    const { ctx } = await signedIn();
    const first = vi.fn();
    const second = vi.fn();
    engine.placeBet.mockRejectedValueOnce(refusal(400, "refused")).mockResolvedValueOnce({ credits: 990 });
    error.mockImplementationOnce(() => { throw new Error("console.error blew up"); });

    act(() => ctx.applyCreditEvent(betEvent(1), first));
    act(() => ctx.applyCreditEvent(betEvent(2), second));
    await settleQueue();

    expect(first.mock.calls).toEqual([[1, "rejected"]]);
    expect(engine.placeBet).toHaveBeenCalledTimes(2);
    expect(second.mock.calls).toEqual([[2, "confirmed"]]);
  });
});

describe("insurance bets in the ledger (#91)", () => {
  const tick = (ms) => act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
  const openingBet = (seq) => ({ seq, kind: "bet", amount: 10, newRound: true, alreadyDeducted: true, handTag: null });
  // The game's insurance event: a plain bet for half the stake, tagged `side` for the game's own bookkeeping.
  const insurance = (seq, extra = {}) => ({ seq, kind: "bet", amount: 5, newRound: false, alreadyDeducted: false, handTag: 1, side: "insurance", ...extra });
  let error;

  beforeEach(() => {
    vi.useFakeTimers();
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => error.mockRestore());

  it("is sent as an ordinary bet: the amount, newRound false, a requestId and the roundId, and nothing else (the API has no side field)", async () => {
    const { ctx } = await signedIn();
    engine.placeBet.mockResolvedValueOnce({ credits: 990 }).mockResolvedValueOnce({ credits: 985 });
    const report = vi.fn();
    act(() => ctx.applyCreditEvent({ seq: 0, kind: "local", amount: -10 }, vi.fn()));
    act(() => ctx.applyCreditEvent(openingBet(1), vi.fn()));
    act(() => ctx.applyCreditEvent(insurance(2), report));
    expect(ctx.getCredits()).toBe(985); // taken at once, before the server has answered
    await tick(0);

    expect(engine.placeBet.mock.calls.map((call) => call.length)).toEqual([4, 4]);
    expect(engine.placeBet.mock.calls[1]).toEqual([5, false, expect.stringMatching(UUID), engine.placeBet.mock.calls[0][3]]);
    expect(engine.placeBet.mock.calls[1][2]).not.toBe(engine.placeBet.mock.calls[0][2]);
    expect(report.mock.calls).toEqual([[2, "confirmed"]]);
    expect(ctx.player.credits).toBe(985);
  });

  it("goes after the opening bet and before the settle, one at a time", async () => {
    const { ctx } = await signedIn();
    const first = deferred();
    engine.placeBet.mockReturnValueOnce(first.promise).mockResolvedValue({ credits: 985 });
    engine.settleRound.mockResolvedValue({ credits: 1000 });
    act(() => ctx.applyCreditEvent(openingBet(1), vi.fn()));
    act(() => ctx.applyCreditEvent(insurance(2), vi.fn()));
    act(() => ctx.applyCreditEvent({ seq: 3, kind: "settle", amount: 15 }, vi.fn()));
    await tick(0);
    expect(engine.placeBet).toHaveBeenCalledTimes(1);
    expect(engine.settleRound).not.toHaveBeenCalled();
    first.resolve({ credits: 990 });
    await tick(0);
    expect(engine.placeBet).toHaveBeenCalledTimes(2);
    expect(engine.settleRound).toHaveBeenCalledTimes(1);
    expect(engine.settleRound.mock.calls[0][0]).toBe(15);
  });

  it("an unknown outcome retries with the same requestId and is charged once; it shows Reconnecting meanwhile", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    const server = { credits: 1000, applied: new Map(), lost: 1 };
    engine.placeBet.mockImplementation(async (amount, _newRound, requestId) => {
      if (!server.applied.has(requestId)) {
        server.credits -= amount;
        server.applied.set(requestId, { credits: server.credits });
      }
      if (server.lost-- > 0) throw new TypeError("Failed to fetch");
      return server.applied.get(requestId);
    });
    act(() => ctx.applyCreditEvent(insurance(7), report));
    await tick(0);
    expect(engine.placeBet).toHaveBeenCalledTimes(1);
    expect(ctx.reconnecting).toBe(true);
    expect(report).not.toHaveBeenCalled();
    expect(ctx.getCredits()).toBe(995);

    await tick(1000);
    expect(engine.placeBet).toHaveBeenCalledTimes(2);
    expect(engine.placeBet.mock.calls[1]).toEqual(engine.placeBet.mock.calls[0]); // the same amount, newRound and requestId
    expect(server.credits).toBe(995);
    expect(server.applied.size).toBe(1);
    expect(ctx.reconnecting).toBe(false);
    expect(report.mock.calls).toEqual([[7, "confirmed"]]);
  });

  it("a 503 and then a 200: two calls, one requestId; the settle behind it waits for the answer", async () => {
    const { ctx } = await signedIn();
    engine.placeBet.mockRejectedValueOnce(refusal(503, "unavailable")).mockResolvedValueOnce({ credits: 995 });
    engine.settleRound.mockResolvedValue({ credits: 1010 });
    act(() => ctx.applyCreditEvent(insurance(1), vi.fn()));
    act(() => ctx.applyCreditEvent({ seq: 2, kind: "settle", amount: 15 }, vi.fn()));
    await tick(0);
    expect(engine.settleRound).not.toHaveBeenCalled();
    await tick(1000);
    expect(engine.placeBet).toHaveBeenCalledTimes(2);
    expect(engine.placeBet.mock.calls[1][2]).toBe(engine.placeBet.mock.calls[0][2]);
    expect(engine.settleRound).toHaveBeenCalledTimes(1);
  });

  it("a 400 is a definite refusal: reported rejected, never retried, and the stake is given back", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    engine.placeBet.mockRejectedValue(refusal(400, "Insufficient credits."));
    engine.getMe.mockResolvedValue({ ...player, credits: 1000 });
    act(() => ctx.applyCreditEvent(insurance(3), report));
    expect(ctx.getCredits()).toBe(995);
    await tick(0);
    await tick(20_000);
    expect(engine.placeBet).toHaveBeenCalledTimes(1);
    expect(report.mock.calls).toEqual([[3, "rejected"]]);
    expect(ctx.getCredits()).toBe(1000);
    expect(ctx.reconnecting).toBe(false);
  });

  it("is dropped unsent, as rejected, after the opening bet was refused (the round never happened)", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    engine.placeBet.mockRejectedValue(refusal(400));
    engine.getMe.mockResolvedValue({ ...player, credits: 1000 });
    act(() => ctx.applyCreditEvent({ seq: 0, kind: "local", amount: -10 }, report));
    act(() => ctx.applyCreditEvent(openingBet(1), report));
    act(() => ctx.applyCreditEvent(insurance(2), report));
    await tick(0);
    expect(engine.placeBet).toHaveBeenCalledTimes(1);
    expect(report.mock.calls).toEqual([[1, "rejected"], [2, "rejected"]]);
    expect(ctx.getCredits()).toBe(1000);
  });
});

describe("a restore that gets no answer (#87)", () => {
  it.each([["a network failure", new Error("Failed to fetch")], ["a 5xx", refusal(503)], ["a timeout", Object.assign(new Error("timeout"), { name: "TimeoutError" })]])(
    "%s sets restoreFailed, leaves the player signed out and no longer restoring",
    async (_name, failure) => {
      api.getToken.mockReturnValue("tok");
      engine.getMe.mockRejectedValueOnce(failure);
      const { ctx } = setup();
      expect(ctx.restoring).toBe(true);
      expect(ctx.restoreFailed).toBe(false);
      await settleQueue();
      expect(ctx.restoreFailed).toBe(true);
      expect(ctx.restoring).toBe(false);
      expect(ctx.player).toBeNull();
    },
  );

  it("an expired token (401, which api.js clears) is just signed out: no Error screen", async () => {
    api.getToken.mockReturnValueOnce("tok").mockReturnValueOnce("tok").mockReturnValue(null); // the 401 handler clears the token before the catch runs (1st read: restoring state, 2nd: the restore)
    engine.getMe.mockRejectedValueOnce(refusal(401));
    const { ctx } = setup();
    await settleQueue();
    expect(ctx.restoreFailed).toBe(false);
    expect(ctx.restoring).toBe(false);
    expect(ctx.player).toBeNull();
  });

  it("an error while signing the restored player in is logged, not shown as a failed restore", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    // reads: restoring's initial state, restore(), then the guard in the success handler, which throws here
    api.getToken.mockReturnValueOnce("tok").mockReturnValueOnce("tok").mockImplementationOnce(() => { throw new Error("boom"); }).mockReturnValue("tok");
    const { ctx } = setup();
    await settleQueue();
    expect(ctx.restoreFailed).toBe(false);
    expect(ctx.restoring).toBe(false);
    expect(error).toHaveBeenCalledWith("Restoring the session failed", expect.any(Error));
    error.mockRestore();
  });

  it("a failure that arrives after logging out meanwhile is ignored", async () => {
    api.getToken.mockReturnValue("tok");
    const me = deferred();
    engine.getMe.mockReturnValueOnce(me.promise);
    const { ctx } = setup();
    api.getToken.mockReturnValue(null);
    await act(async () => { me.reject(new Error("Failed to fetch")); });
    expect(ctx.restoreFailed).toBe(false);
    expect(ctx.restoring).toBe(false);
  });

  it("Try again (retryRestore) asks getMe once more with the cold-start timeout: it clears the failure, shows restoring, then signs in", async () => {
    api.getToken.mockReturnValue("tok");
    engine.getMe.mockRejectedValueOnce(new Error("Failed to fetch"));
    const { ctx } = setup();
    await settleQueue();
    expect(ctx.restoreFailed).toBe(true);
    const again = deferred();
    engine.getMe.mockReturnValueOnce(again.promise);
    act(() => { ctx.retryRestore(); });
    expect(ctx.restoreFailed).toBe(false);
    expect(ctx.restoring).toBe(true);
    expect(engine.getMe).toHaveBeenCalledTimes(2);
    expect(engine.getMe).toHaveBeenLastCalledWith(90000);
    await act(async () => { again.resolve(player); });
    expect(ctx.player).toEqual(player);
    expect(ctx.restoring).toBe(false);
    expect(ctx.restoreFailed).toBe(false);
  });

  it("Try again can fail again, back to the Error screen", async () => {
    api.getToken.mockReturnValue("tok");
    engine.getMe.mockRejectedValue(new Error("Failed to fetch"));
    const { ctx } = setup();
    await settleQueue();
    act(() => { ctx.retryRestore(); });
    await settleQueue();
    expect(engine.getMe).toHaveBeenCalledTimes(2);
    expect(ctx.restoreFailed).toBe(true);
    expect(ctx.restoring).toBe(false);
  });

  it("Home (skipRestore) clears the failure without asking again or dropping the saved token", async () => {
    api.getToken.mockReturnValue("tok");
    engine.getMe.mockRejectedValueOnce(new Error("Failed to fetch"));
    const { ctx } = setup();
    await settleQueue();
    act(() => { ctx.skipRestore(); });
    expect(ctx.restoreFailed).toBe(false);
    expect(ctx.player).toBeNull();
    expect(engine.getMe).toHaveBeenCalledTimes(1);
  });

  it("retryRestore with no saved token does nothing", async () => {
    const { ctx } = setup();
    act(() => { ctx.retryRestore(); });
    await settleQueue();
    expect(engine.getMe).not.toHaveBeenCalled();
    expect(ctx.restoring).toBe(false);
  });
});

describe("one password change at a time (#196)", () => {
  beforeEach(() => { engine.changePassword.mockReset(); });

  it("a second call while one runs sends nothing and resolves false; changingPassword is true meanwhile", async () => {
    const { ctx } = await signedIn();
    const gate = deferred();
    engine.changePassword.mockReturnValueOnce(gate.promise);
    expect(ctx.changingPassword).toBe(false);
    let first, second;
    act(() => { first = ctx.changePassword("old-pass1", "new-pass1"); second = ctx.changePassword("old-pass1", "new-pass1"); }); // same tick: no re-render between
    expect(ctx.changingPassword).toBe(true);
    await expect(second).resolves.toBe(false);
    await expect(ctx.changePassword("old-pass1", "new-pass1")).resolves.toBe(false); // after a re-render too
    expect(engine.changePassword).toHaveBeenCalledTimes(1);
    await act(async () => { gate.resolve(false); });
    await expect(first).resolves.toBeUndefined();
    expect(ctx.changingPassword).toBe(false);
    expect(ctx.player).toMatchObject({ userName: "tester" });
  });

  it.each([
    ["succeeds", () => Promise.resolve(false)],
    ["is refused", () => Promise.reject(refusal(400, "Incorrect password."))],
  ])("the guard is released after a change that %s", async (_, answer) => {
    const { ctx } = await signedIn();
    engine.changePassword.mockImplementationOnce(answer).mockResolvedValue(false);
    await act(async () => { await ctx.changePassword("old-pass1", "new-pass1").catch(() => {}); });
    expect(ctx.changingPassword).toBe(false);
    await act(async () => { await ctx.changePassword("old-pass1", "new-pass1"); });
    expect(engine.changePassword).toHaveBeenCalledTimes(2);
  });

  it("the guard is released after a change that signed the player out", async () => {
    const { ctx } = await signedIn();
    engine.changePassword.mockResolvedValueOnce(true).mockResolvedValue(false);
    await act(async () => { await ctx.changePassword("old-pass1", "new-pass1"); });
    expect(ctx.player).toBeNull();
    expect(ctx.changingPassword).toBe(false);
    await act(async () => { await ctx.login({}); });
    await act(async () => { await ctx.changePassword("old-pass1", "new-pass1"); });
    expect(engine.changePassword).toHaveBeenCalledTimes(2);
  });
});

describe("a refusal that outlives its session is reported confirmed (#196)", () => {
  const settleEvent = { seq: 7, kind: "settle", amount: 20 };
  let error;
  beforeEach(() => {
    engine.settleRound.mockReset().mockRejectedValue(refusal(400, "over the cap"));
    engine.getMe.mockReset().mockResolvedValue(player);
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => error.mockRestore());

  it("still signed in, a refused settle is reported rejected, after the balance is re-read", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    const me = deferred();
    engine.getMe.mockReturnValueOnce(me.promise);
    act(() => ctx.applyCreditEvent(settleEvent, report));
    await settleQueue();
    expect(report).not.toHaveBeenCalled();
    await act(async () => { me.resolve({ ...player, credits: 1000 }); });
    await settleQueue();
    expect(report.mock.calls).toEqual([[7, "rejected"]]);
  });

  it.each(["signed out", "signed in again"])("%s while the balance reload is pending: confirmed", async (how) => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    const me = deferred();
    engine.getMe.mockReturnValueOnce(me.promise);
    act(() => ctx.applyCreditEvent(settleEvent, report));
    await settleQueue();
    expect(engine.getMe).toHaveBeenCalledOnce();
    act(() => ctx.logout());
    if (how === "signed in again") await act(async () => { await ctx.login({}); });
    await act(async () => { me.resolve({ ...player, credits: 5 }); });
    await settleQueue();
    expect(report.mock.calls).toEqual([[7, "confirmed"]]);
  });

  it("signed out when a step throws (the catch path): confirmed, and the queue's balance is not touched", async () => {
    const { ctx } = await signedIn();
    const report = vi.fn();
    error.mockImplementationOnce(() => { ctx.logout(); throw new Error("console.error blew up"); }); // the refusal log: signs out, then throws
    act(() => ctx.applyCreditEvent(settleEvent, report));
    await settleQueue();
    expect(report.mock.calls).toEqual([[7, "confirmed"]]);
    expect(ctx.player).toBeNull();
  });
});

describe("a refused settle takes back its own +$ badge (#207)", () => {
  let error;
  beforeEach(() => {
    [engine.placeBet, engine.settleRound, engine.topUp].forEach((m) => m.mockReset());
    engine.getMe.mockReset().mockResolvedValue(player);
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => error.mockRestore());

  const settle = { seq: 4, kind: "settle", amount: 20 };

  // A signed-in table whose next `call` the test answers by hand. The clock is faked and never run, so the 3 s fade cannot be what removes a badge.
  async function held(call) {
    const result = await signedIn();
    const answer = deferred();
    call.mockReturnValueOnce(answer.promise);
    vi.useFakeTimers();
    return { ...result, answer };
  }
  const refuse = async (answer) => {
    await act(async () => { answer.reject(refusal(400)); });
    await settleQueue();
  };

  it("at once, while the balance reload is still pending", async () => {
    const { ctx, answer } = await held(engine.settleRound);
    const me = deferred();
    engine.getMe.mockReturnValueOnce(me.promise);
    const report = vi.fn();
    act(() => ctx.applyCreditEvent(settle, report));
    expect(ctx.creditChange).toMatchObject({ delta: 20 });
    await refuse(answer);
    expect(engine.getMe).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled(); // the reload has not answered
    expect(ctx.creditChange).toBeNull();
    await act(async () => { me.resolve(player); });
    await settleQueue();
    expect(ctx.creditChange).toBeNull();
  });

  it("a confirmed settle keeps its badge", async () => {
    const { ctx, answer } = await held(engine.settleRound);
    act(() => ctx.applyCreditEvent(settle, vi.fn()));
    await act(async () => { answer.resolve({ credits: 1020 }); });
    await settleQueue();
    expect(ctx.creditChange).toMatchObject({ delta: 20 });
  });

  it.each([
    ["a chip bet's", { seq: 5, kind: "local", amount: -10 }, -10],
    ["a later payout's", { seq: 5, kind: "settle", amount: 30 }, 30],
  ])("leaves %s newer badge alone", async (_, later, delta) => {
    const { ctx, answer } = await held(engine.settleRound);
    engine.settleRound.mockReturnValue(new Promise(() => {})); // the later settle is never answered
    act(() => ctx.applyCreditEvent(settle, vi.fn()));
    act(() => ctx.applyCreditEvent(later, vi.fn()));
    await refuse(answer);
    expect(ctx.creditChange).toMatchObject({ delta });
  });

  it("a refused bet behind it leaves a top-up's badge alone", async () => {
    const { ctx, answer } = await held(engine.placeBet);
    engine.topUp.mockResolvedValue({ credits: 10000 });
    act(() => ctx.applyCreditEvent({ seq: 5, kind: "local", amount: -10 }, vi.fn())); // the chips go to the circle before the deal
    act(() => { ctx.topUp("dummy-code-123"); });
    act(() => ctx.applyCreditEvent({ seq: 6, kind: "bet", amount: 10, newRound: true, alreadyDeducted: true, handTag: null }, vi.fn()));
    await settleQueue();
    // The bet is behind the top-up in the queue, so the server's 10000 does not include it yet: shown 9990, up 9000 from 990.
    expect([ctx.getCredits(), ctx.creditChange.delta]).toEqual([9990, 9000]);
    await refuse(answer);
    expect(ctx.creditChange).toMatchObject({ delta: 9000 }); // the refusal's balance reload leaves the top-up's badge alone
  });

  it("a refused top-up drops no badge (it has no seq, like a chip's badge)", async () => {
    const { ctx, answer } = await held(engine.topUp);
    let outcome;
    act(() => { ctx.topUp("dummy-code-123").then((res) => { outcome = res; }); });
    act(() => ctx.applyCreditEvent({ seq: 1, kind: "local", amount: -10 }, vi.fn()));
    await refuse(answer);
    expect(outcome).toMatchObject({ ok: false });
    expect(ctx.creditChange).toMatchObject({ delta: -10 });
  });

  it("also when a ledger step throws on the way (the catch path)", async () => {
    const { ctx, answer } = await held(engine.settleRound);
    error.mockImplementationOnce(() => { throw new Error("console.error blew up"); }); // the refusal log: throws before the badge is dropped
    const report = vi.fn();
    act(() => ctx.applyCreditEvent(settle, report));
    await refuse(answer);
    expect(report.mock.calls).toEqual([[4, "rejected"]]);
    expect(ctx.creditChange).toBeNull();
  });
});

describe("multi-hand (#59): several alreadyDeducted bets from one deal", () => {
  let error;
  beforeEach(() => {
    [engine.placeBet, engine.settleRound].forEach((m) => m.mockReset());
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => error.mockRestore());

  // The deal as the reducer sends it: three chips of 10 already on the table, then one bet per spot, the first opening the round.
  const spotBet = (seq, newRound) => ({ seq, kind: "bet", amount: 10, newRound, alreadyDeducted: true, handTag: newRound ? null : seq, ...(!newRound && { side: "spot" }) });
  const DEAL = [spotBet(4, true), spotBet(5, false), spotBet(6, false)];

  // A player with 100, three spots of 10 down and dealt; each placeBet call waits for the test's answer.
  async function dealt({ answers = [deferred(), deferred(), deferred()] } = {}) {
    engine.loginPlayer.mockResolvedValue({ ...player, credits: 100 });
    const result = await signedIn();
    const report = vi.fn();
    answers.forEach((a) => engine.placeBet.mockReturnValueOnce(a.promise));
    for (const seq of [1, 2, 3]) act(() => result.ctx.applyCreditEvent({ seq, kind: "local", amount: -10 }, report));
    report.mockClear();
    const shown = [result.ctx.getCredits()];
    for (const event of DEAL) { act(() => result.ctx.applyCreditEvent(event, report)); shown.push(result.ctx.getCredits()); }
    await settleQueue();
    return { ...result, report, answers, shown };
  }
  const answer = async (fn) => { await act(async () => { fn(); }); await settleQueue(); };

  it("shows 70 from the chips, through the three bet events and between every server answer, and ends on the server's 70", async () => {
    const { ctx, report, answers, shown } = await dealt();
    expect(shown).toEqual([70, 70, 70, 70]);
    for (const [i, credits] of [90, 80, 70].entries()) {
      expect(engine.placeBet).toHaveBeenCalledTimes(i + 1); // one at a time
      expect(ctx.getCredits()).toBe(70);
      await answer(() => answers[i].resolve({ credits }));
      expect([ctx.getCredits(), ctx.player.credits]).toEqual([70, 70]);
    }
    expect(report.mock.calls).toEqual([[4, "confirmed"], [5, "confirmed"], [6, "confirmed"]]);
    expect(engine.placeBet.mock.calls.map(([amount, newRound]) => [amount, newRound])).toEqual([[10, true], [10, false], [10, false]]);
    expect(new Set(engine.placeBet.mock.calls.map((c) => c[2])).size).toBe(3);
    expect(ctx.creditChange).toMatchObject({ delta: -10 }); // the chips' badge only: moving them to the server shows none
  });

  it("spot 2 refused: its chips come back at once and stay right while spot 3 is still queued", async () => {
    const { ctx, report, answers } = await dealt();
    await answer(() => answers[0].resolve({ credits: 90 }));
    const me = deferred();
    engine.getMe.mockReturnValueOnce(me.promise);
    await answer(() => answers[1].reject(refusal(400, "Insufficient credits.")));
    expect(ctx.getCredits()).toBe(80); // before the reload answers
    expect(engine.placeBet).toHaveBeenCalledTimes(2); // spot 3 waits behind the reload
    await answer(() => me.resolve({ ...player, credits: 90 })); // the server: only spot 1 taken
    expect(ctx.getCredits()).toBe(80); // 90, less spot 3's chips still queued
    await answer(() => answers[2].resolve({ credits: 80 }));
    expect(ctx.getCredits()).toBe(80);
    expect(report.mock.calls).toEqual([[4, "confirmed"], [5, "rejected"], [6, "confirmed"]]);
    expect(engine.placeBet.mock.calls[2].slice(0, 2)).toEqual([10, false]); // still sent: only a refused opening bet drops the rest
  });

  it("the opening bet refused: the later spot bets are never sent and the balance is back to 100", async () => {
    const { ctx, report, answers } = await dealt();
    const me = deferred();
    engine.getMe.mockReturnValueOnce(me.promise);
    await answer(() => answers[0].reject(refusal(400, "Insufficient credits.")));
    expect(ctx.getCredits()).toBe(80);
    await answer(() => me.resolve({ ...player, credits: 100 }));
    expect([ctx.getCredits(), engine.placeBet.mock.calls.length]).toEqual([100, 1]);
    expect(report.mock.calls).toEqual([[4, "rejected"], [5, "rejected"], [6, "rejected"]]);
    expect(engine.getMe).toHaveBeenCalledTimes(1); // a skipped bet needs no reload

    // The next round is not skipped.
    engine.placeBet.mockResolvedValue({ credits: 90 });
    act(() => ctx.applyCreditEvent({ seq: 7, kind: "local", amount: -10 }, report));
    act(() => ctx.applyCreditEvent(spotBet(8, true), report));
    await settleQueue();
    expect([ctx.getCredits(), engine.placeBet.mock.calls.length]).toEqual([90, 2]);
  });

  it.each([
    ["spot 2", 1, 80],
    ["spot 3", 2, 80],
  ])("%s refused and the reload fails: the balance still gets the chips back", async (_name, at, want) => {
    const { ctx, answers } = await dealt();
    engine.getMe.mockRejectedValue(new Error("offline"));
    for (let i = 0; i < 3; i++) {
      await answer(() => (i === at ? answers[i].reject(refusal(422)) : answers[i].resolve({ credits: i === 0 ? 90 : 80 })));
    }
    expect(ctx.getCredits()).toBe(want);
  });

  it("two spot bets refused: both stakes come back", async () => {
    const { ctx, answers } = await dealt();
    engine.getMe.mockReset().mockResolvedValue({ ...player, credits: 90 });
    await answer(() => answers[0].resolve({ credits: 90 }));
    await answer(() => answers[1].reject(refusal(400)));
    expect(ctx.getCredits()).toBe(80);
    await answer(() => answers[2].reject(refusal(400)));
    expect(ctx.getCredits()).toBe(90);
  });

  it("an unknown answer to a spot bet is retried with the same requestId before spot 3 is sent, and the balance stays 70", async () => {
    const { ctx, report, answers } = await dealt();
    await answer(() => answers[0].resolve({ credits: 90 }));
    vi.useFakeTimers();
    await answer(() => answers[1].reject(refusal(429))); // the ledger's rate limit: unknown, never a refusal
    expect([ctx.getCredits(), ctx.reconnecting, report.mock.calls.length]).toEqual([70, true, 1]);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); // the third queued answer is the retry's
    expect(engine.placeBet.mock.calls[2]).toEqual(engine.placeBet.mock.calls[1]);
    engine.placeBet.mockResolvedValueOnce({ credits: 70 }); // spot 3's
    await answer(() => answers[2].resolve({ credits: 80 }));
    expect([ctx.getCredits(), ctx.reconnecting, engine.placeBet.mock.calls.length]).toEqual([70, false, 4]);
    expect(report.mock.calls).toEqual([[4, "confirmed"], [5, "confirmed"], [6, "confirmed"]]);
  });

  it("a step that throws after the server answered a spot bet: reported confirmed, balance re-read with the queued chips held", async () => {
    const { ctx, report, answers } = await dealt();
    await answer(() => answers[0].resolve({ credits: 90 }));
    engine.getMe.mockReset().mockResolvedValue({ ...player, credits: 80 });
    await answer(() => answers[1].resolve(undefined)); // no body: reading res.credits throws
    expect([ctx.getCredits(), report.mock.calls.at(-1)]).toEqual([70, [5, "confirmed"]]);
    await answer(() => answers[2].resolve({ credits: 70 }));
    expect([ctx.getCredits(), report.mock.calls.at(-1)]).toEqual([70, [6, "confirmed"]]);
  });

  it("a step that throws while handling a refused spot bet: reported rejected, chips back, the queue carries on", async () => {
    const { ctx, report, answers } = await dealt();
    await answer(() => answers[0].resolve({ credits: 90 }));
    error.mockImplementationOnce(() => { throw new Error("console.error blew up"); });
    await answer(() => answers[1].reject(refusal(400)));
    expect([ctx.getCredits(), report.mock.calls.at(-1)]).toEqual([80, [5, "rejected"]]);
    await answer(() => answers[2].resolve({ credits: 80 }));
    expect(ctx.getCredits()).toBe(80);
  });

  it("sign-out with spot bets queued: none of the queued ones is sent, each is reported confirmed, and the next session is untouched", async () => {
    const { ctx, report, answers } = await dealt();
    act(() => ctx.logout());
    engine.loginPlayer.mockResolvedValue({ ...player, credits: 500 });
    await act(async () => { await ctx.login({}); });
    await answer(() => answers[0].resolve({ credits: 90 }));
    expect(engine.placeBet).toHaveBeenCalledTimes(1);
    expect(report.mock.calls).toEqual([[4, "confirmed"], [5, "confirmed"], [6, "confirmed"]]);
    expect(ctx.getCredits()).toBe(500);
    // nothing held over from the old session: the new one's first chip and bet move the balance exactly once
    engine.placeBet.mockReset().mockResolvedValue({ credits: 490 });
    act(() => ctx.applyCreditEvent({ seq: 7, kind: "local", amount: -10 }, vi.fn()));
    expect(ctx.getCredits()).toBe(490);
    act(() => ctx.applyCreditEvent(spotBet(8, true), vi.fn()));
    await settleQueue();
    expect(ctx.getCredits()).toBe(490);
  });
});

describe("the round summary on a settle event (#3)", () => {
  it("is sent with the settle, its shoe named by this sign-in's id and the shoe number (#15)", async () => {
    const { ctx } = await signedIn();
    engine.settleRound.mockResolvedValue({ credits: 1020 });
    act(() => ctx.applyCreditEvent({ seq: 1, kind: "settle", amount: 20, round: { v: 1, shoeSeq: 3 } }, vi.fn()));
    await settleQueue();
    expect(engine.settleRound.mock.calls).toEqual([[20, expect.stringMatching(UUID), { v: 1, shoeId: expect.stringMatching(/^[0-9a-f-]{36}:3$/) }, undefined]]);
  });
});

describe("the notice after a 401 (#238)", () => {
  const OUT = "You were signed out.";
  const UNPAID = `${OUT} A round in play may not have been paid.`;
  const OWED = `${OUT} A payout is still owed. It will be sent when you sign in again, if you don't reload or close this page first.`;
  const revoke = () => act(() => api.setUnauthorizedHandler.mock.calls[0][0]()); // what api.js does on a 401 to a signed-in request
  const unauthorized = async () => { revoke(); throw refusal(401); };
  const apply = async (ctx, event) => { act(() => ctx.applyCreditEvent(event, vi.fn())); await settleQueue(); };
  const bet = (seq, newRound = true) => ({ seq, kind: "bet", amount: 10, newRound, alreadyDeducted: newRound, handTag: newRound ? null : 1 });
  const settle = (seq, amount) => ({ seq, kind: "settle", amount });
  beforeEach(() => {
    engine.placeBet.mockResolvedValue({ credits: 990 });
    engine.settleRound.mockResolvedValue({ credits: 1010 });
  });

  it("says so between rounds, and the next sign-in takes it away", async () => {
    const { ctx } = await signedIn();
    revoke();
    expect([ctx.player, ctx.notice]).toEqual([null, OUT]);
    await act(async () => { await ctx.login({}); });
    expect(ctx.notice).toBeNull();
  });

  it("mentions the round while one the server took a bet on is not over", async () => {
    const { ctx } = await signedIn();
    await apply(ctx, bet(1));
    revoke();
    expect(ctx.notice).toBe(UNPAID);
  });

  it("mentions it when the payout itself is refused with the 401", async () => {
    const { ctx } = await signedIn();
    await apply(ctx, bet(1));
    engine.settleRound.mockImplementation(unauthorized);
    await apply(ctx, settle(2, 20));
    expect([ctx.player, ctx.notice]).toEqual([null, OWED]); // the payout is kept (#256), so it is owed, not lost
  });

  it("does not once the round is paid", async () => {
    const { ctx } = await signedIn();
    await apply(ctx, bet(1));
    await apply(ctx, settle(2, 20));
    revoke();
    expect(ctx.notice).toBe(OUT);
  });

  it("does not for a lost round: nothing was owed", async () => {
    const { ctx } = await signedIn();
    await apply(ctx, bet(1));
    engine.settleRound.mockImplementation(unauthorized);
    await apply(ctx, settle(2, 0));
    expect(ctx.notice).toBe(OUT);
  });

  it("does not when the 401 is the opening bet's: that bet was never taken", async () => {
    const { ctx } = await signedIn();
    await apply(ctx, bet(1));
    await apply(ctx, settle(2, 20));
    engine.placeBet.mockImplementation(unauthorized);
    await apply(ctx, bet(3));
    expect([ctx.player, ctx.notice]).toEqual([null, OUT]);
  });

  it("an earlier session's open round is not the next one's", async () => {
    const { ctx } = await signedIn();
    await apply(ctx, bet(1));
    act(() => ctx.logout());
    expect(ctx.notice).toBeNull();
    await act(async () => { await ctx.login({}); });
    revoke();
    expect(ctx.notice).toBe(OUT);
  });

  it("is not there when nobody was signed in: a reload with an expired token, or a sign-in that fails", async () => {
    api.getToken.mockReturnValue("expired");
    engine.getMe.mockImplementation(unauthorized);
    const { ctx } = setup();
    await settleQueue();
    expect([ctx.player, ctx.notice]).toEqual([null, null]);
  });
});

describe("a top-up whose prompt may be closed, and Reconnecting over a sign-out (#256)", () => {
  const tick = (ms) => act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 30; i++) await Promise.resolve();
  });
  const bet = { seq: 1, kind: "bet", amount: 10, newRound: true, alreadyDeducted: false, handTag: 1 };
  beforeEach(() => vi.useFakeTimers());

  it("counts as unanswered for the top-up's own question, also over a sign-out and the next sign-in, until it is answered", async () => {
    const { ctx } = await signedIn();
    const call = deferred();
    engine.topUp.mockReturnValue(call.promise);
    expect(ctx.hasUnpaidPayout(true)).toBe(false);
    act(() => { ctx.topUp("dummy-code-123"); });
    await tick(0);
    expect(ctx.hasUnpaidPayout(true)).toBe(true);
    expect(ctx.hasUnpaidPayout()).toBe(false); // no payout is owed: a log out says nothing about it
    act(() => ctx.logout());
    await act(async () => { await ctx.login({}); });
    expect(ctx.hasUnpaidPayout(true)).toBe(true); // the server may still apply it
    await act(async () => { call.resolve({ credits: 10000 }); });
    await tick(0);
    expect(ctx.hasUnpaidPayout(true)).toBe(false);
  });

  it("stops counting when it is dropped unsent by a sign-out", async () => {
    const { ctx } = await signedIn();
    const first = deferred();
    engine.placeBet.mockReturnValue(first.promise);
    act(() => ctx.applyCreditEvent(bet, vi.fn()));
    act(() => { ctx.topUp("dummy-code-123"); }); // waits behind the bet
    act(() => ctx.logout());
    await act(async () => { first.resolve({ credits: 990 }); });
    await tick(0);
    expect(engine.topUp).not.toHaveBeenCalled();
    expect(ctx.hasUnpaidPayout(true)).toBe(false);
  });

  it("badges what the server added, not the chips placed while the code was out", async () => {
    engine.loginPlayer.mockResolvedValue({ ...player, credits: 40 });
    const { ctx } = await signedIn();
    const call = deferred();
    engine.topUp.mockReturnValue(call.promise);
    act(() => { ctx.topUp("dummy-code-123"); });
    await tick(0);
    act(() => ctx.applyCreditEvent({ seq: 1, kind: "local", amount: -10 }, vi.fn())); // the prompt is closed: a chip goes down
    await act(async () => { call.resolve({ credits: 10040 }); });
    await tick(0);
    expect(ctx.player.credits).toBe(10030);
    expect(ctx.creditChange.delta).toBe(10000);
  });

  it("Reconnecting is gone at the sign-out itself, not when the old retry next wakes", async () => {
    const { ctx } = await signedIn();
    engine.placeBet.mockRejectedValue(refusal(503));
    act(() => ctx.applyCreditEvent(bet, vi.fn()));
    await tick(0);
    expect(ctx.reconnecting).toBe(true);
    act(() => ctx.logout());
    expect(ctx.reconnecting).toBe(false);
    await act(async () => { await ctx.login({}); });
    expect(ctx.reconnecting).toBe(false);
  });

  it("a call from before a sign-out that gets no answer afterwards puts no Reconnecting on the next sign-in", async () => {
    const { ctx } = await signedIn();
    const call = deferred();
    engine.placeBet.mockReturnValue(call.promise);
    act(() => ctx.applyCreditEvent(bet, vi.fn()));
    await tick(0);
    act(() => ctx.logout());
    await act(async () => { await ctx.login({}); });
    await act(async () => { call.reject(refusal(503)); });
    expect(ctx.reconnecting).toBe(false);
  });
});

describe("a sign-up whose answer was lost (#256)", () => {
  const form = { userName: " Tester ", email: "T@Example.com ", password: "secret12", firstName: "T", lastName: "E" };
  const takenText = "Username 'Tester' is already taken.";
  const taken = () => refusal(400, takenText);
  async function attempt(ctx, payload = form) {
    let error;
    await act(async () => { await ctx.addPlayer(payload).catch((e) => { error = e; }); });
    return error;
  }
  // A first try that gets no usable answer, then one the server refuses as taken.
  async function lostThenTaken(lost, second = form) {
    engine.registerPlayer.mockRejectedValueOnce(lost).mockRejectedValueOnce(taken());
    const { ctx } = setup();
    expect(await attempt(ctx)).toBe(lost);
    expect(engine.loginPlayer).not.toHaveBeenCalled();
    return { ctx, error: await attempt(ctx, second) };
  }
  const noAnswer = () => new Error("No answer from the server.");

  it.each([
    ["no answer at all", noAnswer()],
    ["a 500", refusal(500)],
    ["a gateway's 502", refusal(502)],
    ["registered, but the profile was not read", Object.assign(refusal(401), { accepted: true })],
  ])("after %s, the same username and email sign in with this submit's password", async (_, lost) => {
    const { ctx, error } = await lostThenTaken(lost, { ...form, password: "another12" });
    expect(error).toBeUndefined();
    expect(engine.loginPlayer).toHaveBeenCalledExactlyOnceWith({ usernameOrEmail: "Tester", password: "another12" });
    expect(ctx.player).toEqual(player);
  });

  it("compares username and email as the server does: case and outer spaces aside", async () => {
    const { ctx, error } = await lostThenTaken(noAnswer(), { ...form, userName: "TESTER", email: " t@example.com" });
    expect(error).toBeUndefined();
    expect(ctx.player).toEqual(player);
  });

  it("when that password is refused, keeps the server's words and says which password to log in with", async () => {
    engine.loginPlayer.mockRejectedValue(refusal(401, "Invalid login."));
    const { ctx, error } = await lostThenTaken(noAnswer());
    expect(error.message).toBe(`${takenText} If your last try got through, log in with the password you used then.`);
    expect(ctx.player).toBeNull();
  });

  it.each([["no answer", noAnswer()], ["a 500", refusal(500)], ["a 429", refusal(429)]])("when the log-in gets %s, says the account may exist", async (_, failure) => {
    engine.loginPlayer.mockRejectedValue(failure);
    const { ctx, error } = await lostThenTaken(noAnswer());
    expect(error.message).toBe(`${takenText} Your account may have been created. Try logging in.`);
    expect(ctx.player).toBeNull();
  });

  it.each([
    ["the username differs", noAnswer(), taken(), { ...form, userName: "other" }],
    ["the email differs", noAnswer(), taken(), { ...form, email: "other@example.com" }],
    ["the first try was definitely refused", refusal(400, "Password too short."), taken(), form],
    ["the second try is refused for something else", noAnswer(), refusal(400, "Password too short."), form],
    ["the second try is not a 400", noAnswer(), refusal(409, takenText), form],
  ])("tries no log-in when %s", async (_, first, second, payload) => {
    engine.registerPlayer.mockRejectedValueOnce(first).mockRejectedValueOnce(second);
    const { ctx } = setup();
    await attempt(ctx);
    expect(await attempt(ctx, payload)).toBe(second);
    expect(engine.loginPlayer).not.toHaveBeenCalled();
  });

  it("tries no log-in for a name that is taken with no lost try before it", async () => {
    engine.registerPlayer.mockRejectedValue(taken());
    const { ctx } = setup();
    expect((await attempt(ctx)).message).toBe(takenText);
    expect(engine.loginPlayer).not.toHaveBeenCalled();
  });
});

describe("a top-up still unanswered warns before a reload and on Log out (#256)", () => {
  const event = (mark) => Object.assign(new Event("beforeunload", { cancelable: true }), mark);
  const warns = (mark) => { const e = event(mark); window.dispatchEvent(e); return e.defaultPrevented; };
  const both = () => [warns(), warns({ autoReload: true })]; // the browser's own leave, and lazyReload's question
  const submit = (ctx) => act(async () => { ctx.topUp("dummy-code-123"); });
  const NOTE = "A top-up is still being sent and may not go through.";

  it.each([
    ["paid", (gate) => gate.resolve({ credits: 10000 })],
    ["refused", (gate) => gate.reject(refusal(400))],
    ["locked out", (gate) => gate.reject(refusal(429))],
  ])("until it is %s", async (_, end) => {
    const { ctx } = await signedIn();
    const gate = deferred();
    engine.topUp.mockReturnValue(gate.promise);
    expect([ctx.hasUnpaidTopUp(), ...both()]).toEqual([false, false, false]);
    await submit(ctx);
    expect([ctx.hasUnpaidTopUp(), ...both()]).toEqual([true, true, true]);
    await act(async () => { end(gate); });
    await settleQueue();
    expect([ctx.hasUnpaidTopUp(), ...both()]).toEqual([false, false, false]);
  });

  it("still warns once a payout ahead of it is answered", async () => {
    const { ctx } = await signedIn();
    const [settle, topUp] = [deferred(), deferred()];
    engine.settleRound.mockReturnValue(settle.promise);
    engine.topUp.mockReturnValue(topUp.promise);
    act(() => ctx.applyCreditEvent({ seq: 1, kind: "settle", amount: 25 }, vi.fn()));
    await submit(ctx);
    await act(async () => { settle.resolve({ credits: 1025 }); });
    await settleQueue();
    expect([ctx.hasUnpaidPayout(), ...both()]).toEqual([false, true, true]);
  });

  it("not after Log out; the old one's answer leaves the next sign-in's own top-up warned about", async () => {
    const { ctx } = await signedIn();
    const [first, second] = [deferred(), deferred()];
    engine.topUp.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    await submit(ctx);
    act(() => ctx.logout());
    expect([ctx.hasUnpaidTopUp(), ...both()]).toEqual([false, false, false]);
    await act(async () => { await ctx.login({}); });
    expect([ctx.hasUnpaidTopUp(), ...both()]).toEqual([false, false, false]);
    await submit(ctx); // waits behind the first
    await act(async () => { first.resolve({ credits: 10000 }); });
    await settleQueue();
    expect([ctx.hasUnpaidTopUp(), ...both()]).toEqual([true, true, true]);
    await act(async () => { second.resolve({ credits: 10000 }); });
    await settleQueue();
    expect([ctx.hasUnpaidTopUp(), ...both()]).toEqual([false, false, false]);
  });

  it("is said by the Log out confirm only while it is out", async () => {
    const ctx = {};
    const Probe = () => { Object.assign(ctx, usePlayer()); return null; };
    render(
      <MemoryRouter>
        <PlayerProvider>
          <GameActionsContext.Provider value={{ getPhase: () => "", resetGame: vi.fn() }}>
            <GameStateContext.Provider value={{ phase: GamePhases.NONE }}><Probe /><NavButtons /></GameStateContext.Provider>
          </GameActionsContext.Provider>
        </PlayerProvider>
      </MemoryRouter>,
    );
    await act(async () => { await ctx.login({}); });
    const open = () => fireEvent.click(screen.getByRole("button", { name: "Nav Log out" }));
    const dialog = () => screen.getByRole("dialog", { name: "Log out?" });
    const words = () => document.getElementById(dialog().getAttribute("aria-describedby")).textContent;
    const press = (name) => fireEvent.click(within(dialog()).getByRole("button", { name }));
    const stays = "Your balance stays on your account.";

    open();
    expect(words()).toBe(stays);
    expect(document.body.textContent).not.toContain("top-up");
    press("Stay logged in");

    const gate = deferred();
    engine.topUp.mockReturnValue(gate.promise);
    await submit(ctx);
    open();
    expect(words()).toBe(`${stays} ${NOTE}`);
    await act(async () => { gate.resolve({ credits: 10000 }); });
    await settleQueue();
    expect(words()).toBe(stays); // the open dialog follows the answer
    press("Stay logged in");

    engine.topUp.mockReturnValue(deferred().promise);
    await submit(ctx);
    open();
    press("Log out");
    await act(async () => { await ctx.login({}); });
    open();
    expect(words()).toBe(stays);
  });
});
