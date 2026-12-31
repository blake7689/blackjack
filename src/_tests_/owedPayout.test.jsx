import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { StrictMode } from "react";
import { render, act, screen, fireEvent, within } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useNavigate } from "react-router-dom";
import { PlayerProvider } from "../providers/PlayerProvider";
import { GameProvider } from "../providers/GameProvider";
import { usePlayer } from "../hooks/usePlayer";
import { useGameState, useGameActions } from "../hooks/useGame";
import GameBoard from "../components/GameBoard/GameBoard";
import { GamePhases } from "../utils/constants/gamePhases";
import { gameReducer, initialGameState } from "../utils/gameReducer";
import { playRound, stackedShoe } from "../utils/_tests_/stackedShoe";
import { renderUI } from "./testUtils";

// #256 C1: a payout still owed at a sign-out is kept in memory and sent after the same player signs in again. Real PlayerProvider, GameProvider,
// playerEngine and api.js (so the real 401 handler); only fetch is fake. The fake ledger applies a requestId once and replays its answer.
const shoes = vi.hoisted(() => ({ next: null }));
vi.mock("../utils/cards", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createShoe: (...args) => (shoes.next ? [...shoes.next] : actual.createShoe(...args)) };
});

const OUT = "You were signed out.";
const OWED = " A payout is still owed. It will be sent when you sign in again, if you don't reload or close this page first.";
const IN_PLAY = " A round in play may not have been paid.";
const REFUSED = "The server refused your $20 payout; it was not paid.";

let server;
const reply = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body ?? {}) });
const newAccount = (name, balance) => ({ userName: name, email: `${name}@t.test`, balance, applied: new Map(), stakes: new Map() });

function ledger(account, path, sent) {
  const seen = account.applied.get(sent.requestId);
  if (seen) return reply(200, seen); // replayed: the balance of its own time
  if (path === "bet") {
    account.balance -= sent.amount;
    account.stakes.set(sent.roundId, (account.stakes.get(sent.roundId) ?? 0) + sent.amount);
  } else if (path === "settle") {
    if (!account.stakes.delete(sent.roundId)) return reply(400, { message: "No open round to settle." });
    account.balance += sent.payout;
  } else if (path === "topup") account.balance += 10000;
  const answer = { credits: account.balance, openStake: 0 };
  account.applied.set(sent.requestId, answer);
  return reply(200, answer);
}

// A queued fault: "down" = no answer, nothing applied; "lost" = applied, the answer never arrives; "hold" = waits for release("apply" | "down" |
// a status); "late" = answered at once, delivered on release(); a number = that status; none = answered.
async function faulted(fault, apply) {
  if (fault === "down") throw new TypeError("Failed to fetch");
  if (typeof fault === "number") return reply(fault, { message: "refused" });
  if (fault === "hold") {
    const how = await new Promise((resolve) => server.waiting.push(resolve));
    return faulted(how === "apply" ? undefined : how, apply);
  }
  const answer = apply();
  if (fault === "late") await new Promise((resolve) => server.waiting.push(resolve));
  if (fault === "lost") throw new DOMException("timed out", "TimeoutError");
  return answer;
}

// The API's profile write: the account answers to its new name and email from then on.
function rename(account, { userName, email }) {
  Object.assign(account, { userName, email });
  server.accounts[userName] = account;
  return { userName, email, credits: account.balance };
}

async function fakeFetch(url, { method, headers, body }) {
  const path = url.match(/\/(auth|player|ledger)\/.*$/)[0];
  const sent = body === undefined ? undefined : JSON.parse(body);
  const who = headers.Authorization?.slice("Bearer ".length);
  const account = server.accounts[who];
  switch (`${method} ${path}`) {
    case "POST /auth/login":
      return server.refuseLogin ? reply(500, { message: "unavailable" }) : reply(200, { accessToken: sent.usernameOrEmail });
    case "GET /player/me":
      return faulted(server.faults.me.shift(), () => reply(200, { userName: account.userName, email: account.email, credits: account.balance }));
    case "GET /player/me/settings":
      return faulted(server.faults.settings.shift(), () => reply(200, {}));
    case "PUT /player/me/settings":
      return faulted(server.faults.save.shift(), () => reply(204, null));
    case "GET /player/me/strategies":
    case "GET /player/me/betting-strategies":
      return reply(200, []);
    case "PUT /player/me": // with no queued fault: the session was revoked
      return faulted(server.faults.profile.shift() ?? 401, () => reply(200, rename(account, sent)));
    case "PUT /player/me/password":
      return faulted(server.faults.password.shift(), () => reply(204, null));
    case "DELETE /player/me":
      return faulted(server.faults.delete.shift(), () => reply(204, null));
    case "POST /ledger/bet":
    case "POST /ledger/settle":
    case "POST /ledger/topup": {
      const kind = path.slice("/ledger/".length);
      server.sent.push({ kind, who, raw: body, ...sent });
      return faulted(server.faults[kind].shift(), () => ledger(account, kind, sent));
    }
    default:
      throw new Error(`no fake for ${method} ${path}`);
  }
}

const flush = () => act(async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); });
// Past every retry wait.
const tick = async (ms = 10_000) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); };
const release = async (how = "apply") => { await act(async () => { server.waiting.shift()(how); }); await flush(); };
const guarded = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
const settles = () => server.sent.filter((r) => r.kind === "settle");
const alice = () => server.accounts.alice;

// `board`: the real table at /game, so what the player reads can be asked for.
async function setup({ board = false } = {}) {
  const ctx = { shown: [], seq: 0 };
  function Probe() {
    ctx.player = usePlayer();
    ctx.state = useGameState();
    ctx.actions = useGameActions();
    ctx.navigate = useNavigate();
    if (ctx.player.player) ctx.shown.push(ctx.player.player.credits); // every balance any render showed
    return null;
  }
  const view = render(<StrictMode><MemoryRouter initialEntries={["/login"]}><PlayerProvider><GameProvider><Probe />{board && <Routes><Route path="/game" element={<GameBoard />} /><Route path="*" element={null} /></Routes>}</GameProvider></PlayerProvider></MemoryRouter></StrictMode>);
  ctx.unmount = view.unmount;
  ctx.go = async (to) => { act(() => { ctx.navigate(to); }); await flush(); };
  ctx.login = async (name = "alice") => { await act(async () => { await ctx.player.login({ usernameOrEmail: name, password: "dummy" }); }); await flush(); };
  // Credit events straight into the provider, as the game would make them, so each sequence is exact.
  const apply = async (event) => { act(() => ctx.player.applyCreditEvent({ seq: ++ctx.seq, ...event }, () => {})); await flush(); };
  ctx.bet = (amount = 10, newRound = true) => apply({ kind: "bet", amount, newRound, alreadyDeducted: false, handTag: newRound ? null : 1 });
  ctx.settle = (amount = 20) => apply({ kind: "settle", amount, round: { v: 1, shoeSeq: 3, detail: {} } });
  ctx.logOut = async () => { act(() => { ctx.actions.resetGame(); ctx.player.logout(); }); await flush(); }; // what useNavActions' Log out does
  ctx.revoke = async () => { await act(async () => { await ctx.player.updatePlayer({ userName: "x" }); }); await flush(); }; // a signed-in request gets 401
  await ctx.login();
  // A round whose $20 payout got no answer: $990 on the server.
  ctx.owe = async () => { await ctx.bet(); server.faults.settle.push("down"); await ctx.settle(); };
  return ctx;
}

