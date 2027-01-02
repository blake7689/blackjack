// Custom strategies (#3 phase 7) end to end in jsdom: the real GameProvider, StrategyProvider, api.js, /stats and Settings; only fetch is fake.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, within } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useNavigate } from "react-router-dom";
import Settings from "../pages/Settings";
import Stats from "../pages/Stats/Stats";
import { GameProvider } from "../providers/GameProvider";
import { PlayerContext } from "../context/PlayerContext";
import { useGameState } from "../hooks/useGame";
import { useStrategies } from "../hooks/useStrategies";
import { basicChart } from "../utils/strategy/charts";
import { draftOf } from "../utils/strategy/draft";
import { logoutPlayer } from "../utils/playerEngine";
import { initialGameState } from "../utils/gameReducer";
import { STRATEGIES, UNLOADED } from "../utils/strategy/recommend";
import { GamePhases } from "../utils/constants/gamePhases";
import { fakePlayer, NavButtons } from "./testUtils";

const CLASH = "Your account changed at the same time; try again.";
const LIMIT = "You can save at most 20 strategies.";
const ID = (n) => `0f8fad5b-d9cb-469f-a165-7086772895${String(n).padStart(2, "0")}`;
const CHART = basicChart(initialGameState.settings);
const rec = (n, name, patch) => ({ id: ID(n), name, chart: CHART, deviations: false, betRamp: null, ...patch });

const reply = (status, body) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
const ok = (body) => () => reply(200, body);
const no = (status, message, extra) => () => reply(status, { message, ...extra });
const offline = () => Promise.reject(new TypeError("Failed to fetch"));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

let server; // one handler per kind of request
let sent; // { method, path, body }
const of = (method, path = /strategies/) => sent.filter((r) => r.method === method && path.test(r.path));
const settingsSaves = () => sent.filter((r) => r.method !== "GET" && r.path === "/settings").map((r) => r.body); // PUT (whole) or PATCH (changed keys)
const listGets = () => of("GET", /^\/strategies$/).length;

beforeEach(() => {
  sent = [];
  sessionStorage.setItem("bj.token", "token"); // signed in: settings are saved
  server = {
    settings: ok({}), saveSettings: ok({}), list: ok([]), put: ok({}), del: () => reply(204),
    stats: ok({ rounds: 0, daily: [] }), rounds: ok({ items: [], nextBefore: null }),
  };
  vi.stubGlobal("fetch", vi.fn(async (url, { method, body, signal }) => {
    const path = new URL(url, "http://api.test").pathname.replace(/^.*\/player\/me/, "");
    sent.push({ method, path, body: body && JSON.parse(body) });
    if (path === "/settings") return (method === "GET" ? server.settings : server.saveSettings)();
    if (path === "/strategies") return server.list();
    if (path.startsWith("/strategies/")) return (method === "PUT" ? server.put : server.del)(signal);
    return (path.endsWith("stats") ? server.stats : server.rounds)();
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const flush = () => act(async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); });
const tick = async (ms) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); await flush(); };

async function mount({ path = "/stats#strategy" } = {}) {
  const ctx = {};
  const player = fakePlayer({ player: { userName: "alice", email: "a@example.com", firstName: "", lastName: "" }, getShoeKey: () => "key" });
  const Probe = () => { ctx.state = useGameState(); ctx.strategies = useStrategies(); ctx.nav = useNavigate(); return null; };
  const ui = () => (
    <MemoryRouter initialEntries={[path]}>
      <PlayerContext.Provider value={{ ...player }}>
        <GameProvider>
          <Probe />
          <NavButtons />
          <Routes><Route path="/stats" element={<Stats />} /><Route path="/settings" element={<Settings />} /><Route path="*" element={null} /></Routes>
        </GameProvider>
      </PlayerContext.Provider>
    </MemoryRouter>
  );
  const view = render(ui());
  await flush();
  ctx.signOut = async () => { player.player = null; view.rerender(ui()); await flush(); };
  ctx.signIn = async (userName = "bob") => { player.player = { userName, email: "b@example.com", firstName: "", lastName: "" }; view.rerender(ui()); await flush(); };
  ctx.go = async (to) => { act(() => ctx.nav(to)); await flush(); };
  return ctx;
}

const button = (name) => screen.getByRole("button", { name });
const press = async (name) => { fireEvent.click(button(name)); await flush(); };
const names = () => [...document.querySelectorAll(".ed-list li > span")].map((s) => s.textContent);
const editor = () => screen.queryByRole("group", { name: "Strategy editor" });
const nameBox = () => screen.getByLabelText("Name");
const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const cell = (id) => document.querySelector(`[data-cell="${id}"]`);
const radio = (name) => screen.getByRole("radio", { name });
const dialog = (name) => screen.queryByRole("dialog", name && { name });
const inDialog = async (name) => { fireEvent.click(within(dialog()).getByRole("button", { name })); await flush(); };
const pickCode = async (at, name) => {
  fireEvent.click(cell(at));
  fireEvent.click(within(dialog()).getByRole("radio", { name }));
  await flush();
};
const head = () => screen.getByRole("button", { name: /^Strategy/, expanded: true });
const error = () => screen.queryByRole("alert")?.textContent ?? "";
const picker = () => screen.getByRole("radiogroup", { name: "Strategy" });
const picked = () => within(picker()).getAllByRole("radio").filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent);
const unload = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
const edit = (name) => press(`Edit ${name}`);
// The editor's draft is saved by the page's one save bar (#256): there only while something is unsaved.
const bar = () => screen.queryByRole("region", { name: "Unsaved changes" });
const save = () => press("Save changes");
const savable = () => screen.queryByRole("button", { name: "Save changes" })?.getAttribute("aria-disabled") === "false";
const note = () => document.querySelector(".s-note")?.textContent ?? "";
const NOT_SAVED = "Your strategy isn't saved yet.";

describe("a new strategy", () => {
  it("is a copy of basic strategy for the current rules, saved under a new id and then listed", async () => {
    server.settings = ok({ v: 5, deckCount: 1, dealerHitsSoft17: false });
    const ctx = await mount();
    expect(screen.getByText("None of your own yet")).toBeTruthy();
    await press("New strategy");
    expect(document.activeElement.textContent).toBe("Strategy editor");
    expect(nameBox().value).toBe("My strategy");
    expect(document.querySelectorAll("[data-differs]")).toHaveLength(0);
    expect(screen.getByText(/differ from basic strategy.*: 0 in all\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull(); // nothing on the server yet
    expect(savable()).toBe(true); // unchanged, but never saved

    await save();
    const [put] = of("PUT");
    expect(put.path).toMatch(/^\/strategies\/[0-9a-f-]{36}$/);
    const chart = basicChart(ctx.state.settings);
    expect(chart).not.toBe(CHART);
    expect(put.body).toEqual({ name: "My strategy", chart, deviations: false, betRamp: null });
    expect(names()).toEqual(["My strategy"]);
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(button("Delete")).toBeTruthy();
    expect(bar()).toBeNull(); // nothing left to send
    expect(of("PUT")).toHaveLength(1);
  });

  it("opens a saved one as it was stored, and sends what was changed", async () => {
    const saved = rec(1, "Mine", { deviations: true, betRamp: "10:0,2,3,4,999", chart: `S${CHART.slice(1)}`, updatedAt: "2026-12-31T19:13:58.4476632Z" });
    server.list = ok([saved]);
    await mount();
    await edit("Mine");
    expect(screen.getByRole("switch", { name: /Deviations/ }).checked).toBe(true);
    expect(screen.getByRole("switch", { name: /Suggest a bet/ }).checked).toBe(true);
    expect(screen.getByLabelText("Unit").value).toBe("10");
    expect(screen.getByLabelText("Units at true count 5 or more").value).toBe("999");
    expect(cell("h5v2").dataset.code).toBe("S");
    expect(cell("h5v2").hasAttribute("data-differs")).toBe(true);
    expect(bar()).toBeNull(); // opened as stored: nothing unsaved
    fireEvent.click(screen.getByRole("switch", { name: /Deviations/ }));
    await save();
    // the version it was opened at goes back exactly as it came, all 7 fraction digits (#256)
    expect(of("PUT")[0].body).toEqual({ name: "Mine", chart: saved.chart, deviations: false, betRamp: "10:0,2,3,4,999", expectedUpdatedAt: "2026-12-31T19:13:58.4476632Z" });
  });

  it("needs a name, and sends it trimmed", async () => {
    await mount();
    await press("New strategy");
    type("Name", "   ");
    expect(screen.getByText("Give the strategy a name.")).toBeTruthy();
    expect(nameBox().getAttribute("aria-invalid")).toBe("true");
    await save();
    expect(of("PUT")).toHaveLength(0);
    expect(nameBox().maxLength).toBe(40);
    type("Name", "  Trimmed  ");
    await save();
    expect(of("PUT")[0].body.name).toBe("Trimmed");
  });

  it("checks the bet ramp before sending it as one string, and sends none when the switch is off", async () => {
    await mount();
    await press("New strategy");
    expect(screen.queryByLabelText("Unit")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: /Suggest a bet/ }));
    expect(screen.getByLabelText("Unit").value).toBe("25");
    for (const [unit, four] of [["0", "4"], ["25", "1000"], ["", "4"]]) {
      type("Unit", unit);
      type("Units at true count 4", four);
      expect(screen.getByText(/The unit is a whole number/)).toBeTruthy();
      await save();
    }
    expect(of("PUT")).toHaveLength(0);
    type("Unit", "5");
    type("Units at true count 4", "6");
    type("Units at true count 1 or less", "0");
    expect(screen.queryByText(/The unit is a whole number/)).toBeNull();
    await save();
    expect(of("PUT")[0].body.betRamp).toBe("5:0,1,2,6,8");
    fireEvent.click(screen.getByRole("switch", { name: /Suggest a bet/ }));
    await save();
    expect(of("PUT")[1].body.betRamp).toBeNull();
  });
});

