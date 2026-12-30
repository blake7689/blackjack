import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { getRounds, getRoundStats, getRecentRounds } from "../playerEngine";

// The history reads (#15), at the request level: only fetch is fake.
let urls;
let answer; // url -> body
const reply = (body) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => "" });
const params = (url) => Object.fromEntries(new URL(url, "http://api.test").searchParams);

beforeEach(() => {
  urls = [];
  answer = () => ({ items: [], nextBefore: null, daily: [] });
  vi.stubGlobal("fetch", vi.fn(async (url) => { urls.push(url); return reply(answer(url)); }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("history reads", () => {
  it("send only the filters that are set, encoded", async () => {
    await getRounds({ from: "2026-12-11T12:00:00.000Z", preset: "Atlantic City", limit: 50 });
    await getRounds({ from: undefined, preset: "", limit: 50 });
    await getRoundStats({ from: null, preset: "" });
    expect(urls[0]).toContain("/player/me/rounds?");
    expect(params(urls[0])).toEqual({ from: "2026-12-11T12:00:00.000Z", preset: "Atlantic City", limit: "50" });
    expect(params(urls[1])).toEqual({ limit: "50" });
    expect(urls[2].endsWith("/player/me/rounds/stats")).toBe(true);
  });

  it("wait out a cold API", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    await getRounds({});
    await getRoundStats({});
    expect(timeout.mock.calls).toEqual([[90000], [90000]]);
  });

  it.each([null, {}, { items: {}, daily: 1 }])("treat an answer without its list (%j) as a failure", async (body) => {
    answer = () => body;
    await expect(getRounds({})).rejects.toThrow("Unexpected answer from the server");
    await expect(getRoundStats({})).rejects.toThrow("Unexpected answer from the server");
  });

  // Ids count down from `total`, 100 a page.
  const pagesOf = (total) => (url) => {
    const before = Number(params(url).before ?? total + 1);
    const items = Array.from({ length: Math.min(100, before - 1) }, (_, i) => ({ id: before - 1 - i }));
    return { items, nextBefore: items.at(-1).id > 1 ? items.at(-1).id : null };
  };

  it("getRecentRounds pages 100 at a time until the last page", async () => {
    answer = pagesOf(250);
    const got = await getRecentRounds({ preset: "Vegas" }, () => false);
    expect(got.items.map((r) => r.id)).toEqual(Array.from({ length: 250 }, (_, i) => 250 - i));
    expect(got.more).toBe(false);
    expect(urls.map(params)).toEqual([{ preset: "Vegas", limit: "100" }, { preset: "Vegas", limit: "100", before: "151" }, { preset: "Vegas", limit: "100", before: "51" }]);
  });

  it("getRecentRounds stops at 1,000 and says there are more", async () => {
    answer = pagesOf(1001);
    const got = await getRecentRounds({}, () => false);
    expect([urls.length, got.items.length, got.more]).toEqual([10, 1000, true]);
  });

  it("getRecentRounds stops paging once nobody wants the answer", async () => {
    answer = pagesOf(1001);
    const got = await getRecentRounds({}, () => urls.length >= 2);
    expect([urls.length, got.items.length, got.more]).toEqual([2, 200, true]);
  });
});
