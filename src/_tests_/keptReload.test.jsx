import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, screen, fireEvent, within } from "@testing-library/react";
import { server, resetServer, setup, flush, tick, release, guarded, settles, alice, fakeFetch, noMore, OUT, OWED, REFUSED } from "./ledgerHarness";
import { GamePhases } from "../utils/constants/gamePhases";
import { stackedShoe } from "../utils/_tests_/stackedShoe";

// blackjack#260: a kept payout survives a page reload (L1), a re-send the server keeps failing stops holding up later bets (L4), the hidden
// top-up reads the server's balance first (L6, L20), and a sign-in does not wait behind the last one's calls (L21). Real providers, fake fetch.
const shoes = vi.hoisted(() => ({ next: null }));
vi.mock("../utils/cards", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createShoe: (...args) => (shoes.next ? [...shoes.next] : actual.createShoe(...args)) };
});

const DAY = 24 * 60 * 60 * 1000;
const who = (name) => JSON.stringify([name, `${name}@t.test`]);
const stored = () => JSON.parse(sessionStorage.getItem("bj.owed"));
const jobs = (name = "alice") => stored()?.[who(name)] ?? [];
const kinds = (list) => list.map((r) => [r.kind, r.amount ?? r.payout]);
const raws = (list) => list.map((r) => r.raw);