describe("the chart", () => {
  const open = async () => { await mount(); await press("New strategy"); };
  const stops = () => [...document.querySelectorAll('.cc[tabindex="0"]')].map((c) => c.dataset.cell);
  const key = (k) => { fireEvent.keyDown(document.activeElement, { key: k }); return document.activeElement.dataset.cell; };

  it("shows hard, soft and pair rows against 2 to ace, each cell named in words", async () => {
    await open();
    const grid = () => screen.getByRole("grid");
    expect(grid().getAttribute("aria-label")).toBe("Hard hands against the dealer's card");
    expect(within(grid()).getAllByRole("gridcell")).toHaveLength(160);
    expect(cell("h11v6").getAttribute("aria-label")).toBe("Hard 11 vs 6: Double, else hit");
    fireEvent.click(radio(/^Soft/));
    expect(within(grid()).getAllByRole("gridcell")).toHaveLength(80);
    expect(cell("s18v9").getAttribute("aria-label")).toBe("Soft 18 vs 9: Hit");
    fireEvent.click(radio(/^Pairs/));
    expect(within(grid()).getAllByRole("gridcell")).toHaveLength(100);
    expect(cell("pAvA").getAttribute("aria-label")).toBe("Pair of aces vs A: Split");
    expect(stops()).toEqual(["p2v2"]);
  });

  it("has one tab stop, moved by the arrows, Home and End and held at the edges", async () => {
    await open();
    expect(stops()).toEqual(["h5v2"]);
    act(() => cell("h5v2").focus());
    expect(key("ArrowUp")).toBe("h5v2");
    expect(key("ArrowLeft")).toBe("h5v2");
    expect(key("ArrowRight")).toBe("h5v3");
    expect(key("ArrowDown")).toBe("h6v3");
    expect(key("End")).toBe("h6vA");
    expect(key("ArrowRight")).toBe("h6vA");
    expect(key("Home")).toBe("h6v2");
    for (let i = 0; i < 20; i++) key("ArrowDown");
    expect(key("x")).toBe("h20v2");
    expect(stops()).toEqual(["h20v2"]);
    fireEvent.click(radio(/^Soft/));
    expect(stops()).toEqual(["s13v2"]); // a new part starts at its first cell
  });

  it("changes a cell through the picker, outlines it against basic and counts it, then back", async () => {
    await open();
    fireEvent.click(cell("h11v6"));
    const open9 = dialog("Hard 11 vs 6");
    expect(open9.textContent).toContain("Basic strategy: Double, else hit");
    const options = within(open9).getAllByRole("radio");
    expect(options.map((o) => o.dataset.code)).toEqual(["H", "S", "D", "d", "R", "r"]); // no split on a hand that is no pair
    expect(document.activeElement).toBe(within(open9).getByRole("radio", { name: "Double, else hit" }));
    expect(document.activeElement.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(open9).getByRole("radio", { name: "Stand" }));
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(cell("h11v6"));
    expect(cell("h11v6").dataset.code).toBe("S");
    expect(cell("h11v6").dataset.differs).toBe("true");
    expect(cell("h11v6").getAttribute("aria-label")).toBe("Hard 11 vs 6: Stand. Changed from basic (Double, else hit)");
    expect(radio(/^Hard/).textContent).toBe("Hard 1 differ");
    expect(radio(/^Soft/).textContent).toBe("Soft 0 differ");
    expect(screen.getByText(/: 1 in all\./)).toBeTruthy();
    await pickCode("h11v6", "Double, else hit");
    expect(document.querySelectorAll("[data-differs]")).toHaveLength(0);
  });

  it("keeps the picker's focus inside, moves it with the arrows, and closes without a change on Escape, Cancel or the backdrop", async () => {
    await open();
    const openAt = () => { act(() => cell("h5v2").focus()); fireEvent.click(cell("h5v2")); };
    openAt();
    const on = () => document.activeElement.textContent;
    expect(on()).toBe("Hit");
    fireEvent.keyDown(document.activeElement, { key: "ArrowUp" });
    expect(on()).toBe("Surrender, else stand"); // wraps
    fireEvent.keyDown(document.activeElement, { key: "ArrowRight" });
    expect(on()).toBe("Hit");
    fireEvent.keyDown(document.activeElement, { key: "ArrowDown" });
    expect(on()).toBe("Stand");
    fireEvent.keyDown(document.activeElement, { key: "a" });
    expect(on()).toBe("Stand");
    const cancel = within(dialog()).getByRole("button", { name: "Cancel" });
    act(() => cancel.focus());
    fireEvent.keyDown(cancel, { key: "ArrowDown" });
    expect(document.activeElement).toBe(cancel); // the arrows belong to the options
    fireEvent.keyDown(cancel, { key: "Tab" });
    expect(document.activeElement).toBe(within(dialog()).getByRole("radio", { name: "Hit" }));
    fireEvent.keyDown(document.activeElement, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(cancel, { key: "Escape" });
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(cell("h5v2"));
    openAt();
    fireEvent.click(dialog()); // a click inside is not the backdrop
    expect(dialog()).toBeTruthy();
    fireEvent.click(document.querySelector(".dlg-overlay"));
    expect(dialog()).toBeNull();
    openAt();
    fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    expect(dialog()).toBeNull();
    expect(cell("h5v2").dataset.code).toBe("H");
  });
});

describe("the builder (#252)", () => {
  const open = async (settings = {}) => {
    server.settings = ok({ v: 5, ...settings });
    const ctx = await mount();
    await press("New strategy");
    return ctx;
  };
  const tools = () => screen.getByRole("radiogroup", { name: "Tapping a cell" });
  const tool = (name) => within(tools()).getByRole("radio", { name });
  const use = (name) => fireEvent.click(tool(name));
  const status = () => tools().previousElementSibling.textContent;
  const live = () => document.querySelector('span[aria-live="polite"]').textContent;
  const differs = () => [...document.querySelectorAll(".cc[data-differs]")].map((c) => c.dataset.cell);
  const resetChart = () => button("Reset chart");

  it("has a key naming every move's colour by its letter, the outline, and the count marks only with deviations", async () => {
    await open();
    const key = () => [...screen.getByRole("list", { name: "Key" }).querySelectorAll("li")];
    const moves = () => key().filter((li) => li.dataset.code).map((li) => [li.dataset.code, li.querySelector(".mv").dataset.short, li.textContent]);
    expect(moves()).toEqual([["H", "H", "Hit"], ["S", "S", "Stand"], ["D", "D", "Double, else hit"], ["d", "Ds", "Double, else stand"], ["P", "P", "Split"],
      ["p", "Ph", "Split if you can double after, else hit"], ["R", "Rh", "Surrender, else hit"], ["r", "Rs", "Surrender, else stand"], ["q", "Rp", "Surrender, else split"]]);
    expect(key().slice(9).map((li) => li.textContent)).toEqual(["Outline: you changed it"]);
    expect(screen.queryByText(/Insurance is not in the chart/)).toBeNull();
    expect(document.querySelectorAll("[data-count]")).toHaveLength(0);
    fireEvent.click(screen.getByRole("switch", { name: /Deviations/ }));
    expect(key().slice(9).map((li) => li.textContent)).toEqual(["Outline: you changed it", "+3another move at that count or more", "<0another move under that count"]);
    expect(screen.getByText("Insurance is not in the chart: take it at count +3 or more.")).toBeTruthy();
    expect(document.querySelectorAll("[data-count]").length).toBeGreaterThan(0);
  });

  it("offers each tool by name, one tab stop, the arrows picking the next one and wrapping", async () => {
    await open();
    const radios = () => within(tools()).getAllByRole("radio");
    fireEvent.click(radio(/^Pairs/)); // the split tools are on the pairs part only
    expect(radios().map((r) => r.getAttribute("aria-label"))).toEqual(["Open cell", "Hit", "Stand", "Double, else hit", "Double, else stand", "Split",
      "Split if you can double after, else hit", "Surrender, else hit", "Surrender, else stand", "Surrender, else split", "Reset cell"]);
    const on = () => radios().filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.getAttribute("aria-label"));
    const stop = () => radios().filter((r) => r.tabIndex === 0).map((r) => r.getAttribute("aria-label"));
    expect([on(), stop()]).toEqual([["Open cell"], ["Open cell"]]);
    expect(status()).toBe("Tap a cell to open it");
    act(() => tool("Open cell").focus());
    const arrow = (k) => fireEvent.keyDown(document.activeElement, { key: k });
    arrow("ArrowLeft"); // wraps
    expect([on(), stop(), document.activeElement.getAttribute("aria-label")]).toEqual([["Reset cell"], ["Reset cell"], "Reset cell"]);
    expect(status()).toBe("Tap cells to reset them");
    arrow("ArrowRight");
    arrow("ArrowDown");
    expect([on(), status()]).toEqual([["Hit"], "Tap cells: Hit"]);
    arrow("Escape");
    arrow("a");
    expect(on()).toEqual(["Hit"]);
    // the cell codes are on the move keys, so colour is not the only sign
    expect(radios().slice(1, -1).map((r) => r.querySelector("b").dataset.short)).toEqual(["H", "S", "D", "Ds", "P", "Ph", "Rh", "Rs", "Rp"]);
  });

  it("offers the split moves on pairs only, but keeps one a hard cell already holds", async () => {
    server.list = ok([{ id: "22222222-2222-4222-8222-222222222222", name: "Odd", definition: { chart: `P${CHART.slice(1)}`, deviations: false, betRamp: null } }]);
    await mount();
    await press("New strategy");
    const labels = () => within(tools()).getAllByRole("radio").map((r) => r.getAttribute("aria-label"));
    const codes = () => within(dialog()).getAllByRole("radio").map((o) => o.dataset.code);
    fireEvent.click(radio(/^Pairs/));
    use("Split");
    fireEvent.click(radio(/^Hard/));
    expect(labels()).not.toContain("Split");
    expect(tool("Open cell").getAttribute("aria-checked")).toBe("true"); // a tool that went is not left picked
    fireEvent.click(cell("h11v6"));
    expect(codes()).toEqual(["H", "S", "D", "d", "R", "r"]);
    fireEvent.keyDown(document.activeElement, { key: "Escape" });
    fireEvent.click(radio(/^Pairs/));
    fireEvent.click(cell("p8v6"));
    expect(codes()).toEqual(["H", "S", "D", "d", "P", "p", "R", "r", "q"]);
  });

  it("paints the picked move on each cell tapped, says so, keeps the focus there and saves it", async () => {
    await open();
    expect(cell("h11v6").getAttribute("aria-haspopup")).toBe("dialog");
    use("Stand");
    expect(cell("h11v6").getAttribute("aria-haspopup")).toBeNull();
    fireEvent.click(cell("h11v6"));
    expect(dialog()).toBeNull();
    expect([cell("h11v6").dataset.code, live(), document.activeElement]).toEqual(["S", "Hard 11 vs 6 set to Stand", cell("h11v6")]);
    fireEvent.click(cell("h16vA"));
    expect([cell("h16vA").dataset.code, live()]).toEqual(["S", "Hard 16 vs A set to Stand"]);
    fireEvent.click(cell("h20v2")); // already stands: said, not a change
    expect(differs()).toEqual(["h11v6", "h16vA"]);
    await save();
    const { chart } = of("PUT")[0].body;
    expect([...chart].filter((code, i) => code !== CHART[i])).toHaveLength(2);
  });

  it("outlines a changed cell, and the Reset cell tool puts it back", async () => {
    await open();
    use("Surrender, else stand");
    fireEvent.click(cell("h11v6"));
    fireEvent.click(cell("h5v2"));
    expect(differs()).toEqual(["h5v2", "h11v6"]);
    expect(cell("h5v2").getAttribute("aria-label")).toBe("Hard 5 vs 2: Surrender, else stand. Changed from basic (Hit)");
    use("Reset cell");
    fireEvent.click(cell("h11v6"));
    expect([differs(), cell("h11v6").dataset.code, live()]).toEqual([["h5v2"], "D", "Hard 11 vs 6 set to Double, else hit"]);
    fireEvent.click(cell("h6v2")); // unchanged: stays as it is
    expect(differs()).toEqual(["h5v2"]);
    use("Open cell");
    fireEvent.click(cell("h5v2"));
    expect(dialog("Hard 5 vs 2")).toBeTruthy();
  });

  it("offers Reset to basic in the dialog of a changed cell only, and gives the focus back to the cell", async () => {
    await open();
    act(() => cell("h11v6").focus());
    fireEvent.click(cell("h11v6"));
    expect(within(dialog()).queryByRole("button", { name: "Reset to basic" })).toBeNull();
    fireEvent.click(within(dialog()).getByRole("radio", { name: "Stand" }));
    fireEvent.click(cell("h11v6"));
    await inDialog("Reset to basic");
    expect([dialog(), cell("h11v6").dataset.code, differs()]).toEqual([null, "D", []]);
    expect(document.activeElement).toBe(cell("h11v6"));
  });

  it("asks before resetting the whole chart, counting every part, and keeps the changes if told to", async () => {
    await open();
    expect(resetChart().getAttribute("aria-disabled")).toBe("true");
    await press("Reset chart");
    expect(dialog()).toBeNull();
    use("Stand");
    fireEvent.click(cell("h5v2"));
    fireEvent.click(radio(/^Pairs/));
    fireEvent.click(cell("p2v2"));
    fireEvent.click(cell("pAvA"));
    expect(resetChart().getAttribute("aria-disabled")).toBe("false");
    act(() => resetChart().focus());
    await press("Reset chart");
    expect(dialog("Reset the whole chart?").textContent).toContain("Every changed cell (3) in Hard, Soft and Pairs goes back to basic strategy.");
    expect(document.activeElement.textContent).toBe("Keep my changes"); // the safe answer first
    fireEvent.keyDown(document.activeElement, { key: "Escape" });
    await flush();
    expect([dialog(), differs()]).toEqual([null, ["p2v2", "pAvA"]]);
    expect(document.activeElement).toBe(resetChart());
    await press("Reset chart");
    await inDialog("Keep my changes");
    expect(differs()).toEqual(["p2v2", "pAvA"]);
    await press("Reset chart");
    await inDialog("Reset chart");
    expect([dialog(), differs()]).toEqual([null, []]);
    expect(screen.getByText(/: 0 in all\./)).toBeTruthy();
    expect([radio(/^Hard/).textContent, radio(/^Pairs/).textContent]).toEqual(["Hard 0 differ", "Pairs 0 differ"]);
    expect(resetChart().getAttribute("aria-disabled")).toBe("true");
    await save();
    expect(of("PUT")[0].body.chart).toBe(CHART);
  });

  it.each([
    ["stands on soft 17", false, { h11vA: "+1", h12v6: "<-1", h10vA: "+4" }],
    ["hits soft 17", true, { h11vA: "<-1", h12v6: "<-3", h10vA: "+3" }],
  ])("marks the count plays of a table that %s, in the cell, its name and its dialog", async (_, dealerHitsSoft17, marks) => {
    await open({ dealerHitsSoft17, surrender: "late" });
    fireEvent.click(screen.getByRole("switch", { name: /Deviations/ }));
    for (const [at, mark] of Object.entries(marks)) expect(cell(at).dataset.count, at).toBe(mark);
    expect(cell("h16v10").dataset.count).toBe("+1"); // whatever the soft 17 rule
    expect(cell("h16v10").getAttribute("aria-label")).toBe("Hard 16 vs 10: Surrender, else hit. Count rule: at count +1 or more, stand when you can't surrender");
    fireEvent.click(cell("h16v10"));
    const described = dialog().getAttribute("aria-describedby").split(" ").map((id) => document.getElementById(id).textContent);
    expect(described).toEqual(["Basic strategy: Surrender, else hit", "Count rule: at count +1 or more, stand when you can't surrender."]);
    await inDialog("Cancel");
    fireEvent.click(cell("h5v2"));
    expect(dialog().getAttribute("aria-describedby").split(" ")).toHaveLength(1); // no rule, no line
  });

  it("marks 15 v 10 by the surrender rule, following the move in the cell", async () => {
    await open({ dealerHitsSoft17: false, surrender: "late" });
    fireEvent.click(screen.getByRole("switch", { name: /Deviations/ }));
    const marks = () => cell("h15v10").dataset.count.split("\n").sort();
    expect(marks()).toEqual(["+4", "<0"]); // the chart surrenders: under 0 it hits
    use("Hit");
    fireEvent.click(cell("h15v10"));
    expect(cell("h15v10").dataset.count).toBeUndefined(); // a changed cell beats the standard figures (#252)
  });

  it("says in a changed cell's dialog that the standard figure is not used, and takes the mark away (#252)", async () => {
    await open({ dealerHitsSoft17: false, surrender: "none" });
    fireEvent.click(screen.getByRole("switch", { name: /Deviations/ }));
    expect(cell("h12v3").dataset.count).toBe("+2");
    use("Stand");
    fireEvent.click(cell("h12v3"));
    expect(cell("h12v3").dataset.count).toBeUndefined();
    expect(cell("h12v3").getAttribute("aria-label")).not.toContain("Count rule");
    use("Open cell");
    fireEvent.click(cell("h12v3"));
    expect(dialog().textContent).toContain("Not used: you changed this hand on your chart, which beats the standard figure.");
  });

  it("marks 15 v 10 with no surrender at the table", async () => {
    await open({ dealerHitsSoft17: false, surrender: "none" });
    fireEvent.click(screen.getByRole("switch", { name: /Deviations/ }));
    expect(cell("h15v10").dataset.count).toBe("+4");
  });
});

