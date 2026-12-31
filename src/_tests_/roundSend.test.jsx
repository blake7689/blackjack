import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, act } from "@testing-library/react";
import { PlayerProvider } from "../providers/PlayerProvider";
import { usePlayer } from "../hooks/usePlayer";
import { gameReducer } from "../utils/gameReducer";
import { RULE_PRESETS } from "../utils/rulePresets";
import { GamePhases } from "../utils/constants/gamePhases";
import { playRound } from "../utils/_tests_/stackedShoe";

// #15: what the settle request really carries. The real PlayerProvider, playerEngine and api.js; only fetch is fake, and every
// assertion reads the bytes it was given. The events come from the real reducer.

let settles; // the raw request bodies of POST /ledger/settle
let failures; // how many settle calls get no answer first

const reply = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });

async function fakeFetch(url, { method, body }) {
  const path = url.match(/\/(auth|player|ledger)\/.*$/)[0];
  switch (`${method} ${path}`) {
    case "POST /auth/login": return reply({ accessToken: "dummy-token" });
    case "GET /player/me": return reply({ userName: "alice", email: "alice@t.test", credits: 1000 });
    case "POST /ledger/settle":
      settles.push(body);
      if (failures > 0) { failures -= 1; throw new TypeError("Failed to fetch"); }
      return reply({ credits: 1000 });
    default: throw new Error(`no fake for ${method} ${path}`);
  }
}

beforeEach(() => {
  settles = [];
  failures = 0;
  sessionStorage.clear();
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  sessionStorage.clear();
});

const flush = () => act(async () => { for (let i = 0; i < 60; i++) await Promise.resolve(); });

async function signedIn() {
  const ctx = {};
  function Probe() {
    Object.assign(ctx, usePlayer());
    return null;
  }
  render(<PlayerProvider><Probe /></PlayerProvider>);
  ctx.signIn = () => act(async () => { await ctx.login({ usernameOrEmail: "alice", password: "dummy" }); });
  ctx.settle = async (event) => {
    act(() => ctx.applyCreditEvent(event, vi.fn()));
    await flush();
  };
  await ctx.signIn();
  return ctx;
}

const settleEvent = (state) => state.creditEvents.filter((e) => e.kind === "settle").at(-1);
// A $10 round the player wins: 19 against 17.
const simpleRound = () => playRound({ cards: ["10", "10", "9", "7"], rules: RULE_PRESETS.Vegas });
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const SHOE_ID = new RegExp(`^(${UUID}):(\\d+)$`);

// The API's column limits (blackJackAPI Services/RoundSummary.cs): a summary outside any of them writes no row.
function expectStorable(round) {
  const within = (value, min, max) => expect(Number.isInteger(value) && value >= min && value <= max, `${value} in ${min}-${max}`).toBe(true);
  within(round.spots, 1, 3);
  within(round.hands, 1, 12);
  for (const count of [round.wins, round.losses, round.pushes, round.blackjacks]) within(count, 0, 12);
  within(round.decisions, 0, 200);
  within(round.misses, 0, round.decisions);
  expect(round.shoeId.length).toBeLessThanOrEqual(80);
  expect(round.preset.length).toBeLessThanOrEqual(20);
  expect(Object.getPrototypeOf(round.detail)).toBe(Object.prototype);
  expect(JSON.stringify(round.detail).length).toBeLessThanOrEqual(8000);
}