// The page is gone and loaded again: nothing of the old page runs on (its retry waits and unanswered requests die with it), the
// tab's sessionStorage stays. With a token still stored the new page restores the session by itself.
function unload(ctx) {
  const now = Date.now();
  ctx.unmount();
  vi.clearAllTimers(); // it also rewinds the fake clock
  vi.setSystemTime(now);
  server.waiting.length = 0;
}
async function reload(ctx, options) {
  unload(ctx);
  const next = await setup({ ...options, signIn: false });
  await tick();
  return next;
}
const signedOutReload = (ctx) => {
  sessionStorage.removeItem("bj.token");
  return reload(ctx);
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fakeFetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  sessionStorage.clear();
  shoes.next = null;
  resetServer();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("L1: what is stored in sessionStorage (#260)", () => {
  it("a settle on the wire is stored while still signed in, exactly as sent, and gone once answered", async () => {
    const ctx = await setup();
    await ctx.bet();
    expect(stored()).toBeNull(); // a hand in play
    server.faults.settle.push("hold");
    await ctx.settle();

    const sent = JSON.parse(settles()[0].raw);
    expect(jobs()).toEqual([{ kind: "settle", amount: 20, requestId: sent.requestId, roundId: sent.roundId, round: sent.round, at: Date.now() }]);
    await release();
    expect(sessionStorage.getItem("bj.owed")).toBeNull();
  });

  it("the unanswered opening bet, double and settle are stored in order, each with its own id, and no credential", async () => {
    const ctx = await setup();
    server.faults.bet.push("down");
    await ctx.bet();
    await ctx.bet(10, false);
    await ctx.settle(40);

    const list = jobs();
    expect(list.map((j) => [j.kind, j.amount, j.newRound])).toEqual([["bet", 10, true], ["bet", 10, false], ["settle", 40, undefined]]);
    expect(new Set(list.map((j) => j.requestId)).size).toBe(3);
    expect(new Set(list.map((j) => j.roundId)).size).toBe(1);
    const allowed = ["kind", "amount", "requestId", "roundId", "newRound", "round", "at"];
    expect(list.flatMap((j) => Object.keys(j)).filter((key) => !allowed.includes(key))).toEqual([]);
    expect(Object.keys(stored())).toEqual([who("alice")]);
  });

  it("neither a top-up, its code, nor the password is ever stored, and a reload does not send the top-up again", async () => {
    let ctx = await setup();
    server.faults.topup.push("hold");
    act(() => { ctx.player.topUp("dummy-code-123"); });
    await flush();
    expect(guarded()).toBe(true);
    expect(stored()).toBeNull();
    await ctx.owe(); // a round queued behind the top-up
    expect(jobs().map((j) => j.kind)).toEqual(["bet", "settle"]); // stored; the top-up ahead of them is not
    expect(JSON.stringify({ ...sessionStorage })).not.toMatch(/dummy/);

    ctx = await reload(ctx);
    expect(server.sent.filter((r) => r.kind === "topup")).toHaveLength(1);
  });

  it("a hand in play (no settle) is not stored: nothing warns for it, and a reload sends nothing", async () => {
    let ctx = await setup();
    server.faults.bet.push("down");
    await ctx.bet();
    expect([stored(), guarded()]).toEqual([null, false]);

    ctx = await reload(ctx);
    expect([ctx.player.player.userName, server.sent.length, guarded()]).toEqual(["alice", 1, false]);
  });
});

describe("L1: after a reload the same player sends them again, once (#260)", () => {
  it.each([["never reached the server", "down"], ["was applied but its answer lost", "lost"]])("the session restore re-sends a settle that %s: the very same body, applied once", async (_, fault) => {
    let ctx = await setup();
    await ctx.bet();
    server.faults.settle.push(fault);
    await ctx.settle();

    ctx = await reload(ctx);

    expect(settles()).toHaveLength(2);
    expect(settles()[1].raw).toBe(settles()[0].raw); // same requestId, roundId, payout and round summary
    expect([alice().balance, alice().stakes.size, ctx.player.player.credits]).toEqual([1010, 0, 1010]);
    expect([stored(), guarded()]).toEqual([null, false]);
    await noMore(ctx);
  });

  it("bets (amount, newRound) and settle go in order, before a bet of the new page", async () => {
    let ctx = await setup();
    server.faults.bet.push("lost"); // the opening bet was taken; nothing came back
    await ctx.bet();
    await ctx.bet(10, false);
    await ctx.settle(40);
    expect(server.sent).toHaveLength(1);
    const before = jobs();

    unload(ctx);
    ctx = await setup({ signIn: false });
    await ctx.bet(5); // at once, with no retry wait let through
    await tick();

    const after = server.sent.slice(1);
    expect(kinds(after)).toEqual([["bet", 10], ["bet", 10], ["settle", 40], ["bet", 5]]);
    expect(after[0].raw).toBe(server.sent[0].raw);
    expect(after.slice(0, 3).map((r) => [r.requestId, r.roundId, r.newRound])).toEqual(before.map((j) => [j.requestId, j.roundId, j.newRound]));
    expect([alice().balance, ctx.player.player.credits]).toEqual([1015, 1015]); // 1000 - 10 - 10 + 40 - 5: the first bet once
  });

  it("a lost round's settle of 0 is sent too", async () => {
    let ctx = await setup();
    await ctx.bet();
    server.faults.settle.push("down");
    await ctx.settle(0);
    expect(guarded()).toBe(false); // nothing owed while the page lives on and can still send it

    ctx = await reload(ctx);
    expect(settles().map((r) => r.payout)).toEqual([0, 0]);
    expect([alice().stakes.size, ctx.player.player.credits, stored()]).toEqual([0, 990, null]);
  });

  it("signed out over the reload: the page warns, another player gets nothing, and signing in by hand sends it once", async () => {
    let ctx = await setup();
    await ctx.owe();
    ctx = await signedOutReload(ctx);
    expect([ctx.player.player, settles().length, guarded()]).toEqual([null, 1, true]);

    await ctx.login("bob");
    await tick();
    expect(server.sent.filter((r) => r.who === "bob")).toEqual([]);
    expect([ctx.player.player.credits, ctx.player.hasUnpaidPayout(), jobs().length]).toEqual([500, false, 1]);
    await ctx.logOut();

    await ctx.login();
    await tick();
    expect(raws(settles())).toEqual([settles()[0].raw, settles()[0].raw]);
    expect([alice().balance, ctx.player.player.credits, guarded(), stored()]).toEqual([1010, 1010, false, null]);
  });

  it.each([["email", { email: "other@t.test" }], ["user name", { userName: "alice2" }]])("an account with another %s after the reload gets nothing", async (_, change) => {
    let ctx = await setup();
    await ctx.owe();
    Object.assign(alice(), change);
    ctx = await reload(ctx);
    expect([settles().length, ctx.player.player.credits, jobs().length]).toEqual([1, 990, 1]);
  });

  it("a second reload while the re-send is unanswered keeps it", async () => {
    let ctx = await setup();
    await ctx.owe();
    server.faults.settle.push("down", "down");
    unload(ctx);
    ctx = await setup({ signIn: false });
    expect([settles().length, jobs().length]).toEqual([2, 1]);

    ctx = await reload(ctx); // the "down" left is this page's first try
    expect(settles().length).toBeGreaterThanOrEqual(3);
    expect(new Set(raws(settles())).size).toBe(1);
    expect([alice().balance, ctx.player.player.credits, stored()]).toEqual([1010, 1010, null]);
  });

  it("a re-send the server refuses is removed, told, and not tried after the next reload", async () => {
    let ctx = await setup({ board: true });
    await ctx.owe();
    server.faults.settle.push(400);
    ctx = await reload(ctx, { board: true });
    await ctx.go("/game");
    await tick();
    expect(screen.getByText(REFUSED)).toBeTruthy();
    expect([settles().length, stored(), guarded()]).toEqual([2, null, false]);

    ctx = await reload(ctx);
    expect(settles()).toHaveLength(2);
  });

  it("account deletion removes the stored entries", async () => {
    let ctx = await setup();
    await ctx.owe();
    await act(async () => { await ctx.player.deletePlayer("dummy"); });
    await flush();
    expect([stored(), guarded()]).toEqual([null, false]);
    ctx = await signedOutReload(ctx);
    await ctx.login();
    await tick();
    expect(settles()).toHaveLength(1);
  });

  it("a rename moves the stored entries to the new name and email, and the reload sends them for it", async () => {
    let ctx = await setup();
    await ctx.owe();
    server.faults.profile.push("apply"); // (an empty queue answers 401)
    await act(async () => { await ctx.player.updatePlayer({ userName: "alice2", email: "new@t.test" }); });
    await flush();
    const renamed = JSON.stringify(["alice2", "new@t.test"]);
    expect([Object.keys(stored()), stored()[renamed].length]).toEqual([[renamed], 1]);

    ctx = await reload(ctx);
    expect([ctx.player.player.userName, settles().length, alice().balance, stored()]).toEqual(["alice2", 2, 1010, null]);
  });

  it("a won round played through the game, reloaded before the payout is answered: paid once on a clean table", async () => {
    let ctx = await setup();
    shoes.next = stackedShoe(["10", "10", "9", "6", "K"]); // 19 against a 16 that busts
    await act(async () => { ctx.actions.resetGame(GamePhases.PRE_DEAL); });
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    await tick(1000);
    server.faults.settle.push("down");
    act(() => ctx.actions.stand(0));
    for (let i = 0; i < 20 && ctx.state.phase !== GamePhases.POST_ROUND; i++) await tick(1000);
    expect([jobs().map((j) => j.amount), jobs()[0].round.v]).toEqual([[20], 1]);

    shoes.next = null;
    ctx = await reload(ctx);
    expect(raws(settles())).toEqual([settles()[0].raw, settles()[0].raw]);
    expect([alice().balance, ctx.player.player.credits, stored()]).toEqual([1010, 1010, null]);
    expect(ctx.state).toMatchObject({ hands: [], payoutNotice: null, notice: null });
  });
});

describe("L1: 30 days, damaged data, storage blocked or full (#260)", () => {
  it.each([["just under 30 days", 30 * DAY - 60_000, 2], ["30 days", 30 * DAY, 1]])("reloaded after %s: sent %s", async (_, age, sends) => {
    let ctx = await setup();
    await ctx.owe();
    vi.setSystemTime(Date.now() + age);
    ctx = await reload(ctx);
    expect([settles().length, stored(), guarded()]).toEqual([sends, null, false]);
  });

  it("kept in memory for 30 days is dropped when it would be sent", async () => {
    const ctx = await setup();
    await ctx.owe();
    await ctx.logOut();
    vi.setSystemTime(Date.now() + 30 * DAY);
    await ctx.login();
    await tick();
    expect([settles().length, stored(), guarded(), ctx.player.hasUnpaidPayout()]).toEqual([1, null, false, false]);
  });

  it.each([
    ["not JSON", "{oops"],
    ["null", "null"],
    ["a number", "7"],
    ["a list", "[1,2]"],
    ["a player with no list", JSON.stringify({ [who("alice")]: 5 })],
    ["entries of the wrong shape", JSON.stringify({ [who("alice")]: [null, 3, { kind: "topup", amount: 1 }, { kind: "settle", amount: "20" }] })],
  ])("%s stored: the sign-in goes through and nothing is sent", async (_, text) => {
    sessionStorage.setItem("bj.owed", text);
    const ctx = await setup();
    await tick();
    expect([ctx.player.player.userName, server.sent, guarded()]).toEqual(["alice", [], false]);
  });

  it("storage full: nothing stale is left for a reload, and the calls are still sent from memory", async () => {
    let ctx = await setup();
    await ctx.owe(); // stored
    expect(jobs()).toHaveLength(1);
    const set = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function write(key, value) {
      if (key === "bj.owed") throw new DOMException("full", "QuotaExceededError");
      return set.call(this, key, value);
    });
    await ctx.bet(); // a second round, waiting behind the first
    await ctx.settle(0);
    expect(stored()).toBeNull(); // the older copy is gone, not left behind
    await ctx.logOut();
    await ctx.login();
    await tick();
    expect([alice().balance, ctx.player.player.credits, guarded()]).toEqual([1000, 1000, false]);

    const sent = server.sent.length;
    ctx = await reload(ctx);
    expect(server.sent).toHaveLength(sent);
  });

  it("storage blocked altogether: signing in, playing, signing out and in again all work, from memory", async () => {
    const blocked = () => { throw new DOMException("blocked", "SecurityError"); };
    for (const method of ["getItem", "setItem", "removeItem"]) vi.spyOn(Storage.prototype, method).mockImplementation(blocked);
    const ctx = await setup();
    await ctx.owe();
    await ctx.logOut();
    await ctx.login();
    await tick();
    expect([alice().balance, ctx.player.player.credits, settles().length, guarded()]).toEqual([1010, 1010, 2, false]);
  });
});

