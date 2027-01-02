// The Simulator section of /stats (#3, criteria 19 to 21): the real page, hooks, playerEngine and api.js. Only fetch and Worker are fake; the fake
// worker answers with the real `simulate`, so a run's figures are real.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, fireEvent, act, renderHook, within } from "@testing-library/react";
import { renderUI } from "./testUtils";
import { scrolls } from "./setup";
import Stats from "../pages/Stats/Stats";
import { BettingContext, StrategiesContext } from "../context/StrategiesContext";
import { useAnalysis } from "../hooks/useAnalysis";
import { useSavedRuns } from "../hooks/useSavedRuns";
import { useSimRun } from "../hooks/useSimRun";
import { getSimRuns } from "../utils/playerEngine";
import { initialGameState } from "../utils/gameReducer";
import { setCurrency } from "../utils/money";
import { simulate } from "../utils/sim/simulate";
import { RULE_PRESETS } from "../utils/rulePresets";
import { cleanParams } from "../utils/sim/params";
import { runSimulation } from "../utils/sim/summary";
import { PRESETS } from "../utils/strategy/betting";
import { STRATEGIES } from "../utils/strategy/recommend";

vi.setConfig({ testTimeout: 30_000 }); // real 800-round runs, several times slower under coverage
let made; // every worker, in order
class FakeWorker {
  constructor() { this.sent = []; this.terminated = false; made.push(this); }
  postMessage(job) { this.sent.push(structuredClone(job)); }
  terminate() { this.terminated = true; }
  say(result) { act(() => this.onmessage({ data: { id: this.sent[0]?.id, result } })); }
  run() { // what sim.worker.js would do with what was sent
    const out = [];
    simulate(this.sent[0], (m) => out.push(m));
    act(() => out.forEach((data) => this.onmessage({ data })));
  }
}
const worker = () => made.at(-1);

let requests; // { method, path, body, timeout }
let server; // runs (the stored list); get / put / patch / remove / stats override an answer: { status, message }, a value, or a function (may return a promise)
let timeouts;

const reply = (body, status = 200) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
const refuse = (status, message) => ({ refused: true, status, message });
const CLASH = refuse(409, "Your account changed at the same time. Try again.");
const PINNED = refuse(409, "You can save at most 50 runs, and all are pinned. Unpin or delete one first.");
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };

async function serve(url, options) {
  const { pathname, searchParams } = new URL(url, "http://api.test");
  const path = pathname.replace(/^.*\/player\/me/, "");
  const { method } = options;
  const body = options.body && JSON.parse(options.body);
  const id = path.split("/")[2];
  requests.push({ method, path, body, params: Object.fromEntries(searchParams), timeout: timeouts.mock.lastCall?.[0] });
  if (path === "/rounds/stats") return answer({ daily: [], ...server.stats });
  if (path === "/rounds") return answer(server.rounds ?? { items: [], nextBefore: null });
  if (method === "GET") return answer(server.get ?? [...server.runs]);
  if (method === "PUT") {
    if (server.put) return answer(server.put);
    server.runs = [{ id, createdAt: "2026-12-19T10:00:00Z", ...body }, ...server.runs.filter((r) => r.id !== id)];
    return reply(server.runs[0]);
  }
  if (method === "PATCH") { // as the API (#256): only what is sent changes; 404 when the run is gone
    if (server.patch) return answer(server.patch);
    const found = server.runs.find((r) => r.id === id);
    if (!found) return reply({ message: "Not found." }, 404);
    const merged = { ...found, ...body };
    server.runs = server.runs.map((r) => (r === found ? merged : r));
    return reply(merged);
  }
  if (server.remove) return answer(server.remove);
  server.runs = server.runs.filter((r) => r.id !== id);
  return reply(null, 204);
}
async function answer(given) {
  const value = await (typeof given === "function" ? given() : given);
  if (value?.network) throw new TypeError("Failed to fetch");
  return value?.refused ? reply({ message: value.message }, value.status) : reply(value);
}

beforeEach(() => {
  setCurrency("USD");
  made = [];
  requests = [];
  server = { runs: [], stats: { rounds: 0, hands: 0, net: 0 } };
  timeouts = vi.spyOn(AbortSignal, "timeout");
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("fetch", vi.fn(serve));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const flush = () => act(async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); });
const button = (name) => screen.getByRole("button", { name });
const click = async (name) => { fireEvent.click(button(name)); await flush(); };
const field = (label) => screen.getByLabelText(label);
const set = (label, value) => fireEvent.change(field(label), { target: { value } });
const sent = (method) => requests.filter((r) => r.method === method && r.path.startsWith("/simruns"));
const section = () => screen.getByRole("button", { name: /^Simulator/ });
const results = () => document.querySelector(".sim-res");
const figs = () => [...document.querySelectorAll(".sim-res .figs tr")].map((tr) => [...tr.children].map((c) => c.textContent));
const alerts = () => screen.queryAllByRole("alert").map((a) => a.textContent);
const items = () => [...document.querySelectorAll(".runs > li")];

async function view({ strategies, ...options } = {}) {
  const ui = strategies
    ? <StrategiesContext.Provider value={{ all: strategies, custom: [], status: "loaded", dirty: false }}><Stats /></StrategiesContext.Provider>
    : <Stats />;
  const result = renderUI(ui, { path: "/stats#simulator", ...options, player: { getShoeKey: () => "key", ...options.player } });
  await flush();
  return { ...result, ui };
}
const run = async (w = null) => { await click("Run"); act(() => {}); (w ?? worker()).run(); await flush(); };

const MINE = { id: "0f8fad5b-d9cb-469f-a165-70867728950e", name: "Mine", chart: "S".repeat(340), deviations: false, betRamp: null };
const WITH_MINE = [...Object.values(STRATEGIES), MINE];
const params = (patch) => cleanParams({
  v: 1, rules: RULE_PRESETS.Vegas, spots: 1, rounds: 800, bankroll: 1000, bet: 10, seed: 42, strategy: STRATEGIES.basic, ...patch,
});
const stored = (patch, p = params()) => ({ id: "11111111-1111-4111-8111-111111111111", name: "First run", pinned: false, createdAt: "2026-12-18T10:00:00Z", params: p, summary: runSimulation(p), ...patch });
const second = (patch) => stored({ id: "22222222-2222-4222-8222-222222222222", name: "Second run", ...patch });

