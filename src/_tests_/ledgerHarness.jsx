// The real PlayerProvider, GameProvider, playerEngine and api.js (so the real 401 handler); only fetch is fake, over a ledger that applies
// a requestId once and replays its answer. Shared by owedPayout and keptReload. A test file that stacks the shoe mocks utils/cards itself.
import { expect, vi } from "vitest";
import { StrictMode } from "react";
import { render, act } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useNavigate } from "react-router-dom";
import { PlayerProvider } from "../providers/PlayerProvider";
import { GameProvider } from "../providers/GameProvider";
import { usePlayer } from "../hooks/usePlayer";
import { useGameState, useGameActions } from "../hooks/useGame";
import GameBoard from "../components/GameBoard/GameBoard";

export const OUT = "You were signed out.";
export const OWED = " A payout is still owed. It will be sent when you sign in again, if you don't close this tab first.";
export const IN_PLAY = " A round in play may not have been paid.";
export const REFUSED = "The server refused your $20 payout; it was not paid.";

// A live binding: each test's beforeEach makes a new one.
export let server;
export const reply = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body ?? {}) });
export const newAccount = (name, balance) => ({ userName: name, email: `${name}@t.test`, balance, applied: new Map(), stakes: new Map() });

export function ledger(account, path, sent) {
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
export function rename(account, { userName, email }) {
  Object.assign(account, { userName, email });
  server.accounts[userName] = account;
  return { userName, email, credits: account.balance };
}

export async function fakeFetch(url, { method, headers, body }) {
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

export const flush = () => act(async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); });
// Past every retry wait.
export const tick = async (ms = 10_000) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); };
export const release = async (how = "apply") => { await act(async () => { server.waiting.shift()(how); }); await flush(); };
export const guarded = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
export const settles = () => server.sent.filter((r) => r.kind === "settle");
export const alice = () => server.accounts.alice;

// `board`: the real table at /game, so what the player reads can be asked for. `signIn` false: the page as a reload finds it.
export async function setup({ board = false, signIn = true } = {}) {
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
  if (signIn) await ctx.login();
  else await flush(); // a stored token restores the session by itself
  // A round whose $20 payout got no answer: $990 on the server.
  ctx.owe = async () => { await ctx.bet(); server.faults.settle.push("down"); await ctx.settle(); };
  return ctx;
}

export const SIGN_OUTS = {
  "a 401": (ctx) => ctx.revoke(),
  "Log out": (ctx) => ctx.logOut(),
  "a password change whose re-sign-in fails": async (ctx) => {
    server.refuseLogin = true;
    await act(async () => { await ctx.player.changePassword("dummy-old", "dummy-new"); });
    server.refuseLogin = false;
    await flush();
  },
};

export function resetServer() {
  server = {
    accounts: { alice: newAccount("alice", 1000), bob: newAccount("bob", 500) },
    sent: [], waiting: [], refuseLogin: false, faults: { bet: [], settle: [], topup: [], delete: [], me: [], settings: [], profile: [], save: [], password: [] },
  };
}

// Signed out with a $20 payout owed, and its retry wait over: the next sign-in re-sends at once.
export async function owedOut(options) {
  const ctx = await setup(options);
  await ctx.owe();
  await ctx.logOut();
  await tick(1000);
  return ctx;
}
// Signs in again and lets every retry run: nothing more is ever sent.
export async function noMore(ctx) {
  const sent = server.sent.length;
  await ctx.logOut();
  await ctx.login();
  await tick();
  expect(server.sent).toHaveLength(sent);
}
