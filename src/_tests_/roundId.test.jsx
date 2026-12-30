import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { StrictMode } from "react";
import { render, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { PlayerProvider } from "../providers/PlayerProvider";
import { GameProvider } from "../providers/GameProvider";
import { usePlayer } from "../hooks/usePlayer";
import { useGameState, useGameActions } from "../hooks/useGame";
import { GamePhases } from "../utils/constants/gamePhases";
import { stackedShoe } from "../utils/_tests_/stackedShoe";

// #238: one roundId per round on every bet and settle. Real providers, playerEngine and api.js; only fetch is fake. The fake ledger
// follows the API's roundId rules (BlackJackAPI LedgerService): one stake per roundId, a requestId is applied once and replayed,
// a bet on a settled round and an empty roundId are 400s, a settle closes only its own round (at most 2.5x its stake).
const shoes = vi.hoisted(() => ({ next: null }));
vi.mock("../utils/cards", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, createShoe: (...args) => (shoes.next ? [...shoes.next] : actual.createShoe(...args)) };
});

const { PRE_DEAL, OFFERS, PLAYER_TURN, POST_ROUND } = GamePhases;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const EMPTY_GUID = "00000000-0000-0000-0000-000000000000";
let server;

const reply = (status, body) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body ?? {}) });
const bad = (message) => reply(400, { status: 400, message });

function ledger(account, path, sent) {
  if (sent.roundId === EMPTY_GUID) return bad("Round id can't be empty.");
  const seen = account.applied.get(sent.requestId);
  if (seen) return seen.body === JSON.stringify(sent) ? reply(200, seen.answer) : reply(422, { message: "Request id reused for a different request." });
  const stake = account.stakes.get(sent.roundId) ?? 0;
  if (path === "/ledger/bet") {
    if (account.settled.has(sent.roundId)) return bad("That round is already settled.");
    if (sent.amount > account.balance) return bad("Insufficient credits.");
    account.balance -= sent.amount;
    account.stakes.set(sent.roundId, stake + sent.amount);
  } else if (path === "/ledger/settle") {
    if (stake === 0) return bad("No open round to settle.");
    if (sent.payout > stake * 2.5) return bad("Payout exceeds 2.5x the stake.");
    account.balance += sent.payout;
    account.stakes.delete(sent.roundId);
    account.settled.add(sent.roundId);
  } else {
    account.balance += 10000;
  }
  const answer = { credits: account.balance, openStake: account.stakes.get(sent.roundId) ?? 0 };
  account.applied.set(sent.requestId, { body: JSON.stringify(sent), answer });
  return reply(200, answer);
}

const account = (name) => {
  if (!server.accounts.has(name)) server.accounts.set(name, { balance: server.balance, stakes: new Map(), settled: new Set(), applied: new Map() });
  return server.accounts.get(name);
};

async function fakeFetch(url, { method, body, headers }) {
  const path = url.match(/\/(auth|player|ledger)\/.*$/)[0];
  const sent = body === undefined ? undefined : JSON.parse(body);
  const token = headers.Authorization?.slice("Bearer ".length);
  switch (`${method} ${path}`) {
    case "POST /auth/login":
      return reply(200, { accessToken: sent.usernameOrEmail });
    case "GET /player/me":
      return reply(200, { userName: token, email: `${token}@t.test`, credits: account(token).balance });
    case "GET /player/me/settings":
      return reply(200, server.settings);
    case "PUT /player/me/settings":
      return reply(204, null);
    case "GET /player/me/strategies":
      return reply(200, []);
    case "POST /ledger/bet":
    case "POST /ledger/settle": {
      // Every ledger attempt is recorded as raw text, so "the retry resends the same body" is compared byte for byte.
      server.sent.push({ path, who: token, raw: body, ...sent });
      const fault = server.faults.shift();
      if (fault === "network") throw new TypeError("Failed to fetch");
      if (typeof fault === "number") return reply(fault, { message: "no answer" });
      if (fault === "lost") {
        ledger(account(token), path, sent); // applied, but the answer never arrives
        throw new DOMException("timed out", "TimeoutError");
      }
      if (fault?.message) return bad(fault.message);
      if (server.hold) await new Promise((resolve) => server.waiting.push(resolve));
      return ledger(account(token), path, sent);
    }
    default:
      throw new Error(`no fake for ${method} ${path}`);
  }
}

const flush = () => act(async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); });
const tick = async (ms = 1000) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); };
const release = async () => { await act(async () => { server.waiting.shift()(); }); await flush(); };