// A $20 payout owed, re-sent by the next sign-in into `faults` (the sign-out's own retry wait is let pass first).
async function resend(faults, options) {
  const ctx = await setup(options);
  await ctx.owe();
  await ctx.logOut();
  await tick(1000);
  Object.entries(faults).forEach(([kind, list]) => server.faults[kind].push(...list));
  await ctx.login();
  return ctx;
}
const times = (n, fault) => Array(n).fill(fault);
// Tries at 0, 1, 3, 7, 15 and 23 s still count as trying; the one at 31 s is past 30 s of errors.
async function untilGivenUp() {
  await tick(23_000);
  await tick(8000);
}
async function signInAgain(ctx) {
  await ctx.logOut();
  await ctx.login();
  await tick();
}

describe("L4: a re-send the server keeps answering with an error gives way (#260)", () => {
  it.each([500, 503, 408, 429])("%i for 30 s: kept again, Reconnecting gone, warning on, later bets go out, and the next sign-in pays it once", async (status) => {
    const ctx = await resend({ settle: times(7, status) });
    await tick(23_000);
    expect([settles().length, ctx.player.reconnecting]).toEqual([7, true]); // not given up early
    await tick(8000);

    expect([settles().length, ctx.player.reconnecting, ctx.player.hasUnpaidPayout(), guarded()]).toEqual([8, false, true, true]);
    expect(jobs().map((j) => j.amount)).toEqual([20]);
    await tick(5 * 60_000);
    expect(settles()).toHaveLength(8); // not tried again in this sign-in

    await ctx.bet(5);
    expect(server.sent.at(-1)).toMatchObject({ kind: "bet", amount: 5 });

    await signInAgain(ctx);
    expect(new Set(raws(settles())).size).toBe(1);
    expect([alice().balance, ctx.player.player.credits, guarded(), stored()]).toEqual([1005, 1005, false, null]); // the $5 hand in play stays lost
    await noMore(ctx);
  });

  it("the same when it is the balance read after the call that fails", async () => {
    const ctx = await resend({ me: [undefined, ...times(7, 503)] });
    await untilGivenUp();
    expect([ctx.player.reconnecting, ctx.player.hasUnpaidPayout(), jobs().length, guarded()]).toEqual([false, false, 0, false]); // it had its yes: nothing is kept
    const sent = settles().length; // the original and the tries of the pair, all one request
    await signInAgain(ctx);
    expect([settles().length, new Set(raws(settles())).size]).toEqual([sent, 1]); // nothing goes again
    expect([alice().balance, ctx.player.player.credits, guarded()]).toEqual([1010, 1010, false]);
  });

  it("a yes whose balance read fails: not owed at once, the read tried as long as before, and a later ledger answer corrects the balance", async () => {
    const ctx = await setup();
    await ctx.owe();
    await ctx.logOut();
    await tick(1000);
    server.faults.me.push(undefined, ...times(20, 503)); // the sign-in's own read, then the re-send's
    await ctx.login();
    expect([ctx.player.reconnecting, ctx.player.hasUnpaidPayout(), guarded(), stored()]).toEqual([true, false, false, null]);
    await tick(23_000);
    expect([20 - server.faults.me.length, ctx.player.reconnecting]).toEqual([6, true]); // not given up early
    await tick(8000);
    expect([20 - server.faults.me.length, ctx.player.reconnecting, guarded(), stored()]).toEqual([7, false, false, null]);
    await tick(5 * 60_000);
    expect(server.faults.me).toHaveLength(13); // not tried again

    await ctx.bet(5);
    expect([ctx.player.player.credits, alice().balance]).toEqual([1005, 1005]);
  });

  it("a 401 while only the balance read is missing: no payout is called owed", async () => {
    const ctx = await resend({ me: [undefined, ...times(3, 503)] });
    await ctx.revoke();
    expect([ctx.player.notice, guarded()]).toEqual(["You were signed out.", false]);
  });

  it("the bet's yes with its balance read failing leaves only the settle kept, and it goes alone", async () => {
    const ctx = await setup();
    server.faults.bet.push("down");
    await ctx.bet();
    await ctx.settle(20);
    await ctx.logOut();
    await tick(1000);
    server.faults.me.push(undefined, ...times(7, 503));
    await ctx.login();
    await untilGivenUp();
    expect([jobs().map((j) => j.kind), ctx.player.hasUnpaidPayout(), guarded(), settles().length]).toEqual([["settle"], true, true, 0]); // its round waits, but not the bet it had a yes for
    const bets = server.sent.filter((r) => r.kind === "bet").length;
    await signInAgain(ctx);
    expect([server.sent.filter((r) => r.kind === "bet").length, settles().length, ctx.player.player.credits, guarded()]).toEqual([bets, 1, 1010, false]);
  });

  it("a bet that gives up takes its settle with it: the settle is never sent first, and both go in order later", async () => {
    const ctx = await setup();
    server.faults.bet.push("down");
    await ctx.bet();
    await ctx.settle(20);
    await ctx.logOut();
    await tick(1000);
    server.faults.bet.push(...times(7, 503));
    await ctx.login();
    await untilGivenUp();

    expect([settles().length, jobs().map((j) => j.kind), ctx.player.hasUnpaidPayout()]).toEqual([0, ["bet", "settle"], true]);
    const sent = server.sent.length;
    await signInAgain(ctx);
    expect(kinds(server.sent.slice(sent))).toEqual([["bet", 10], ["settle", 20]]);
    expect([alice().balance, ctx.player.player.credits, guarded()]).toEqual([1010, 1010, false]);
  });

  it("the given-up payout is sent again after a reload", async () => {
    let ctx = await resend({ settle: times(7, 503) });
    await untilGivenUp();
    ctx = await reload(ctx);
    expect([settles().length, alice().balance, ctx.player.player.credits, stored()]).toEqual([9, 1010, 1010, null]);
  });

  it("no answer at all never gives up: the bet behind it waits", async () => {
    const ctx = await resend({ settle: times(40, "down") });
    await ctx.bet(5);
    await tick(4 * 60_000);
    expect([ctx.player.reconnecting, server.sent.some((r) => r.kind === "bet" && r.amount === 5)]).toEqual([true, false]);
    expect(settles().length).toBeGreaterThan(20);
    await tick(5 * 60_000);
    expect([alice().balance, ctx.player.player.credits, ctx.player.reconnecting, guarded()]).toEqual([1005, 1005, false, false]);
  });

  it("no answer starts the 30 s again", async () => {
    const ctx = await resend({ settle: [...times(5, 503), "down", ...times(5, 503)] }); // tries at 0..15, 23 (none), 31..63
    await tick(23_000);
    await tick(8000);
    await tick(24_000); // 55 s: 24 s since the errors began again
    expect([ctx.player.reconnecting, settles().length]).toEqual([true, 11]);
    await tick(8000);
    expect([ctx.player.reconnecting, settles().length, jobs().length]).toEqual([false, 12, 1]);
  });

  it("a live payout retries for ever, whatever the server answers", async () => {
    const ctx = await setup();
    await ctx.bet();
    server.faults.settle.push(...times(40, 503));
    await ctx.settle();
    await tick(4 * 60_000);
    expect([ctx.player.reconnecting, settles().length > 20, ctx.player.hasUnpaidPayout()]).toEqual([true, true, true]);
    await tick(5 * 60_000);
    expect([settles().length, alice().balance, ctx.player.player.credits, ctx.player.reconnecting]).toEqual([41, 1010, 1010, false]);
  });

  it("a given-up payout is still named by Log out and by a 401", async () => {
    const ctx = await resend({ settle: times(7, 503) }, { board: true });
    await untilGivenUp();
    await ctx.go("/game");
    const press = async (name, scope = screen) => { fireEvent.click(scope.getByRole("button", { name })); await flush(); };
    await press("Menu");
    await press("Log out");
    const dialog = screen.getByRole("dialog", { name: "Log out?" });
    expect(dialog.textContent).toContain("A payout is still being sent. It will be sent when you sign in again, if you don't close this tab first.");
    await press("Stay logged in", within(dialog));

    await ctx.revoke();
    expect(ctx.player.notice).toBe(OUT + OWED);
  });

  it("two kept rounds that both give up are both kept, in order", async () => {
    const ctx = await setup();
    await ctx.owe();
    await ctx.bet(); // a second round, waiting behind the first
    await ctx.settle(20);
    await ctx.logOut();
    await tick(1000);
    server.faults.settle.push(...times(14, 503));
    await ctx.login();
    await untilGivenUp(); // the first round
    await untilGivenUp(); // then the second round's settle
    expect([ctx.player.reconnecting, ctx.player.hasUnpaidPayout()]).toEqual([false, true]);
    expect(jobs().map((j) => j.requestId)).toEqual([...new Set(settles().map((r) => r.requestId))]); // both payouts, the older first; the bet was taken
    await signInAgain(ctx);
    expect([alice().balance, alice().stakes.size, ctx.player.player.credits, guarded()]).toEqual([1020, 0, 1020, false]);
  });

  it("a later sign-out adds to what was given up, never replaces it", async () => {
    const ctx = await resend({ settle: times(7, 503) });
    await untilGivenUp();
    await ctx.owe(); // a second round: $20 more owed
    await ctx.logOut();
    expect(jobs().map((j) => j.requestId)).toEqual([settles()[0].requestId, settles().at(-1).requestId]);

    await ctx.login();
    await tick();
    expect([alice().balance, ctx.player.player.credits, guarded(), stored()]).toEqual([1020, 1020, false, null]);
    await noMore(ctx);
  });
});