describe("the form", () => {
  it("starts from the table: its rules and decks, one spot, 800 rounds, a random seed", async () => {
    vi.spyOn(Math, "random").mockImplementation(() => { throw new Error("the seed must not draw from Math.random"); });
    vi.spyOn(crypto, "getRandomValues").mockImplementation((a) => { a[0] = 123456; return a; });
    await view();
    expect(["Strategy", "Rules to play", "Decks", "Spots", "Length", "Bankroll", "Bet", "Seed"].map((label) => field(label).value))
      .toEqual(["basic", "", "6", "1", "800", "1000", "10", "123456"]);
  });

  it("follows the rules with its decks until decks are picked, and new rules reset them", async () => {
    await view();
    set("Rules to play", "Atlantic City");
    expect(field("Decks").value).toBe("8");
    set("Decks", "2");
    expect(field("Decks").value).toBe("2");
    set("Rules to play", "Europe");
    expect(field("Decks").value).toBe("6");
  });

  it("takes the table's strategy setting, and hides the bet for one with a ramp", async () => {
    await view({ game: { settings: { ...initialGameState.settings, strategyId: "basic-dev" } } });
    expect(field("Strategy").value).toBe("basic-dev");
    expect(screen.queryByLabelText("Bet")).toBeNull();
    expect(field("Betting strategy").value).toBe("count"); // its ramp bets as Count spread does
    expect(screen.getByText("Bets follow the betting strategy.")).toBeTruthy();
    await click("Run");
    expect(worker().sent[0].params).toMatchObject({ bet: 10, strategy: { betRamp: null, deviations: true }, betting: { name: "Count spread", unit: 10, maxBet: 80, count: "1,1,2,4,8" } }); // a $1,000 bankroll
  });

  // #260: a preset's unit is 1% of the typed bankroll, fixed for the run; the run holds plain amounts.
  it.each([["1000", 10], ["2,500", 25], ["50000", 500], ["60", 1]])("sizes a preset from the typed bankroll of %s: a unit of $%i, in the note and the run", async (bankroll, unit) => {
    await view();
    set("Betting strategy", "martingale");
    set("Bankroll", bankroll);
    const note = document.getElementById("sim-betting-note").textContent;
    expect(note).toMatch(new RegExp(`^\\$${unit}, doubled after each loss up to \\$${(unit * 32).toLocaleString("en-US")};`));
    expect(note).toContain("One unit is about 1% of the bankroll.");
    await click("Run");
    expect(worker().sent[0].params.betting).toEqual({ name: "Martingale", unit, maxBet: unit * 32, steps: "1,2,4,8,16,32", onWin: "first", onLoss: "next", atEnd: "first", count: null });
  });

  it.each(["", "abc", "40"])("says nothing of units for a bankroll of '%s', the least unit being far from 1%%", async (bankroll) => {
    await view();
    set("Betting strategy", "flat");
    set("Bankroll", bankroll);
    expect(document.getElementById("sim-betting-note").textContent).toBe("$1 every round.");
  });

  it("says a player's own bet ramp sets the bets, and sends it", async () => {
    const own = { ...MINE, betRamp: "25:1,1,2,4,8" };
    await view({ strategies: [...Object.values(STRATEGIES), own], game: { settings: { ...initialGameState.settings, strategyId: own.id } } });
    expect(screen.getByText("Bets follow the strategy's bet ramp.")).toBeTruthy();
    await click("Run");
    expect(worker().sent[0].params).toMatchObject({ strategy: { betRamp: "25:1,1,2,4,8" } });
  });

  // #238 N2: a reload on the page draws it before the saved settings are in; the form copies them once.
  it("waits on Loading for the saved settings, then takes them, and the deep link still scrolls to it", async () => {
    const { rerender, gameState } = await view({ game: { starting: true } });
    expect(screen.getByText("Shuffling up...")).toBeTruthy();
    expect(screen.queryByLabelText("Strategy")).toBeNull();
    expect(requests).toEqual([]);
    Object.assign(gameState, { starting: false, settings: { ...initialGameState.settings, strategyId: "basic-dev" } });
    rerender(<Stats />);
    await flush();
    expect(field("Strategy").value).toBe("basic-dev");
    expect(scrolls.map((s) => s.el.id)).toEqual(["sec-simulator"]);
  });

  it("shows basic strategy for a strategy setting that is no longer there", async () => {
    await view({ game: { settings: { ...initialGameState.settings, strategyId: MINE.id } } });
    expect(field("Strategy").value).toBe("basic");
  });

  // #238 S7: a run as basic strategy, or with other bets, would answer for something the player did not pick.
  it.each([
    ["strategy", "Strategy", "strategies", { strategyId: MINE.id }, StrategiesContext, Object.values(STRATEGIES), MINE, "basic"],
    ["betting plan", "Betting strategy", "betting strategies", { bettingId: MINE.id }, BettingContext, PRESETS, { ...PRESETS[0], id: MINE.id, name: "Mine" }, "flat"],
  ])("runs nothing while the chosen %s has not loaded, unless another is picked", async (_, label, what, patch, Context, builtIn, mine, other) => {
    const game = { settings: { ...initialGameState.settings, ...patch } };
    const page = (status, all) => <Context.Provider value={{ all, custom: [], status, dirty: false }}><Stats /></Context.Provider>;
    const shown = () => field(label).selectedOptions[0].textContent;
    const { rerender } = renderUI(page("loading", builtIn), { path: "/stats#simulator", game, player: { getShoeKey: () => "key" } });
    await flush();
    expect(shown()).toBe(`Loading your ${what}...`);
    expect(button("Run").getAttribute("aria-disabled")).toBe("true");
    await click("Run");
    expect(made).toHaveLength(0);
    rerender(page("failed", builtIn));
    expect(shown()).toBe(`Couldn't load your ${what}. Trying again.`);
    set(label, other);
    expect(button("Run").getAttribute("aria-disabled")).toBeNull();
    expect([...field(label).options].map((o) => o.value)).not.toContain("unloaded");
    rerender(page("loaded", [...builtIn, mine]));
    set(label, MINE.id);
    await click("Run");
    expect(worker().sent).toHaveLength(1);
  });

  it("takes the chosen strategy up by itself when the list arrives", async () => {
    const page = (status, all) => <StrategiesContext.Provider value={{ all, custom: [], status, dirty: false }}><Stats /></StrategiesContext.Provider>;
    const { rerender } = renderUI(page("loading", Object.values(STRATEGIES)), { path: "/stats#simulator", game: { settings: { ...initialGameState.settings, strategyId: MINE.id } }, player: { getShoeKey: () => "key" } });
    await flush();
    rerender(page("loaded", WITH_MINE));
    expect(field("Strategy").value).toBe(MINE.id);
    await click("Run");
    expect(worker().sent[0].params.strategy.chart).toBe(MINE.chart);
  });

  // #252: wherever a strategy is picked, a line says what the picked one does, and the select is described by it.
  it("says what the picked strategy does, a player's own with and without deviations included", async () => {
    const counting = { ...MINE, id: "1f8fad5b-d9cb-469f-a165-70867728950e", name: "Counting", deviations: true };
    await view({ strategies: [...WITH_MINE, counting] });
    const note = () => document.getElementById("sim-strategy-note").textContent;
    expect(field("Strategy").getAttribute("aria-describedby")).toBe("sim-strategy-note");
    expect(note()).toBe("Always plays the same hand the same way.");
    set("Strategy", "basic-dev");
    expect(note()).toContain("Changes up to 22 plays when the count calls for it");
    set("Strategy", MINE.id);
    expect(note()).toBe("Your own chart.");
    set("Strategy", counting.id);
    expect(note()).toBe("Your own chart. It also makes the count plays, but squares you changed keep your move.");
  });

  it("sends exactly what was filled in to the worker", async () => {
    await view({ strategies: WITH_MINE });
    set("Strategy", MINE.id);
    set("Rules to play", "Europe");
    set("Decks", "2");
    set("Spots", "3");
    set("Length", "10000");
    set("Bankroll", "2500.5");
    set("Bet", "7");
    set("Seed", "99");
    await click("Run");
    expect(worker().sent).toEqual([{ id: 1, type: "simulate", params: params({ rules: { ...RULE_PRESETS.Europe, deckCount: 2 }, spots: 3, rounds: 10000, bankroll: 2500.5, bet: 7, seed: 99, strategy: MINE }) }]);
  });

  // #238 N3: the message above the form writes its own limits this way.
  it("reads numbers written with thousands commas or spaces", async () => {
    await view();
    set("Bankroll", "1,000,000.50");
    set("Bet", " 1 000 ");
    set("Seed", "4,294,967,295");
    await click("Run");
    expect(alerts()).toEqual([]);
    expect(worker().sent[0].params).toMatchObject({ bankroll: 1000000.5, bet: 1000, seed: 4294967295 });
  });

  it.each([
    ["Bankroll", ""], ["Bankroll", "lots"], ["Bankroll", "1000000001"], ["Bet", "0"], ["Bet", "1000001"], ["Seed", ""], ["Seed", "  "], ["Seed", "-1"], ["Seed", "1.5"], ["Seed", "4294967296"], ["Bankroll", "1,5"], ["Bankroll", " "],
  ])("refuses %s %j with a message and starts nothing", async (label, value) => {
    await view();
    const good = field(label).value;
    set(label, value);
    await click("Run");
    expect(alerts()).toEqual([expect.stringMatching(/^Check the numbers/)]);
    expect(made).toEqual([]);
    set(label, good);
    await click("Run");
    expect(alerts()).toEqual([]);
    expect(made).toHaveLength(1);
  });
});