const SIGN_OUTS = {
  "a 401": (ctx) => ctx.revoke(),
  "Log out": (ctx) => ctx.logOut(),
  "a password change whose re-sign-in fails": async (ctx) => {
    server.refuseLogin = true;
    await act(async () => { await ctx.player.changePassword("dummy-old", "dummy-new"); });
    server.refuseLogin = false;
    await flush();
  },
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fakeFetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  sessionStorage.clear();
  shoes.next = null;
  server = {
    accounts: { alice: newAccount("alice", 1000), bob: newAccount("bob", 500) },
    sent: [], waiting: [], refuseLogin: false, faults: { bet: [], settle: [], topup: [], delete: [], me: [], settings: [], profile: [], save: [], password: [] },
  };
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("a payout owed at a sign-out goes out after the same player signs in again (#256)", () => {
  it.each(Object.keys(SIGN_OUTS))("after %s: the very same request, once", async (name) => {
    const ctx = await setup();
    await ctx.owe();
    await SIGN_OUTS[name](ctx);
    await tick();
    expect([ctx.player.player, settles().length, ctx.player.hasUnpaidPayout(), guarded()]).toEqual([null, 1, false, true]); // nothing is sent signed out

    ctx.shown.length = 0;
    await ctx.login();
    await tick();

    expect(settles()).toHaveLength(2);
    expect(settles()[1].raw).toBe(settles()[0].raw); // same requestId, roundId, payout and round summary
    expect(JSON.parse(settles()[1].raw)).toMatchObject({ payout: 20, round: { shoeId: expect.stringMatching(/:3$/) } });
    expect([alice().balance, ctx.player.player.credits, guarded()]).toEqual([1010, 1010, false]);
    expect(ctx.shown.filter((c) => c !== 990 && c !== 1010)).toEqual([]);
  });

  it.each([["the server had applied it", true], ["and the balance moved elsewhere meanwhile", false]])("an answer lost although %s: the balance is /me's, never the replay's and never doubled", async (_, plain) => {
    const ctx = await setup();
    await ctx.bet();
    server.faults.settle.push("lost");
    await ctx.settle();
    expect(alice().balance).toBe(1010);
    await ctx.logOut();
    if (!plain) alice().balance += 500; // the replay still says 1010

    ctx.shown.length = 0;
    await ctx.login();
    await tick();

    const truth = plain ? 1010 : 1510;
    expect(settles().map((r) => r.requestId)).toEqual([settles()[0].requestId, settles()[0].requestId]);
    expect(alice().balance).toBe(truth);
    expect([...new Set(ctx.shown)]).toEqual([truth]);
  });

  it("the opening bet, the double and the settle all unanswered go in that order, before the new session's first bet", async () => {
    const ctx = await setup();
    server.faults.bet.push("down");
    await ctx.bet();
    await ctx.bet(10, false);
    await ctx.settle(40);
    expect(server.sent).toHaveLength(1); // the queue is serial: the rest wait behind the opening bet
    await ctx.logOut();

    await ctx.login();
    await ctx.bet(5); // at once, while the kept calls are still going out
    await tick();

    const after = server.sent.slice(1);
    expect(after.map((r) => [r.kind, r.amount ?? r.payout])).toEqual([["bet", 10], ["bet", 10], ["settle", 40], ["bet", 5]]);
    expect(after[0].raw).toBe(server.sent[0].raw);
    expect([after[1].roundId, after[2].roundId]).toEqual([after[0].roundId, after[0].roundId]);
    expect(after[3].roundId).not.toBe(after[0].roundId);
    expect([alice().balance, ctx.player.player.credits]).toEqual([1015, 1015]);
  });

  it("only a decided round's calls are kept: a round still in play queued behind the owed one is dropped", async () => {
    const ctx = await setup();
    await ctx.owe(); // round 1's payout is stuck
    await ctx.bet(); // round 2's opening bet waits behind it
    await ctx.logOut();

    await ctx.login();
    await tick();

    expect(server.sent.slice(2).map((r) => [r.kind, r.amount ?? r.payout])).toEqual([["settle", 20]]);
    expect([alice().balance, ctx.player.player.credits]).toEqual([1010, 1010]); // round 2's stake is not taken
  });

  it("a lost round queued behind the owed one is kept too: its bet and settle go after it, in order", async () => {
    const ctx = await setup();
    await ctx.owe();
    await ctx.bet();
    await ctx.settle(0);
    await ctx.logOut();

    await ctx.login();
    await tick();

    expect(server.sent.slice(2).map((r) => [r.kind, r.amount ?? r.payout])).toEqual([["settle", 20], ["bet", 10], ["settle", 0]]);
    expect([alice().balance, alice().stakes.size, ctx.player.player.credits, guarded()]).toEqual([1000, 0, 1000, false]);
    await noMore(ctx);
  });

  it("another player signs in instead: nothing is sent or shown for them, and the first player's return still sends it once", async () => {
    const ctx = await setup();
    await ctx.owe();
    await ctx.logOut();

    ctx.shown.length = 0;
    await ctx.login("bob");
    await tick();
    expect(server.sent.filter((r) => r.who === "bob")).toEqual([]);
    expect([...new Set(ctx.shown)]).toEqual([500]);
    expect([ctx.player.hasUnpaidPayout(), ctx.player.notice, guarded()]).toEqual([false, null, true]); // the page still warns: it is owed
    await ctx.bet();
    await ctx.settle(20); // bob's own round goes through as usual
    await ctx.logOut();
    expect([server.accounts.bob.balance, guarded()]).toEqual([510, true]);

    await ctx.login();
    await tick();
    expect(settles().filter((r) => r.who === "alice").map((r) => r.raw)).toEqual([settles()[0].raw, settles()[0].raw]);
    expect([alice().balance, guarded()]).toEqual([1010, false]);
    await ctx.logOut();
    await ctx.login();
    await tick();
    expect(settles()).toHaveLength(3); // alice's two and bob's one: never again
  });

  it.each([["email", { email: "other@t.test" }], ["user name", { userName: "alice2" }]])("an account with another %s is not the same player: nothing is sent", async (_, change) => {
    const ctx = await setup();
    await ctx.owe();
    await ctx.logOut();
    Object.assign(alice(), change); // e.g. a name freed by a rename and taken by another account
    await ctx.login();
    await tick();
    expect(server.sent).toHaveLength(2);
    expect([ctx.player.hasUnpaidPayout(), ctx.player.player.credits]).toEqual([false, 990]);
  });

  it("a second sign-out before it could be sent keeps it", async () => {
    const ctx = await setup();
    await ctx.bet();
    server.faults.settle.push("hold"); // still on the wire: the re-send queues behind it
    await ctx.settle();
    await ctx.logOut();
    await ctx.login();
    await ctx.logOut();
    await ctx.login();
    expect(settles()).toHaveLength(1);

    await release("down");
    await tick();

    expect(settles().map((r) => r.raw)).toEqual([settles()[0].raw, settles()[0].raw]);
    expect([alice().balance, ctx.player.player.credits, guarded()]).toEqual([1010, 1010, false]);
  });

  it.each([
    ["is answered 401", 401],
    ["is applied after a Log out", "hold"],
    ["gets no answer before a Log out", "down"],
  ])("a second sign-out during the re-send (it %s) keeps it, and it is paid once", async (_, fault) => {
    const ctx = await setup();
    await ctx.owe();
    await ctx.logOut();

    server.faults.settle.push(fault);
    await ctx.login();
    await tick(1000); // the old session's retry wait ends; only then is the re-send on the wire
    expect(settles()).toHaveLength(2);
    if (fault === 401) expect([ctx.player.player, ctx.player.notice]).toEqual([null, OUT + OWED]);
    else await ctx.logOut();
    if (fault === "hold") await release(); // the server applies it, and nobody is waiting
    await tick();
    expect(guarded()).toBe(true);

    await ctx.login();
    await tick();
    expect(new Set(settles().map((r) => r.raw)).size).toBe(1);
    expect(settles()).toHaveLength(3);
    expect([alice().balance, ctx.player.player.credits, guarded()]).toEqual([1010, 1010, false]);
  });

  it("a refused re-send is not tried again, shows the server's balance and ends the warning", async () => {
    const ctx = await setup();
    await ctx.owe();
    await ctx.logOut();
    server.faults.settle.push(400);
    await ctx.login();
    await tick();
    expect([settles().length, ctx.player.player.credits, ctx.player.hasUnpaidPayout(), guarded()]).toEqual([2, 990, false, false]);
    await ctx.logOut();
    await ctx.login();
    await tick();
    expect(settles()).toHaveLength(2);
  });
});

describe("nothing owed: nothing is kept (#256)", () => {
  it.each([
    ["an unfinished round, its bet unanswered", async (ctx) => { server.faults.bet.push("down"); await ctx.bet(); }],
    ["a payout already answered", async (ctx) => { await ctx.bet(); await ctx.settle(20); }],
    ["a top-up unanswered", async (ctx) => { server.faults.topup.push("down"); act(() => { ctx.player.topUp("dummy-code"); }); await flush(); }],
  ])("%s", async (_, play) => {
    const ctx = await setup();
    await play(ctx);
    const before = server.sent.length;
    await ctx.logOut();
    expect(guarded()).toBe(false);
    await ctx.login();
    await tick();
    expect(server.sent).toHaveLength(before);
    expect(guarded()).toBe(false);
  });
});

describe("a lost round's unanswered settle is kept too, and nothing is owed for it (#256)", () => {
  it.each([
    ["its bet and settle unanswered", "bet", [["bet", 10], ["settle", 0]]],
    ["its settle unanswered", "settle", [["settle", 0]]],
  ])("%s", async (_, down, resent) => {
    const ctx = await setup();
    server.faults[down].push("down");
    await ctx.bet();
    await ctx.settle(0);
    const before = server.sent.length;
    await ctx.logOut();
    expect([ctx.player.hasUnpaidPayout(), guarded()]).toEqual([false, true]);
    await tick();
    expect(server.sent).toHaveLength(before);

    await ctx.login();
    await tick();

    expect(server.sent.slice(before).map((r) => [r.kind, r.amount ?? r.payout])).toEqual(resent);
    expect([alice().balance, alice().stakes.size, ctx.player.player.credits, guarded()]).toEqual([990, 0, 990, false]);
    await noMore(ctx);
  });

  it("a round with no settle is still dropped by a 401, its bet unanswered", async () => {
    const ctx = await setup();
    server.faults.bet.push("down");
    await ctx.bet();
    await ctx.revoke();
    expect([ctx.player.notice, guarded()]).toEqual([OUT, false]);
    await ctx.login();
    await tick();
    expect(server.sent).toHaveLength(1);
  });
});

// The hidden top-up (#90) on the real table. The API refuses a correct code at 100 or more and counts it toward the lockout, so the prompt must never
// open while the server's balance may be that.
describe("the hidden top-up and the ledger (#256)", () => {
  const prompt = () => screen.queryByRole("dialog", { name: "Enter code" });
  const tapBalance = async () => {
    for (let i = 0; i < 7; i++) fireEvent.click(document.querySelector(".bal-lbl"));
    await flush();
  };

  it("a bet unanswered after the table was cleared keeps it shut; refused, the balance is 105 again and it stays shut", async () => {
    alice().balance = 105;
    const ctx = await setup({ board: true });
    server.faults.bet.push("hold");
    act(() => { ctx.actions.addBet(10); });
    act(() => { ctx.actions.deal(); });
    await flush();
    act(() => { ctx.actions.resetGame(); }); // Leave game, then Play again: the table forgets the bet, the ledger has not
    act(() => { ctx.actions.startGame(); });
    await flush();
    expect([ctx.state.phase, ctx.state.pendingBets, ctx.state.betCircle, ctx.player.player.credits]).toEqual([GamePhases.PRE_DEAL, [], 0, 95]);

    await tapBalance();
    expect(prompt()).toBeNull();

    await release(400);
    await tick();
    expect([alice().balance, ctx.player.player.credits]).toEqual([105, 105]);
    await tapBalance();
    expect(prompt()).toBeNull();
  });

  it.each([[105, 115, false], [50, 60, true]])("from %s: a kept payout being re-sent after sign-in keeps it shut; paid, the balance is %s and it opens: %s", async (start, paid, opens) => {
    alice().balance = start;
    const ctx = await setup({ board: true });
    await ctx.owe(); // a $10 stake, its $20 payout unanswered
    await ctx.logOut();
    server.faults.settle.push("hold");
    await ctx.login();
    await tick(1000); // the old session's retry wait ends: the re-send is on the wire
    expect([settles().length, ctx.state.phase, ctx.player.player.credits]).toEqual([2, GamePhases.PRE_DEAL, start - 10]);

    await tapBalance();
    expect(prompt()).toBeNull();

    await release();
    await tick();
    expect(ctx.player.player.credits).toBe(paid);
    await tapBalance();
    expect(prompt() !== null).toBe(opens);
  });

  it("with chips in the circle the top-up adds to the server's balance, the chips stay in place and the round is dealt with them", async () => {
    alice().balance = 50;
    const ctx = await setup({ board: true });
    act(() => { ctx.actions.addBet(25); });
    await flush();
    expect(ctx.player.player.credits).toBe(25);

    await tapBalance();
    fireEvent.change(screen.getByLabelText("Code"), { target: { value: "dummy-code-123" } });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await flush();

    expect(prompt()).toBeNull();
    expect([alice().balance, ctx.player.player.credits, ctx.state.betCircle]).toEqual([10050, 10025, 25]);
    act(() => { ctx.actions.deal(); });
    await flush();
    expect([alice().balance, ctx.player.player.credits]).toEqual([10025, 10025]);
  });
});

describe("account deletion drops it (#256)", () => {
  const remove = async (ctx) => { await act(async () => { await ctx.player.deletePlayer("dummy"); }); await flush(); };

  it("nothing is sent afterwards, even to the same name and email, and the warning ends", async () => {
    const ctx = await setup();
    await ctx.owe();
    await remove(ctx);
    expect([ctx.player.player, guarded()]).toEqual([null, false]);
    await ctx.login(); // the name and email taken again
    await tick();
    expect(settles()).toHaveLength(1);
  });

  it("also when a 401 signs out while the delete is still out", async () => {
    const ctx = await setup();
    await ctx.owe();
    server.faults.delete.push("hold");
    let result;
    act(() => { result = ctx.player.deletePlayer("dummy"); });
    await flush();
    await ctx.revoke();
    expect(guarded()).toBe(true); // kept by the 401
    await release();
    await expect(result).resolves.toBe(false);
    expect(guarded()).toBe(false);
    await ctx.login();
    await tick();
    expect(settles()).toHaveLength(1);
  });

  it("another player's deletion does not drop it", async () => {
    const ctx = await setup();
    await ctx.owe();
    await ctx.logOut();
    await ctx.login("bob");
    await remove(ctx);
    expect(guarded()).toBe(true);
    await ctx.login();
    await tick();
    expect(alice().balance).toBe(1010);
  });
});

describe("the warning and the 401 notice (#256)", () => {
  it.each([
    ["a payout owed", (ctx) => ctx.owe(), OUT + OWED],
    ["a round in play", (ctx) => ctx.bet(), OUT + IN_PLAY],
    ["neither", async (ctx) => { await ctx.bet(); await ctx.settle(20); }, OUT],
  ])("with %s, a 401 says just that", async (_, play, notice) => {
    const ctx = await setup();
    await play(ctx);
    await ctx.revoke();
    expect(ctx.player.notice).toBe(notice);
  });

  // #256 D7: a round the player threw away is not "in play". `bet` here is a ledger call made as the table makes it; the reset is the table's own.
  const reset = async (ctx) => { act(() => { ctx.actions.resetGame(); }); await flush(); }; // Leave game
  const change = async (ctx, values) => { await act(async () => { await ctx.actions.changeSettings(values); }); await flush(); };
  it.each([
    ["Leave game", async (ctx) => { await ctx.bet(); await reset(ctx); }, OUT],
    ["a setting that deals a new shoe", async (ctx) => { await ctx.bet(); await change(ctx, { deckCount: 2 }); }, OUT],
    ["Leave game, the bet answered only after it", async (ctx) => { server.faults.bet.push("hold"); await ctx.bet(); await reset(ctx); await release(); }, OUT],
    ["a new shoe, the bet answered only after it", async (ctx) => { server.faults.bet.push("hold"); await ctx.bet(); await change(ctx, { deckCount: 2 }); await release(); }, OUT],
    ["a round given up, then a new bet", async (ctx) => { await ctx.bet(); await reset(ctx); await ctx.bet(); }, OUT + IN_PLAY],
    ["a setting that keeps the shoe, mid-round", async (ctx) => { await ctx.bet(); await change(ctx, { showTotals: false }); }, OUT + IN_PLAY],
  ])("after %s the 401 notice is right about a round in play (#256 D7)", async (_, act_, notice) => {
    const ctx = await setup();
    await act_(ctx);
    await ctx.revoke();
    expect([ctx.player.player, ctx.player.notice]).toEqual([null, notice]);
  });

  it("another player's kept payout is not mentioned to the next one", async () => {
    const ctx = await setup();
    await ctx.owe();
    await ctx.logOut();
    await ctx.login("bob");
    await ctx.revoke();
    expect(ctx.player.notice).toBe(OUT);
  });

  it("answering a settings save leaves the owed payout's warning on", async () => {
    const ctx = await setup();
    await ctx.owe();
    await ctx.logOut();
    await ctx.login("bob");
    await act(async () => { await ctx.actions.changeSetting("playTimeout", 500); });
    await flush();
    expect(guarded()).toBe(true);
  });

  it("the warning goes with the provider", async () => {
    const ctx = await setup();
    await ctx.owe();
    await ctx.logOut();
    expect(guarded()).toBe(true);
    ctx.unmount();
    expect(guarded()).toBe(false);
  });
});

// The same, played on the table: the wiring from the reducer's credit events through both providers.
describe("a won round's payout over a Log out, played through the game (#256)", () => {
  async function winUnpaid(...faults) {
    const ctx = await setup();
    shoes.next = stackedShoe(["10", "10", "9", "6", "K"]); // 19 against a 16 that busts
    await act(async () => { ctx.actions.resetGame(GamePhases.PRE_DEAL); });
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    await tick(1000);
    server.faults.settle.push(...faults);
    act(() => ctx.actions.stand(0));
    for (let i = 0; i < 20 && ctx.state.phase !== GamePhases.POST_ROUND; i++) await tick(1000);
    expect([ctx.state.phase, settles().length, alice().balance]).toEqual([GamePhases.POST_ROUND, 1, 990]);
    await ctx.logOut();
    shoes.next = null;
    await ctx.login();
    await tick();
    return ctx;
  }
  const clean = (ctx) => expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, hands: [], betCircle: 0, pendingBets: [], payoutNotice: null, notice: null });

  it("is paid once on the next sign-in, to a clean table", async () => {
    const ctx = await winUnpaid("down");
    expect(settles().map((r) => r.raw)).toEqual([settles()[0].raw, settles()[0].raw]);
    expect([alice().balance, ctx.player.player.credits]).toEqual([1010, 1010]);
    clean(ctx);
  });

  it("a refusal of the re-send is told on the new table", async () => {
    const ctx = await winUnpaid("down", 400);
    expect([settles().length, ctx.player.player.credits]).toEqual([2, 990]);
    expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, hands: [], betCircle: 0, pendingBets: [], payoutNotice: REFUSED, payoutNoticeOld: true, notice: null });
  });
});