// L6, L20: the real table, with the server's balance moved by "another tab".
describe("L6/L20: the hidden top-up goes by the server's balance (#260)", () => {
  const prompt = () => screen.queryByRole("dialog", { name: "Enter code" });
  const tapBalance = async () => {
    for (let i = 0; i < 7; i++) fireEvent.click(document.querySelector(".bal-lbl"));
    await flush();
  };
  const chip = async (ctx, amount = 10) => { act(() => { ctx.actions.addBet(amount); }); await flush(); };
  async function table(start = 50) {
    alice().balance = start;
    return setup({ board: true });
  }

  it("100 or more there: no prompt, and the shown balance is corrected, the chip in the circle taken off", async () => {
    const ctx = await table();
    await chip(ctx);
    alice().balance = 500;
    await tapBalance();
    expect([prompt(), ctx.player.player.credits, ctx.state.betCircle]).toEqual([null, 490, 10]);
  });

  it("still under 100 there: the prompt opens over the corrected balance", async () => {
    const ctx = await table();
    await chip(ctx);
    alice().balance = 70;
    await tapBalance();
    expect([prompt() !== null, ctx.player.player.credits]).toEqual([true, 60]);
  });

  it.each([["no answer", "down"], ["a 500", 500]])("the read gets %s: nothing opens, nothing is said, nothing changes", async (_, fault) => {
    const ctx = await table();
    server.faults.me.push(fault);
    await tapBalance();
    expect([prompt(), screen.queryByRole("alert"), ctx.player.player.credits, ctx.player.reconnecting]).toEqual([null, null, 50, false]);
    await tapBalance();
    expect(prompt()).not.toBeNull(); // and the next try asks again
  });

  it("chips put down while it is read stay taken off", async () => {
    const ctx = await table();
    server.faults.me.push("late");
    await tapBalance();
    await chip(ctx);
    await release();
    expect([ctx.player.player.credits, ctx.state.betCircle]).toEqual([40, 10]);
  });

  it("a ledger call queued since the read began: the old answer corrects nothing and opens nothing", async () => {
    const ctx = await table();
    server.faults.me.push("late"); // answered with 50, delivered after the bet
    await tapBalance();
    await ctx.bet(5);
    await release();
    expect([ctx.player.player.credits, prompt()]).toEqual([45, null]);
  });

  it("a sign-out since the read began: the next player's balance is left alone", async () => {
    const ctx = await table();
    server.faults.me.push("late");
    await tapBalance();
    await ctx.logOut();
    await ctx.login("bob");
    await release();
    expect([ctx.player.player.userName, ctx.player.player.credits, prompt()]).toEqual(["bob", 500, null]);
  });
});