describe("running", () => {
  it("shows progress, ignores a second Run, and Cancel ends the worker", async () => {
    await view();
    await click("Run");
    const first = worker();
    expect(screen.getByLabelText("Simulating... 0%")).toBeTruthy();
    first.say({ progress: 0.404 });
    expect(screen.getByLabelText("Simulating... 40%").value).toBe(40);
    expect(button("Run").getAttribute("aria-disabled")).toBe("true");
    await click("Run");
    expect(made).toHaveLength(1);

    await click("Cancel");
    expect(first.terminated).toBe(true);
    expect(document.querySelector("progress")).toBeNull();
    expect(results()).toBeNull();
    expect(document.activeElement).toBe(button("Run"));
    first.run(); // an answer already on its way
    expect(results()).toBeNull();
    act(() => first.onerror(new Event("error")));
    expect(alerts()).toEqual([]);
  });

  it("starts the progress over on the next run", async () => {
    await view();
    await click("Run");
    worker().say({ progress: 0.9 });
    await click("Cancel");
    await click("Run");
    expect(screen.getByLabelText("Simulating... 0%")).toBeTruthy();
  });

  it("ends the run when the section closes, and when the page goes", async () => {
    const { unmount } = await view();
    await click("Run");
    fireEvent.click(section());
    expect(made[0].terminated).toBe(true);
    fireEvent.click(section());
    await flush();
    expect(document.querySelector("progress")).toBeNull();
    await click("Run");
    expect(made[1].terminated).toBe(false);
    unmount();
    expect(made[1].terminated).toBe(true);
  });

  it("is not ended by a change of the page's filters", async () => {
    await view();
    await click("Run");
    set("Range", "7");
    set("Rules", "Europe");
    await flush();
    expect(worker().terminated).toBe(false);
    expect(document.querySelector("progress")).toBeTruthy();
  });

  it.each([
    ["errors", (w) => act(() => w.onerror(new Event("error")))],
    ["answers that the params are invalid", (w) => w.say({ error: "invalid" })],
  ])("says so when the worker %s, ends it, and can run again", async (_, break_) => {
    await view();
    await click("Run");
    break_(worker());
    expect(alerts()).toEqual(["The simulation couldn't run. Reload the page and try again."]);
    expect(worker().terminated).toBe(true);
    expect(document.querySelector("progress")).toBeNull();
    await run();
    expect(alerts()).toEqual([]);
    expect(results()).toBeTruthy();
  });

  it("says so where no worker can be made", async () => {
    vi.stubGlobal("Worker", class { constructor() { throw new Error("blocked"); } });
    await view();
    await click("Run");
    expect(alerts()).toEqual(["The simulation couldn't run. Reload the page and try again."]);
    expect(button("Run").getAttribute("aria-disabled")).toBeNull();
  });

  it("has a worker of its own: the odds and a run never get each other's answers", () => {
    const odds = renderHook(() => useAnalysis(JSON.stringify({ type: "hand", n: 1 })));
    const sim = renderHook(() => useSimRun());
    act(() => sim.result.current.start(params()));
    expect(made).toHaveLength(2);
    const [oddsWorker, simWorker] = made;
    // both count from their own ids, so the run's message id may equal the odds request's
    act(() => oddsWorker.onmessage({ data: { id: oddsWorker.sent[0].id, result: { stand: 0.5 } } }));
    expect(sim.result.current.running).toBe(true);
    simWorker.say({ progress: 0.5 });
    expect(odds.result.current).toEqual({ stand: 0.5 });
    act(() => sim.result.current.cancel());
    expect([oddsWorker.terminated, simWorker.terminated]).toEqual([false, true]);
    expect(odds.result.current).toEqual({ stand: 0.5 });
  });
});