// Signed out with a $20 payout owed, and its retry wait over: the next sign-in re-sends at once.
async function owedOut(options) {
  const ctx = await setup(options);
  await ctx.owe();
  await ctx.logOut();
  await tick(1000);
  return ctx;
}
// Signs in again and lets every retry run: nothing more is ever sent.
async function noMore(ctx) {
  const sent = server.sent.length;
  await ctx.logOut();
  await ctx.login();
  await tick();
  expect(server.sent).toHaveLength(sent);
}

describe("a re-send and the balance read after it are one retried pair (#256)", () => {
  it.each([
    ["had not applied it", "down", 0, 1010, [990, 1010]],
    ["replays it, and the balance has moved since", "lost", 500, 1510, [1510]],
  ])("the server %s and /player/me fails: both are retried until today's balance is read", async (_, first, moved, truth, allowed) => {
    const ctx = await setup();
    await ctx.bet();
    server.faults.settle.push(first);
    await ctx.settle();
    await ctx.logOut();
    await tick(1000);
    alice().balance += moved;
    server.faults.me.push(undefined, "down", "down"); // the sign-in's own read, then the re-send's twice
    ctx.shown.length = 0;

    await ctx.login();
    expect([settles().length, ctx.player.reconnecting, guarded()]).toEqual([2, true, true]);
    await tick(1000);
    expect([settles().length, ctx.player.reconnecting, guarded()]).toEqual([3, true, true]);
    await tick();

    expect(settles()).toHaveLength(4);
    expect(new Set(settles().map((r) => r.raw)).size).toBe(1);
    expect([alice().balance, ctx.player.player.credits, ctx.player.reconnecting, guarded()]).toEqual([truth, truth, false, false]);
    expect([...new Set(ctx.shown)]).toEqual(allowed);
  });

  it.each([403, 404])("a %i from /player/me after a confirmed settle is retried, not a refusal", async (status) => {
    const ctx = await owedOut();
    server.faults.me.push(undefined, status);
    await ctx.login();
    await tick();
    expect([settles().length, ctx.player.player.credits, ctx.state.payoutNotice, ctx.player.refusedResend, guarded()]).toEqual([3, 1010, null, null, false]);
    expect(console.error).not.toHaveBeenCalledWith("Ledger call refused; the game drops it", undefined);
    await noMore(ctx);
  });

  it("a 401 from /player/me signs out, keeps the job, and it goes once on the next sign-in", async () => {
    const ctx = await owedOut();
    server.faults.me.push(undefined, 401);
    await ctx.login();
    await tick();
    expect([ctx.player.player, ctx.player.notice, settles().length, guarded()]).toEqual([null, OUT + OWED, 2, true]);

    await ctx.login();
    await tick();
    expect(settles()).toHaveLength(3);
    expect(new Set(settles().map((r) => r.raw)).size).toBe(1);
    expect([alice().balance, ctx.player.player.credits, guarded()]).toEqual([1010, 1010, false]);
    await noMore(ctx);
  });

  it.each([["between two tries", "down"], ["with the balance read on the wire", "hold"]])("a second sign-out %s keeps it, and it is paid once", async (_, fault) => {
    const ctx = await owedOut();
    server.faults.me.push(undefined, fault);
    await ctx.login();
    expect(settles()).toHaveLength(2);
    await ctx.logOut();
    if (fault === "hold") await release();
    await tick();
    expect(guarded()).toBe(true);
    expect(settles()).toHaveLength(2);

    await ctx.login();
    await tick();
    expect(settles()).toHaveLength(3);
    expect([alice().balance, ctx.player.player.credits, guarded()]).toEqual([1010, 1010, false]);
    await noMore(ctx);
  });
});

