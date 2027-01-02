import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { guardImport } from "../lazyReload";

const KEY = "bj.chunkReload";
const boom = new Error("Failed to fetch dynamically imported module");
let reload;

beforeEach(() => {
  sessionStorage.clear();
  reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("guardImport (#169)", () => {
  it("returns the module and clears the flag when the chunk loads", async () => {
    sessionStorage.setItem(KEY, "1");
    expect(await guardImport(async () => ({ default: 1 }))()).toEqual({ default: 1 });
    expect(sessionStorage.getItem(KEY)).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it("still returns the module when storage is blocked", async () => {
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("blocked"); });
    expect(await guardImport(async () => ({ default: 2 }))()).toEqual({ default: 2 });
  });

  it("on the first failure sets the flag, reloads once and never settles", async () => {
    const settled = vi.fn();
    guardImport(() => Promise.reject(boom))().then(settled, settled);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(sessionStorage.getItem(KEY)).toBe("1");
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
  });

  it("answers stuck() when the flag is already set, so a second failure does not loop (#260)", async () => {
    sessionStorage.setItem(KEY, "1");
    expect(await guardImport(() => Promise.reject(boom), () => "stuck")()).toBe("stuck");
    expect(reload).not.toHaveBeenCalled();
  });

  it.each(["getItem", "setItem"])("answers stuck() when the flag cannot be kept (%s blocked) (#260)", async (method) => {
    vi.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error("blocked"); });
    expect(await guardImport(() => Promise.reject(boom), () => "stuck")()).toBe("stuck");
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("guardImport while a reload is not safe (#256)", () => {
  const stuck = () => "stuck";
  const offline = () => vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const warn = (e) => e.preventDefault(); // what a round in play or unsaved work adds
  afterEach(() => window.removeEventListener("beforeunload", warn));

  it.each([
    ["offline", () => { offline(); return () => vi.restoreAllMocks(); }],
    ["the app would warn about leaving", () => { window.addEventListener("beforeunload", warn); return () => window.removeEventListener("beforeunload", warn); }],
  ])("%s: answers stuck() without reloading, never asks for the chunk again, and reloads once when it is safe", async (_, block) => {
    const load = vi.fn(() => Promise.reject(boom));
    const guarded = guardImport(load, stuck);
    const unblock = block();
    expect(await guarded()).toBe("stuck");
    expect(await guarded()).toBe("stuck");
    expect(reload).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(KEY)).toBeNull(); // no reload is used up
    unblock();
    guarded();
    await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce());
    expect(load).toHaveBeenCalledOnce();
  });

  it("after the one reload is used up: stuck() while unsafe and once safe, never the chunk's error (#260)", async () => {
    sessionStorage.setItem(KEY, "1");
    const online = offline();
    const load = vi.fn(() => Promise.reject(boom));
    const guarded = guardImport(load, stuck);
    expect(await guarded()).toBe("stuck");
    online.mockReturnValue(true);
    expect(await guarded()).toBe("stuck");
    expect(reload).not.toHaveBeenCalled();
    expect(load).toHaveBeenCalledOnce();
  });
});