// One tab: its own providers, the shared server.
async function openTab({ balance = 1000, settings = {}, cards, who = "alice" }) {
  server.balance = balance;
  server.settings = { v: 5, splitDeal: "both", ...settings };
  if (cards) shoes.next = stackedShoe(cards);
  const ctx = {};
  function Probe() {
    ctx.player = usePlayer();
    ctx.state = useGameState();
    ctx.actions = useGameActions();
    return null;
  }
  render(<StrictMode><MemoryRouter initialEntries={["/login"]}><PlayerProvider><GameProvider><Probe /></GameProvider></PlayerProvider></MemoryRouter></StrictMode>);
  ctx.login = async (name) => { await act(async () => { await ctx.player.login({ usernameOrEmail: name, password: "dummy" }); }); await flush(); };
  await ctx.login(who);
  ctx.deal = async (...amounts) => {
    for (const [spot, amount] of (amounts.length ? amounts : [10]).entries()) act(() => ctx.actions.addBet(amount, spot));
    await flush();
    act(() => ctx.actions.deal());
    await flush();
  };
  // Runs the automatic steps to the results, standing wherever the player is asked and declining offers.
  ctx.finish = async () => {
    for (let i = 0; i < 40 && ![POST_ROUND, PRE_DEAL].includes(ctx.state.phase); i++) {
      if (ctx.state.phase === OFFERS) act(() => ctx.actions.declineOffers());
      else if (ctx.state.phase === PLAYER_TURN && !ctx.state.hands[ctx.state.selectedHandIndex].awaitingCard) act(() => ctx.actions.stand(ctx.state.selectedHandIndex));
      await tick();
    }
    await flush();
  };
  // Past the results to the next betting step; the rebet of the last stake is put back.
  ctx.next = async () => {
    act(() => ctx.actions.continueRound());
    await tick();
    expect(ctx.state.phase).toBe(PRE_DEAL);
    if (ctx.state.betCircle > 0) act(() => ctx.actions.clearBet());
  };
  ctx.shown = () => ctx.player.player.credits;
  return ctx;
}

const bets = () => server.sent.filter((r) => r.path === "/ledger/bet");
const settles = () => server.sent.filter((r) => r.path === "/ledger/settle");
const kinds = () => server.sent.map((r) => [r.path.slice("/ledger/".length), r.amount ?? r.payout, r.roundId]);
const balance = (who = "alice") => server.accounts.get(who).balance;

// 10+9 against 10+7: one stand, a win.
const PLAIN = Array.from({ length: 12 }, () => ["10", "10", "9", "7"]).flat();