describe("a refused re-send is told on the table (#256)", () => {
  it("on the message line, as an earlier round's notice", async () => {
    const ctx = await owedOut({ board: true });
    server.faults.settle.push(400);
    await ctx.login();
    await tick();
    expect(screen.getByText(REFUSED)).toBeTruthy();
    expect(ctx.state).toMatchObject({ phase: GamePhases.PRE_DEAL, payoutNotice: REFUSED, refusedPayout: 20, payoutNoticeOld: true });
  });

  it("refused before the saved settings answer: it survives the table's start", async () => {
    const ctx = await owedOut();
    server.faults.settings.push("hold");
    server.faults.settle.push(400);
    await ctx.login();
    await tick(1000);
    expect([ctx.state.phase, ctx.state.payoutNotice]).toEqual([GamePhases.NONE, REFUSED]);
    await release();
    expect([ctx.state.phase, ctx.state.payoutNotice]).toEqual([GamePhases.PRE_DEAL, REFUSED]);
  });

  it("refused while on another page: it is there on return to the table", async () => {
    const ctx = await owedOut({ board: true });
    server.faults.settle.push("hold");
    await ctx.login();
    await tick(1000);
    await ctx.go("/settings");
    expect(screen.queryByText(REFUSED)).toBeNull();
    await release(400);
    await ctx.go("/game");
    await tick();
    expect(screen.getByText(REFUSED)).toBeTruthy();
  });

  it("a sign-out clears it, and it does not come back", async () => {
    const ctx = await owedOut();
    server.faults.settle.push(400);
    await ctx.login();
    await tick();
    expect(ctx.state.payoutNotice).toBe(REFUSED);
    await ctx.logOut();
    expect([ctx.state.payoutNotice, ctx.player.refusedResend]).toEqual([null, null]);
    await ctx.login();
    await tick();
    expect([ctx.state.payoutNotice, ctx.player.refusedResend, settles().length]).toEqual([null, null, 2]);
  });

  it("a refusal landing after the sign-out reaches nobody else; the player is told on return", async () => {
    const ctx = await owedOut();
    server.faults.settle.push("hold");
    await ctx.login();
    await ctx.logOut();
    await ctx.login("bob");
    await release(400);
    await tick();
    expect([ctx.state.payoutNotice, ctx.player.refusedResend, ctx.player.player.credits]).toEqual([null, null, 500]);

    await ctx.logOut();
    server.faults.settle.push(400);
    await ctx.login();
    await tick();
    expect([ctx.state.payoutNotice, settles().length]).toEqual([REFUSED, 3]);
  });

  it("a sign-out during the refusal's balance reload: nobody else is told", async () => {
    const ctx = await owedOut();
    server.faults.me.push(undefined, "hold");
    server.faults.settle.push(400);
    await ctx.login();
    expect(server.waiting).toHaveLength(1); // refused; the balance reload is out
    await ctx.logOut();
    await ctx.login("bob");
    await release();
    await tick();
    expect([ctx.state.payoutNotice, ctx.player.refusedResend, ctx.player.player.credits]).toEqual([null, null, 500]);
  });

  it("a refused bet of the same round says nothing by itself; the settle after it does", async () => {
    const ctx = await setup();
    server.faults.bet.push("down");
    await ctx.bet();
    await ctx.settle(20);
    await ctx.logOut();
    await tick(1000);
    server.faults.bet.push(400);
    server.faults.settle.push("hold");
    await ctx.login();
    await tick(1000);
    expect([ctx.state.payoutNotice, ctx.player.refusedResend]).toEqual([null, null]);
    await release(); // no stake on the server: "No open round to settle."
    await tick();
    expect([ctx.state.payoutNotice, ctx.player.player.credits, guarded()]).toEqual([REFUSED, 1000, false]);
  });
});

