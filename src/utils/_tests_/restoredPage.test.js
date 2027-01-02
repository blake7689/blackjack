import { describe, it, expect, vi, afterEach } from "vitest";

// A page back from the back/forward cache (#260). Once a page has reloaded it sends, warns of and keeps nothing more, so every test has its own
// modules and watcher (as main.jsx starts one) and takes their listeners off again. e2e/restored.spec.js does it with a real browser's cache.
const fire = (type, persisted) => window.dispatchEvent(Object.assign(new Event(type), { persisted }));
const warns = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
const warn = (e) => e.preventDefault(); // what a round in play or unsaved work adds
const calls = (requestId) => new Map([["alice", [{ kind: "settle", amount: 20, requestId, roundId: "a", at: 1 }]]]);
const A = JSON.stringify(Object.fromEntries(calls("a")));
const B = JSON.stringify(Object.fromEntries(calls("b")));
const owed = () => sessionStorage.getItem("bj.owed");
const setOwed = (text) => (text === null ? sessionStorage.removeItem("bj.owed") : sessionStorage.setItem("bj.owed", text));

let listeners, reload, fetch;
async function load() {
  vi.resetModules();
  listeners = vi.spyOn(window, "addEventListener");
  reload = vi.fn();
  fetch = vi.fn(async () => ({ ok: true, status: 204 }));
  vi.stubGlobal("location", { ...window.location, reload });
  vi.stubGlobal("fetch", fetch);
  const modules = { ...(await import("../api")), ...(await import("../keptCalls")) };
  (await import("../restoredPage")).watchRestoredPage();
  return modules;
}
afterEach(() => {
  for (const args of listeners.mock.calls) window.removeEventListener(...args);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

// Leaves the page with one token and stored text, and shows it again with another.
function leaveAndReturn({ setToken, clearToken }, [token, text], [tokenBack, textBack], persisted = true) {
  const put = (value) => (value === null ? clearToken() : setToken(value));
  put(token);
  setOwed(text);
  fire("pagehide", persisted);
  put(tokenBack);
  setOwed(textBack);
  fire("pageshow", persisted);
}

describe("watchRestoredPage (#260)", () => {
  it.each([
    ["the same sign-in, nothing kept", ["a", null], ["a", null], true],
    ["the same sign-in and the same kept payout", ["a", A], ["a", A], true],
    ["still signed out", [null, null], [null, null], true],
    ["a page shown without the cache", ["a", null], ["b", A], false],
  ])("does nothing for %s", async (_, left, back, persisted) => {
    const page = await load();
    leaveAndReturn(page, left, back, persisted);
    await page.apiGet("/x");
    window.addEventListener("beforeunload", warn);
    expect([reload.mock.calls.length, fetch.mock.calls.length, warns()]).toEqual([0, 1, true]);
    page.saveKept(calls("b"));
    expect(owed()).toBe(B); // it still keeps what it owes
  });

  it.each([
    ["another sign-in", ["a", null], ["b", null]],
    ["another sign-in, the same kept payout", ["a", A], ["b", A]],
    ["a payout a later page kept", ["a", null], ["a", A]],
    ["other kept payouts", ["a", A], ["a", B]],
    ["a kept payout a later page has sent", ["a", A], ["a", null]],
  ])("with %s: reloads, sends and keeps nothing more, and its own warnings do not hold the reload", async (_, left, back) => {
    const page = await load();
    window.addEventListener("beforeunload", warn);
    leaveAndReturn(page, left, back);
    const answered = vi.fn();
    page.apiGet("/x").then(answered, answered);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect([reload.mock.calls.length, fetch.mock.calls.length, answered.mock.calls.length, warns()]).toEqual([1, 0, 0, false]);
    // its timers run on: neither a write nor an empty list may touch what the later page stored
    page.saveKept(calls("old"));
    expect(owed()).toBe(back[1]);
    page.saveKept(new Map());
    expect(owed()).toBe(back[1]);
  });

  it("with storage blocked: no error and no reload", async () => {
    const blocked = () => { throw new Error("blocked"); };
    for (const method of ["getItem", "setItem", "removeItem"]) vi.spyOn(Storage.prototype, method).mockImplementation(blocked);
    const page = await load();
    const errors = vi.fn();
    window.addEventListener("error", errors);
    fire("pagehide", true);
    fire("pageshow", true);
    expect(() => page.saveKept(calls("a"))).not.toThrow();
    expect([reload.mock.calls.length, errors.mock.calls.length]).toEqual([0, 0]);
  });
});
