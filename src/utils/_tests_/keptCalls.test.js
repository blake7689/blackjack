import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { decided, isFresh, loadKept, payoutOf, saveKept } from "../keptCalls";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2027, 0, 1);
const settle = { kind: "settle", amount: 20, requestId: "r2", roundId: "a", round: { v: 1 }, at: NOW };
const bet = { kind: "bet", amount: 10, newRound: true, requestId: "r1", roundId: "a", at: NOW };
const WHO = '["alice","alice@t.test"]';
const put = (value) => sessionStorage.setItem("bj.owed", typeof value === "string" ? value : JSON.stringify(value));

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  sessionStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("keptCalls (#260)", () => {
  it("keeps only the calls of rounds with a settle, and only a settle is a payout", () => {
    const other = { ...bet, requestId: "r3", roundId: "b" };
    expect(decided([bet, other, settle])).toEqual([bet, settle]);
    expect(decided([bet, other])).toEqual([]);
    expect([payoutOf(settle), payoutOf({ ...settle, amount: 0 }), payoutOf(bet), payoutOf(undefined)]).toEqual([20, 0, 0, 0]);
  });

  it("is fresh for just under 30 days", () => {
    expect([isFresh({ at: NOW - 30 * DAY + 1 }), isFresh({ at: NOW - 30 * DAY })]).toEqual([true, false]);
  });

  it("stores and reads back jobs in order, and removes the key when nothing is kept", () => {
    saveKept(new Map([[WHO, [bet, settle]]]));
    expect(loadKept()).toEqual(new Map([[WHO, [bet, settle]]]));
    saveKept(new Map());
    expect(sessionStorage.getItem("bj.owed")).toBeNull();
    expect(loadKept()).toEqual(new Map());
  });

  it.each([
    ["not JSON", "{oops"], ["empty text", ""], ["null", "null"], ["a number", "7"], ["a string", '"abc"'], ["a list", "[1]"],
    ["a player with no list", { [WHO]: { 0: settle } }], ["an empty list", { [WHO]: [] }],
  ])("%s: nothing was kept, and it does not throw", (_, text) => {
    put(text);
    expect(loadKept()).toEqual(new Map());
  });

  it.each([
    ["null", null], ["a number", 3], ["a top-up", { ...settle, kind: "topup" }], ["no kind", { ...settle, kind: undefined }],
    ["a bet without newRound", { ...bet, newRound: undefined }], ["an amount as text", { ...settle, amount: "20" }],
    ["a negative amount", { ...settle, amount: -1 }], ["no amount", { ...settle, amount: null }], ["an empty requestId", { ...settle, requestId: "" }],
    ["a number as requestId", { ...settle, requestId: 5 }], ["a number as roundId", { ...settle, roundId: 5 }], ["a text summary", { ...settle, round: "x" }],
    ["no time", { ...settle, at: undefined }], ["30 days old", { ...settle, at: NOW - 30 * DAY }],
  ])("an entry with %s is skipped and the good one beside it kept", (_, bad) => {
    put({ [WHO]: [bad, settle] });
    expect(loadKept()).toEqual(new Map([[WHO, [settle]]]));
  });

  it("a settle without a roundId or a summary is still usable", () => {
    const plain = { kind: "settle", amount: 0, requestId: "r", at: NOW };
    put({ [WHO]: [plain] });
    expect(loadKept()).toEqual(new Map([[WHO, [plain]]]));
  });

  it("a write that fails removes the older copy, so a reload cannot send what was answered", () => {
    put({ [WHO]: [settle] });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    expect(() => saveKept(new Map([[WHO, [bet]]]))).not.toThrow();
    expect(sessionStorage.getItem("bj.owed")).toBeNull();
  });

  it("blocked storage: reading and writing do nothing, quietly", () => {
    const blocked = () => { throw new Error("blocked"); };
    for (const method of ["getItem", "setItem", "removeItem"]) vi.spyOn(Storage.prototype, method).mockImplementation(blocked);
    expect(() => saveKept(new Map([[WHO, [bet]]]))).not.toThrow();
    expect(() => saveKept(new Map())).not.toThrow();
    expect(loadKept()).toEqual(new Map());
  });
});