let error;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("fetch", fakeFetch);
  sessionStorage.clear();
  shoes.next = null;
  server = { balance: 0, accounts: new Map(), sent: [], faults: [], hold: false, waiting: [], settings: {} };
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  error.mockRestore();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("one roundId per round (#238)", () => {
  // spots 8,8 / 6,5 / 10,10 against an ace with a 7 under it; draws 10 and 3 for the split, K for the double
  const CARDS = ["8", "6", "10", "A", "8", "5", "10", "7", "10", "3", "K"];

  it("opening, extra spot, insurance, split and double bets and the settle all carry it, each with its own requestId", async () => {
    const tab = await openTab({ cards: [...CARDS, ...PLAIN], settings: { handSpots: 3 } });
    await tab.deal(10, 10, 10);
    await tick();
    act(() => tab.actions.declineOffers());
    act(() => tab.actions.declineOffers());
    act(() => tab.actions.takeInsurance());
    await flush();
    await tick();
    act(() => tab.actions.split(0));
    await flush();
    await tick();
    act(() => tab.actions.stand(0));
    act(() => tab.actions.stand(1));
    await tick();
    act(() => tab.actions.double(2));
    await flush();
    await tab.finish();

    const id = server.sent[0].roundId;
    expect(id).toMatch(UUID);
    expect(kinds()).toEqual([
      ["bet", 10, id], ["bet", 10, id], ["bet", 10, id], ["bet", 5, id], ["bet", 10, id], ["bet", 10, id], ["settle", 70, id],
    ]);
    expect(new Set([id, ...server.sent.map((r) => r.requestId)]).size).toBe(8); // the round id is not reused as a request id
    expect([balance(), tab.shown()]).toEqual([1015, 1015]);
    expect(error).not.toHaveBeenCalled();
  });

  it("a triple down's two extra stakes are one bet with the round's id", async () => {
    const tab = await openTab({ cards: ["6", "10", "5", "7", "4", "5"], settings: { tripleDown: true } }); // 11, then two cards to 20
    await tab.deal();
    await tick();
    act(() => tab.actions.triple(0));
    await flush();
    await tab.finish();
    const id = server.sent[0].roundId;
    expect(kinds()).toEqual([["bet", 10, id], ["bet", 20, id], ["settle", 60, id]]);
    expect([balance(), tab.shown()]).toEqual([1030, 1030]);
  });

  it("every new round gets a new id, a lost round (payout 0) included", async () => {
    const tab = await openTab({ cards: PLAIN });
    for (let round = 0; round < 3; round++) {
      await tab.deal();
      await tab.finish();
      await tab.next();
    }
    shoes.next = stackedShoe(["10", "10", "6", "9"]); // 16 against 19
    await act(async () => { tab.actions.resetGame(PRE_DEAL); });
    await tab.deal();
    await tab.finish();

    const ids = settles().map((r) => r.roundId);
    expect(new Set(ids).size).toBe(4);
    expect(bets().map((r) => r.roundId)).toEqual(ids);
    expect(settles().at(-1).payout).toBe(0);
    expect([balance(), tab.shown()]).toEqual([1020, 1020]);
  });

  it("a settle still retrying when the next round is dealt keeps its own round's id, and the next round's bet waits behind it", async () => {
    const tab = await openTab({ cards: PLAIN });
    await tab.deal();
    await tick(); // the opening bet is answered
    server.faults = [503, 503, 503];
    await tab.finish();
    const first = settles()[0];
    await tab.next();
    await tab.deal(); // round 2's opening bet is applied (and its id made) while round 1's settle has no answer
    expect(bets()).toHaveLength(1);
    await tick(8000);
    await tick(8000);
    await tab.finish();

    expect(settles().filter((r) => r.roundId === first.roundId).map((r) => r.raw)).toEqual(Array(4).fill(first.raw));
    expect(bets()[1].roundId).not.toBe(first.roundId);
    expect(settles().at(-1).roundId).toBe(bets()[1].roundId);
    expect([balance(), tab.shown()]).toEqual([1020, 1020]);
  });

  it("an abandoned round's double, still queued when the next round opens, goes out under the old id", async () => {
    const tab = await openTab({ cards: ["6", "10", "5", "7", "10", ...PLAIN] });
    server.hold = true;
    await tab.deal(); // round 1: the opening bet is held
    await tick();
    act(() => tab.actions.double(0));
    await flush();
    shoes.next = stackedShoe(PLAIN);
    await act(async () => { tab.actions.resetGame(PRE_DEAL); }); // the table is reset with the round unsettled
    await tab.deal(); // round 2 opens with both of round 1's bets ahead of it
    while (server.waiting.length) await release();
    server.hold = false;
    await tab.finish();

    const [open, double, next] = bets();
    expect(double.roundId).toBe(open.roundId);
    expect(next.roundId).not.toBe(open.roundId);
    expect(settles().map((r) => r.roundId)).toEqual([next.roundId]);
    // round 1's 20 stays staked under its own id; round 2's settle cannot take it
    expect([...server.accounts.get("alice").stakes]).toEqual([[open.roundId, 20]]);
  });
});

describe("retries resend the same body (#238)", () => {
  it.each([["a 500", 500], ["a 503", 503], ["a network error", "network"], ["a lost answer after the server applied it", "lost"]])(
    "%s on the bet and on the settle: byte-identical repeats, applied once", async (_name, fault) => {
      const tab = await openTab({ cards: PLAIN });
      server.faults = [fault, fault];
      await tab.deal();
      await tick(1000);
      await tick(2000);
      server.faults = [fault, fault];
      await tab.finish();
      await tick(1000);
      await tick(2000);
      expect(bets()).toHaveLength(3);
      expect(settles()).toHaveLength(3);
      expect(new Set(bets().map((r) => r.raw)).size).toBe(1);
      expect(new Set(settles().map((r) => r.raw)).size).toBe(1);
      expect(settles()[0].round).toBeDefined(); // the summary is part of what repeats
      expect([balance(), tab.shown()]).toEqual([1010, 1010]);
      expect(error).not.toHaveBeenCalled();
    });
});