describe("Duplicate, Close and the discard question", () => {
  const two = () => { server.list = ok([rec(2, "Zulu"), rec(1, "Alpha")]); };

  it("lists the player's own by name, after the built-ins in the picker", async () => {
    two();
    await mount();
    expect(names()).toEqual(["Alpha", "Zulu"]);
    expect(within(picker()).getAllByRole("radio").map((r) => r.textContent)).toEqual(["Basic strategy", "Basic + deviations", "Alpha", "Zulu"]);
  });

  it("copies what is on screen under a new id and leaves the original alone", async () => {
    two();
    await mount();
    await edit("Alpha");
    await pickCode("h5v2", "Stand");
    await press("Duplicate");
    expect(nameBox().value).toBe("Alpha copy");
    expect(cell("h5v2").dataset.code).toBe("S");
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(document.activeElement.textContent).toBe("Strategy editor");
    await save();
    expect(of("PUT")[0].path).not.toContain(ID(1));
    expect(names()).toEqual(["Alpha", "Alpha copy", "Zulu"]);
    await edit("Alpha");
    expect(cell("h5v2").dataset.code).toBe("H");
  });

  it("opens, switches and closes without asking while nothing has changed", async () => {
    two();
    await mount();
    await edit("Alpha");
    await edit("Zulu");
    expect(dialog()).toBeNull();
    expect(nameBox().value).toBe("Zulu");
    await press("Close");
    expect(editor()).toBeNull();
    expect(document.activeElement).toBe(button("New strategy"));
  });

  it.each([
    ["New strategy", () => press("New strategy"), () => nameBox().value, "My strategy"],
    ["another's Edit", () => edit("Zulu"), () => nameBox().value, "Zulu"],
    ["Close", () => press("Close"), () => editor(), null],
  ])("asks before %s throws edits away", async (_, leave, shows, expected) => {
    two();
    await mount();
    await edit("Alpha");
    type("Name", "Changed");
    await leave();
    expect(dialog("Discard your changes?").textContent).toContain("This strategy has changes that aren't saved.");
    await inDialog("Keep editing");
    expect(dialog()).toBeNull();
    expect(nameBox().value).toBe("Changed");
    await leave();
    await inDialog("Discard");
    expect(dialog()).toBeNull();
    expect(shows()).toBe(expected);
    expect(of("PUT")).toHaveLength(0);
  });

  // #256: the button that opened the editor closes it again, through the same question as Close.
  it("asks on Edit of the one already open before closing it, and keeps the edits if told to", async () => {
    two();
    await mount();
    await edit("Alpha");
    type("Name", "Changed");
    await edit("Alpha");
    expect(dialog("Discard your changes?")).toBeTruthy();
    await inDialog("Keep editing");
    expect(nameBox().value).toBe("Changed");
    expect(button("Edit Alpha").getAttribute("aria-expanded")).toBe("true");
    await edit("Alpha");
    await inDialog("Discard");
    expect(editor()).toBeNull();
    expect(button("Edit Alpha").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button("Edit Alpha"));
    expect(of("PUT")).toHaveLength(0);
  });
});

