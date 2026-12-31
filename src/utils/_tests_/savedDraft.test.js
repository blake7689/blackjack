// The strategy draft kept across a sign-out (#238): sessionStorage, read back only for the user name it was written under.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { dropDraft, keepDraft, strategyDrafts, takeDraft } from "../strategy/savedDraft";
import { basicChart } from "../strategy/charts";
import { initialGameState } from "../gameReducer";
import { draftOf } from "../strategy/draft";

const KEY = "bj.strategyDraft";
const ID = "0f8fad5b-d9cb-469f-a165-708677289501";
const draft = { ...draftOf({ id: ID, name: "Mine", chart: basicChart(initialGameState.settings), deviations: true, betRamp: "10:1,2,3,4,5" }, true), name: "Edited" };
const stored = () => JSON.parse(sessionStorage.getItem(KEY));

beforeEach(() => sessionStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("keepDraft / takeDraft", () => {
  it("hands back the draft for the user it was kept for, without its error or note", () => {
    keepDraft("alice", { ...draft, error: "Boom", note: "Saved" });
    expect(stored().user).toBe("alice");
    expect(takeDraft("alice")).toEqual({ ...draft, error: "", note: "" });
    expect(takeDraft("alice")).toEqual({ ...draft, error: "", note: "" }); // reading does not delete a match
  });

  it("deletes it unread for another user", () => {
    keepDraft("alice", draft);
    expect(takeDraft("bob")).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(takeDraft("alice")).toBeNull();
  });

  it("is null, and leaves nothing, when nothing was kept", () => {
    expect(takeDraft("alice")).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("drops corrupt JSON and anything that is not a draft", () => {
    sessionStorage.setItem(KEY, "{not json");
    expect(takeDraft("alice")).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    for (const bad of ["null", "5", JSON.stringify({ user: "alice" }), JSON.stringify({ user: "alice", draft: null })]) {
      sessionStorage.setItem(KEY, bad);
      expect(takeDraft("alice"), bad).toBeNull();
      expect(sessionStorage.getItem(KEY), bad).toBeNull();
    }
  });

  it.each([
    ["a chart of the wrong length", { chart: draft.chart.slice(1) }],
    ["a chart with an unknown move", { chart: `X${draft.chart.slice(1)}` }],
    ["no chart", { chart: undefined }],
    ["an id that is not a string", { id: 5 }],
    ["a name that is not a string", { name: null }],
    ["deviations that are not a boolean", { deviations: "yes" }],
    ["a bet switch that is not a boolean", { bet: 1 }],
    ["a unit that is not a string", { unit: 25 }],
    ["four ramp units", { units: ["1", "2", "3", "4"] }],
    ["ramp units that are not strings", { units: ["1", "2", "3", "4", 5] }],
    ["ramp units that are not a list", { units: "1,2,3,4,5" }],
    ["exists that is not a boolean", { exists: "true" }],
    ["a base that is not a string", { base: null }],
  ])("drops a draft with %s", (_, patch) => {
    sessionStorage.setItem(KEY, JSON.stringify({ user: "alice", draft: { ...draft, ...patch } }));
    expect(takeDraft("alice")).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("is a miss, not a crash, when storage throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(takeDraft("alice")).toBeNull();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    expect(() => keepDraft("alice", draft)).not.toThrow();
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(() => dropDraft()).not.toThrow();
  });
});

describe("holds (#256): whether this very draft would be handed back", () => {
  const holds = (user = "alice", value = draft) => strategyDrafts.holds(user, value);

  it("is true once it is kept, whatever its error or note says by then", () => {
    keepDraft("alice", draft);
    expect(holds()).toBe(true);
    expect(holds("alice", { ...draft, error: "Boom", note: "Saved" })).toBe(true);
  });

  it("is false with nothing kept, an older edit kept, or another user's copy", () => {
    expect(holds()).toBe(false);
    keepDraft("alice", draft);
    expect(holds("alice", { ...draft, name: "Edited again" })).toBe(false);
    expect(holds("bob")).toBe(false);
  });

  it("is false for a draft that would be refused when read back", () => {
    const bad = { ...draft, units: [] };
    keepDraft("alice", bad);
    expect(holds("alice", bad)).toBe(false);
  });

  it("is false when storage cannot be read", () => {
    keepDraft("alice", draft);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(holds()).toBe(false);
  });
});

describe("dropDraft", () => {
  it("forgets what was kept", () => {
    keepDraft("alice", draft);
    dropDraft();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });
});