describe("refusals (#238)", () => {
  it("a refused opening bet: no settle, no other spot bet sent, and the next round uses a fresh id", async () => {
    const nineteens = ["10", "10", "10", "9", "9", "7"]; // two 19s against 17, once for each deal
    const tab = await openTab({ cards: [...nineteens, ...nineteens], settings: { handSpots: 2 } });
    server.faults = [{ message: "Insufficient credits." }];
    await tab.deal(10, 10);
    await tick(5000);
    expect(tab.state).toMatchObject({ phase: PRE_DEAL, hands: [], pendingBets: [] });
    expect(server.sent).toHaveLength(1);
    expect([balance(), tab.shown()]).toEqual([1000, 1000]);

    await tab.deal(10, 10);
    await tab.finish();
    const [refused, ...after] = server.sent;
    expect(new Set(after.map((r) => r.roundId)).size).toBe(1);
    expect(after[0].roundId).not.toBe(refused.roundId);
    expect([balance(), tab.shown()]).toEqual([1020, 1020]);
  });

  it.each(["That round is already settled.", "Round id can't be empty."])(
    "'%s' on the opening bet: sent once, the round is cancelled, nothing is taken", async (message) => {
      const tab = await openTab({ cards: PLAIN });
      server.faults = [{ message }];
      await tab.deal();
      await tick(20_000);
      expect(server.sent).toHaveLength(1);
      expect(tab.state).toMatchObject({ phase: PRE_DEAL, hands: [], betCircle: 0 });
      expect(tab.state.notice).toBe("The server refused your bet, so the round was cancelled.");
      expect([balance(), tab.shown()]).toEqual([1000, 1000]);
    });

  it.each(["That round is already settled.", "Round id can't be empty."])(
    "'%s' on a double: the hand plays for its first stake and the screen matches the server after the settle", async (message) => {
      const tab = await openTab({ cards: ["6", "10", "5", "7", "10"] });
      await tab.deal();
      await tick();
      server.faults = [{ message }];
      act(() => tab.actions.double(0));
      await flush();
      expect(tab.state.notice).toBe("The server refused $10 of your stake; that hand plays for less.");
      expect([balance(), tab.shown()]).toEqual([990, 990]);
      await tab.finish();
      expect(settles()).toEqual([expect.objectContaining({ payout: 20, roundId: bets()[0].roundId })]);
      expect([balance(), tab.shown()]).toEqual([1010, 1010]);
    });

  it.each(["That round is already settled.", "Round id can't be empty."])(
    "'%s' on the settle: sent once, the payout is said to be unpaid and the balance is the server's", async (message) => {
      const tab = await openTab({ cards: PLAIN });
      await tab.deal();
      await tick();
      server.faults = [{ message }];
      await tab.finish();
      await tick(20_000);
      expect(settles()).toHaveLength(1);
      expect(tab.state.payoutNotice).toBe("The server refused your $20 payout; it was not paid.");
      expect([balance(), tab.shown(), tab.player.creditChange]).toEqual([990, 990, null]);

      await tab.next();
      await tab.deal(); // and the next round is unaffected
      await tab.finish();
      expect(settles()[1].roundId).not.toBe(settles()[0].roundId);
      expect([balance(), tab.shown()]).toEqual([1000, 1000]);
    });
});

describe("sign-out and another player (#238)", () => {
  it("a settle still retrying at sign-out is never sent as the next player, whose round has its own id", async () => {
    const tab = await openTab({ cards: PLAIN });
    await tab.deal();
    await tick();
    server.faults = [503];
    await tab.finish();
    act(() => tab.player.logout());
    await flush();
    await tab.login("bob");
    await tick(20_000);
    await tab.deal();
    await tab.finish();

    const [alice, bob] = ["alice", "bob"].map((who) => server.sent.filter((r) => r.who === who));
    expect(alice.map((r) => r.path)).toEqual(["/ledger/bet", "/ledger/settle"]);
    expect(bob.map((r) => r.path)).toEqual(["/ledger/bet", "/ledger/settle"]);
    expect(new Set(bob.map((r) => r.roundId)).size).toBe(1);
    expect(bob[0].roundId).not.toBe(alice[0].roundId);
    expect([balance("alice"), balance("bob"), tab.shown()]).toEqual([990, 1010, 1010]);
  });

  it("the same player signing in again mid-round starts a new id", async () => {
    const tab = await openTab({ cards: PLAIN });
    await tab.deal();
    act(() => tab.player.logout());
    await flush();
    await tab.login("alice");
    await tick();
    await tab.deal();
    await tab.finish();
    expect(bets()[1].roundId).not.toBe(bets()[0].roundId);
    expect(settles().map((r) => r.roundId)).toEqual([bets()[1].roundId]);
  });
});

describe("two tabs on one account (#238)", () => {
  it.each([["the first dealt", [0, 1]], ["the second dealt", [1, 0]]])(
    "both keep their payout when %s settles first", async (_name, order) => {
      const a = await openTab({ cards: PLAIN });
      const b = await openTab({});
      await a.deal(10);
      await b.deal(50);
      expect(balance()).toBe(940);
      for (const tab of order.map((i) => [a, b][i])) await tab.finish();
      expect(settles().map((r) => r.payout).sort((x, y) => x - y)).toEqual([20, 100]);
      expect(new Set(server.sent.map((r) => r.roundId)).size).toBe(2);
      expect(balance()).toBe(1060);
      expect([a.state.payoutNotice, b.state.payoutNotice]).toEqual([null, null]);
    });
});