describe("a refused save keeps the edits on screen", () => {
  it.each([
    ["400", no(400, "Validation failed.", { errors: [{ field: "name", errors: ["Name is too long."] }] }), "Name is too long."],
    ["404", no(404, "Not found"), "This strategy can't be saved to your account. Use Duplicate to save a copy."],
    ["409 at the limit", no(409, LIMIT), LIMIT],
    ["429", no(429, "Slow down"), "Too many requests. Wait a moment, then try again."],
    ["500", no(500, "Boom"), "Couldn't save the strategy. Try again."],
    ["no connection", offline, "No connection, so this wasn't saved. Try again."],
  ])("%s", async (_, put, message) => {
    server.put = put;
    await mount();
    await press("New strategy");
    type("Name", "Kept");
    await pickCode("h5v2", "Stand");
    await save();
    expect(error()).toBe(message);
    expect(note()).toBe(NOT_SAVED); // never "Saved"
    expect(bar().textContent).toContain("1 unsaved change");
    expect(of("PUT")).toHaveLength(1);
    expect(nameBox().value).toBe("Kept");
    expect(cell("h5v2").dataset.code).toBe("S");
    expect(names()).toEqual([]);
    expect(savable()).toBe(true);
    type("Name", "Kept 2");
    expect(error()).toBe(""); // the next edit clears the message
  });

  it("409 for a change at the same time is sent twice more, after 0.5 and 1 s, then shown", async () => {
    vi.useFakeTimers();
    server.put = no(409, CLASH);
    await mount();
    await press("New strategy");
    await save();
    expect(of("PUT")).toHaveLength(1);
    await tick(499);
    expect(of("PUT")).toHaveLength(1);
    await tick(1);
    expect(of("PUT")).toHaveLength(2);
    expect(error()).toBe("");
    await tick(1000);
    expect(of("PUT")).toHaveLength(3);
    expect(error()).toBe(CLASH);
    await tick(10_000);
    expect(of("PUT")).toHaveLength(3);
  });

  it("is saved when a retry goes through", async () => {
    vi.useFakeTimers();
    let calls = 0;
    server.put = () => (calls++ ? reply(200, {}) : reply(409, { message: CLASH }));
    await mount();
    await press("New strategy");
    await save();
    await tick(500);
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(names()).toEqual(["My strategy"]);
  });

  it("sends one save at a time, holds Delete meanwhile, and keeps what was typed while it was in flight as unsaved", async () => {
    const held = deferred();
    server.list = ok([rec(1, "Alpha")]);
    server.put = () => held.promise;
    await mount();
    await edit("Alpha");
    type("Name", "Beta");
    await save();
    expect(savable()).toBe(false); // the bar is held until the answer
    await save();
    expect(of("PUT")).toHaveLength(1);
    expect(button("Delete").getAttribute("aria-disabled")).toBe("true");
    await press("Delete");
    expect(dialog()).toBeNull();
    type("Name", "Gamma");
    held.resolve(reply(200, {}));
    await flush();
    expect(names()).toEqual(["Beta"]);
    expect(nameBox().value).toBe("Gamma");
    expect(savable()).toBe(true);
    expect(unload()).toBe(true);
  });

  it("does not say Saved over what was typed while the save was in flight", async () => {
    const held = deferred();
    server.put = () => held.promise;
    await mount();
    await press("New strategy");
    await save();
    type("Name", "Typed since");
    held.resolve(reply(200, {}));
    await flush();
    expect(screen.queryByText("Saved")).toBeNull();
    expect(savable()).toBe(true);
  });

  it("does not put an answer on another draft", async () => {
    const held = deferred();
    server.list = ok([rec(1, "Alpha"), rec(2, "Zulu")]);
    server.put = () => held.promise;
    await mount();
    await edit("Alpha");
    type("Name", "Beta");
    await save();
    await edit("Zulu");
    await inDialog("Discard");
    held.resolve(reply(500, { message: "Boom" }));
    await flush();
    expect(error()).toContain("Changes to \"Beta\" didn't go through"); // said on its own: the draft it came from is gone
    expect(nameBox().value).toBe("Zulu");
  });
});

describe("Delete", () => {
  const active = () => { server.settings = ok({ v: 5, strategyId: ID(1) }); server.list = ok([rec(1, "Alpha"), rec(2, "Zulu")]); };
  const del = async (name) => { await edit(name); await press("Delete"); expect(dialog("Delete strategy?").textContent).toContain(`"${name}" will be removed from your account.`); };

  it("the active one: it is gone, the table falls back to Basic and saves that", async () => {
    active();
    const ctx = await mount();
    expect(ctx.state.strategy.id).toBe(ID(1));
    await del("Alpha");
    await inDialog("Delete strategy");
    expect(of("DELETE")).toEqual([expect.objectContaining({ path: `/strategies/${ID(1)}` })]);
    expect(names()).toEqual(["Zulu"]);
    expect(editor()).toBeNull();
    expect(dialog()).toBeNull();
    expect(document.activeElement).toBe(button("New strategy"));
    expect(ctx.state.strategy).toBe(STRATEGIES.basic);
    expect(settingsSaves()).toEqual([expect.objectContaining({ strategyId: "basic" })]);
    expect(picked()).toEqual(["Basic strategy"]);
  });

  it("another one: no settings are saved", async () => {
    active();
    const ctx = await mount();
    await del("Zulu");
    await inDialog("Delete strategy");
    expect(names()).toEqual(["Alpha"]);
    expect(settingsSaves()).toEqual([]);
    expect(ctx.state.strategy.id).toBe(ID(1));
  });

  it("plays Basic even when saving that fails", async () => {
    active();
    server.saveSettings = offline;
    const ctx = await mount();
    await del("Alpha");
    await inDialog("Delete strategy");
    expect(ctx.state.strategy).toBe(STRATEGIES.basic);
  });

  it("Keep it sends nothing", async () => {
    active();
    await mount();
    await del("Alpha");
    await inDialog("Keep it");
    expect(of("DELETE")).toEqual([]);
    expect(editor()).toBeTruthy();
  });

  it("one that is already gone (404) counts as deleted", async () => {
    active();
    server.del = no(404, "Not found");
    await mount();
    await del("Alpha");
    await inDialog("Delete strategy");
    expect(names()).toEqual(["Zulu"]);
    expect(error()).toBe("");
  });

  it.each([["500", no(500, "Boom"), "Couldn't delete the strategy. Try again."], ["no connection", offline, "No connection, so this wasn't deleted. Try again."]])(
    "a failure (%s) says so and keeps the strategy and its edits", async (_, answer, message) => {
      active();
      server.del = answer;
      await mount();
      await edit("Alpha");
      type("Name", "Edited");
      await press("Delete");
      await inDialog("Delete strategy");
      expect(dialog()).toBeNull();
      expect(error()).toBe(message);
      expect(names()).toEqual(["Alpha", "Zulu"]);
      expect(nameBox().value).toBe("Edited");
      expect(settingsSaves()).toEqual([]);
    });

  it("cannot be sent twice, but can be left while it is in flight", async () => {
    const held = deferred();
    active();
    server.del = () => held.promise;
    await mount();
    await del("Zulu");
    await inDialog("Delete strategy");
    await inDialog("Deleting...");
    expect(of("DELETE")).toHaveLength(1);
    await inDialog("Keep it");
    expect(dialog()).toBeNull();
    held.resolve(reply(204));
    await flush();
    expect(dialog()).toBeNull();
  });

  it("that answers after another one was opened leaves that draft alone", async () => {
    const held = deferred();
    active();
    server.del = () => held.promise;
    const ctx = await mount();
    await del("Zulu");
    await inDialog("Delete strategy");
    await ctx.go("/settings"); // Back while the delete is in flight
    await ctx.go("/stats#strategy");
    await edit("Alpha");
    held.resolve(reply(204));
    await flush();
    expect(nameBox().value).toBe("Alpha");
    expect(names()).toEqual(["Alpha"]);
  });
});

describe("a write still in flight (#238)", () => {
  const two = () => { server.list = ok([rec(1, "Alpha"), rec(2, "Zulu")]); };
  const off = (name) => button(name).getAttribute("aria-disabled") === "true";
  const call = async (run) => { let result = "no answer"; act(() => { run().then((r) => { result = r; }); }); await flush(); return result; }; // never hangs on a held write
  // Edits Alpha and starts the write; `held` answers it.
  const start = async (kind) => {
    const held = deferred();
    two();
    server[kind === "save" ? "put" : "del"] = () => held.promise;
    const ctx = await mount();
    await edit("Alpha");
    type("Name", "Beta");
    if (kind === "save") await save();
    else {
      await press("Delete");
      await inDialog("Delete strategy");
    }
    return { ctx, held };
  };
  const away = async (ctx) => { await ctx.go("/settings"); expect(editor()).toBeNull(); };
  const back = (ctx) => ctx.go("/stats#strategy");

  // The API may be cold: a write is given 90 s, not the ledger's 10 s. The signal here times out on the fake clock and fetch obeys it.
  it.each([["save", "saved"], ["delete", "deleted"]])("gives a %s 90 s, so a slow answer is not No connection", async (kind, done) => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), ms);
      return Object.assign(controller.signal, { ms });
    });
    const waits = [];
    let answer;
    const slow = (signal) => new Promise((resolve, reject) => {
      waits.push(signal.ms);
      answer = resolve;
      signal.addEventListener("abort", () => reject(signal.reason));
    });
    two();
    server.put = server.del = slow;
    await mount();
    const write = async () => {
      if (kind === "save") await save();
      else {
        await press("Delete");
        await inDialog("Delete strategy");
      }
    };
    await edit("Alpha");
    type("Name", "Beta");
    await write();
    await tick(89_999);
    expect(error()).toBe("");
    await tick(1);
    expect(error()).toBe(`No connection, so this wasn't ${done}. Try again.`);
    await write(); // the lock went with the failure
    await tick(30_000);
    answer(reply(kind === "save" ? 200 : 204, {}));
    await flush();
    expect(error()).toBe("");
    expect(names()).toEqual(kind === "save" ? ["Beta", "Zulu"] : ["Zulu"]);
    expect(waits).toEqual([90_000, 90_000]);
  });

  it("allows one write per strategy: another save or delete of it sends nothing and resolves false", async () => {
    const { ctx, held } = await start("save");
    expect(savable()).toBe(false);
    await save();
    expect(of("PUT")).toHaveLength(1);
    expect(ctx.strategies.writing).toEqual({ [ID(1)]: "save" });
    expect(await call(() => ctx.strategies.save(rec(1, "Again")))).toBe(false);
    expect(await call(() => ctx.strategies.remove(ID(1)))).toBe(false);
    expect([of("PUT").length, of("DELETE").length]).toEqual([1, 0]);
    server.put = ok({});
    expect(await call(() => ctx.strategies.save(rec(2, "Zulu 2")))).toEqual(rec(2, "Zulu 2")); // another strategy is not held
    expect(off("Edit Alpha")).toBe(true);
    expect(off("Edit Zulu 2")).toBe(false);
    held.resolve(reply(200, {}));
    await flush();
    expect(ctx.strategies.writing).toEqual({});
    expect(bar()).toBeNull(); // the draft's save went through
    expect(await call(() => ctx.strategies.save(rec(1, "Again")))).toEqual(rec(1, "Again"));
    expect(of("PUT")).toHaveLength(3);
  });

  it("says Deleting... and takes no other write of that strategy meanwhile", async () => {
    const { ctx, held } = await start("delete");
    expect(within(dialog()).getByRole("button", { name: "Deleting..." })).toBeTruthy();
    expect(ctx.strategies.writing).toEqual({ [ID(1)]: "delete" });
    expect(bar().textContent).toContain("1 unsaved change"); // the edit under the delete
    expect(savable()).toBe(false); // and it can't be sent while the delete is out
    expect(await call(() => ctx.strategies.save(rec(1, "Again")))).toBe(false);
    expect(await call(() => ctx.strategies.remove(ID(1)))).toBe(false);
    expect([of("PUT").length, of("DELETE").length]).toEqual([0, 1]);
    held.resolve(reply(204));
    await flush();
    expect(ctx.strategies.writing).toEqual({});
  });

  it("keeps that row's Edit disabled after Close and Discard during a save, until the answer", async () => {
    const { held } = await start("save");
    await press("Close");
    await inDialog("Discard");
    expect(off("Edit Alpha")).toBe(true);
    await edit("Alpha");
    expect(editor()).toBeNull();
    expect(off("Edit Zulu")).toBe(false);
    held.resolve(reply(200, {}));
    await flush();
    expect(off("Edit Beta")).toBe(false);
    await edit("Beta");
    expect(nameBox().value).toBe("Beta");
  });

  it("leaves Duplicate usable: the copy waits in the bar for the first answer, then saves", async () => {
    const { held } = await start("save");
    server.put = ok({});
    await press("Duplicate");
    expect(nameBox().value).toBe("Beta copy");
    expect(savable()).toBe(false);
    await save();
    expect(of("PUT")).toHaveLength(1);
    held.resolve(reply(200, {}));
    await flush();
    expect(screen.queryByText("Saved")).toBeNull(); // the copy is still unsaved
    await save();
    expect(of("PUT")).toHaveLength(2);
    expect(of("PUT")[1].path).not.toContain(ID(1));
    expect(screen.getByText("Saved")).toBeTruthy();
    expect(names()).toEqual(["Beta", "Beta copy", "Zulu"]);
  });

  it("the copy is not held by the first save's lock: on a page opened again it saves while the first is still out", async () => {
    const { ctx, held } = await start("save");
    server.put = ok({});
    await press("Duplicate");
    await away(ctx);
    await back(ctx);
    expect(savable()).toBe(true);
    await save();
    expect(of("PUT")).toHaveLength(2);
    expect(of("PUT")[1].path).not.toContain(ID(1));
    expect(screen.getByText("Saved")).toBeTruthy();
    held.resolve(reply(200, {}));
    await flush();
    expect(names()).toEqual(["Beta", "Beta copy", "Zulu"]);
  });

  it("keeps the draft and the disabled buttons over leaving and coming back during a save", async () => {
    const { ctx, held } = await start("save");
    await away(ctx);
    await back(ctx);
    expect(nameBox().value).toBe("Beta");
    expect(savable()).toBe(false);
    expect(off("Delete")).toBe(true);
    expect(off("Edit Alpha")).toBe(true);
    await save();
    expect(of("PUT")).toHaveLength(1);
    held.resolve(reply(200, {}));
    await flush();
    expect(off("Delete")).toBe(false);
    expect(off("Edit Beta")).toBe(false);
    expect(bar()).toBeNull(); // saved: nothing left to send
  });

  it("keeps them during a delete too, and the delete then removes the draft", async () => {
    const { ctx, held } = await start("delete");
    await away(ctx);
    await back(ctx);
    expect(nameBox().value).toBe("Beta");
    expect(dialog()).toBeNull();
    expect(savable()).toBe(false);
    expect(off("Deleting...")).toBe(true);
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull(); // the label says it is working
    expect(off("Edit Alpha")).toBe(true);
    await save();
    await press("Deleting...");
    expect(dialog()).toBeNull();
    expect([of("PUT").length, of("DELETE").length]).toEqual([0, 1]);
    held.resolve(reply(204));
    await flush();
    expect(editor()).toBeNull();
    expect(names()).toEqual(["Zulu"]);
  });

  it.each([["save", "Couldn't save the strategy. Try again."], ["delete", "Couldn't delete the strategy. Try again."]])(
    "shows a %s that failed while away on return, with the edits and the buttons back", async (kind, message) => {
      const { ctx, held } = await start(kind);
      await away(ctx);
      held.resolve(reply(500, { message: "Boom" }));
      await flush();
      await back(ctx);
      expect(error()).toBe(message);
      expect(nameBox().value).toBe("Beta");
      expect(savable()).toBe(true);
      expect(off("Delete")).toBe(false);
      expect(off("Edit Alpha")).toBe(false);
    });
});

