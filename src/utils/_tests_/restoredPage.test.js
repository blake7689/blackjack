import { describe, it, expect, vi, afterEach } from "vitest";
import { watchRestoredPage } from "../restoredPage";
import { apiGet, setToken, clearToken } from "../api";

// A page back from the back/forward cache (#260). One watcher for the file, as main.jsx starts one; the test that reloads comes last, because a
// page that has reloaded sends nothing and warns of nothing from then on. e2e/restored.spec.js does it with a real browser's cache.
const fire = (type, persisted) => window.dispatchEvent(Object.assign(new Event(type), { persisted }));
const warns = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
const warn = (e) => e.preventDefault(); // what a round in play or unsaved work adds
const reload = vi.fn();
const fetch = vi.fn(async () => ({ ok: true, status: 204 }));
watchRestoredPage();

afterEach(() => { vi.unstubAllGlobals(); reload.mockClear(); fetch.mockClear(); });
const stub = () => { vi.stubGlobal("location", { ...window.location, reload }); vi.stubGlobal("fetch", fetch); };

describe("watchRestoredPage (#260)", () => {
  it.each([
    ["the same sign-in", "a", "a", true],
    ["still signed out", null, null, true],
    ["a page shown without the cache", "a", "b", false],
  ])("does nothing for %s", async (_, before, after, persisted) => {
    stub();
    if (before) setToken(before); else clearToken();
    fire("pagehide", persisted);
    if (after) setToken(after); else clearToken();
    fire("pageshow", persisted);
    await apiGet("/x");
    window.addEventListener("beforeunload", warn);
    expect([reload.mock.calls.length, fetch.mock.calls.length, warns()]).toEqual([0, 1, true]);
    window.removeEventListener("beforeunload", warn);
  });

  it("with another sign-in: reloads, sends nothing more, and its own warnings do not hold the reload", async () => {
    stub();
    window.addEventListener("beforeunload", warn);
    setToken("a");
    fire("pagehide", true);
    setToken("b");
    fire("pageshow", true);
    const answered = vi.fn();
    apiGet("/x").then(answered, answered);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect([reload.mock.calls.length, fetch.mock.calls.length, answered.mock.calls.length, warns()]).toEqual([1, 0, 0, false]);
  });
});