describe("BET_REJECTED with `earlier` touches nothing of this table's rounds (#256)", () => {
  const won = () => {
    const { state } = playRound({ cards: ["10", "10", "9", "6", "K"] });
    return { ...state, pendingBets: [{ seq: 99, amount: 5 }] };
  };
  const refuse = (state, earlier) => gameReducer(state, { type: "BET_REJECTED", payout: 20, ...(earlier && { earlier }) });

  it.each([["after a won round", won], ["before any round", () => ({ ...initialGameState, phase: GamePhases.PRE_DEAL })]])("%s: only the notice is added", (_, make) => {
    const state = make();
    const next = refuse(state, true);
    expect(next).toEqual({ ...state, payoutNotice: REFUSED, refusedPayout: 20, payoutNoticeOld: true, notice: null });
    for (const key of ["session", "betStep", "lastRound", "hands", "pendingBets"]) expect(next[key], key).toBe(state[key]);
  });

  it.each([
    ["an earlier round's", "You won", true, null],
    ["this round's", "Payout refused", false, REFUSED],
  ])("with a verdict on screen, %s refusal: the dock says %s", (_, words, earlier, line) => {
    const state = won();
    expect(state.phase).toBe(GamePhases.POST_ROUND);
    renderUI(<GameBoard />, { game: refuse(state, earlier), path: "/game" });
    expect(screen.getByText(words)).toBeTruthy();
    expect(screen.queryByText("Payout refused") === null).toBe(earlier);
    expect(screen.queryByText(REFUSED)?.textContent ?? null).toBe(line);
    expect(!!document.querySelector(".verdict")).toBe(earlier);
  });
});