describe("unsaved edits", () => {
  const changed = async () => {
    server.list = ok([rec(1, "Alpha")]);
    const ctx = await mount();
    await edit("Alpha");
    type("Name", "Draft");
    return ctx;
  };
  const dot = () => screen.queryByText(", unsaved changes");

  it("mark the Strategy section and warn on unload, until saved", async () => {
    server.list = ok([rec(1, "Alpha")]);
    await mount();
    await edit("Alpha");
    expect(dot()).toBeNull();
    expect(unload()).toBe(false);
    type("Name", "Draft");
    expect(dot().closest("button")).toBe(head());
    expect(unload()).toBe(true);
    await save();
    expect(dot()).toBeNull();
    expect(unload()).toBe(false);
  });

  it("survive closing the section, changing the filters and leaving /stats", async () => {
    const ctx = await changed();
    fireEvent.click(head());
    await flush();
    expect(editor()).toBeNull();
    fireEvent.click(button(/^Strategy/));
    await flush();
    expect(nameBox().value).toBe("Draft");
    type("Range", "30");
    type("Range", "7");
    fireEvent.change(screen.getByLabelText("Rules"), { target: { value: "Europe" } });
    await flush();
    expect(nameBox().value).toBe("Draft");
    await ctx.go("/settings");
    expect(unload()).toBe(true);
    await ctx.go("/stats#strategy");
    expect(nameBox().value).toBe("Draft");
    expect(document.activeElement.textContent).not.toBe("Strategy editor"); // coming back does not move focus
    expect(listGets()).toBe(1); // loaded once per sign-in
  });

  it("are in the Log out question, named away from /stats, with no discard question before it (#260)", async () => {
    const ctx = await changed();
    await press("Nav Log out");
    expect(dialog("Discard your changes?")).toBeNull();
    expect(dialog("Log out?").textContent).toContain("Your balance stays on your account. Unsaved changes will be lost."); // /stats holds them (#260)
    await inDialog("Stay logged in");
    expect(nameBox().value).toBe("Draft");
    await ctx.go("/settings");
    await press("Nav Log out");
    expect(dialog("Log out?").textContent).toContain("Your balance stays on your account. Unsaved strategy changes will be lost.");
    await inDialog("Stay logged in");
    await ctx.go("/stats#strategy");
    type("Name", "Alpha");
    await press("Nav Log out");
    expect(dialog("Log out?").textContent).not.toContain("Unsaved");
  });
});

describe("loading", () => {
  const NOTE = "Couldn't load your strategies. Trying again.";

  it("retries with a growing wait while the table plays by none, not Basic (#238), then applies the saved one", async () => {
    vi.useFakeTimers();
    server.settings = ok({ v: 5, strategyId: ID(1) });
    server.list = offline;
    const ctx = await mount();
    expect(listGets()).toBe(1);
    expect(screen.getByText(NOTE)).toBeTruthy();
    expect(picked()).toEqual([]);
    expect(screen.queryByText("Always plays the same hand the same way.")).toBeNull();
    expect(ctx.state.strategy).toBe(UNLOADED);
    expect(ctx.state.phase).toBe(GamePhases.PRE_DEAL);
    await tick(999);
    expect(listGets()).toBe(1);
    server.list = ok({}); // an answer that is not a list is a failure too
    await tick(1);
    expect(listGets()).toBe(2);
    server.list = ok([rec(1, "Alpha")]);
    await tick(1999);
    expect(listGets()).toBe(2);
    await tick(1);
    expect(listGets()).toBe(3);
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(ctx.state.strategy.id).toBe(ID(1));
    expect(picked()).toEqual(["Alpha"]);
    expect(settingsSaves()).toEqual([]);
  });

  it("plays Basic for a saved id that is not there, without saving over it", async () => {
    server.settings = ok({ v: 5, strategyId: ID(9) });
    server.list = ok([rec(1, "Alpha")]);
    const ctx = await mount();
    expect(ctx.state.strategy).toBe(STRATEGIES.basic);
    expect(ctx.state.settings.strategyId).toBe(ID(9));
    expect(picked()).toEqual(["Basic strategy"]);
  });

  it("keeps what was saved or deleted before the list arrived", async () => {
    const held = deferred();
    server.list = () => held.promise;
    const ctx = await mount();
    expect(screen.getByText("Loading your strategies...")).toBeTruthy();
    expect(screen.queryByText("None of your own yet")).toBeNull();
    await press("New strategy");
    type("Name", "Early");
    await save();
    await press("Duplicate");
    await save();
    await press("Delete");
    await inDialog("Delete strategy");
    const [early, copy] = of("PUT").map((r) => r.path.split("/").pop());
    held.resolve(reply(200, [rec(1, "Old"), { ...rec(2, "Deleted"), id: copy }, { ...rec(3, "Stale"), id: early }]));
    await flush();
    expect(names()).toEqual(["Early", "Old"]);
    expect(ctx.strategies.custom.map((s) => s.name)).toEqual(["Early", "Old"]);
  });
});

describe("picking a custom strategy", () => {
  it("on /stats saves the setting and puts its chart in play; a saved edit to it applies at once", async () => {
    const saved = rec(1, "Alpha", { chart: "S".repeat(340) });
    server.list = ok([saved]);
    const ctx = await mount();
    fireEvent.click(radio("Alpha"));
    await flush();
    expect(picked()).toEqual(["Alpha"]);
    expect([settingsSaves(), ctx.state.strategy]).toEqual([[], STRATEGIES.basic]); // a draft until the bar saves it (#256)
    await save();
    expect(settingsSaves()).toEqual([expect.objectContaining({ strategyId: ID(1) })]);
    expect(ctx.state.strategy).toEqual(saved);
    await edit("Alpha");
    await pickCode("h5v2", "Hit");
    expect(ctx.state.strategy.chart[0]).toBe("S"); // not before it is saved
    await save();
    expect(ctx.state.strategy.chart[0]).toBe("H");
    expect(error()).toBe("");
  });

  it("says when the choice could not be saved, and clears it on the next pick", async () => {
    server.saveSettings = offline;
    await mount();
    fireEvent.click(radio("Basic + deviations"));
    await flush();
    await save();
    expect(note()).toBe("Couldn't save your strategy settings to your account. They apply here until you reload.");
    expect(screen.queryByText("Saved")).toBeNull();
    expect(bar().textContent).toContain("1 unsaved change");
    server.saveSettings = ok({});
    fireEvent.click(radio("Basic strategy"));
    await flush();
    expect(note()).toBe("");
  });

  it("says the settings have not loaded when that is why (#238)", async () => {
    server.settings = offline;
    const ctx = await mount();
    fireEvent.click(radio("Basic + deviations"));
    await flush();
    await save();
    expect(note()).toBe("Your saved settings haven't loaded, so this wasn't saved. It applies here until they load.");
    expect(settingsSaves()).toEqual([]);
    expect(ctx.state.strategy).toBe(STRATEGIES["basic-dev"]);
  });
});