describe("L21: a sign-in does not wait behind the last one's calls (#260)", () => {
  it("the new sign-in's bet goes out while the old one's is still unanswered", async () => {
    const ctx = await setup();
    server.faults.bet.push("hold");
    await ctx.bet();
    await ctx.logOut();
    await ctx.login("bob");
    await ctx.bet(5);
    expect(server.sent.map((r) => r.who)).toEqual(["alice", "bob"]);
    expect([server.accounts.bob.balance, ctx.player.player.credits]).toEqual([495, 495]);
  });

  it.each([["applied", "apply"], ["refused", 400], ["failed 503", 503], ["unanswered", "down"]])("the old calls %s after it: no effect on the next player", async (_, how) => {
    const ctx = await setup();
    server.faults.bet.push("hold");
    await ctx.bet();
    await ctx.bet(10, false); // queued, unsent
    let topUp;
    act(() => { topUp = ctx.player.topUp("dummy-code-123"); });
    await flush();
    await ctx.logOut();
    await ctx.login("bob");
    server.faults.bet.push("hold");
    await ctx.bet(5); // bob's own, unanswered
    expect(server.sent).toHaveLength(2);

    await release(how); // alice's
    await tick(1000);
    expect(server.sent.map((r) => r.who)).toEqual(["alice", "bob"]); // her queued bet and top-up are never sent
    expect([ctx.player.player.credits, ctx.player.reconnecting, ctx.player.hasUnpaidTopUp(), ctx.player.hasUnpaidPayout()]).toEqual([495, false, false, false]);
    expect(ctx.player.hasUnpaidPayout(true)).toBe(true); // bob's bet
    await expect(topUp).resolves.toMatchObject({ ok: false });

    await release();
    await tick();
    expect([ctx.player.player.credits, ctx.player.hasUnpaidPayout(true), guarded()]).toEqual([495, false, false]);
  });

  it("an old opening bet refused late does not drop the new round's double", async () => {
    const ctx = await setup();
    server.faults.bet.push("hold");
    await ctx.bet();
    await ctx.logOut();
    await ctx.login();
    await ctx.bet();
    await release(400);
    await ctx.bet(10, false);
    expect(server.sent.map((r) => r.amount)).toEqual([10, 10, 10]);
    expect([alice().balance, ctx.player.player.credits]).toEqual([980, 980]);
  });

  it.each([["applies it first", []], ["answers 409 while the old copy is in flight", [409, 409]]])("a kept payout re-sent while the old copy is still out, when the server %s: paid once", async (_, clashes) => {
    const ctx = await setup();
    await ctx.bet();
    server.faults.settle.push("hold", ...clashes);
    await ctx.settle();
    await ctx.logOut();
    await ctx.login();
    expect(settles()).toHaveLength(2); // at once
    await tick(1000);
    await tick(2000);
    await release(); // the old copy arrives: a replay

    expect(new Set(raws(settles())).size).toBe(1);
    expect([alice().balance, ctx.player.player.credits, ctx.state.payoutNotice, ctx.player.refusedResend, guarded(), stored()]).toEqual([1010, 1010, null, null, false, null]);
  });

  it("the old copy reaching the server only after the re-send is a replay: paid once", async () => {
    const ctx = await setup();
    await ctx.bet();
    server.faults.settle.push("hold");
    await ctx.settle();
    await ctx.logOut();
    await ctx.login();
    await release();
    expect([settles().length, alice().balance, ctx.player.player.credits]).toEqual([2, 1010, 1010]);
  });
});