describe("results", () => {
  it("never touch the money or the table", async () => {
    const { playerCtx, gameActions, gameState } = await view();
    const before = structuredClone({ ...gameState });
    await run();
    await click("Save run");
    expect(playerCtx.applyCreditEvent).not.toHaveBeenCalled();
    expect(playerCtx.getCredits).not.toHaveBeenCalled();
    for (const action of Object.values(gameActions)) expect(action).not.toHaveBeenCalled();
    expect({ ...gameState }).toEqual(before);
    expect(requests.map((r) => `${r.method} ${r.path.replace(/\/[0-9a-f-]{36}$/, "/:id")}`)).toEqual(["GET /simruns", "GET /rounds/stats", "PUT /simruns/:id", "GET /simruns"]);
  });

  it("show a run's figures, the range beside the expected value, and say it is too short to compare", async () => {
    await view();
    set("Seed", "42");
    await run();
    const summary = runSimulation(params());
    expect(results().querySelector(".sim-what").textContent).toBe("Basic strategy · Vegas · 10 hours");
    expect(screen.getByText("1 spot, bankroll $1,000, bet $10, seed 42")).toBeTruthy();
    const [net, ev] = results().querySelectorAll(".sim-tiles dd");
    expect(net.textContent).toContain(Math.abs(summary.net).toLocaleString("en-US"));
    expect(ev.textContent).toMatch(/per 100 hands ± \$\d/);
    expect(screen.getByText("Too short to tell strategies apart")).toBeTruthy();
    expect(figs().map((row) => row[0])).toEqual(["SD per 100 hands", "Rounds", "Hands", "Largest drawdown", "Went broke", "Won", "Pushed", "Lost", "Blackjacks"]);
    expect(figs().every((row) => row.length === 2)).toBe(true);
    expect(results().querySelector(".figs thead")).toBeNull();
    expect(results().querySelector(".misses")).toBeNull();
    expect(screen.getByRole("slider", { name: "Bankroll: net by round" }).getAttribute("aria-valuemax")).toBe(String(summary.series.length));
    expect(within(document.getElementById("sec-simulator")).getByRole("status").textContent).toBe("Simulation finished");
  });

  it("compare a custom strategy with basic on the same shoes and list where they differ", async () => {
    await view({ strategies: WITH_MINE });
    set("Strategy", MINE.id);
    set("Spots", "2");
    await run();
    expect(figs()[0]).toEqual(["", "This run", "Basic"]);
    const ev = figs().find((row) => row[0] === "EV");
    expect(ev.slice(1)).toEqual([expect.stringMatching(/± \$\d/), expect.stringMatching(/± \$\d/)]);
    expect(figs().find((row) => row[0] === "Net")).toHaveLength(3);
    expect(results().querySelectorAll(".misses li")).toHaveLength(10);
    expect(results().querySelector(".misses li").textContent).toMatch(/instead of .+ · [\d,]+× · ≈ −\d+% of the bet each/);
    expect(results().querySelector(".note").textContent).toMatch(/^2 spots, /);
  });

  const summaryWith = (patch) => ({ ...runSimulation(params()), ...patch });
  it.each([
    ["drops the warning from 10,000 rounds", { evRounds: 10000 }, () => expect(screen.queryByText("Too short to tell strategies apart")).toBeNull()],
    ["says the expected value covers every round of a broke run", { brokeAt: 1234, rounds: 1234, evRounds: 10000, cells: [] },
      () => expect(screen.getByText("This run went broke at round 1,234. Its expected value and SD cover the whole run; its other figures stop there.")).toBeTruthy()],
    ["says so too when it was broke from the start", { brokeAt: 0, rounds: 0, evRounds: 800, cells: [["h16v10", "stand", "hit", 1, 0.01]] },
      () => expect(screen.getByText("This run went broke before the first round. Its expected value, SD and differences from basic cover the whole run; its other figures stop there.")).toBeTruthy()],
    ["keeps it at 9,999", { evRounds: 9999 }, () => expect(screen.getByText("Too short to tell strategies apart")).toBeTruthy()],
    ["says a range that spans zero is too close to tell", { ev: 306.25, ci: 359.79 }, () => {
      expect(results().querySelectorAll(".sim-tiles dd")[1].textContent).toBe("+$306.25 per 100 hands ± $359.79Too close to tell if this wins or loses.");
    }],
    ["says nothing of the kind when the range is clear of zero", { ev: -306.25, ci: 100, basic: null }, () => expect(screen.queryByText(/Too close to tell/)).toBeNull()],
    ["shows no expected value without a range", { ev: 3, ci: null, sd: null, hands: 0 }, () => {
      expect(results().querySelectorAll(".sim-tiles dd")[1].textContent).toBe("—");
      expect(figs().find((row) => row[0] === "SD per 100 hands")[1]).toBe("—");
      expect(figs().find((row) => row[0] === "Won")[1]).toBe("—");
    }],
    ["says it went broke before the first round", { brokeAt: 0, series: [] }, () => expect(figs().find((row) => row[0] === "Went broke")[1]).toBe("Before the first round")],
    ["says in which round it went broke", { brokeAt: 1234 }, () => expect(figs().find((row) => row[0] === "Went broke")[1]).toBe("Round 1,234")],
  ])("%s", async (_, patch, check) => {
    await view();
    set("Seed", "42");
    await click("Run");
    worker().say({ summary: summaryWith(patch) });
    check();
  });

  const SKIPS = "The line skips some rounds, so a short dip may not show. Largest drawdown counts every round.";
  it.each([
    ["a line with fewer points than rounds says so", {}, true],
    ["a line with one point to a round does not", { series: [10, -5, 20], dealt: 3, step: 1 }, false],
    ["nor does a run that dealt nothing", { series: [], dealt: 0, brokeAt: 0 }, false],
  ])("%s (#256 D7)", async (_, patch, shown) => {
    await view();
    set("Seed", "42");
    await click("Run");
    worker().say({ summary: summaryWith(patch) });
    expect(screen.queryByText(SKIPS) !== null).toBe(shown);
  });

  // The ramp bets only at a high count, so the run lasts; basic strategy, flat at the same $10, does not.
  it("say when only the basic comparison went broke", async () => {
    const summary = runSimulation(params({ rounds: 10000, bankroll: 200, seed: 7, strategy: { ...STRATEGIES.basic, betRamp: "10:0,0,0,0,1" } }));
    expect(summary.brokeAt).toBeNull();
    await view();
    await click("Run");
    worker().say({ summary });
    expect(screen.getByText(`Basic strategy went broke at round ${summary.basic.brokeAt.toLocaleString("en-US")}. Its expected value and SD cover the whole run; its other figures stop there.`)).toBeTruthy();
    expect(screen.queryByText(/^This run went broke/)).toBeNull();
  });

  it("say how many spots and that the ramp set the bets", async () => {
    server.runs = [stored({}, params({ spots: 2, strategy: STRATEGIES["basic-dev"] }))];
    await view();
    await click("Open First run");
    expect(screen.getByText("2 spots, bankroll $1,000, bets by the ramp, seed 42")).toBeTruthy();
  });

  it("show the player's own result on the same preset, and nothing where there is none", async () => {
    server.stats = { rounds: 90, hands: 200, net: 50 };
    await view();
    await run();
    expect(document.querySelector(".sim-play").textContent).toBe("Your play on Vegas, at your own bets: +$25 per 100 hands over 200 hands");
    expect(screen.getByText(/^Here a split counts as two hands\. .* don't compare the two directly\.$/)).toBeTruthy(); // #238
    expect(requests.find((r) => r.path === "/rounds/stats").params).toEqual({ preset: "Vegas" });
    set("Range", "30");
    await flush();
    expect(requests.filter((r) => r.path === "/rounds/stats").at(-1).params).toEqual({ preset: "Vegas", from: expect.any(String) });
  });

  it("ask for the Session range from this sign-in's first round", async () => {
    server.stats = { rounds: 1, hands: 1, net: 1 };
    server.rounds = { items: [{ id: 1, shoeId: "played:1", createdAt: "2026-12-19T09:00:00.1234567Z" }], nextBefore: null };
    await view({ player: { getShoeKey: () => "played" } }); // a key of its own: a found start is kept
    set("Range", "session");
    await run();
    expect(requests.filter((r) => r.path === "/rounds/stats").map((r) => r.params)).toEqual([{ preset: "Vegas", from: "2026-12-19T09:00:00.1234567Z" }]);
    expect(document.querySelector(".sim-play").textContent).toContain("+$100 per 100 hands");
  });

  it.each([
    ["no hands played", () => { server.stats = { rounds: 0, hands: 0, net: 0 }; }, {}, 1],
    ["a failed request", () => { server.stats = { network: true }; }, {}, 1],
    ["custom rules", () => {}, { Decks: "1" }, 0],
    ["a Session range with no round yet", () => {}, { Range: "session" }, 0],
  ])("leave Your play out with %s", async (_, arrange, fields, asked) => {
    arrange();
    await view();
    for (const [label, value] of Object.entries(fields)) set(label, value);
    await run();
    await flush();
    expect(results()).toBeTruthy();
    expect(document.querySelector(".sim-play")).toBeNull();
    expect(screen.queryByText(/Here a split counts as two hands/)).toBeNull();
    expect(requests.filter((r) => r.path === "/rounds/stats")).toHaveLength(asked);
  });

  it("drop a Your play answer that arrives after the range changed", async () => {
    const slow = deferred();
    server.stats = () => slow.promise;
    await view();
    await run();
    server.stats = { rounds: 1, hands: 1, net: 1 };
    set("Range", "7");
    await flush();
    await act(async () => slow.resolve({ rounds: 9, hands: 900, net: 9 }));
    await flush();
    expect(document.querySelector(".sim-play").textContent).toContain("over 1 hands");
  });
});

describe("saving a run", () => {
  it("saves what was run under a default name, once, and lists it", async () => {
    await view();
    await run();
    const input = field("Run name");
    expect(input.value).toBe("Basic strategy · Vegas · 10 hours");
    set("Run name", "  My run  ");
    await click("Save run");
    const [put] = sent("PUT");
    expect(put.path).toMatch(/^\/simruns\/[0-9a-f-]{36}$/);
    expect(put.body).toEqual({ name: "My run", pinned: false, params: worker().sent[0].params, summary: runSimulation(worker().sent[0].params) });
    expect(JSON.stringify(put.body.params).length).toBeLessThanOrEqual(2000);
    expect(JSON.stringify(put.body.summary).length).toBeLessThanOrEqual(4000);
    expect(button("Saved").getAttribute("aria-disabled")).toBe("true");
    await click("Saved");
    expect(sent("PUT")).toHaveLength(1);
    expect(items().map((li) => li.querySelector(".run-name").textContent)).toEqual(["My run"]);
  });

  it("asks for a name", async () => {
    await view();
    await run();
    set("Run name", "   ");
    expect(screen.getByText("Give the run a name.")).toBeTruthy();
    expect(field("Run name").getAttribute("aria-invalid")).toBe("true");
    await click("Save run");
    expect(sent("PUT")).toEqual([]);
  });

  it("shows why it was refused, and can be tried again", async () => {
    server.put = PINNED;
    await view();
    await run();
    await click("Save run");
    expect(alerts()).toEqual([PINNED.message]);
    expect(sent("PUT")).toHaveLength(1); // not the kind worth sending again
    server.put = undefined;
    await click("Save run");
    expect(alerts()).toEqual([]);
    expect(button("Saved")).toBeTruthy();
    expect(sent("PUT")[1].path).toBe(sent("PUT")[0].path); // the same run, not another
  });

  it("still says why it was refused when a new run has started meanwhile", async () => {
    const slow = deferred();
    server.put = () => slow.promise;
    await view();
    await run();
    await click("Save run");
    await click("Run"); // the results, and their Save button, go
    await act(async () => slow.resolve(PINNED));
    await flush();
    expect(alerts()).toEqual([PINNED.message]);
    worker().run();
    await flush();
    expect(alerts()).toEqual([PINNED.message]);
  });

  it.each([
    ["a 400", refuse(400, "Name can't be longer than 60 characters."), "Name can't be longer than 60 characters.", 1],
    ["too many requests", refuse(429, "Slow down"), "Too many requests. Wait a moment, then try again.", 1],
    ["a server error", refuse(500, "boom"), "That didn't work. Try again.", 1],
    ["no connection", { network: true }, "No connection. Check your saved runs, then try again.", 2],
  ])("puts %s in words, and reads the list again only when there was no answer", async (_, refusal, words, reads) => {
    server.put = refusal;
    await view();
    await run();
    await click("Save run");
    expect(alerts()).toEqual([words]);
    expect(sent("PUT")).toHaveLength(1);
    expect(sent("GET")).toHaveLength(reads);
  });

  it("says Saved, and sends it no more, when the list shows the run whose answer never came (#256)", async () => {
    server.put = () => {
      const put = requests.at(-1);
      server.runs = [stored({ id: put.path.split("/")[2], name: put.body.name })];
      return { network: true };
    };
    await view();
    await run();
    await click("Save run");
    expect(items()).toHaveLength(1);
    expect(button("Saved").getAttribute("aria-disabled")).toBe("true");
    await click("Saved"); // a second PUT would undo a rename or pin made since
    expect(sent("PUT")).toHaveLength(1);
  });

  it("shows a run the server saved though its answer never came", async () => {
    server.put = () => { server.runs = [stored()]; return { network: true }; };
    await view();
    await run();
    await click("Save run");
    expect(items()).toHaveLength(1);
    expect(alerts()).toEqual(["No connection. Check your saved runs, then try again."]);
    expect(button("Save run").getAttribute("aria-disabled")).toBeNull();
  });

  it("keeps saying why when reading the list again fails too, until the next write", async () => {
    server.runs = [stored()];
    await view();
    server.patch = server.get = { network: true };
    await click("Pin First run");
    expect(alerts()).toEqual(["Couldn't load your saved runs.", "No connection. Check your saved runs, then try again."]);
    server.patch = server.get = undefined;
    await click("Pin First run");
    expect(alerts()).toEqual([]);
  });

  it("sends a clash again, then succeeds", async () => {
    let tries = 0;
    server.put = () => (++tries < 3 ? CLASH : {});
    await view();
    await run();
    vi.useFakeTimers();
    await click("Save run");
    expect(sent("PUT")).toHaveLength(1);
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(sent("PUT")).toHaveLength(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    expect(sent("PUT")).toHaveLength(3);
    await flush();
    expect(button("Saved")).toBeTruthy();
    expect(alerts()).toEqual([]);
  });

  it("gives a clash up after two more tries", async () => {
    server.put = CLASH;
    await view();
    await run();
    vi.useFakeTimers();
    await click("Save run");
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(sent("PUT")).toHaveLength(3);
    expect(alerts()).toEqual([CLASH.message]);
  });

  it.each([
    ["the section closes", () => fireEvent.click(section())],
    ["a sign-out", ({ playerCtx, rerender }) => { playerCtx.player = null; rerender(<Stats />); }],
    ["the page goes", ({ unmount }) => unmount()],
  ])("sends nothing again once %s", async (_, leave) => {
    server.put = CLASH;
    const result = await view();
    await run();
    vi.useFakeTimers();
    await click("Save run");
    leave(result);
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    expect(sent("PUT")).toHaveLength(1);
    expect(sent("GET")).toHaveLength(1);
  });

  it("applies no answer that arrives after the section has gone", async () => {
    const slow = deferred();
    server.put = () => slow.promise;
    await view();
    await run();
    await click("Save run");
    fireEvent.click(section());
    await act(async () => slow.resolve(CLASH));
    await flush();
    expect(sent("PUT")).toHaveLength(1);
    expect(sent("GET")).toHaveLength(1); // no reload for a section that is not there
  });

  it("does not let a slow first read replace the list read after a save", async () => {
    const slow = deferred();
    server.get = () => slow.promise;
    await view();
    await run();
    server.get = undefined;
    await click("Save run");
    expect(items()).toHaveLength(1);
    await act(async () => slow.resolve([]));
    await flush();
    expect(items()).toHaveLength(1);
  });

  it.each([["answers", []], ["fails", { network: true }]])("applies nothing when the read after a write %s after the section has gone", async (_, late) => {
    server.runs = [stored()];
    await view();
    const slow = deferred();
    server.get = () => slow.promise;
    await click("Pin First run");
    fireEvent.click(section());
    await act(async () => slow.resolve(late));
    await flush();
    server.get = undefined;
    fireEvent.click(section());
    await flush();
    expect(alerts()).toEqual([]);
    expect(items()).toHaveLength(1);
  });

  it("sends one write at a time", async () => {
    server.runs = [stored()];
    const slow = deferred();
    server.patch = () => slow.promise;
    await view();
    await run();
    await click("Pin First run");
    expect(button("Save run").getAttribute("aria-disabled")).toBe("true");
    for (const name of ["Pin First run", "Delete First run", "Save run"]) await click(name);
    await click("Rename First run");
    set("New name", "Other"); // unchanged would send nothing whatever is in flight
    await click("Save name");
    expect(sent("PATCH")).toHaveLength(1);
    expect(sent("PUT")).toEqual([]);
    expect(sent("DELETE")).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => slow.resolve({}));
    await flush();
    expect(button("Save run").getAttribute("aria-disabled")).toBeNull();
  });

  it("refuses a second write asked for before the buttons have dimmed", async () => {
    const { result } = renderHook(() => useSavedRuns());
    await flush();
    let first;
    let extra;
    await act(async () => {
      first = result.current.remove("a");
      extra = result.current.remove("b");
    });
    await flush();
    expect(await extra).toBeNull();
    expect(await first).toBe("");
    expect(sent("DELETE").map((r) => r.path)).toEqual(["/simruns/a"]);
  });

  it("gives writes, and the list, the cold-start timeout", async () => {
    server.runs = [stored()];
    await view();
    await run();
    await click("Save run");
    await click("Pin First run");
    await click("Delete First run");
    await click("Delete run");
    expect([...new Set(requests.filter((r) => r.path.startsWith("/simruns")).map((r) => `${r.method} ${r.timeout}`))])
      .toEqual(["GET 90000", "PUT 90000", "PATCH 90000", "DELETE 90000"]);
  });
});

describe("saved runs", () => {
  it("say loading, then that there are none", async () => {
    const slow = deferred();
    server.get = () => slow.promise;
    await view();
    expect(screen.getByText("Loading your saved runs...")).toBeTruthy();
    await act(async () => slow.resolve([]));
    await flush();
    expect(screen.queryByText("Loading your saved runs...")).toBeNull();
    expect(screen.getByText("No saved runs yet")).toBeTruthy();
  });

  it.each([["no answer", { network: true }], ["something that is not a list", { runs: [] }]])("say they could not load on %s, and Try again loads them", async (_, bad) => {
    server.get = bad;
    server.runs = [stored()];
    await view();
    expect(alerts()).toEqual(["Couldn't load your saved runs."]);
    server.get = undefined;
    await click("Try again");
    expect(alerts()).toEqual([]);
    expect(items()).toHaveLength(1);
    expect(document.activeElement.id).toBe("sim-saved"); // the button went as it was pressed (#238)
  });

  it("keeps the list it has when reading it again fails", async () => {
    server.runs = [stored()];
    await view();
    server.get = { network: true };
    await click("Pin First run");
    expect(alerts()).toEqual(["Couldn't load your saved runs."]);
    expect(items()).toHaveLength(1);
    server.get = undefined;
    await click("Try again");
    expect(alerts()).toEqual([]);
    expect(items()[0].textContent).toContain("Pinned");
  });

  it("refuses a list that is not an array", async () => {
    server.get = "nothing";
    await expect(getSimRuns()).rejects.toThrow("Unexpected answer from the server");
  });

  it("do not crash on a row the API's types rule out: no string id is dropped, any other non-string is blank", async () => {
    const odd = { toString: 1, valueOf: 1 };
    server.runs = [null, stored({ id: odd }), stored({ name: odd, createdAt: odd })];
    await view();
    expect(items()).toHaveLength(1);
    expect(items()[0].querySelector(".run-name").textContent).toBe("");
  });

  it("open a run's stored figures at once, without running, and Run again reproduces them", async () => {
    const p = params({ strategy: MINE, seed: 5 });
    server.runs = [stored({}, p)];
    await view();
    expect(items()[0].textContent).toMatch(/EV .*per 100 hands ± \$\d/);
    await click("Open First run");
    expect(made).toEqual([]);
    expect(button("Close First run").getAttribute("aria-expanded")).toBe("true");
    const shown = figs();
    const list = results().querySelector(".misses").textContent;

    await click("Run again");
    expect(document.activeElement).toBe(button("Run"));
    expect(button("Run again").getAttribute("aria-disabled")).toBe("true");
    await click("Run again");
    expect(made).toHaveLength(1);
    expect(worker().sent[0].params).toEqual(p);
    worker().run();
    await flush();
    const [fresh, opened] = document.querySelectorAll(".sim-res");
    expect(fresh.querySelector(".figs").textContent).toBe(opened.querySelector(".figs").textContent);
    expect(fresh.querySelector(".misses").textContent).toBe(list);
    expect(shown.length).toBeGreaterThan(5);

    await click("Close First run");
    expect(document.querySelectorAll(".sim-res")).toHaveLength(1);
  });

  it("open one at a time", async () => {
    server.runs = [stored(), second()];
    await view();
    await click("Open First run");
    await click("Open Second run");
    expect(document.querySelectorAll(".run-open")).toHaveLength(1);
    expect(items()[1].querySelector(".run-open")).toBeTruthy();
  });

  // #260: runs saved when every preset bet in $25 keep those amounts, whatever their bankroll would give today.
  it.each([
    ["a Martingale", { betting: { name: "Martingale", unit: 25, maxBet: 800, steps: "1,2,4,8,16,32", onWin: "first", onLoss: "next", atEnd: "first", count: null } }, "bets by Martingale"],
    ["the old deviations ramp", { strategy: { ...STRATEGIES["basic-dev"], betRamp: "25:1,1,2,4,8" } }, "bets by the ramp"],
  ])("a run saved with %s, in 25s, opens, reads and runs again unchanged", async (_, patch, words) => {
    const p = params({ bankroll: 50_000, ...patch });
    server.runs = [stored({}, p)];
    await view();
    await click("Open First run");
    expect(results().textContent).toContain(words);
    await click("Run again");
    expect(worker().sent[0].params).toEqual(p);
    worker().run();
    await flush();
    const [fresh, opened] = document.querySelectorAll(".sim-res");
    expect(fresh.querySelector(".figs").textContent).toBe(opened.querySelector(".figs").textContent);
  });

  it("survive stored data that is nonsense: nothing to read, nothing to run", async () => {
    server.runs = [stored({ params: { v: 1, rounds: 1e12 }, summary: { v: 9 } })];
    await view();
    expect(items()[0].textContent).toContain("EV —");
    await click("Open First run");
    expect(screen.getByText("This run's results can't be read.")).toBeTruthy();
    const again = button("Run again");
    expect(again.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(again.getAttribute("aria-describedby")).textContent).toBe("These settings can't be run again.");
    await click("Run again");
    expect(made).toEqual([]);
  });

  it("show readable figures whose settings cannot be read, with no title and no Your play", async () => {
    server.stats = { rounds: 1, hands: 1, net: 1 };
    server.runs = [stored({ params: "junk" })];
    await view();
    await click("Open First run");
    expect(results().querySelector(".figs")).toBeTruthy();
    expect(results().querySelector(".sim-what")).toBeNull();
    expect(document.querySelector(".sim-play")).toBeNull();
  });

  it("show text as text", async () => {
    const summary = { ...runSimulation(params()), cells: [["<img src=x>", "<b>", "hit", 1, 0.5]] };
    server.runs = [stored({ name: "<img src=x onerror=alert(1)>", summary })];
    await view();
    await click("Open <img src=x onerror=alert(1)>");
    expect(document.querySelector("img")).toBeNull();
  });

  it("rename a run, sending only the name, and return to its button", async () => {
    server.runs = [stored({ pinned: true })];
    await view();
    await click("Rename First run");
    const input = field("New name");
    expect(document.activeElement).toBe(input);
    set("New name", "  ");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(button("Save name").getAttribute("aria-disabled")).toBe("true");
    await click("Save name");
    expect(sent("PATCH")).toEqual([]);

    await click("Cancel rename");
    expect(screen.queryByLabelText("New name")).toBeNull();
    expect(document.activeElement).toBe(button("Rename First run"));

    await click("Rename First run");
    set("New name", " Better ");
    await click("Save name");
    expect(sent("PATCH")).toEqual([expect.objectContaining({ path: "/simruns/11111111-1111-4111-8111-111111111111", body: { name: "Better" } })]);
    expect(sent("PUT")).toEqual([]); // the pin, params and summary are not sent, so another tab's newer ones stay
    expect(screen.queryByLabelText("New name")).toBeNull();
    expect(document.activeElement).toBe(button("Rename Better"));
  });

  it("keeps the rename open when it is refused", async () => {
    server.runs = [stored()];
    server.patch = refuse(400, "Name is required.");
    await view();
    await click("Rename First run");
    set("New name", "X");
    await click("Save name");
    expect(alerts()).toEqual(["Name is required."]);
    expect(field("New name").value).toBe("X");
  });

  it("pin and unpin", async () => {
    server.runs = [stored()];
    await view();
    await click("Pin First run");
    expect(items()[0].textContent).toContain("Pinned");
    await click("Unpin First run");
    expect(sent("PATCH").map((r) => r.body)).toEqual([{ pinned: true }, { pinned: false }]); // never the name: it may be stale
    expect(sent("PUT")).toEqual([]);
    expect(items()[0].textContent).not.toContain("Pinned");
  });

  // #256: another tab or device may have changed or deleted a run since this list was read.
  describe("changed or deleted elsewhere (#256)", () => {
    const GONE = "This run was deleted in another tab or device.";
    const heading = () => screen.getByRole("heading", { name: "Saved runs" });
    const names = () => items().map((li) => li.querySelector(".run-name").textContent);

    it("a pin keeps the name given elsewhere, and shows what the server now has", async () => {
      server.runs = [stored()];
      await view();
      server.runs = [stored({ name: "Renamed elsewhere" })];
      await click("Pin First run");
      expect(server.runs[0]).toMatchObject({ name: "Renamed elsewhere", pinned: true });
      expect(names()).toEqual(["Renamed elsewhere"]);
    });

    it("a pin of a run deleted elsewhere says so, reads the list again and moves the focus to the heading", async () => {
      server.runs = [stored(), second()];
      await view();
      server.runs = [second()];
      const reads = sent("GET").length;
      await click("Pin First run");
      expect(alerts()).toEqual([GONE]);
      expect(sent("GET")).toHaveLength(reads + 1);
      expect(names()).toEqual(["Second run"]);
      expect(document.activeElement).toBe(heading());
      expect(sent("PUT")).toEqual([]); // not brought back
    });

    it("a rename of a run deleted elsewhere says so and closes the form, even while the list cannot be read", async () => {
      server.runs = [stored()];
      await view();
      await click("Rename First run");
      set("New name", "Better");
      server.runs = [];
      server.get = { network: true };
      await click("Save name");
      expect(alerts()).toEqual(["Couldn't load your saved runs.", GONE]);
      expect(screen.queryByLabelText("New name")).toBeNull();
      expect(document.activeElement).toBe(heading());
    });

    it("a pin of a deleted run leaves the rename form of another run open", async () => {
      server.runs = [stored(), second()];
      await view();
      await click("Rename Second run");
      set("New name", "Half typed");
      server.runs = [second()];
      await click("Pin First run");
      expect(field("New name").value).toBe("Half typed");
    });

    it.each(["First run", "  First run  "])("Save name with the name as it was opened (%j) sends nothing, whatever the list says by then", async (typed) => {
      server.runs = [stored()];
      await view();
      await click("Rename First run");
      server.runs = [stored({ name: "Renamed elsewhere" })];
      set("New name", typed);
      await click("Save name");
      expect(sent("PATCH")).toEqual([]);
      expect(screen.queryByLabelText("New name")).toBeNull();
      expect(server.runs[0].name).toBe("Renamed elsewhere");
    });

    it("after a rename that failed, the name the form was opened with is sent too: the failed one may be stored", async () => {
      server.runs = [stored()];
      await view();
      await click("Rename First run");
      set("New name", "Better");
      server.runs = [stored({ name: "Better" })]; // it landed; the answer was lost
      server.patch = { network: true };
      await click("Save name");
      server.patch = undefined;
      set("New name", "First run");
      await click("Save name");
      expect(sent("PATCH").map((r) => r.body)).toEqual([{ name: "Better" }, { name: "First run" }]);
      expect(server.runs[0].name).toBe("First run");
      expect(screen.queryByLabelText("New name")).toBeNull();
    });

    // Opens First run's rename and sends it; the answer is the returned promise's to give.
    async function renameOut() {
      server.runs = [stored(), second()];
      await view();
      await click("Rename First run");
      set("New name", "Better");
      const slow = deferred();
      server.patch = () => slow.promise;
      await click("Save name");
      return async () => { await act(async () => slow.resolve({ network: true })); await flush(); server.patch = undefined; };
    }

    it("a rename that fails after another run's form was opened leaves that form alone: its unchanged name sends nothing", async () => {
      const fail = await renameOut();
      await click("Rename Second run");
      await fail();
      await click("Save name");
      expect(sent("PATCH")).toHaveLength(1);
      expect(screen.queryByLabelText("New name")).toBeNull();
    });

    it("a rename that fails after the section was closed does nothing more", async () => {
      const fail = await renameOut();
      fireEvent.click(section());
      await fail();
      expect(alerts()).toEqual([]);
      expect(sent("PATCH")).toHaveLength(1);
    });

    it("the same holds after the list was read again under the open form", async () => {
      server.runs = [stored(), second()];
      await view();
      await click("Rename First run");
      server.runs = [stored({ name: "Renamed elsewhere" }), second()];
      await click("Pin Second run"); // its write reads the list again
      expect(field("New name").value).toBe("First run");
      await click("Save name");
      expect(sent("PATCH").map((r) => r.body)).toEqual([{ pinned: true }]);
      expect(names()).toEqual(["Renamed elsewhere", "Second run"]);
    });
  });

  it("delete only after a yes, then focus the heading", async () => {
    server.runs = [stored(), second()];
    await view();
    await click("Delete First run");
    const dialog = screen.getByRole("dialog", { name: "Delete run?" });
    expect(dialog.textContent).toContain('"First run" will be removed from your account.');
    await click("Keep it");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(sent("DELETE")).toEqual([]);

    await click("Delete First run");
    await click("Delete run");
    expect(sent("DELETE")).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(items().map((li) => li.querySelector(".run-name").textContent)).toEqual(["Second run"]);
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Saved runs" }));
  });

  it("treat a run already gone as deleted", async () => {
    server.runs = [stored()];
    server.remove = () => { server.runs = []; return refuse(404, "Not found"); };
    await view();
    await click("Delete First run");
    await click("Delete run");
    expect(alerts()).toEqual([]);
    expect(screen.getByText("No saved runs yet")).toBeTruthy();
  });

  it("say when a delete did not work, and close the dialog", async () => {
    server.runs = [stored()];
    server.remove = refuse(500, "boom");
    await view();
    await click("Delete First run");
    await click("Delete run");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(alerts()).toEqual(["That didn't work. Try again."]);
    expect(items()).toHaveLength(1);
  });

  describe("a delete can be left while it waits (#238)", () => {
    const inFlight = async () => {
      const held = deferred();
      server.runs = [stored(), second()];
      server.remove = () => held.promise;
      await view();
      await click("Delete First run");
      await click("Delete run");
      return held;
    };
    const dialog = () => screen.queryByRole("dialog", { name: "Delete run?" });

    it("shows the dialog busy and sends nothing twice, while Keep it still closes it", async () => {
      await inFlight();
      expect(dialog()).toBeTruthy();
      expect(button("Delete run").getAttribute("aria-disabled")).toBe("true");
      await click("Delete run");
      expect(sent("DELETE")).toHaveLength(1);
      expect(button("Keep it").getAttribute("aria-disabled")).toBeNull();
      await click("Keep it");
      expect(dialog()).toBeNull();
      expect(sent("DELETE")).toHaveLength(1);
    });

    it("Escape closes it too", async () => {
      await inFlight();
      fireEvent.keyDown(document, { key: "Escape" });
      await flush();
      expect(dialog()).toBeNull();
    });

    it("a late success removes the row, and moves no focus after the dialog was left", async () => {
      const held = await inFlight();
      await click("Keep it");
      button("Open Second run").focus();
      held.resolve(null);
      server.runs = server.runs.filter((r) => r.name !== "First run"); // what the server's own delete did
      await flush();
      expect(items().map((li) => li.querySelector(".run-name").textContent)).toEqual(["Second run"]);
      expect(alerts()).toEqual([]);
      expect(document.activeElement).toBe(button("Open Second run"));
    });

    it("a late success with the dialog still up closes it and focuses the heading", async () => {
      const held = await inFlight();
      held.resolve(null);
      await flush();
      expect(dialog()).toBeNull();
      expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Saved runs" }));
    });

    it("a late failure shows its error in the section, and keeps the row", async () => {
      const held = await inFlight();
      await click("Keep it");
      held.resolve(refuse(500, "boom"));
      await flush();
      expect(alerts()).toEqual(["That didn't work. Try again."]);
      expect(items()).toHaveLength(2);
      expect(dialog()).toBeNull();
    });
  });
});