describe("another account on the same screen (#212)", () => {
  const BOB = [rec(5, "Bob's")];
  // Alice signs out and Bob in, with Bob's own answers.
  const swap = async (ctx) => {
    await ctx.signOut();
    server.settings = ok({ v: 5, strategyId: "basic-dev" });
    server.list = ok(BOB);
    await ctx.signIn();
  };
  const clean = (ctx) => {
    expect(names()).toEqual(["Bob's"]);
    expect(ctx.strategies.custom).toEqual(BOB);
    expect(ctx.strategies.draft).toBeNull();
    expect(editor()).toBeNull();
    expect(dialog()).toBeNull();
    expect(error()).toBe("");
    expect(screen.queryByText("Saved")).toBeNull();
    expect(bar()).toBeNull();
    expect(note()).toBe("");
    expect(settingsSaves()).toEqual([]);
    expect(unload()).toBe(false);
    expect(ctx.state.strategy).toBe(STRATEGIES["basic-dev"]);
  };

  it.each([["answers", (held) => held.resolve(reply(200, [rec(1, "Alice's")]))], ["fails", (held) => held.reject(new TypeError("late"))]])(
    "drops a list that %s after the sign-out, and tries it no more", async (_, settle) => {
      vi.useFakeTimers();
      const held = deferred();
      server.list = () => held.promise;
      const ctx = await mount();
      await swap(ctx);
      settle(held);
      await flush();
      await tick(60_000);
      clean(ctx);
      expect(listGets()).toBe(2);
    });

  it("stops a failed list's retry at sign-out", async () => {
    vi.useFakeTimers();
    server.list = offline;
    const ctx = await mount();
    await ctx.signOut();
    await tick(60_000);
    expect(listGets()).toBe(1);
    expect(ctx.strategies.custom).toEqual([]);
  });

  it.each([["succeeds", reply(200, {})], ["fails", reply(500, { message: "Boom" })]])("drops a save that %s after the sign-out, and the draft", async (_, answer) => {
    const held = deferred();
    server.put = () => held.promise;
    const ctx = await mount();
    await press("New strategy");
    type("Name", "Alice's");
    await save();
    await swap(ctx);
    clean(ctx);
    held.resolve(answer);
    await flush();
    clean(ctx);
  });

  it.each([["succeeds", reply(204)], ["is already gone", reply(404, { message: "Not found" })], ["fails", reply(500, { message: "Boom" })]])(
    "drops a delete that %s after the sign-out", async (_, answer) => {
      const held = deferred();
      server.settings = ok({ v: 5, strategyId: ID(5) });
      server.list = ok([rec(5, "Alice's")]); // the same id as one of Bob's: the late answer must not touch his
      server.del = () => held.promise;
      const ctx = await mount();
      await edit("Alice's");
      await press("Delete");
      await inDialog("Delete strategy");
      await swap(ctx);
      held.resolve(answer);
      await flush();
      clean(ctx);
    });

  it.each([["save", "put"], ["delete", "del"]])("holds nothing of a %s over to the next account, and its answer frees none of theirs (#238)", async (kind, request) => {
    const alices = deferred();
    const bobs = deferred();
    server.list = ok([rec(5, "Alice's")]); // the same id as one of Bob's
    server[request] = () => alices.promise;
    const ctx = await mount();
    await edit("Alice's");
    if (kind === "save") {
      type("Name", "Alice's 2");
      await save();
    } else {
      await press("Delete");
      await inDialog("Delete strategy");
    }
    await swap(ctx);
    expect(ctx.strategies.writing).toEqual({});
    expect(button("Edit Bob's").getAttribute("aria-disabled")).toBe("false");
    await edit("Bob's");
    expect(button("Delete").getAttribute("aria-disabled")).toBe("false");
    type("Name", "Bob's 2");
    server.put = () => bobs.promise;
    await save();
    expect(of("PUT").at(-1).body.name).toBe("Bob's 2");
    alices.resolve(reply(200, {}));
    await flush();
    expect(ctx.strategies.writing).toEqual({ [ID(5)]: "save" }); // Bob's write is still out
    expect(bar().textContent).toContain("1 unsaved change");
    expect(savable()).toBe(false);
    expect(button("Delete").getAttribute("aria-disabled")).toBe("true");
    bobs.resolve(reply(200, {}));
    await flush();
    expect(ctx.strategies.writing).toEqual({});
    expect(names()).toEqual(["Bob's 2"]);
  });

  it("sends no clash retry after the sign-out", async () => {
    vi.useFakeTimers();
    server.put = no(409, CLASH);
    const ctx = await mount();
    await press("New strategy");
    await save();
    await swap(ctx);
    await tick(10_000);
    expect(of("PUT")).toHaveLength(1);
    clean(ctx);
  });
});