// A rename (or e-mail change) answered only after a sign-out: what is owed follows the account to its new name.
describe("a rename that succeeds after a sign-out takes the kept payout with it (#256)", () => {
  const NEW = { userName: "alice2", email: "alice@t.test" };
  // Sends the profile change and leaves it unanswered; `answered` is what updatePlayer resolves to.
  async function hang(ctx, change = NEW) {
    server.faults.profile.push("hold");
    act(() => { ctx.answered = ctx.player.updatePlayer({ userName: "alice", email: "alice@t.test", ...change }); });
    await flush();
  }
  // A $20 payout with no answer, then the change on the wire, then a sign-out.
  async function owedHanging(change, signOut = "Log out") {
    const ctx = await setup();
    await ctx.owe();
    await hang(ctx, change);
    await SIGN_OUTS[signOut](ctx);
    await tick(1000);
    return ctx;
  }
  const paidOnce = async (ctx, balance = 1010) => {
    expect(settles()).toHaveLength(2);
    expect(settles()[1].raw).toBe(settles()[0].raw); // same requestId and roundId
    expect([alice().balance, ctx.player.player.credits, guarded()]).toEqual([balance, balance, false]);
  };

  it.each([
    ["Log out", "user name", NEW, "alice2"],
    ["a 401", "user name", NEW, "alice2"],
    ["Log out", "email", { email: "new@t.test" }, "alice"],
  ])("after %s, a new %s: signing in as the renamed player sends it once", async (signOut, _, change, name) => {
    const ctx = await owedHanging(change, signOut);
    await release();
    await expect(ctx.answered).resolves.toBe(false);
    await tick();
    expect([ctx.player.player, settles().length, guarded()]).toEqual([null, 1, true]);

    await ctx.login(name);
    await tick();
    await paidOnce(ctx);
    await noMore(ctx);
  });

  it.each([["had not applied it", "down"], ["had applied it", "lost"]])("signed in as the new name before the answer, and the server %s: sent when it arrives, to today's balance", async (_, first) => {
    const ctx = await setup();
    await ctx.bet();
    server.faults.settle.push(first);
    await ctx.settle();
    await hang(ctx);
    await ctx.logOut();
    await tick(1000);
    rename(alice(), NEW); // the server has it; only the answer is slow
    await ctx.login("alice2");
    await tick();
    expect([settles().length, guarded()]).toEqual([1, true]);
    alice().balance += 500;

    await release();
    await tick();

    await paidOnce(ctx, 1510);
    await noMore(ctx);
  });

  it("one owed under each name: both go, the older first", async () => {
    const ctx = await setup();
    await ctx.owe();
    await hang(ctx);
    await ctx.logOut();
    await tick(1000);
    rename(alice(), NEW);
    await ctx.login("alice2");
    await ctx.owe(); // a second round, its payout unanswered too
    await ctx.logOut();
    await tick(1000);
    await release();

    await ctx.login("alice2");
    await tick();

    expect(settles()).toHaveLength(4);
    expect(settles().slice(2).map((r) => r.raw)).toEqual(settles().slice(0, 2).map((r) => r.raw));
    expect([alice().balance, ctx.player.player.credits, guarded()]).toEqual([1020, 1020, false]);
    await noMore(ctx);
  });

  it("another player signed in when it arrives: nothing goes for them and the page still warns", async () => {
    const ctx = await owedHanging();
    await ctx.login("bob");
    ctx.shown.length = 0;
    await release();
    await tick();
    expect([settles().length, ctx.player.hasUnpaidPayout(), ctx.player.notice, guarded()]).toEqual([1, false, null, true]);
    expect([...new Set(ctx.shown)].filter((c) => c !== 500)).toEqual([]);

    await ctx.logOut();
    await ctx.login("alice2");
    await tick();
    await paidOnce(ctx);
    await noMore(ctx);
  });

  it.each([["is refused", 409], ["gets no answer", "down"]])("a rename that %s leaves it under the old name", async (_, fault) => {
    const ctx = await owedHanging();
    await release(fault);
    await expect(ctx.answered).resolves.toBe(false);
    await tick();
    expect(guarded()).toBe(true);

    await ctx.login();
    await tick();
    await paidOnce(ctx);
    await noMore(ctx);
  });

  it.each([["before", true], ["after", false]])("a first and last name change only, signed in again %s the answer: still sent, once", async (_, early) => {
    const ctx = await owedHanging({ firstName: "Al", lastName: "Ice" });
    if (early) await ctx.login();
    await release();
    await tick();
    if (!early) await ctx.login();
    await tick();
    await paidOnce(ctx);
    await noMore(ctx);
  });
});

