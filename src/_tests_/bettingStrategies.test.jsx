// Betting strategies and own count rules on the pages (#252 group 5), end to end in jsdom: the real GameProvider, StrategyProvider, api.js,
// /stats and Settings; only fetch (and the simulator's Worker) is fake.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, within, cleanup } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useNavigate } from "react-router-dom";
import Settings from "../pages/Settings";
import Stats from "../pages/Stats/Stats";
import { GameProvider } from "../providers/GameProvider";
import { PlayerContext } from "../context/PlayerContext";
import { useGameState } from "../hooks/useGame";
import { useBetting } from "../hooks/useStrategies";
import { logoutPlayer } from "../utils/playerEngine";
import { initialGameState } from "../utils/gameReducer";
import { basicChart } from "../utils/strategy/charts";
import { rulesFor, ruleText, STANDARD_RULES } from "../utils/strategy/deviations";
import { recommend, card } from "../utils/strategy/recommend";
import { SurrenderOptions } from "../utils/constants/ruleOptions";
import { RULE_PRESETS } from "../utils/rulePresets";
import { COUNT_RULES } from "../../e2e/fixtures.js";
import { PRESETS } from "../utils/strategy/betting";
import { HOUSE_EDGE_NOTE } from "../utils/ruleCatalog";
import { setCurrency } from "../utils/money";
import { simulate } from "../utils/sim/simulate";
import { fakePlayer, NavButtons } from "./testUtils";

vi.setConfig({ testTimeout: 20_000 });

const CLASH = "Your account changed at the same time; try again.";
const LIMIT = "You can save at most 20 betting strategies.";
const ID = (n) => `0f8fad5b-d9cb-469f-a165-7086772896${String(n).padStart(2, "0")}`;
const plan = (n, name, patch) => ({ id: ID(n), name, unit: 10, maxBet: 100, steps: "1,2,4", onWin: "next", onLoss: "first", atEnd: "first", count: null, updatedAt: "2026-12-28T10:00:00Z", ...patch });
const CHART = basicChart(initialGameState.settings);
const strat = (patch) => ({ id: ID(50), name: "Counter", chart: CHART, deviations: true, betRamp: null, countRules: null, ...patch });

const reply = (status, body) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
const ok = (body) => () => reply(200, body);
const no = (status, message) => () => reply(status, { message });
const offline = () => Promise.reject(new TypeError("Failed to fetch"));
const deferred = () => { let resolve; const promise = new Promise((a) => { resolve = a; }); return { promise, resolve }; };

let server; // one handler per kind of request
let sent; // { method, path, body }
let workers;
class FakeWorker {
  constructor() { workers.push(this); }
  postMessage(job) { this.job = structuredClone(job); }
  terminate() {}
  run() { const out = []; simulate(this.job, (m) => out.push(m)); act(() => out.forEach((data) => this.onmessage({ data }))); }
}
const of = (method, path = /^\/betting/) => sent.filter((r) => r.method === method && path.test(r.path));
const settingsSaves = () => sent.filter((r) => r.method !== "GET" && r.path === "/settings").map((r) => r.body); // PUT (whole) or PATCH (changed keys)
const lists = () => of("GET", /^\/betting-strategies$/).length;