describe("the settle request's round (#15)", () => {
  it("carries the summary with a shoeId and no shoeSeq, beside the unchanged payout and requestId", async () => {
    const ctx = await signedIn();
    const event = settleEvent(simpleRound().state);
    await ctx.settle(event);

    expect(settles).toHaveLength(1);
    const body = JSON.parse(settles[0]);
    expect(Object.keys(body)).toEqual(["payout", "requestId", "round"]);
    expect(body.payout).toBe(20);
    expect(body.requestId).toMatch(new RegExp(`^${UUID}$`));
    const { shoeSeq, ...summary } = event.round;
    expect(body.round).toEqual({ ...summary, shoeId: expect.stringMatching(SHOE_ID) });
    expect(body.round.shoeId.match(SHOE_ID)[2]).toBe(String(shoeSeq));
    expectStorable(body.round);
  });

  it("sends the identical body on every retry", async () => {
    vi.useFakeTimers();
    const ctx = await signedIn();
    failures = 2;
    await ctx.settle(settleEvent(simpleRound().state));
    await act(async () => { await vi.advanceTimersByTimeAsync(1000 + 2000); });
    await flush();
    expect(settles).toHaveLength(3);
    expect(new Set(settles).size).toBe(1); // the same bytes: the server replays, never applies twice
    expect(JSON.parse(settles[0]).round.shoeId).toMatch(SHOE_ID);
  });

  it("names the shoe with an id of this sign-in: kept for its rounds, new after signing in again", async () => {
    const ctx = await signedIn();
    const event = settleEvent(simpleRound().state);
    await ctx.settle(event);
    await ctx.settle({ ...event, seq: event.seq + 1 });
    act(() => ctx.logout());
    await ctx.signIn();
    await ctx.settle({ ...event, seq: event.seq + 2 });

    const ids = settles.map((raw) => JSON.parse(raw).round.shoeId.match(SHOE_ID)[1]);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  // The reducer leaves these off; the settle must go out exactly as before history existed.
  it.each([
    ["no summary on the event", () => ({ seq: 1, kind: "settle", amount: 20 })],
    ["an oversized summary", () => {
      const { state } = simpleRound();
      return settleEvent(gameReducer({ ...state, phase: GamePhases.RESULTS, betShoe: "x".repeat(8001) }, { type: "FINISH_RESULTS" }));
    }],
    ["a summary that throws", () => {
      const { state } = simpleRound();
      return settleEvent(gameReducer({ ...state, phase: GamePhases.RESULTS, strategy: null, roundStrategy: null }, { type: "FINISH_RESULTS" }));
    }],
  ])("with %s, sends exactly the payout and the request id", async (_, make) => {
    const ctx = await signedIn();
    await ctx.settle(make());
    expect(settles).toHaveLength(1);
    expect(JSON.parse(settles[0])).toEqual({ payout: 20, requestId: expect.stringMatching(new RegExp(`^${UUID}$`)) });
  });

  it("the largest round (3 spots, 12 hands) fits the API's columns and its 32 KB body limit", async () => {
    const ctx = await signedIn();
    const spotCards = ["8", "8", ...Array(20).fill("2")];
    const turns = ["split", "split", "split", ...Array(4).fill(["hit", "hit", "hit", "hit", "stand"]).flat()];
    const big = playRound({
      cards: ["8", "8", "8", "6", "8", "8", "8", "10", ...spotCards, ...spotCards, ...spotCards, "2", "2"],
      bets: [10, 10, 10], rules: RULE_PRESETS.Vegas,
      spotActions: { 0: [...turns], 1: [...turns], 2: [...turns] },
    });
    await ctx.settle(settleEvent(big.state));

    const body = JSON.parse(settles[0]);
    expect(body.round).toMatchObject({ spots: 3, hands: 12, decisions: 69 });
    expectStorable(body.round);
    expect(new TextEncoder().encode(settles[0]).length).toBeLessThanOrEqual(32 * 1024);
  });
});

describe("getShoeKey, how the Session range finds this sign-in's rounds (#15)", () => {
  it("is the start of the shoeId its settles carry, and new at each sign-in", async () => {
    const ctx = await signedIn();
    const first = ctx.getShoeKey();
    await ctx.settle(settleEvent(simpleRound().state));
    expect(JSON.parse(settles[0]).round.shoeId.startsWith(`${first}:`)).toBe(true);
    act(() => ctx.logout());
    await ctx.signIn();
    expect(ctx.getShoeKey()).not.toBe(first);
  });
});