// A sign-out while the round is decided but not yet paid (phase RESULTS: after SETTLE, before FINISH_RESULTS). Log out goes through the real Menu and
// confirm: its settle is sent at once, with the token still there, and kept until the server says yes. Any other sign-out has no token: it is kept.
describe("a sign-out between the results and their payment (#256 D2)", () => {
  const WIN = ["10", "10", "9", "6", "K"]; // 19 against a 16 that busts
  const LOSS = ["10", "10", "6", "9"]; // 16 against 19
  const RELOGIN_FAILS = "a password change whose re-sign-in fails";
  const press = async (name, role = "button", scope = screen) => { fireEvent.click(scope.getByRole(role, { name })); await flush(); };
  // Log out never waits for the server: the player is gone as soon as it is pressed.
  const confirmLogOut = async (ctx) => {
    await press("Menu");
    await press("Log out");
    const dialog = screen.getByRole("dialog", { name: "Log out?" });
    const words = document.getElementById(dialog.getAttribute("aria-describedby")).textContent;
    await press("Log out", "button", within(dialog));
    expect(ctx.player.player).toBeNull();
    return words;
  };
  // A felt picked in the menu saves the settings, and that request finds the session revoked.
  const pickFelt401 = async () => {
    server.faults.save.push(401);
    await press("Menu");
    await press("Blue", "radio");
  };
  // A $10 round on the real table, stopped at `phase` (PLAYER_TURN or a later one, which needs the stand).
  async function round(ctx, cards, phase) {
    shoes.next = stackedShoe(cards);
    await act(async () => { ctx.actions.resetGame(GamePhases.PRE_DEAL); });
    act(() => ctx.actions.addBet(10));
    act(() => ctx.actions.deal());
    const reach = async (wanted) => {
      for (let i = 0; i < 200 && ctx.state.phase !== wanted; i++) await tick(100);
      expect(ctx.state.phase).toBe(wanted);
    };
    await reach(GamePhases.PLAYER_TURN);
    if (phase !== GamePhases.PLAYER_TURN) {
      act(() => ctx.actions.stand(0));
      await reach(phase);
    }
    ctx.signInKey = ctx.player.getShoeKey();
    shoes.next = null;
  }
  async function until(phase, cards = WIN) {
    const ctx = await setup({ board: true });
    await round(ctx, cards, phase);
    expect([settles().length, alice().balance]).toEqual([0, 990]);
    return ctx;
  }
  // The server paid the round once: one request (however often it was tried), for the stake's round, with the round's history summary.
  const paidOnce = async (ctx, payout = 20, balance = 1010) => {
    expect(new Set(settles().map((r) => r.raw)).size).toBe(1);
    expect(JSON.parse(settles()[0].raw)).toEqual({
      payout,
      requestId: expect.any(String),
      roundId: server.sent.find((r) => r.kind === "bet").roundId,
      round: expect.objectContaining({ v: 1, shoeId: expect.stringMatching(new RegExp(`^${ctx.signInKey}:\\d+$`)), detail: expect.any(Object) }),
    });
    expect([alice().balance, alice().stakes.size, ctx.player.player.credits, guarded()]).toEqual([balance, 0, balance, false]);
    await noMore(ctx);
  };

  it.each([["answered at once", undefined], ["answered only later", "hold"]])("Log out: the settle goes before any sign-in (%s), and the warning ends with the answer", async (_, fault) => {
    const ctx = await until(GamePhases.RESULTS);
    server.faults.settle.push(fault);
    await confirmLogOut(ctx);
    expect(settles().map((r) => r.who)).toEqual(["alice"]); // already sent, with her token
    if (fault === "hold") {
      expect(guarded()).toBe(true);
      await release();
    }
    expect([alice().balance, guarded()]).toEqual([1010, false]);
    await tick();

    await ctx.login();
    await tick();

    expect(settles()).toHaveLength(1); // nothing left to send
    await paidOnce(ctx);
  });

  it.each([
    ["gets no answer", "down"],
    ["never answers", "hold"],
    ["is applied but the answer is lost", "lost"],
    ["is answered 500", 500],
    ["is answered 401", 401],
  ])("Log out completes at once though the settle %s: it is kept and sent again after sign-in", async (_, fault) => {
    const ctx = await until(GamePhases.RESULTS);
    server.faults.settle.push(fault);
    await confirmLogOut(ctx);
    await tick();
    expect([settles().length, guarded()]).toEqual([1, true]); // nothing more is sent signed out

    await ctx.login();
    await tick();

    expect(settles()).toHaveLength(2);
    await paidOnce(ctx);
  });

  it("a settle refused at Log out is re-sent once after sign-in, and that refusal shows on the table", async () => {
    const ctx = await until(GamePhases.RESULTS);
    server.faults.settle.push(400, 400);
    await confirmLogOut(ctx);
    await tick();
    expect([settles().length, ctx.state.payoutNotice, guarded()]).toEqual([1, null, true]);

    await ctx.login();
    await tick();

    expect(screen.getByText(REFUSED)).toBeTruthy();
    expect([settles().length, ctx.player.player.credits, guarded()]).toEqual([2, 990, false]);
    await noMore(ctx);
  });

  it.each([["the re-send is answered first", ["hold"]], ["the Log out send is answered first", ["hold", "hold"]]])("signed back in before the Log out send is answered, %s: paid once", async (_, faults) => {
    const ctx = await until(GamePhases.RESULTS);
    server.faults.settle.push(...faults);
    await confirmLogOut(ctx);
    ctx.shown.length = 0;
    await ctx.login();
    await tick(1000);
    expect(settles()).toHaveLength(2);
    while (server.waiting.length) await release();
    await tick();

    expect(settles()).toHaveLength(2);
    expect([...new Set(ctx.shown)].filter((c) => c !== 990 && c !== 1010)).toEqual([]);
    await paidOnce(ctx);
  });

  it("a yes to the Log out send forgets the call, also after a second sign-out kept it again", async () => {
    const ctx = await until(GamePhases.RESULTS);
    server.faults.settle.push("hold", "hold"); // the Log out send and the re-send both hang
    await confirmLogOut(ctx);
    await ctx.login();
    expect(settles()).toHaveLength(2);
    await ctx.logOut();
    expect(guarded()).toBe(true);
    await release(); // the Log out send's yes
    expect([alice().balance, guarded()]).toEqual([1010, false]);
    await release("down");

    await ctx.login();
    await tick();
    expect([settles().length, ctx.player.player.credits]).toEqual([2, 1010]);
  });

  it("a yes to the Log out send drops only its own call: an earlier payout of the same player stays kept", async () => {
    // Two kept under one name: a rename answered late brings the earlier payout to the name the second round was played under.
    const NEW = { userName: "alice2", email: "alice@t.test" };
    const ctx = await setup({ board: true });
    await ctx.owe(); // the earlier payout, unanswered
    server.faults.profile.push("hold");
    act(() => { ctx.player.updatePlayer({ userName: "alice", email: "alice@t.test", ...NEW }); });
    await flush();
    await ctx.logOut();
    await tick(1000);
    rename(alice(), NEW); // the server has it; only the answer is slow
    await ctx.login("alice2");
    await round(ctx, WIN, GamePhases.RESULTS);
    server.faults.settle.push("hold");
    await confirmLogOut(ctx);
    await release(); // the rename's answer: the earlier payout joins the second one
    await release(); // the Log out send's yes
    expect([alice().balance, guarded()]).toEqual([1000, true]); // the earlier one is still owed

    await ctx.login("alice2");
    await tick();
    expect(settles()).toHaveLength(3);
    expect(settles()[2].raw).toBe(settles()[0].raw); // only the earlier one goes again
    expect([alice().balance, ctx.player.player.credits, guarded()]).toEqual([1020, 1020, false]);
    await noMore(ctx);
  });

  it("a yes to the Log out send leaves another player's kept payout alone", async () => {
    const ctx = await setup({ board: true });
    await ctx.logOut();
    await ctx.login("bob");
    await ctx.owe();
    await ctx.logOut();
    await tick(1000);
    await ctx.login();
    await round(ctx, WIN, GamePhases.RESULTS);
    await confirmLogOut(ctx);
    expect([alice().balance, guarded()]).toEqual([1010, true]);

    await ctx.login("bob");
    await tick();
    expect([server.accounts.bob.balance, ctx.player.player.credits, guarded()]).toEqual([510, 510, false]);
  });

  it("Log out, then another player signs in: nothing is sent for them, and the first player is still paid once", async () => {
    const ctx = await until(GamePhases.RESULTS);
    server.faults.settle.push("down");
    await confirmLogOut(ctx);
    await tick();

    ctx.shown.length = 0;
    await ctx.login("bob");
    await tick();
    expect(server.sent.filter((r) => r.who === "bob")).toEqual([]);
    expect([[...new Set(ctx.shown)], server.accounts.bob.balance]).toEqual([[500], 500]);
    await ctx.logOut();

    await ctx.login();
    await tick();
    await paidOnce(ctx);
  });

  it.each([
    ["a 401 from another request (a felt picked in the menu)", pickFelt401, OUT + OWED],
    [RELOGIN_FAILS, SIGN_OUTS[RELOGIN_FAILS], "Your password was changed, but we could not sign you in again. Please sign in with your new password."],
  ])("%s: nothing is sent signed out, and the round is paid once after the same player signs in again", async (_, signOut, notice) => {
    const ctx = await until(GamePhases.RESULTS);
    await signOut(ctx);
    await tick();
    expect([ctx.player.player, ctx.player.notice, settles().length, guarded()]).toEqual([null, notice, 0, true]);

    await ctx.login();
    await tick();

    expect(settles()).toHaveLength(1);
    await paidOnce(ctx);
  });

  it("Log out during a password change: nothing is sent, and the round is paid once after the next sign-in", async () => {
    const ctx = await until(GamePhases.RESULTS);
    server.faults.password.push("hold");
    act(() => { ctx.player.changePassword("dummy-old", "dummy-new"); });
    await flush();
    await confirmLogOut(ctx);
    const held = [settles().length, guarded()];
    await release(); // before any check: a swap left open would hold every later test's requests
    await tick();
    expect(held).toEqual([0, true]);
    expect(settles()).toEqual([]); // not sent late either, with whatever token there is by then

    await ctx.login();
    await tick();

    expect(settles()).toHaveLength(1);
    await paidOnce(ctx);
  });

  it.each([["the delete signs out", false], ["a 401 signs out while the delete is still out", true]])("account deletion keeps nothing: %s", async (_, revoked) => {
    const ctx = await until(GamePhases.RESULTS);
    if (revoked) server.faults.delete.push("hold");
    act(() => { ctx.player.deletePlayer("dummy"); });
    await flush();
    if (revoked) {
      await ctx.revoke();
      expect(guarded()).toBe(true);
      await release();
    }
    expect([ctx.player.player, settles().length, guarded()]).toEqual([null, 0, false]);

    await ctx.login(); // the name and email taken again
    await tick();
    expect(settles()).toEqual([]);
  });

  describe("a lost round is kept too (the history counts it)", () => {
    it("Log out: its payout 0 goes at once", async () => {
      const ctx = await until(GamePhases.RESULTS, LOSS);
      await confirmLogOut(ctx);
      expect(settles().map((r) => [r.who, r.payout])).toEqual([["alice", 0]]);
      expect([alice().stakes.size, guarded()]).toEqual([0, false]);
      await ctx.login();
      await tick();
      expect(settles()).toHaveLength(1);
      await paidOnce(ctx, 0, 990);
    });

    it("a 401: settled after sign-in, and the notice claims neither a payout owed nor a round in play", async () => {
      const ctx = await until(GamePhases.RESULTS, LOSS);
      await ctx.revoke();
      expect([ctx.player.notice, settles().length, alice().stakes.size, guarded()]).toEqual([OUT, 0, 1, true]);

      await ctx.login();
      await tick();

      expect(settles()).toHaveLength(1);
      await paidOnce(ctx, 0, 990);
    });

    it.each([
      ["no answer before a Log out", "down"],
      ["a 401", 401],
      ["held over a Log out, then no answer", "hold"],
    ])("also across a second sign-out during the re-send (%s)", async (_, fault) => {
      const ctx = await until(GamePhases.RESULTS, LOSS);
      await ctx.revoke();
      server.faults.settle.push(fault);
      await ctx.login(); // no tick: a retry wait would let the re-send through
      expect(settles()).toHaveLength(1);
      if (fault === 401) expect(ctx.player.player).toBeNull();
      else await ctx.logOut();
      if (fault === "hold") await release("down");
      await tick();
      expect([alice().stakes.size, guarded()]).toEqual([1, true]);

      await ctx.login();
      await tick();

      expect(settles()).toHaveLength(2);
      await paidOnce(ctx, 0, 990);
    });
  });

  // The yes to the Log out send lands while a sign-in still waits for a /me the server answered before the payout.
  async function yesDuringSignIn(name) {
    const ctx = await until(GamePhases.RESULTS);
    server.faults.settle.push("hold");
    await confirmLogOut(ctx);
    server.faults.me.push("late");
    ctx.shown.length = 0;
    let signing;
    act(() => { signing = ctx.player.login({ usernameOrEmail: name, password: "dummy" }); });
    await flush();
    expect(server.waiting).toHaveLength(2); // the settle and the /me
    await release(); // the payout's yes
    await release(); // then the older /me
    await act(async () => { await signing; });
    await tick();
    return ctx;
  }

  it("the yes lands while the same player's /me answer is on its way: today's balance, and no warning", async () => {
    const ctx = await yesDuringSignIn("alice");
    expect([ctx.player.player.credits, alice().balance, ctx.state.payoutNotice]).toEqual([1010, 1010, null]);
    expect(ctx.shown.filter((c) => c !== 990 && c !== 1010)).toEqual([]);
    expect(settles()).toHaveLength(2); // the Log out send and the re-send
    await paidOnce(ctx);
  });

  it("the yes lands during another player's sign-in: nothing reaches them, and the first player's return re-sends it once, harmlessly", async () => {
    const ctx = await yesDuringSignIn("bob");
    expect([[...new Set(ctx.shown)], ctx.player.notice, ctx.state.payoutNotice, ctx.player.hasUnpaidPayout()]).toEqual([[500], null, null, false]);
    expect(server.sent.filter((r) => r.who === "bob")).toEqual([]);
    expect(guarded()).toBe(true); // still kept: nothing read the balance after the yes
    await ctx.logOut();

    await ctx.login();
    await tick();

    expect(settles()).toHaveLength(2);
    await paidOnce(ctx);
  });

  // A lost round signed out after it was paid out to nothing (POST_ROUND), its settle of 0 still unanswered.
  const LOST_SIGN_OUTS = {
    "Log out": async (ctx) => { expect(await confirmLogOut(ctx)).toBe("Your balance stays on your account."); },
    "a 401": async (ctx) => { await ctx.revoke(); expect(ctx.player.notice).toBe(OUT); },
  };
  async function lostUnanswered(signOut) {
    const ctx = await setup({ board: true });
    server.faults.settle.push("down");
    await round(ctx, LOSS, GamePhases.POST_ROUND);
    expect([settles().length, alice().stakes.size]).toEqual([1, 1]);
    await LOST_SIGN_OUTS[signOut](ctx);
    await tick();
    expect([settles().length, ctx.player.hasUnpaidPayout(), guarded()]).toEqual([1, false, true]);
    return ctx;
  }
  const noTableNotice = (ctx) => {
    expect([ctx.state.payoutNotice, ctx.player.refusedResend]).toEqual([null, null]);
    expect(screen.queryByText(/refused/i)).toBeNull();
  };

  it.each(Object.keys(LOST_SIGN_OUTS))("a lost round's unanswered settle, then %s: no payout is spoken of, it goes after sign-in, and the warning ends", async (signOut) => {
    const ctx = await lostUnanswered(signOut);

    await ctx.login();
    await tick();

    expect(settles()).toHaveLength(2);
    noTableNotice(ctx);
    await paidOnce(ctx, 0, 990);
  });

  it.each([
    ["no answer before a Log out", "down"],
    ["a 401", 401],
    ["held over a Log out, then no answer", "hold"],
  ])("a lost round's settle is kept across a second sign-out during the re-send (%s)", async (_, fault) => {
    const ctx = await lostUnanswered("a 401");
    server.faults.settle.push(fault);
    await ctx.login(); // no tick: a retry wait would let the re-send through
    expect(settles()).toHaveLength(2);
    if (fault === 401) expect([ctx.player.player, ctx.player.notice]).toEqual([null, OUT]);
    else await ctx.logOut();
    if (fault === "hold") await release("down");
    await tick();
    expect([settles().length, alice().stakes.size, guarded()]).toEqual([2, 1, true]);

    await ctx.login();
    await tick();

    expect(settles()).toHaveLength(3);
    await paidOnce(ctx, 0, 990);
  });

  it.each(["POST_ROUND", "RESULTS"])("a kept settle of 0 signed out in %s and refused by the server: no table notice, and not tried again", async (phase) => {
    let ctx;
    if (phase === "POST_ROUND") ctx = await lostUnanswered("Log out");
    else {
      ctx = await until(GamePhases.RESULTS, LOSS);
      server.faults.settle.push("down");
      await confirmLogOut(ctx);
      await tick();
    }
    server.faults.settle.push(400);

    await ctx.login();
    await tick();

    expect([settles().length, ctx.player.player.credits, guarded()]).toEqual([2, 990, false]);
    noTableNotice(ctx);
    await noMore(ctx);
  });

  // Controls: an undecided round is lost by design.
  it.each([GamePhases.PLAYER_TURN, GamePhases.DEALER_TURN])("Log out in %s: no settle is ever sent and the stake is lost", async (phase) => {
    const ctx = await until(phase);
    await confirmLogOut(ctx);
    await tick();
    await ctx.login();
    await tick();
    expect(settles()).toEqual([]);
    expect([alice().balance, ctx.player.player.credits, guarded()]).toEqual([990, 990, false]);
  });
});