beforeEach(() => {
  sent = [];
  workers = [];
  setCurrency("USD");
  sessionStorage.setItem("bj.token", "token"); // signed in: settings are saved
  server = {
    settings: ok({}), saveSettings: ok({}),
    strategies: ok([]), putStrategy: ok({}), delStrategy: () => reply(204),
    plans: ok([]), put: ok({}), del: () => reply(204),
    stats: ok({ rounds: 0, daily: [] }), rounds: ok({ items: [], nextBefore: null }), runs: ok([]),
  };
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("fetch", vi.fn(async (url, { method, body }) => {
    const path = new URL(url, "http://api.test").pathname.replace(/^.*\/player\/me/, "");
    sent.push({ method, path, body: body && JSON.parse(body) });
    if (path === "/settings") return (method === "GET" ? server.settings : server.saveSettings)();
    if (path === "/strategies") return server.strategies();
    if (path.startsWith("/strategies/")) return (method === "PUT" ? server.putStrategy : server.delStrategy)();
    if (path === "/betting-strategies") return server.plans();
    if (path.startsWith("/betting-strategies/")) return (method === "PUT" ? server.put : server.del)();
    if (path === "/simruns") return server.runs();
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
  const Probe = () => { ctx.state = useGameState(); ctx.betting = useBetting(); ctx.nav = useNavigate(); return null; };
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
  ctx.unmount = view.unmount;
  return ctx;
}

const editor = () => screen.queryByRole("group", { name: "Betting strategy editor" });
const inEditor = () => within(editor());
const button = (name) => screen.getByRole("button", { name });
const press = async (name) => { fireEvent.click(button(name)); await flush(); };
const pressIn = async (name) => { fireEvent.click(inEditor().getByRole("button", { name })); await flush(); };
const field = (label) => inEditor().getByLabelText(label);
const type = (label, value) => fireEvent.change(field(label), { target: { value } });
const names = () => [...document.querySelectorAll("[data-betting] > span")].map((s) => s.textContent);
const picker = () => screen.getByRole("radiogroup", { name: "Betting strategy" });
const picked = () => within(picker()).getAllByRole("radio").filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent);
const choose = async (name) => { fireEvent.click(within(picker()).getByRole("radio", { name })); await flush(); };
const options = () => within(picker()).getAllByRole("radio").map((r) => r.textContent);
const dialog = (name) => screen.queryByRole("dialog", name && { name });
const inDialog = async (name) => { fireEvent.click(within(dialog()).getByRole("button", { name })); await flush(); };
const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent).join(" ");
const unload = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
// Choices and drafts are saved by the page's one save bar (#256): there only while something is unsaved.
const bar = () => screen.queryByRole("region", { name: "Unsaved changes" });
const save = () => press("Save changes");
const savable = () => screen.queryByRole("button", { name: "Save changes" })?.getAttribute("aria-disabled") === "false";
const note = () => document.querySelector(".s-note")?.textContent ?? "";
const PRESET_NAMES = PRESETS.map((p) => p.name);

describe("choosing a betting strategy", () => {
  it("offers None (the basic strategy sets no bet), the five presets and the saved ones by name, and saves the pick from the bar", async () => {
    server.plans = ok([plan(2, "Zed"), plan(1, "Alpha")]);
    const ctx = await mount();
    expect(options()).toEqual(["None", ...PRESET_NAMES, "Alpha", "Zed"]);
    expect(picked()).toEqual(["None"]);
    expect(ctx.state.betting).toBeNull();
    expect(screen.getByText(HOUSE_EDGE_NOTE)).toBeTruthy();

    await choose("Martingale");
    expect([picked(), settingsSaves(), ctx.state.betting]).toEqual([["Martingale"], [], null]); // a draft (#256)
    expect(screen.getByText(/doubled after each loss/)).toBeTruthy();
    await save();
    expect(settingsSaves().at(-1).bettingId).toBe("martingale");
    expect(ctx.state.betting).toBe(PRESETS[2]);
    await choose("Zed");
    await save();
    expect(settingsSaves().at(-1).bettingId).toBe(ID(2));
    expect(ctx.state.betting).toMatchObject({ name: "Zed", unit: 10 });
    await choose("None");
    await save();
    expect(ctx.state.betting).toBeNull();
  });

  it("shows Count spread as the choice for Basic + deviations, whose ramp bets the same, with no entry of its own", async () => {
    server.settings = ok({ v: 5, strategyId: "basic-dev" });
    const ctx = await mount();
    expect(options()).toEqual(PRESET_NAMES);
    expect(picked()).toEqual(["Count spread"]);
    expect([ctx.state.betting, ctx.state.settings.bettingId]).toEqual([null, "strategy"]); // nothing changed: the strategy's ramp suggests
    expect(settingsSaves()).toEqual([]);
  });

  it("keeps the entry for a player's own strategy with its own bets", async () => {
    server.strategies = ok([strat({ betRamp: "25:1,1,2,4,8" })]);
    server.settings = ok({ v: 5, strategyId: ID(50) });
    await mount();
    expect(options()[0]).toBe("Counter's own bets");
    expect(picked()).toEqual(["Counter's own bets"]);
  });

  it("an id with no strategy behind it shows and plays None, and stays saved", async () => {
    server.settings = ok({ v: 5, bettingId: ID(9) });
    const ctx = await mount();
    expect(picked()).toEqual(["None"]);
    expect(ctx.state.betting).toBeNull();
    expect(ctx.state.settings.bettingId).toBe(ID(9));
    expect(settingsSaves()).toEqual([]);
  });

  it("applies a saved choice once the list arrives, and says while it can't load, trying again", async () => {
    vi.useFakeTimers();
    server.settings = ok({ v: 5, bettingId: ID(1) });
    server.plans = no(404, "Not found."); // an API from before the feature
    const ctx = await mount();
    expect(screen.getByText("Couldn't load your betting strategies. Trying again.")).toBeTruthy();
    expect(picked()).toEqual([]); // not None: another plan is chosen (#238)
    expect(screen.queryByText(/^Your strategy sets no bet/)).toBeNull();
    server.plans = ok([plan(1, "Alpha")]);
    await tick(1000);
    expect(lists()).toBe(2);
    expect(picked()).toEqual(["Alpha"]);
    expect(ctx.state.betting.name).toBe("Alpha");
  });

  it("keeps None picked while the strategy itself loads, without saying it sets no bet", async () => {
    server.settings = ok({ v: 5, strategyId: ID(50) });
    server.strategies = offline;
    await mount();
    expect(picked()).toEqual(["None"]);
    expect(screen.queryByText(/^Your strategy sets no bet/)).toBeNull();
  });

  it("says whether the suggestion shows, following Bet suggestions", async () => {
    server.plans = ok([plan(1, "Alpha")]);
    const ctx = await mount();
    await choose("Alpha");
    expect(screen.getByText(/The suggested bet shows with Coach on/)).toBeTruthy(); // the line follows the draft
    await save();
    expect(settingsSaves().at(-1).bettingId).toBe(ID(1));
    expect(ctx.state.betting.name).toBe("Alpha");
    fireEvent.click(screen.getByRole("switch", { name: /Bet suggestions/ }));
    await flush();
    expect(screen.getByText(/Bet suggestions are off\.$/)).toBeTruthy();
    await save();
    expect(settingsSaves().at(-1).suggestBets).toBe(false);
  });
});

describe("the betting strategy editor", () => {
  it("creates one from the form, sends exactly the plan, and lists it in the picker", async () => {
    await mount();
    expect(screen.getByText("No betting strategies of your own yet")).toBeTruthy();
    await press("New betting strategy");
    expect(document.activeElement.textContent).toBe("Betting strategy editor");
    expect([field("Name").value, field("Unit").value, field("Maximum bet per spot").value]).toEqual(["Custom", "25", "200"]);
    type("Name", "  Ladder  ");
    type("Unit", "5");
    type("Maximum bet per spot", "60");
    type("Bet steps, in units (such as 1,3,2,6)", "1, 2, 3");
    type("After a win", "back");
    type("After a loss", "next");
    type("Next, from the last step", "stay");
    fireEvent.click(inEditor().getByRole("switch", { name: /Bet by the true count/ }));
    type("Times the bet at true count 1 or less", "0");
    await save();
    const [put] = of("PUT");
    expect(put.path).toMatch(/^\/betting-strategies\/[0-9a-f-]{36}$/);
    expect(put.body).toEqual({ name: "Ladder", unit: 5, maxBet: 60, steps: "1,2,3", onWin: "back", onLoss: "next", atEnd: "stay", count: "0,1,2,4,8" });
    expect(names()).toEqual(["Ladder"]);
    expect(options()).toContain("Ladder");
    expect(note()).toBe("Saved");
    expect(bar()).toBeNull();
    fireEvent.click(inEditor().getByRole("switch", { name: /Bet by the true count/ }));
    await save();
    expect(of("PUT")[1].body.count).toBeNull();
    expect(of("PUT")[1].path).toBe(put.path);
  });

  it("says what is wrong in each field, and sends nothing until it is right", async () => {
    await mount();
    await press("New betting strategy");
    for (const [label, value, words] of [
      ["Unit", "0", "A whole number from 1 to 99999."],
      ["Maximum bet per spot", "4", "A whole number, from the unit up to 1,000,000."],
      ["Bet steps, in units (such as 1,3,2,6)", "1;2", "1 to 10 whole numbers from 1 to 999, with commas between them."],
      ["Name", " ", "Give the betting strategy a name."],
    ]) {
      const before = field(label).value;
      type(label, value);
      expect(screen.getByText(words), label).toBeTruthy();
      expect(field(label).getAttribute("aria-invalid")).toBe("true");
      expect(field(label).getAttribute("aria-describedby")).toBeTruthy();
      await save();
      type(label, before);
      expect(screen.queryByText(words)).toBeNull();
    }
    fireEvent.click(inEditor().getByRole("switch", { name: /Bet by the true count/ }));
    type("Times the bet at true count 3", "1000");
    expect(screen.getByText("Each count takes a whole number from 0 to 999.")).toBeTruthy();
    await save();
    expect(of("PUT")).toEqual([]);
    expect(field("Name").maxLength).toBe(40);
  });

  it("opens a saved one as stored, duplicates it under a new id, and asks before unsaved edits go", async () => {
    server.plans = ok([plan(1, "Alpha", { count: "0,1,2,3,4", onWin: "stay" }), plan(2, "Beta")]);
    await mount();
    await press("Edit Alpha");
    expect([field("Unit").value, field("After a win").value, field("Times the bet at true count 5 or more").value]).toEqual(["10", "stay", "4"]);
    expect(bar()).toBeNull();
    type("Unit", "20");
    expect(unload()).toBe(true);
    expect(screen.getByRole("button", { name: /^Strategy.*unsaved changes/, expanded: true })).toBeTruthy();
    await press("Edit Beta");
    expect(dialog("Discard your changes?")).toBeTruthy();
    expect(dialog().textContent).toContain("This betting strategy has changes that aren't saved.");
    await inDialog("Keep editing");
    expect(field("Unit").value).toBe("20");
    await pressIn("Close");
    await inDialog("Discard");
    expect(editor()).toBeNull();
    expect(unload()).toBe(false);
    expect(document.activeElement).toBe(button("New betting strategy"));

    await press("Edit Alpha");
    await pressIn("Duplicate");
    expect(field("Name").value).toBe("Alpha copy");
    await save();
    expect(of("PUT")[0].path).not.toContain(ID(1));
    expect(of("PUT")[0].body).toMatchObject({ name: "Alpha copy", unit: 10, count: "0,1,2,3,4" });
    expect(names()).toEqual(["Alpha", "Alpha copy", "Beta"]);
  });

  it("deletes after asking; deleting the chosen one goes back to None", async () => {
    server.settings = ok({ v: 5, bettingId: ID(1) });
    server.plans = ok([plan(1, "Alpha"), plan(2, "Beta")]);
    const ctx = await mount();
    expect(ctx.state.betting.name).toBe("Alpha");
    await press("Edit Alpha");
    await pressIn("Delete");
    expect(dialog("Delete betting strategy?").textContent).toContain('"Alpha" will be removed');
    await inDialog("Delete betting strategy");
    expect(of("DELETE").map((r) => r.path)).toEqual([`/betting-strategies/${ID(1)}`]);
    expect(names()).toEqual(["Beta"]);
    expect(editor()).toBeNull();
    expect(settingsSaves().at(-1).bettingId).toBe("strategy");
    expect(picked()).toEqual(["None"]);
    expect(ctx.state.betting).toBeNull();
    // one not chosen: no setting change
    const saves = settingsSaves().length;
    server.del = no(404, "Not found."); // already gone: the same as deleted
    await press("Edit Beta");
    await pressIn("Delete");
    await inDialog("Delete betting strategy");
    expect(names()).toEqual([]);
    expect(settingsSaves()).toHaveLength(saves);
  });

  it.each([
    [no(409, LIMIT), LIMIT, 1],
    [no(400, "Max bet can't be less than the unit."), "Max bet can't be less than the unit.", 1],
    [no(404, "Not found."), "This betting strategy can't be saved to your account. Use Duplicate to save a copy.", 1],
    [no(429, "Too many requests. Try again later."), "Too many requests. Wait a moment, then try again.", 1],
    [no(500, "An unexpected error occurred."), "Couldn't save the betting strategy. Try again.", 1],
    [offline, "No connection, so this wasn't saved. Try again.", 1],
  ])("keeps the edits and says why a save was refused (%#)", async (put, words, times) => {
    server.put = put;
    await mount();
    await press("New betting strategy");
    await save();
    expect(inEditor().getByRole("alert").textContent).toBe(words);
    expect(note()).toBe("Your betting strategy isn't saved yet."); // never "Saved"
    expect(bar().querySelector(".dirty-txt").textContent).toBe("New betting strategy not saved"); // untouched: not counted, still savable (#260)
    expect(field("Name").value).toBe("Custom");
    expect(names()).toEqual([]);
    expect(of("PUT")).toHaveLength(times);
  });

  it("sends a save that clashed again, twice at most", async () => {
    vi.useFakeTimers();
    let clashes = 1;
    server.put = () => (clashes-- > 0 ? no(409, CLASH)() : reply(200, {}));
    await mount();
    await press("New betting strategy");
    await save();
    await tick(500);
    expect(of("PUT")).toHaveLength(2);
    expect(names()).toEqual(["Custom"]);
    server.put = no(409, CLASH);
    type("Unit", "30");
    await save();
    await tick(500);
    await tick(1000);
    await tick(5000);
    expect(of("PUT")).toHaveLength(5);
    expect(inEditor().getByRole("alert").textContent).toBe(CLASH);
  });

  it("says a delete or a save that failed after its draft was closed", async () => {
    const gate = deferred();
    server.plans = ok([plan(1, "Alpha")]);
    server.put = () => gate.promise;
    await mount();
    await press("Edit Alpha");
    type("Unit", "20");
    await save();
    expect(savable()).toBe(false); // held until the answer
    await save();
    expect(of("PUT")).toHaveLength(1);
    await pressIn("Close");
    await inDialog("Discard");
    await act(async () => gate.resolve(reply(500, { message: "boom" })));
    await flush();
    expect(alerts()).toContain('Changes to "Alpha" didn\'t go through. Couldn\'t save the betting strategy. Try again.');
    await press("Dismiss");
    expect(alerts()).toBe("");
  });

  it("drops an answer that lands after sign-out: nothing of one account reaches the next", async () => {
    server.settings = ok({ v: 5, bettingId: ID(1) });
    server.plans = ok([plan(1, "Alpha")]);
    const gate = deferred();
    const ctx = await mount();
    await press("New betting strategy");
    server.put = () => gate.promise;
    await save();
    const del = deferred();
    server.del = () => del.promise;
    await press("Edit Alpha");
    await pressIn("Delete");
    await inDialog("Delete betting strategy");
    await ctx.signOut();
    expect(ctx.state.betting).toBeNull();
    server.plans = ok([plan(3, "Bobs")]);
    await ctx.signIn();
    await ctx.go("/stats#strategy");
    const saves = settingsSaves().length;
    await act(async () => { gate.resolve(reply(200, {})); del.resolve(reply(204)); });
    await flush();
    expect(ctx.betting.custom.map((p) => p.name)).toEqual(["Bobs"]);
    expect(settingsSaves()).toHaveLength(saves);
    expect(editor()).toBeNull();
  });

  it("drops a list that arrives after sign-out, and a failed one stops retrying", async () => {
    vi.useFakeTimers();
    const gate = deferred();
    server.plans = () => gate.promise;
    const ctx = await mount();
    await ctx.signOut();
    await act(async () => gate.resolve(reply(200, [plan(1, "Alpha")])));
    await flush();
    expect(ctx.betting.custom).toEqual([]);
    server.plans = no(500, "x");
    await ctx.signIn();
    await ctx.signOut();
    const asked = lists();
    await tick(60_000);
    expect(lists()).toBe(asked);
  });

  it("keeps a save made while the list was still loading", async () => {
    const gate = deferred();
    server.plans = () => gate.promise;
    await mount();
    await press("New betting strategy");
    await save();
    await act(async () => gate.resolve(reply(200, [plan(1, "Alpha")])));
    await flush();
    expect(names()).toEqual(["Alpha", "Custom"]);
  });

  it("keeps an unsaved draft for the same account after the session expires, never for another", async () => {
    const ctx = await mount();
    await press("New betting strategy");
    type("Name", "Half done");
    await ctx.signOut();
    await ctx.signIn("alice");
    await ctx.go("/stats#strategy");
    expect(field("Name").value).toBe("Half done");
    await ctx.signOut();
    await ctx.signIn("bob");
    await ctx.go("/stats#strategy");
    expect(editor()).toBeNull();
    expect(sessionStorage.getItem("bj.bettingDraft")).toBeNull();
  });

  it("a deliberate log out asks first, then forgets the draft", async () => {
    const ctx = await mount();
    await press("New betting strategy");
    type("Name", "Typed");
    await press("Nav Log out");
    expect(dialog("Discard your changes?")).toBeNull(); // one question, also on /stats (#260)
    expect(dialog("Log out?").textContent).toContain("Unsaved changes will be lost."); // /stats holds them (#260)
    await press("Stay logged in");
    expect(field("Name").value).toBe("Typed");
    await ctx.go("/settings");
    await press("Nav Log out");
    expect(dialog("Log out?").textContent).toContain("Unsaved betting changes will be lost.");
    await press("Stay logged in");
    await ctx.go("/stats#strategy");
    await press("New strategy");
    fireEvent.change(within(screen.getByRole("group", { name: "Strategy editor" })).getByLabelText("Name"), { target: { value: "Both" } });
    await ctx.go("/settings");
    await press("Nav Log out");
    expect(dialog("Log out?").textContent).toContain("Unsaved strategy and betting changes will be lost.");
    expect(sessionStorage.getItem("bj.bettingDraft")).not.toBeNull();
    logoutPlayer();
    expect(sessionStorage.getItem("bj.bettingDraft")).toBeNull();
  });

  it("notes on the strategy editor that its ramp is not used while another betting strategy is chosen", async () => {
    server.settings = ok({ v: 5, bettingId: "flat" });
    await mount();
    await press("New strategy");
    fireEvent.click(screen.getByRole("switch", { name: /Suggest a bet/ }));
    expect(screen.getByText("Not used while another betting strategy is chosen.")).toBeTruthy();
    await choose("None");
    expect(screen.getByText("Not used while another betting strategy is chosen.")).toBeTruthy(); // the editor reads what is saved
    await save();
    expect(screen.queryByText("Not used while another betting strategy is chosen.")).toBeNull();
  });
});

// ---- own count rules, in the chart's cell picker ----

const cell = (id) => document.querySelector(`[data-cell="${id}"]`);
const openCell = (id) => {
  if (id[0] === "p") fireEvent.click(screen.getByRole("radio", { name: /^Pairs/ }));
  fireEvent.click(cell(id));
  return dialog();
};
const rows = () => [...dialog().querySelectorAll(".rules li span")].map((s) => s.textContent);
const form = () => within(dialog()).queryByRole("group", { name: /count rule$/ });
const set = (label, value) => fireEvent.change(within(form()).getByLabelText(label), { target: { value: String(value) } });
const choices = (label) => [...within(form()).getByLabelText(label).options].map((o) => o.textContent);
const saveStrategy = () => save();
const strategyPuts = () => of("PUT", /^\/strategies\//).map((r) => r.body);
const said = () => dialog().querySelector('[aria-live="polite"]').textContent;
const editing = async (patch, settings) => {
  server.strategies = ok([strat(patch)]);
  if (settings) server.settings = ok({ v: 5, ...settings });
  const ctx = await mount();
  await press("Edit Counter");
  return ctx;
};

describe("count rules in the cell picker", () => {
  it("adds a rule: the standard list is written out with it, marked in the cell, and saved", async () => {
    await editing();
    openCell("h9v3");
    expect(rows()).toEqual([]);
    expect(within(dialog()).getByText("No count rule of its own.")).toBeTruthy();
    await inDialog("Add count rule");
    expect(document.activeElement).toBe(within(form()).getByLabelText("Count"));
    expect(choices("Move")).toEqual(["Hit", "Stand", "Double", "Surrender"]);
    expect(choices("Count")).toHaveLength(41);
    set("Count", -2);
    set("Applies", "true");
    set("Move", "stand");
    await inDialog("Save rule");
    expect(rows()).toEqual(["Under -2, stand"]);
    expect(said()).toBe("Rule saved: under -2, stand");
    expect(document.activeElement.getAttribute("aria-label")).toBe("Change rule: under -2, stand");
    await inDialog("Done");
    expect(cell("h9v3").dataset.count).toBe("<-2");
    expect(cell("h9v3").getAttribute("aria-label")).toContain("Count rule: under count -2, stand");
    await saveStrategy();
    expect(strategyPuts()[0].countRules).toBe(`${STANDARD_RULES},h9v3b-2S`);
  });

  it("changes and removes a rule; a cancelled or unchanged one writes nothing out", async () => {
    await editing();
    openCell("h16v10");
    expect(rows()).toEqual(["At +1 or more, stand when you can't surrender"]);
    await inDialog("Change rule: at +1 or more, stand");
    await inDialog("Save rule"); // as it was
    expect(within(dialog()).getByRole("button", { name: "Cancel" })).toBeTruthy();
    await inDialog("Change rule: at +1 or more, stand");
    set("Count", 4);
    await inDialog("Cancel rule");
    expect(rows()).toEqual(["At +1 or more, stand when you can't surrender"]);
    expect(document.activeElement.getAttribute("aria-label")).toBe("Change rule: at +1 or more, stand");
    await inDialog("Change rule: at +1 or more, stand");
    set("Count", 4);
    await inDialog("Save rule");
    expect(rows()).toEqual(["At +4 or more, stand when you can't surrender"]);
    await inDialog("Remove rule: at +4 or more, stand");
    expect(rows()).toEqual([]);
    expect(said()).toBe("Rule removed: at +4 or more, stand");
    expect(document.activeElement).toBe(within(dialog()).getByRole("button", { name: "Add count rule" }));
    await inDialog("Done");
    expect(cell("h16v10").dataset.count).toBeUndefined();
    await saveStrategy();
    expect(strategyPuts()[0].countRules).toBe(STANDARD_RULES.split(",").filter((r) => r !== "h16v10g1S").join(","));
  });

  it("refuses a second rule for one count, stops at three a cell, and offers split for a pair", async () => {
    await editing({ countRules: "p8v10g1S" });
    openCell("p8v10");
    expect(rows()).toEqual(["At +1 or more, stand"]);
    await inDialog("Add count rule");
    expect(choices("Move")).toEqual(["Hit", "Stand", "Double", "Split", "Surrender"]);
    set("Count", 1);
    await inDialog("Save rule");
    expect(within(dialog()).getByRole("alert").textContent).toBe("There is already a rule for that count.");
    set("Count", 2);
    expect(within(dialog()).queryByRole("alert")).toBeNull(); // cleared by the next change
    await inDialog("Save rule");
    await inDialog("Add count rule");
    set("Count", 5);
    await inDialog("Save rule");
    const add = within(dialog()).getByRole("button", { name: "Add count rule" });
    expect(add.getAttribute("aria-disabled")).toBe("true");
    expect(within(dialog()).getByText("A cell takes up to 3 count rules.")).toBeTruthy();
    fireEvent.click(add);
    expect(form()).toBeNull();
    expect(within(dialog()).getByText("The first rule that fits is played.")).toBeTruthy();
    expect(rows()).toHaveLength(3);
  });

  it("lists the standard surrender before the other standard moves, as they are played", async () => {
    await editing({});
    openCell("h15v10");
    expect(rows()).toEqual(["At 0 or more, surrender", "At +4 or more, stand when you can't surrender"]);
    expect(cell("h15v10").getAttribute("aria-label")).toMatch(/under count 0.*at count \+4 or more/);
  });

  it("says a rule covered by one above is not used, and words a standard move behind a surrender (#252 round 2)", async () => {
    await editing({ countRules: "h9v3g1D,h9v3g3H,h9v3g5D,h16v10g1S" });
    openCell("h9v3");
    // the player's own are tried from the highest index down, so each still plays where the one above it does not: none is marked
    expect(rows()).toEqual(["At +5 or more, double", "At +3 or more, hit", "At +1 or more, double"]);
    await inDialog("Cancel");
    openCell("h16v10"); // chart "R": the standard stand only comes up where surrender can't be made
    expect(rows()).toEqual(["At +1 or more, stand when you can't surrender"]);
  });

  it("says \"a rule above already covers it\" on a standard figure the player's own rule takes all of", async () => {
    await editing({ countRules: "h16v10g-2H,h16v10g1S" });
    openCell("h16v10");
    expect(rows()).toEqual(["At -2 or more, hit", "At +1 or more, stand when you can't surrenderNot used: a rule above already covers it."]);
  });

  it("says a pair not split also follows its hard total, and why a rule is not used", async () => {
    await editing({ countRules: "h16v10g3S,p8v10g1R" }, { surrender: "none" });
    openCell("p8v10");
    expect(within(dialog()).getByText("A pair you don't split also follows the rules of hard 16.")).toBeTruthy();
    expect(rows()).toEqual(["At +1 or more, surrenderNot used: your table has no surrender."]);
    await inDialog("Cancel");
    openCell("pAv10");
    expect(within(dialog()).queryByText(/also follows the rules/)).toBeNull();
  });

  it("lists none for a strategy with none, and saves an emptied list as an empty string", async () => {
    await editing({ countRules: "h9v3g1D" });
    openCell("h9v3");
    await inDialog("Remove rule: at +1 or more, double");
    await inDialog("Done");
    await saveStrategy();
    expect(strategyPuts()[0].countRules).toBe("");
  });

  it("shows a rule whose move this hand can't have as Hit when changed, and a cancelled new rule writes nothing", async () => {
    await editing({ countRules: "h9v3g1P,insg5I,insg2I" });
    // two insurance rules (only the API can hold them): the chart's note names the lowest
    expect(screen.getByText("Insurance is not in the chart: take it at count +2 or more.")).toBeTruthy();
    openCell("h9v3");
    expect(rows()).toEqual(["At +1 or more, splitNot used: only a pair can be split."]);
    await inDialog("Change rule: at +1 or more, split");
    expect(within(form()).getByLabelText("Move").value).toBe("hit");
    await inDialog("Cancel rule");
    await inDialog("Add count rule");
    await inDialog("Cancel rule");
    expect(document.activeElement).toBe(within(dialog()).getByRole("button", { name: "Add count rule" }));
    expect(within(dialog()).getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("edits the insurance rule: one only, change it or remove it", async () => {
    await editing();
    expect(screen.getByText("Insurance is not in the chart: take it at count +3 or more.")).toBeTruthy();
    await press("Insurance rule");
    expect(dialog("Insurance")).toBeTruthy();
    expect(within(dialog()).queryByRole("radiogroup")).toBeNull();
    expect(rows()).toEqual(["At +3 or more, take insurance"]);
    expect(within(dialog()).queryByRole("button", { name: "Add count rule" })).toBeNull();
    await inDialog("Change rule: at +3 or more, take insurance");
    expect(within(form()).queryByLabelText("Move")).toBeNull();
    expect(within(form()).queryByLabelText("Applies")).toBeNull();
    set("Count", 5);
    await inDialog("Save rule");
    await inDialog("Done");
    expect(screen.getByText("Insurance is not in the chart: take it at count +5 or more.")).toBeTruthy();
    await press("Insurance rule");
    await inDialog("Remove rule: at +5 or more, take insurance");
    expect(within(dialog()).getByText("No rule: insurance is never taken.")).toBeTruthy();
    await inDialog("Add count rule");
    set("Count", 4);
    await inDialog("Save rule");
    await inDialog("Done");
    await saveStrategy();
    expect(strategyPuts()[0].countRules.split(",")).toContain("insg4I");
    await press("Insurance rule");
    await inDialog("Remove rule: at +4 or more, take insurance");
    await inDialog("Done");
    expect(screen.getByText("Insurance is not in the chart, and has no count rule: it is never taken.")).toBeTruthy();
  });

  it("'Reset count rules' goes back to the standard list, so the save sends none", async () => {
    await editing({ countRules: "h9v3g1D" });
    await press("Reset count rules");
    expect(dialog("Reset the count rules?").textContent).toContain("22 standard ones, insurance included");
    await inDialog("Keep my rules");
    expect(cell("h9v3").dataset.count).toBe("+1");
    await press("Reset count rules");
    await inDialog("Reset rules");
    expect(screen.queryByRole("button", { name: "Reset count rules" })).toBeNull();
    expect(document.activeElement).toBe(button("Reset chart"));
    await saveStrategy();
    expect("countRules" in strategyPuts()[0]).toBe(false);
  });

  it("'Reset chart' keeps the player's count rules, and says so", async () => {
    await editing({ countRules: "h9v3g1D", chart: `S${CHART.slice(1)}` });
    await press("Reset chart");
    expect(dialog().textContent).toContain("Your count rules stay.");
    await inDialog("Reset chart");
    await saveStrategy();
    expect(strategyPuts()[0]).toMatchObject({ chart: CHART, countRules: "h9v3g1D" });
  });

  it("offers no rules while the strategy's deviations are off, and keeps them", async () => {
    await editing({ deviations: false, countRules: "h9v3g1D" });
    openCell("h9v3");
    expect(within(dialog()).getByText(/Count rules are off for this strategy/)).toBeTruthy();
    expect(within(dialog()).queryByRole("button", { name: "Add count rule" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Insurance rule" })).toBeNull();
    fireEvent.click(within(dialog()).getByRole("radio", { name: "Stand" }));
    await flush();
    await saveStrategy();
    expect(strategyPuts()[0]).toMatchObject({ deviations: false, countRules: "h9v3g1D" });
  });

  it("a saved strategy keeps its rules through an unrelated edit", async () => {
    await editing({ countRules: "h9v3g1D,insg4I" });
    fireEvent.change(within(screen.getByRole("group", { name: "Strategy editor" })).getByLabelText("Name"), { target: { value: "Renamed" } });
    await saveStrategy();
    expect(strategyPuts()[0]).toMatchObject({ name: "Renamed", countRules: "h9v3g1D,insg4I" });
  });
});

// ---- the simulator ----

describe("the simulator", () => {
  const simField = (label) => screen.getByLabelText(label);
  const figs = () => [...document.querySelectorAll(".sim-res .figs tr")].map((tr) => [...tr.children].map((c) => c.textContent));

  it("offers the betting strategies, starts on the chosen one, and compares it with basic strategy at a flat bet", async () => {
    server.settings = ok({ v: 5, bettingId: "martingale" });
    server.plans = ok([plan(1, "Alpha")]);
    await mount({ path: "/stats" }); // the form starts from the settings the table already has
    fireEvent.click(screen.getByRole("button", { name: /^Simulator/ }));
    await flush();
    const select = simField("Betting strategy");
    expect([...select.options].map((o) => o.textContent)).toEqual(["None", ...PRESET_NAMES, "Alpha"]);
    expect(select.value).toBe("martingale");
    expect(screen.getByText("Bets follow the betting strategy.")).toBeTruthy();
    expect(screen.queryByLabelText("Bet")).toBeNull();
    expect(screen.getByText("The same seed and rules deal the same shoes, so runs can be compared.")).toBeTruthy();
    await press("Run");
    workers.at(-1).run();
    await flush();
    expect(workers.at(-1).job.params.betting).toEqual({ name: "Martingale", unit: 10, maxBet: 320, steps: "1,2,4,8,16,32", onWin: "first", onLoss: "next", atEnd: "first", count: null }); // a $1,000 bankroll (#260)
    expect(screen.getByText("This run beside basic strategy at a flat bet on the same shoes")).toBeTruthy();
    expect(screen.getByText(/bets by Martingale/)).toBeTruthy();
    expect(screen.getByText(/^Basic strategy · Martingale ·/)).toBeTruthy();
    const average = figs().find((row) => row[0] === "Average bet");
    expect(average[2]).toBe("$10");
    expect(Number(average[1].replace(/[$,]/g, ""))).toBeGreaterThan(10);
    expect(document.querySelector(".sim-res").textContent).toContain(HOUSE_EDGE_NOTE);
  });

  it("has no average bet for a plan that sat out every round", async () => {
    server.plans = ok([plan(1, "Never", { count: "0,0,0,0,0" })]);
    server.settings = ok({ v: 5, bettingId: ID(1) });
    await mount({ path: "/stats" });
    fireEvent.click(screen.getByRole("button", { name: /^Simulator/ }));
    await flush();
    await press("Run");
    workers.at(-1).run();
    await flush();
    expect(figs().find((row) => row[0] === "Average bet")[1]).toBe("—");
  });

  it("matching the strategy asks for a bet as before, and shows no betting note", async () => {
    await mount({ path: "/stats#simulator" });
    expect(simField("Betting strategy").value).toBe("strategy");
    expect(simField("Bet")).toBeTruthy();
    await press("Run");
    workers.at(-1).run();
    await flush();
    expect("betting" in workers.at(-1).job.params).toBe(false);
    expect(document.querySelector(".sim-res").textContent).not.toContain(HOUSE_EDGE_NOTE);
    expect(figs().some((row) => row[0] === "Average bet")).toBe(false);
    fireEvent.change(simField("Betting strategy"), { target: { value: "count" } });
    expect(screen.getByText(/rising with the true count/)).toBeTruthy();
  });
});

// #256: where the dealer hits soft 17 four standard figures differ from the stored ones; the picker shows the table's and writes the stored text.
describe("count rules at a table where the dealer hits soft 17", () => {
  const h17 = (patch, settings) => editing(patch, { dealerHitsSoft17: true, surrender: "late", ...settings });
  const list = STANDARD_RULES.split(",");
  // [cell, row as shown, the form's count, applies, move, the text it is stored as]
  const FOUR = [
    ["h10vA", "At +3 or more, double", "3", "false", "double", "h10vAg4D"],
    ["h11vA", "Under -1, hit", "-1", "true", "hit", "h11vAg1D"],
    ["h15vA", "At -1 or more, surrender", "-1", "false", "surrender", "h15vAg1R"],
    ["h12v6", "Under -3, hit", "-3", "true", "hit", "h12v6b-1H"],
  ];
  const change = () => within(dialog()).getByRole("button", { name: /^Change rule/ });
  const remove = () => within(dialog()).getByRole("button", { name: /^Remove rule/ });
  const click = async (element) => { fireEvent.click(element); await flush(); };
  const value = (label) => within(form()).getByLabelText(label).value;

  it.each(FOUR)("%s: Change then Save rule with no edit writes nothing", async (id, row, count, applies, action) => {
    await h17();
    openCell(id);
    expect(rows().map((r) => r.replace(/ when you can't surrender$/, ""))).toEqual([row]);
    await click(change());
    expect([value("Count"), value("Applies"), value("Move")]).toEqual([count, applies, action]);
    await inDialog("Save rule");
    expect([form(), within(dialog()).queryByRole("alert")]).toEqual([null, null]);
    expect(document.activeElement).toBe(change());
    await inDialog("Cancel"); // still "Cancel", not "Done": nothing changed
    expect(bar()).toBeNull(); // nothing to save
    expect(strategyPuts()).toEqual([]);
  });

  it.each(FOUR)("%s: a change is for this table only, the stored rule stays, and changing back leaves nothing to save (#260 L13)", async (id, _, count, applies, action, stored) => {
    await h17({ countRules: STANDARD_RULES }); // a list already written out, so a change and back is the same text
    openCell(id);
    await click(change());
    set("Count", 6);
    await inDialog("Save rule");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toContain(applies === "true" ? "Under +6" : "At +6 or more");
    await click(change());
    set("Count", count);
    await inDialog("Save rule");
    await inDialog("Cancel"); // the text is the one opened with
    expect(bar()).toBeNull();
    openCell(id);
    await click(change());
    set("Count", 6);
    await inDialog("Save rule");
    await inDialog("Done");
    await saveStrategy();
    const added = `${id}${applies === "true" ? "b" : "g"}6${{ double: "D", hit: "H", surrender: "R" }[action]}h`;
    expect(strategyPuts()[0].countRules).toBe(list.flatMap((r) => (r === stored ? [r, added] : [r])).join(","));
  });

  // #260 L12-L14: the one stored list, as the editor saves it, played at both kinds of table.
  const NOTE = (hits) => `Changes here are for tables like yours: the dealer ${hits ? "hits" : "stands on"} soft 17.`;
  const table = (dealerHitsSoft17) => ({ ...initialGameState.settings, ...RULE_PRESETS.Vegas, dealerHitsSoft17, surrender: SurrenderOptions.LATE });
  const elevenVsAce = (countRules, dealerHitsSoft17, tc) => recommend({ cards: ["6", "5"].map(card) }, card("ace"),
    { hit: true, stand: true, double: true, split: false, surrender: false }, { ...strat(), chart: null, countRules }, tc, table(dealerHitsSoft17)).action;
  const focused = (text) => { expect(document.activeElement.getAttribute("data-change")).toBe(text); };
  const saveAll = async () => {
    await inDialog("Done");
    await saveStrategy();
    const saved = strategyPuts()[0].countRules;
    expect(COUNT_RULES.test(saved), saved).toBe(true);
    return saved;
  };
  const addRule = async (count, applies, action) => {
    await inDialog("Add count rule");
    set("Count", count);
    set("Applies", applies);
    set("Move", action);
    await inDialog("Save rule");
  };

  it("h11vA: Change to a lower count keeps the double for a dealer who stands, and H17 follows the player's (#260 L12)", async () => {
    await h17();
    openCell("h11vA");
    await click(change());
    set("Count", -3);
    await inDialog("Save rule");
    expect(rows()).toEqual(["Under -3, hit"]);
    focused("h11vAb-3Hh");
    const saved = await saveAll();
    expect(saved).toBe(STANDARD_RULES.replace("h11vAg1D", "h11vAg1D,h11vAb-3Hh")); // 23 rules: h11vAg1D kept in its place
    expect([-4, -3, -2, 1].map((tc) => elevenVsAce(saved, true, tc))).toEqual(["hit", "double", "double", "double"]);
    expect([-4, 0, 1, 2].map((tc) => elevenVsAce(saved, false, tc))).toEqual(["hit", "hit", "double", "double"]);
  });

  it("h11vA: an added 'hit under' takes the H17 figure's place on show, for this table only (#260 L12)", async () => {
    await h17();
    openCell("h11vA");
    await addRule(-3, true, "hit");
    expect(rows()).toEqual(["Under -3, hit"]);
    const saved = await saveAll();
    expect(saved).toBe(`${STANDARD_RULES},h11vAb-3Hh`);
    expect([elevenVsAce(saved, true, -2), elevenVsAce(saved, false, -2), elevenVsAce(saved, false, 1)]).toEqual(["double", "hit", "double"]);
  });

  it.each(FOUR)("%s removed: typing the table's figure again leaves nothing to save (#260 L14)", async (id, row, count, applies, action, stored) => {
    await h17({ countRules: STANDARD_RULES });
    openCell(id);
    await click(remove());
    await addRule(count, applies, action);
    expect(rows().map((r) => r.replace(/ when you can't surrender$/, ""))).toEqual([row]);
    focused(stored);
    await inDialog("Cancel"); // the text is the one opened with
    expect(bar()).toBeNull();
  });

  it("h11vA: back to the table's figure leaves the other table's 'hit under' to it (#260 L14)", async () => {
    await h17({ countRules: `${STANDARD_RULES},h11vAb-3H` });
    openCell("h11vA");
    expect(rows()).toEqual(["Under -3, hit"]);
    await click(change());
    set("Count", -1);
    await inDialog("Save rule");
    expect(rows()).toEqual(["Under -1, hit"]);
    focused("h11vAg1D");
    expect(await saveAll()).toBe(`${STANDARD_RULES},h11vAb-3Hs`);
  });

  it("a removal that would make the text too long for the server is refused in words, and changes nothing", async () => {
    await h17({ countRules: ["h10vAg4D", ...Array(37).fill("p10v10b-20Ph"), "h9v10b-10H"].join(",") }); // 500 characters
    openCell("h10vA");
    await click(remove());
    expect(within(dialog()).getByRole("alert").textContent).toBe("Your count rules would be too long to save. Remove another rule first.");
    expect(rows()).toEqual(["At +3 or more, double"]);
    await click(change());
    expect(within(dialog()).queryByRole("alert")).toBeNull();
    await inDialog("Cancel rule");
    await inDialog("Cancel");
    expect(bar()).toBeNull();
  });

  it("at 40 rules, changing 11 v A is refused: it would be the 41st (#260 L12)", async () => {
    const forty = `${STANDARD_RULES},${Array.from({ length: 18 }, (_, i) => `h${5 + (i % 9)}v${3 + Math.floor(i / 9)}g7H`).join(",")}`;
    await h17({ countRules: forty });
    openCell("h11vA");
    await click(change());
    set("Count", -3);
    await inDialog("Save rule");
    expect(within(dialog()).getByRole("alert").textContent).toBe("A strategy holds up to 40 count rules. Remove one first.");
    await inDialog("Cancel rule");
    await inDialog("Cancel");
    expect(bar()).toBeNull();
  });

  it.each([["hits", true], ["stands on", false]])("says a change is for tables like this one on the four cells, and no other, where the dealer %s soft 17 (#260 L13)", async (_, dealerHitsSoft17) => {
    await editing({}, { dealerHitsSoft17, surrender: "late" });
    const noted = [];
    const ids = ["h10vA", "h11vA", "h15vA", "h12v6", "h10v10", "h11v10", "h12v5", "h15v10", "h16vA", "h9v2", "h16v10", "p5vA"];
    for (const id of ids) {
      openCell(id);
      if (within(dialog()).queryByText(NOTE(dealerHitsSoft17))) noted.push(id);
      await inDialog("Cancel");
      if (id[0] === "p") fireEvent.click(screen.getByRole("radio", { name: /^Hard/ }));
    }
    await press("Insurance rule");
    expect(within(dialog()).queryByText(NOTE(dealerHitsSoft17))).toBeNull();
    expect(noted).toEqual(["h10vA", "h11vA", "h15vA", "h12v6"]);
  });

  it.each(FOUR)("%s: Remove leaves none here, and the stored rule for a dealer who stands", async (id, _, __, ___, ____, stored) => {
    await h17();
    openCell(id);
    await click(remove());
    expect(rows()).toEqual([]);
    expect(within(dialog()).getByText("No count rule of its own.")).toBeTruthy();
    await inDialog("Done");
    expect(cell(id).dataset.count).toBeUndefined();
    await saveStrategy();
    expect(strategyPuts()[0].countRules).toBe(list.map((r) => (r === stored ? `${r}s` : r)).join(","));
  });

  it("takes the stands-on-17 figure as this table's own", async () => {
    await h17();
    openCell("h10vA");
    await click(change());
    set("Count", 4);
    await inDialog("Save rule");
    expect(rows()).toEqual(["At +4 or more, double"]);
    await inDialog("Done");
    await saveStrategy();
    expect(strategyPuts()[0].countRules.split(",").filter((r) => r.startsWith("h10vA"))).toEqual(["h10vAg4D", "h10vAg4Dh"]);
  });

  it.each([["hits", true], ["stands on", false]])("the three a cell are counted for each kind of table, and said so, where the dealer %s soft 17 (#260)", async (_, dealerHitsSoft17) => {
    // three for this table, and one for the other that takes no room here
    const [mine, other] = dealerHitsSoft17 ? ["h", "s"] : ["s", "h"];
    await editing({ countRules: `h15vAg2R${mine},h15vAg4S${mine},h15vAg6H${mine},h15vAg8H${other}` }, { dealerHitsSoft17, surrender: "late" });
    openCell("h15vA");
    expect(rows()).toHaveLength(3);
    const add = () => within(dialog()).getByRole("button", { name: "Add count rule" });
    expect(add().getAttribute("aria-disabled")).toBe("true");
    expect(within(dialog()).getByText("A cell takes up to 3 count rules for each kind of table.")).toBeTruthy();
    await click(add());
    expect(form()).toBeNull();
    await click(within(dialog()).getAllByRole("button", { name: /^Remove rule/ })[0]);
    expect(rows()).toHaveLength(2);
    expect(add().getAttribute("aria-disabled")).toBe("false");
  });

  it.each(FOUR)("%s: at a stand-on-17 table a change and a removal leave the H17 figure as it was (#260 L13)", async (id, _, __, ___, ____, stored) => {
    await editing({ countRules: STANDARD_RULES }, { dealerHitsSoft17: false, surrender: "late" });
    const h17Shown = () => {
      const { own, standard } = rulesFor(strategyPuts().at(-1).countRules, table(true));
      return [...own, ...standard].filter((r) => r.cell === id).map(ruleText);
    };
    const figure = rulesFor(STANDARD_RULES, table(true)).standard.find((r) => r.cell === id);
    openCell(id);
    await click(change());
    set("Count", 7);
    await inDialog("Save rule");
    expect(document.activeElement).toBe(change());
    await saveAll();
    expect(strategyPuts().at(-1).countRules.split(",")).toContain(`${stored.replace(/-?\d+(?=.$)/, "7")}s`);
    expect(h17Shown()).toEqual([ruleText(figure)]);
    openCell(id);
    await click(remove());
    expect(rows()).toEqual([]);
    await saveAll();
    expect(h17Shown()).toEqual([ruleText(figure)]);
  });

  it("marks all four cells with the table's figures, and leaves moved and own ones as written", async () => {
    await h17();
    expect(["h10vA", "h11vA", "h15vA", "h12v6"].map((id) => cell(id).dataset.count)).toEqual(["+3", "<-1", "<-1", "<-3"]);
    cleanup();
    await h17({ countRules: "h10vAg6D,h12v6b2H,h11vAg2S" });
    openCell("h10vA");
    expect(rows()).toEqual(["At +6 or more, double"]);
    await click(change());
    await inDialog("Save rule");
    await inDialog("Cancel");
    openCell("h12v6");
    expect(rows()).toEqual(["Under +2, hit"]);
    await inDialog("Cancel");
    openCell("h11vA");
    expect(rows()).toEqual(["At +2 or more, stand"]);
    await inDialog("Cancel");
    expect(bar()).toBeNull(); // nothing to save
    expect(strategyPuts()).toEqual([]);
  });

  it("says why the 10 and 11 v A figures are not used with no hole card and every bet lost", async () => {
    await h17({}, { dealerHoleBehaviour: "drawAfter", noHoleCardLoss: "all" });
    for (const [id, row] of [["h11vA", "Under -1, hit"], ["h10vA", "At +3 or more, double"]]) {
      expect(cell(id).dataset.count, id).toBeUndefined();
      openCell(id);
      expect(rows(), id).toEqual([`${row}Not used: this standard figure doesn't hold under your table's rules.`]);
      await inDialog("Cancel");
    }
  });
});

// A save names the version it changes; a newer change, or a delete, elsewhere is asked about before anything is overwritten.
describe("changed or deleted in another tab or device (#256)", () => {
  const T0 = "2026-12-31T19:13:58.4476632Z";
  const T1 = "2026-12-31T19:14:02.0000001Z";
  const T2 = "2026-12-31T19:15:00.1234567Z";
  const CHANGED = "This strategy was changed in another tab or device.";
  const DELETED = "This strategy was deleted in another tab or device.";
  const mine = plan(1, "Alpha", { updatedAt: T0 });
  const theirs = plan(1, "Theirs", { updatedAt: T1, unit: 25, maxBet: 400 });
  const conflict = (reason, current, message) => () => reply(409, { status: 409, message, reason, current });
  const changed = conflict("changed", theirs, CHANGED);
  const deleted = conflict("deleted", null, DELETED);
  const answers = (key, ...list) => { server[key] = () => (list.length > 1 ? list.shift() : list[0])(); };
  const puts = () => of("PUT").map((r) => r.body);
  const sentVersions = () => puts().map((b) => b.expectedUpdatedAt);
  async function open() {
    server.plans = ok([mine]);
    const ctx = await mount();
    await press("Edit Alpha");
    return ctx;
  }

  it("asks under the betting editor's name, and Load that version puts the stored numbers in the fields", async () => {
    await open();
    answers("put", changed, ok({ updatedAt: T2 }));
    type("Name", "Mine now");
    await save();
    expect(sentVersions()).toEqual([T0]);
    expect(dialog("Betting strategy editor").textContent).toContain(CHANGED);
    expect(document.activeElement.tagName).toBe("H2");
    expect(names()).toEqual(["Theirs"]);
    expect(note()).toBe("Your betting strategy isn't saved yet.");
    await inDialog("Load that version");
    expect([field("Name").value, field("Unit").value, field("Maximum bet per spot").value]).toEqual(["Theirs", "25", "400"]);
    expect(bar()).toBeNull();
    type("Name", "Then mine");
    await save();
    expect(sentVersions()).toEqual([T0, T1]);
  });

  it("deleted: Discard mine closes the editor; Save mine anyway sends it without a version", async () => {
    await open();
    answers("put", deleted, deleted, ok({ updatedAt: T2 }));
    type("Name", "Mine now");
    await save();
    expect(document.activeElement.tagName).toBe("H2");
    expect(names()).toEqual([]);
    await inDialog("Discard mine");
    expect([editor(), bar(), puts().length]).toEqual([null, null, 1]);

    cleanup();
    await open();
    type("Name", "Mine now");
    await save();
    await inDialog("Save mine anyway");
    expect(puts().at(-1)).not.toHaveProperty("expectedUpdatedAt");
    expect([names(), note()]).toEqual([["Mine now"], "Saved"]);
  });

  it("its own write whose answer was lost is sent again without asking", async () => {
    await open();
    server.put = offline;
    type("Name", "Landed");
    await save();
    const landed = { ...puts()[0], id: ID(1), updatedAt: T1 };
    delete landed.expectedUpdatedAt;
    answers("put", conflict("changed", landed, CHANGED), ok({ updatedAt: T2 }));
    type("Name", "Landed, then more");
    await save();
    expect(dialog()).toBeNull();
    expect(puts().slice(1).map((b) => b.expectedUpdatedAt)).toEqual([T0, T1]);
    expect(note()).toBe("Saved");
  });

  it("with both editors in conflict, one is asked about at a time, the strategy first", async () => {
    const strategy = strat({ updatedAt: T0 });
    server.strategies = ok([strategy]);
    server.plans = ok([mine]);
    await mount();
    await press("Edit Counter");
    fireEvent.change(within(screen.getByRole("group", { name: "Strategy editor" })).getByLabelText("Name"), { target: { value: "My counter" } });
    await press("Edit Alpha");
    type("Name", "My ladder");
    answers("putStrategy", conflict("changed", { ...strategy, name: "Their counter", updatedAt: T1 }, CHANGED), ok({ updatedAt: T2 }));
    answers("put", changed, ok({ updatedAt: T2 }));
    await save();
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(dialog("Strategy editor")).toBeTruthy();
    expect(note()).toBe("Your strategy isn't saved yet. Your betting strategy isn't saved yet.");
    await inDialog("Save mine anyway");
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(dialog("Betting strategy editor")).toBeTruthy();
    expect(note()).toBe("Your betting strategy isn't saved yet.");
    expect(document.activeElement).toBe(within(dialog("Betting strategy editor")).getByRole("heading")); // the second question focuses its own
    await inDialog("Load that version");
    expect([dialog(), field("Name").value, bar()]).toEqual([null, "Theirs", null]);
  });
});