describe("an unsaved draft across a sign-out (#238)", () => {
  const KEY = "bj.strategyDraft";
  const kept = () => JSON.parse(sessionStorage.getItem(KEY));
  const dirtyDraft = async (name = "Draft") => {
    server.list = ok([rec(1, "Alpha")]);
    const ctx = await mount();
    await edit("Alpha");
    type("Name", name);
    return ctx;
  };

  it("is written while dirty, under the user name, with no error or note, and rewritten on each edit", async () => {
    server.list = ok([rec(1, "Alpha")]);
    await mount();
    await edit("Alpha");
    expect(sessionStorage.getItem(KEY)).toBeNull(); // clean
    type("Name", "Draft");
    expect(kept().user).toBe("alice");
    expect(kept().draft).toMatchObject({ id: ID(1), name: "Draft", exists: true, error: "", note: "" });
    type("Name", "Draft 2");
    expect(kept().draft.name).toBe("Draft 2");
  });

  it("is removed once the draft is no longer dirty: saved, typed back, discarded or deleted", async () => {
    await dirtyDraft();
    expect(kept()).not.toBeNull();
    await save();
    expect(sessionStorage.getItem(KEY)).toBeNull();

    type("Name", "Again");
    expect(kept().draft.name).toBe("Again");
    type("Name", "Draft"); // what was saved: clean again
    expect(sessionStorage.getItem(KEY)).toBeNull();

    type("Name", "Third");
    await press("Close");
    await inDialog("Discard");
    expect(editor()).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();

    await edit("Draft");
    type("Name", "Fourth");
    await press("Delete");
    await inDialog("Delete strategy");
    expect(editor()).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("is removed when a draft that was never saved is closed without changes (only a changed draft is kept)", async () => {
    await mount();
    await press("New strategy");
    expect(sessionStorage.getItem(KEY)).toBeNull();
    type("Name", "Typed");
    expect(kept()).not.toBeNull();
    type("Name", "My strategy");
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("is kept through an expired session and handed back, dirty, when the same account signs in again", async () => {
    const ctx = await dirtyDraft();
    await ctx.signOut(); // a 401 or an expiry: no logoutPlayer
    expect(editor()).toBeNull();
    expect(kept().draft.name).toBe("Draft");
    await ctx.signIn("alice");
    expect(nameBox().value).toBe("Draft");
    expect(ctx.strategies.dirty).toBe(true);
    expect(ctx.strategies.draft).toMatchObject({ id: ID(1), exists: true });
    expect(unload()).toBe(true);
    expect(savable()).toBe(true);
    await save();
    expect(of("PUT").at(-1).body.name).toBe("Draft");
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it("stays kept over several sign-outs, until it is used", async () => {
    const ctx = await dirtyDraft();
    await ctx.signOut();
    await ctx.signIn("alice");
    await ctx.signOut();
    await ctx.signIn("alice");
    expect(nameBox().value).toBe("Draft");
  });

  it("is never shown to another account, and is deleted unread", async () => {
    const ctx = await dirtyDraft();
    await ctx.signOut();
    await ctx.signIn("bob");
    expect(ctx.strategies.draft).toBeNull();
    expect(editor()).toBeNull();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    await ctx.signOut();
    await ctx.signIn("alice"); // and it is gone for its own owner too
    expect(editor()).toBeNull();
  });

  it("is forgotten by a deliberate log out or an account delete (logoutPlayer), so the next sign-in of that account starts clean", async () => {
    const ctx = await dirtyDraft();
    logoutPlayer(); // what the provider's logout and deletePlayer call
    await ctx.signOut();
    expect(sessionStorage.getItem(KEY)).toBeNull();
    await ctx.signIn("alice");
    expect(editor()).toBeNull();
  });

  it("is picked up at a reload too: a draft kept for the signed-in account is there once the table starts", async () => {
    sessionStorage.setItem(KEY, JSON.stringify({ user: "alice", draft: { ...draftOf(rec(1, "Alpha"), true), name: "Reloaded" } }));
    server.list = ok([rec(1, "Alpha")]);
    await mount();
    expect(nameBox().value).toBe("Reloaded");
    expect(unload()).toBe(true);
  });

  it.each([["damaged", "{nope"], ["not a draft", JSON.stringify({ user: "alice", draft: { id: ID(1) } })], ["another account's", JSON.stringify({ user: "bob", draft: draftOf(rec(1, "Alpha"), true) })]])(
    "ignores and deletes one that is %s", async (_, stored) => {
      sessionStorage.setItem(KEY, stored);
      server.list = ok([rec(1, "Alpha")]);
      await mount();
      expect(editor()).toBeNull();
      expect(sessionStorage.getItem(KEY)).toBeNull();
    });

  it("a sign-out does not delete the copy: nothing is written while signed out", async () => {
    const ctx = await dirtyDraft();
    await ctx.signOut();
    expect(sessionStorage.getItem(KEY)).not.toBeNull();
    await flush();
    expect(kept().draft.name).toBe("Draft");
    expect(ctx.strategies.draft).toBeNull();
  });
});

describe("a write that fails after its draft was closed (#238)", () => {
  const MSG = "Couldn't save the strategy. Try again.";
  // Edits Alpha to Beta, saves it (held), and opens Zulu over it (Discard): the save's draft is gone.
  const orphan = async (answer = no(500, "Boom")) => {
    const held = deferred();
    server.list = ok([rec(1, "Alpha"), rec(2, "Zulu")]);
    server.put = () => held.promise;
    const ctx = await mount();
    await edit("Alpha");
    type("Name", "Beta");
    await save();
    await edit("Zulu");
    await inDialog("Discard");
    held.resolve(answer());
    await flush();
    return ctx;
  };

  it("says so in an alert with its own Dismiss, naming the strategy and why", async () => {
    const ctx = await orphan();
    expect(error()).toBe(`Changes to "Beta" didn't go through. ${MSG}Dismiss`);
    expect(ctx.strategies.lost).toMatchObject({ name: "Beta", verb: "save" });
    expect(nameBox().value).toBe("Zulu"); // the open draft carries no error of its own
    await press("Dismiss");
    expect(error()).toBe("");
    expect(ctx.strategies.lost).toBeNull();
  });

  it("is not set while the draft it came from is still open: that draft shows the error itself", async () => {
    server.list = ok([rec(1, "Alpha")]);
    server.put = no(500, "Boom");
    const ctx = await mount();
    await edit("Alpha");
    type("Name", "Beta");
    await save();
    expect(error()).toBe(MSG);
    expect(ctx.strategies.lost).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  });

  it("goes with the next write, success or not", async () => {
    const ctx = await orphan();
    expect(ctx.strategies.lost).not.toBeNull();
    server.put = ok({});
    await press("New strategy"); // Zulu is open and clean
    await save();
    expect(of("PUT")).toHaveLength(2);
    expect(ctx.strategies.lost).toBeNull();
    expect(error()).toBe("");
  });

  it("goes with a sign-out, and a sign-in does not bring it back", async () => {
    const ctx = await orphan();
    await ctx.signOut();
    expect(ctx.strategies.lost).toBeNull();
    await ctx.signIn("alice");
    expect(ctx.strategies.lost).toBeNull();
    expect(error()).toBe("");
  });

  it.each([["save", "put", "draft"], ["delete", "del", "list"]])("a %s that fails after the sign-out sets nothing", async (kind, request) => {
    const held = deferred();
    server.list = ok([rec(1, "Alpha")]);
    server[request] = () => held.promise;
    const ctx = await mount();
    await edit("Alpha");
    if (kind === "save") {
      type("Name", "Beta");
      await save();
    } else {
      await press("Delete");
      await inDialog("Delete strategy");
    }
    await ctx.signOut();
    held.resolve(reply(500, { message: "Boom" }));
    await flush();
    expect(ctx.strategies.lost).toBeNull();
    await ctx.signIn("alice");
    expect(error()).toBe("");
  });

  it("a delete whose draft was closed meanwhile says Deleting, by the strategy's trimmed name", async () => {
    const held = deferred();
    server.list = ok([rec(1, "Alpha"), rec(2, "Zulu")]);
    server.del = () => held.promise;
    const ctx = await mount();
    await edit("Zulu");
    await press("Delete");
    await inDialog("Delete strategy");
    await inDialog("Keep it"); // leaves the dialog; the delete goes on
    await press("Close");
    held.resolve(reply(500, { message: "Boom" }));
    await flush();
    expect(error()).toBe("Deleting \"Zulu\" didn't go through. Couldn't delete the strategy. Try again.Dismiss");
    expect(ctx.strategies.lost).toMatchObject({ name: "Zulu", verb: "delete" });
    expect(names()).toEqual(["Alpha", "Zulu"]);
  });

  it("a clash that never clears is said the same way, with the server's words", async () => {
    vi.useFakeTimers();
    server.put = no(409, CLASH);
    const ctx = await mount();
    await press("New strategy");
    await save();
    await press("Close"); // the save waits out its retries; a new draft with no edits closes without asking
    expect(editor()).toBeNull();
    await tick(1_500);
    expect(ctx.strategies.lost).toMatchObject({ verb: "save" });
    expect(error()).toContain(`"My strategy" didn't go through. ${CLASH}`);
  });
});

describe("leaving the delete question while it waits (#238)", () => {
  const two = () => { server.list = ok([rec(1, "Alpha"), rec(2, "Zulu")]); };
  const delay = async () => {
    const held = deferred();
    two();
    server.del = () => held.promise;
    const ctx = await mount();
    await edit("Zulu");
    await press("Delete");
    await inDialog("Delete strategy");
    return { ctx, held };
  };
  const escape = async () => { fireEvent.keyDown(document, { key: "Escape" }); await flush(); };

  it("Keep it and Escape close the dialog, and the Delete key stays off, with one request sent", async () => {
    const { held } = await delay();
    expect(within(dialog()).getByRole("button", { name: "Deleting..." }).getAttribute("aria-disabled")).toBe("true");
    await escape();
    expect(dialog()).toBeNull();
    expect(button("Deleting...").getAttribute("aria-disabled")).toBe("true"); // the editor's own Delete key
    await press("Deleting...");
    expect(dialog()).toBeNull();
    expect(of("DELETE")).toHaveLength(1);
    held.resolve(reply(204));
    await flush();
  });

  it("a late success removes the row and the draft", async () => {
    const { held } = await delay();
    await inDialog("Keep it");
    expect(names()).toEqual(["Alpha", "Zulu"]);
    held.resolve(reply(204));
    await flush();
    expect(names()).toEqual(["Alpha"]);
    expect(editor()).toBeNull();
    expect(error()).toBe("");
  });

  it("a late failure shows its error on the draft, which is still open", async () => {
    const { held } = await delay();
    await inDialog("Keep it");
    held.resolve(reply(500, { message: "Boom" }));
    await flush();
    expect(error()).toBe("Couldn't delete the strategy. Try again.");
    expect(names()).toEqual(["Alpha", "Zulu"]);
    expect(nameBox().value).toBe("Zulu");
    expect(dialog()).toBeNull();
  });

  it("an answer for a dialog that was left does not close a newer one for another strategy", async () => {
    const { held } = await delay();
    await inDialog("Keep it");
    await press("Close");
    await edit("Alpha");
    await press("Delete");
    expect(dialog("Delete strategy?").textContent).toContain('"Alpha"');
    held.resolve(reply(204)); // Zulu's delete answers
    await flush();
    expect(names()).toEqual(["Alpha"]);
    expect(dialog("Delete strategy?").textContent).toContain('"Alpha"'); // still asking about Alpha
    expect(of("DELETE")).toHaveLength(1);
    await inDialog("Keep it");
    expect(dialog()).toBeNull();
  });

  it("the question is not shown over another strategy's draft, if the draft changes under it", async () => {
    two();
    const ctx = await mount();
    await edit("Zulu");
    await press("Delete");
    expect(dialog("Delete strategy?")).toBeTruthy();
    act(() => ctx.strategies.setDraft(draftOf(rec(1, "Alpha"), true)));
    await flush();
    expect(nameBox().value).toBe("Alpha");
    expect(dialog()).toBeNull();
  });
});

// A save names the version it changes (expectedUpdatedAt); the API answers 409 { message, reason, current } when that version is no longer the stored one.
describe("changed or deleted in another tab or device (#256)", () => {
  const T0 = "2026-12-31T19:13:58.4476632Z"; // 7 fraction digits: a Date round trip would cut them
  const T1 = "2026-12-31T19:14:02.0000001Z";
  const T2 = "2026-12-31T19:15:00.1234567Z";
  const CHANGED = "This strategy was changed in another tab or device.";
  const DELETED = "This strategy was deleted in another tab or device.";
  const mine = rec(1, "Alpha", { updatedAt: T0 });
  const theirs = rec(1, "Theirs", { updatedAt: T1, deviations: true });
  const changed = no(409, CHANGED, { reason: "changed", current: theirs });
  const deleted = no(409, DELETED, { reason: "deleted", current: null });
  const answers = (...list) => { server.put = () => (list.length > 1 ? list.shift() : list[0])(); };
  const puts = () => of("PUT").map((r) => r.body);
  const sentVersions = () => puts().map((b) => b.expectedUpdatedAt);
  const focused = () => document.activeElement.textContent;
  const editAndSave = async (name = "Mine now") => { type("Name", name); await save(); };
  async function open() {
    server.list = ok([mine]);
    const ctx = await mount();
    await edit("Alpha");
    return ctx;
  }

  it("asks, with the heading focused, and shows the server's version in the list at once", async () => {
    await open();
    answers(changed);
    await editAndSave();
    expect(sentVersions()).toEqual([T0]);
    const box = dialog("Strategy editor");
    expect(box.textContent).toContain(CHANGED);
    expect(within(box).getAllByRole("button").map((b) => b.textContent)).toEqual(["Load that version", "Save mine anyway"]);
    expect(document.activeElement).toBe(within(box).getByRole("heading"));
    expect(names()).toEqual(["Theirs"]);
    expect(nameBox().value).toBe("Mine now"); // the edit is still there
    expect(note()).toBe(NOT_SAVED);
    expect(puts()).toHaveLength(1); // nothing overwritten while it asks
  });

  it("Load that version shows what is stored, clean, and the next save names its version", async () => {
    await open();
    answers(changed, ok({ updatedAt: T2 }));
    await editAndSave();
    await inDialog("Load that version");
    expect(dialog()).toBeNull();
    expect(nameBox().value).toBe("Theirs");
    expect(screen.getByRole("switch", { name: /Deviations/ }).checked).toBe(true);
    expect(bar()).toBeNull();
    expect(puts()).toHaveLength(1);
    await editAndSave("Theirs, then mine");
    expect(sentVersions()).toEqual([T0, T1]);
  });

  it("Save mine anyway sends it without a version, says Saved, and the next save names the new one", async () => {
    await open();
    answers(changed, ok({ updatedAt: T2 }));
    await editAndSave();
    await inDialog("Save mine anyway");
    expect(dialog()).toBeNull();
    expect(puts()[1]).toMatchObject({ name: "Mine now" });
    expect(puts()[1]).not.toHaveProperty("expectedUpdatedAt");
    expect([note(), bar()]).toEqual(["Saved", null]);
    expect(names()).toEqual(["Mine now"]);
    await editAndSave("Again");
    expect(sentVersions()).toEqual([T0, undefined, T2]);
  });

  it("Save mine anyway that fails says why in the editor and keeps the edit", async () => {
    await open();
    answers(changed, no(503, "down"));
    await editAndSave();
    await inDialog("Save mine anyway");
    expect(error()).toBe("Couldn't save the strategy. Try again.");
    expect([nameBox().value, note()]).toEqual(["Mine now", NOT_SAVED]);
  });

  it("Escape destroys nothing: the edit stays with the message, and the next save asks again", async () => {
    await open();
    answers(changed);
    await editAndSave();
    fireEvent.keyDown(document, { key: "Escape" });
    await flush();
    expect(dialog()).toBeNull();
    expect(nameBox().value).toBe("Mine now");
    expect(error()).toBe(CHANGED);
    expect(puts()).toHaveLength(1);
    await save();
    expect(sentVersions()).toEqual([T0, T0]); // still the version it was opened at
    expect(dialog("Strategy editor")).toBeTruthy();
  });

  it("deleted: the heading has the focus, and Save mine anyway saves it again without a version", async () => {
    await open();
    answers(deleted, ok({ updatedAt: T2 }));
    await editAndSave();
    expect(dialog("Strategy editor").textContent).toContain(DELETED);
    expect(within(dialog()).getAllByRole("button").map((b) => b.textContent)).toEqual(["Discard mine", "Save mine anyway"]);
    expect(document.activeElement).toBe(within(dialog()).getByRole("heading"));
    expect(names()).toEqual([]);
    expect(nameBox().value).toBe("Mine now");
    await inDialog("Save mine anyway");
    expect(puts()[1]).not.toHaveProperty("expectedUpdatedAt");
    expect([names(), note()]).toEqual([["Mine now"], "Saved"]);
  });

  it("deleted: Discard mine closes the editor and sends nothing", async () => {
    await open();
    answers(deleted);
    await editAndSave();
    await inDialog("Discard mine");
    expect([editor(), dialog(), bar()]).toEqual([null, null, null]);
    expect(puts()).toHaveLength(1);
    expect(sessionStorage.getItem("bj.strategyDraft")).toBeNull();
  });

  it("deleted: Escape keeps the draft and its message, and the next save asks again", async () => {
    await open();
    answers(deleted);
    await editAndSave();
    fireEvent.keyDown(document, { key: "Escape" });
    await flush();
    expect([nameBox().value, error()]).toEqual(["Mine now", DELETED]);
    await save();
    expect(sentVersions()).toEqual([T0, T0]);
    expect(dialog().textContent).toContain(DELETED);
  });

  it("two saves in one tab never conflict: the second names the version the first was given", async () => {
    await open();
    answers(ok({ updatedAt: T1 }), ok({ updatedAt: T2 }));
    await editAndSave("One");
    await editAndSave("Two");
    await press("Close");
    await edit("Two");
    await editAndSave("Three"); // reopened from the list, which holds the newest version too
    expect(sentVersions()).toEqual([T0, T1, T2]);
    expect(dialog()).toBeNull();
  });

  it.each([["no answer", offline], ["a gateway's 503", no(503, "down")]])("its own write whose answer was lost (%s) is sent again without asking", async (_, lost) => {
    await open();
    server.put = lost;
    await editAndSave("Landed");
    const landed = { ...puts()[0], id: ID(1), updatedAt: T1 };
    delete landed.expectedUpdatedAt;
    answers(no(409, CHANGED, { reason: "changed", current: landed }), ok({ updatedAt: T2 }));
    await editAndSave("Landed, then more");
    expect(dialog()).toBeNull();
    expect(puts().slice(1).map((b) => [b.name, b.expectedUpdatedAt])).toEqual([["Landed, then more", T0], ["Landed, then more", T1]]);
    expect(note()).toBe("Saved");
  });

  it("after a lost answer, somebody else's change is still asked about", async () => {
    await open();
    server.put = offline;
    await editAndSave("Never landed");
    answers(changed);
    await save();
    expect(dialog("Strategy editor")).toBeTruthy();
    expect(puts()).toHaveLength(2);
  });

  it("a change that matches what was sent is still asked about when that answer did arrive (a refusal is no lost answer)", async () => {
    await open();
    server.put = no(400, "Name is required.");
    await editAndSave("Refused");
    const same = { ...puts()[0], id: ID(1), updatedAt: T1 };
    delete same.expectedUpdatedAt;
    answers(no(409, CHANGED, { reason: "changed", current: same }));
    await save();
    expect(dialog("Strategy editor")).toBeTruthy();
    expect(puts()).toHaveLength(2);
  });

  it("a saved one that came without a version is sent with one nothing can match", async () => {
    server.list = ok([rec(1, "Alpha")]);
    await mount();
    await edit("Alpha");
    await editAndSave();
    expect(sentVersions()).toEqual(["2000-01-01T00:00:00Z"]);
  });

  it("a new one sends none; sent again after a lost answer it names one, and 'deleted' then sends it plain", async () => {
    await mount();
    await press("New strategy");
    server.put = offline;
    await save();
    expect(puts()[0]).not.toHaveProperty("expectedUpdatedAt");
    answers(deleted, ok({ updatedAt: T2 })); // it had not landed
    await save();
    expect(sentVersions()).toEqual([undefined, "2000-01-01T00:00:00Z", undefined]);
    expect(dialog()).toBeNull();
    expect([note(), names()]).toEqual(["Saved", ["My strategy"]]);
  });

  it("the draft keeps the version it was opened with through a sign-out, whatever the newer list says", async () => {
    const ctx = await open();
    type("Name", "Kept");
    await ctx.signOut();
    server.list = ok([theirs]);
    await ctx.signIn("alice");
    expect([names(), nameBox().value]).toEqual([["Theirs"], "Kept"]);
    answers(changed);
    await save();
    expect(sentVersions()).toEqual([T0]);
    expect(dialog("Strategy editor")).toBeTruthy();
  });

  it("the conflict is not kept with the draft: after a sign-out nothing is asked until the next save", async () => {
    const ctx = await open();
    answers(changed);
    await editAndSave();
    const kept = JSON.parse(sessionStorage.getItem("bj.strategyDraft")).draft;
    expect(kept).not.toHaveProperty("conflict");
    expect(kept.updatedAt).toBe(T0);
    await ctx.signOut();
    await ctx.signIn("alice");
    expect([nameBox().value, dialog()]).toEqual(["Mine now", null]);
  });

  it("with the editor closed, the list takes the server's version and a line says why", async () => {
    await open();
    const held = deferred();
    server.put = () => held.promise;
    await editAndSave();
    await press("Close");
    await inDialog("Discard");
    await act(async () => held.resolve(changed()));
    await flush();
    expect(dialog()).toBeNull();
    expect(names()).toEqual(["Theirs"]);
    expect(error()).toContain(`Changes to "Mine now" didn't go through. ${CHANGED}`);
  });

  it("Duplicate leaves the version and the message behind: the copy is a new one", async () => {
    await open();
    answers(changed, ok({ updatedAt: T2 }));
    await editAndSave();
    fireEvent.keyDown(document, { key: "Escape" });
    await flush();
    await press("Duplicate");
    expect(error()).toBe("");
    await save();
    expect(of("PUT")[1].path).not.toBe(of("PUT")[0].path);
    expect(puts()[1]).not.toHaveProperty("expectedUpdatedAt");
    expect([dialog(), note()]).toEqual([null, "Saved"]);
  });

  it("a conflict answered while the page was away is still asked on coming back, and Save mine anyway works from there", async () => {
    const ctx = await open();
    const held = deferred();
    server.put = () => held.promise;
    await editAndSave();
    await ctx.go("/settings");
    await act(async () => held.resolve(changed()));
    await flush();
    expect(dialog("Your strategy isn't saved yet.")).toBeTruthy(); // the failed save is told there (#260); the question waits for /stats
    await inDialog("Close");
    expect(dialog()).toBeNull();
    await ctx.go("/stats#strategy");
    answers(ok({ updatedAt: T2 }));
    await inDialog("Save mine anyway");
    expect([note(), bar()]).toEqual(["Saved", null]);
  });

  describe("'Save mine anyway' still out when the page is left (#260)", () => {
    async function mineAnyway({ leave = true } = {}) {
      const ctx = await open();
      const held = deferred();
      answers(changed, () => held.promise);
      await editAndSave();
      await inDialog("Save mine anyway");
      expect(puts()).toHaveLength(2);
      if (leave) await ctx.go("/settings");
      const answer = async (res = reply(500, { message: "Boom" })) => { await act(async () => held.resolve(res)); await flush(); };
      return { ctx, answer };
    }

    it("says so in a dialog when it fails", async () => {
      const { answer } = await mineAnyway();
      await answer();
      expect(dialog(NOT_SAVED)).toBeTruthy();
    });

    it("shows no dialog when it saves", async () => {
      const { answer } = await mineAnyway();
      await answer(reply(200, { updatedAt: T2 }));
      expect(dialog()).toBeNull();
    });

    it("shows no dialog while the page is still there", async () => {
      const { answer } = await mineAnyway({ leave: false });
      await answer();
      expect([dialog(), note()]).toEqual([null, NOT_SAVED]);
    });

    it("says nothing after a sign-out, nor to the next account", async () => {
      const { ctx, answer } = await mineAnyway();
      await ctx.signOut();
      await answer();
      expect(dialog()).toBeNull();
      await ctx.signIn("bob");
      expect(dialog()).toBeNull();
    });
  });

  it("the question about leaving comes first; the conflict is asked once it is answered", async () => {
    const ctx = await open();
    const held = deferred();
    server.put = () => held.promise;
    await editAndSave();
    type("Name", "Still typing"); // unsaved again, so leaving asks
    await press("Nav Home");
    expect(dialog("Discard your changes?")).toBeTruthy();
    await act(async () => held.resolve(changed()));
    await flush();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await inDialog("Keep editing");
    expect(dialog("Strategy editor")).toBeTruthy();
    expect(ctx.strategies.draft.name).toBe("Still typing");
  });

  // What is stored once a save with this body landed.
  const landedAs = (body, updatedAt) => { const row = { ...body, id: ID(1), updatedAt }; delete row.expectedUpdatedAt; return row; };
  const changedTo = (current) => no(409, CHANGED, { reason: "changed", current });

  it.each([
    ["the second never reached the server", async (first) => {
      server.put = offline;
      await editAndSave("B");
      answers(changedTo(first), ok({ updatedAt: T2 }));
    }],
    ["the quiet resend got lost too", async (first) => {
      answers(changedTo(first), offline, changedTo(first), ok({ updatedAt: T2 }));
      await editAndSave("B");
    }],
  ])("two lost answers in a row, then a save, ask nothing: %s", async (_, second) => {
    await open();
    server.put = offline; // it lands; the answer does not
    await editAndSave("A");
    await second(landedAs(puts()[0], T1));
    await editAndSave("C");
    expect(dialog()).toBeNull();
    expect(puts().at(-1)).toMatchObject({ name: "C", expectedUpdatedAt: T1 });
    expect(note()).toBe("Saved");
  });

  it("Save mine anyway still sends when the draft was typed back to how it was opened while the save was out", async () => {
    await open();
    const held = deferred();
    server.put = () => held.promise;
    await editAndSave();
    type("Name", "Alpha");
    await act(async () => held.resolve(changed()));
    await flush();
    answers(ok({ updatedAt: T2 }));
    await inDialog("Save mine anyway");
    expect(puts().map((b) => [b.name, b.expectedUpdatedAt])).toEqual([["Mine now", T0], ["Alpha", undefined]]);
    expect(note()).toBe("Saved");
  });

  it.each(["Close", "New strategy"])("%s pressed while a save is out: its refusal leaves only the question about the other version", async (pressed) => {
    await open();
    const held = deferred();
    server.put = () => held.promise;
    await editAndSave();
    await press("Delete"); // inert while the save is out
    expect(dialog()).toBeNull();
    await press(pressed);
    expect(dialog("Discard your changes?")).toBeTruthy();
    await act(async () => held.resolve(changed()));
    await flush();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(dialog("Strategy editor").textContent).toContain(CHANGED);
  });

  it.each([["changed", changed], ["deleted", deleted]])("the '%s' question focuses its heading, not a button, and Tab stays inside", async (_, answer) => {
    await open();
    answers(answer);
    await editAndSave();
    const heading = within(dialog()).getByRole("heading", { name: "Strategy editor" });
    expect(document.activeElement).toBe(heading);
    expect(fireEvent.keyDown(document, { key: "Tab" })).toBe(true); // not taken over: the browser goes on to the first button
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(focused()).toBe("Save mine anyway"); // not out of the dialog
    expect(puts()).toHaveLength(1);
  });

  it("the other questions still focus their safe button, and their headings take no focus", async () => {
    await open();
    await press("Delete");
    expect(focused()).toBe("Keep it");
    expect(within(dialog()).getByRole("heading").hasAttribute("tabindex")).toBe(false);
  });
});
