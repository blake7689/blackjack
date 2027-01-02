// #256 C16 (the button that opened an editor closes it) and C18 (Analytics > Strategy saves from one bar), end to end in jsdom: the real
// GameProvider, StrategyProvider, api.js, /stats and Settings; only fetch is fake.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act, within } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useLocation, useNavigate } from "react-router-dom";
import Settings from "../pages/Settings";
import Stats from "../pages/Stats/Stats";
// Loaded up front: its first import alone can outlast findByRole's 1 s on a busy machine.
import "../components/RulesSheet/RulesSheet";
import { GameProvider } from "../providers/GameProvider";
import { PlayerContext } from "../context/PlayerContext";
import { useGameActions, useGameState } from "../hooks/useGame";
import { useBetting, useStrategies } from "../hooks/useStrategies";
import { initialGameState } from "../utils/gameReducer";
import { basicChart } from "../utils/strategy/charts";
import { fakePlayer, renderUI } from "./testUtils";

vi.setConfig({ testTimeout: 20_000 });

const ID = (n) => `0f8fad5b-d9cb-469f-a165-7086772897${String(n).padStart(2, "0")}`;
const CHART = basicChart(initialGameState.settings);
const strategy = (n, name) => ({ id: ID(n), name, chart: CHART, deviations: false, betRamp: null });
const plan = (n, name) => ({ id: ID(n + 50), name, unit: 10, maxBet: 100, steps: "1,2", onWin: "next", onLoss: "first", atEnd: "first", count: null });

const reply = (status, body) => ({ ok: status < 300, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });
const ok = (body) => () => reply(200, body);
const boom = () => reply(500, { message: "Boom" });
const deferred = () => { let resolve; const promise = new Promise((a) => { resolve = a; }); return { promise, resolve }; };

let server; // one handler per kind of request
let sent; // { method, path, body }
const of = (method, path) => sent.filter((r) => r.method === method && path.test(r.path));
const settingsSaves = () => sent.filter((r) => r.method !== "GET" && r.path === "/settings").map((r) => r.body); // PUT (whole) or PATCH (changed keys)
const strategyPuts = () => of("PUT", /^\/strategies\//);
const planPuts = () => of("PUT", /^\/betting-strategies\//);

beforeEach(() => {
  sent = [];
  sessionStorage.setItem("bj.token", "token"); // signed in: settings are saved
  server = {
    settings: ok({}), saveSettings: ok({}), strategies: ok([strategy(1, "Alpha")]), putStrategy: ok({}), plans: ok([plan(1, "Ladder")]), putPlan: ok({}), del: () => reply(204),
  };
  vi.stubGlobal("fetch", vi.fn(async (url, { method, body }) => {
    const path = new URL(url, "http://api.test").pathname.replace(/^.*\/player\/me/, "");
    sent.push({ method, path, body: body && JSON.parse(body) });
    if (path === "/settings") return (method === "GET" ? server.settings : server.saveSettings)();
    if (path === "/strategies") return server.strategies();
    if (path === "/betting-strategies") return server.plans();
    if (path.startsWith("/strategies/")) return (method === "PUT" ? server.putStrategy : server.del)();
    if (path.startsWith("/betting-strategies/")) return (method === "PUT" ? server.putPlan : server.del)();
    return reply(200, path.endsWith("stats") ? { rounds: 0, daily: [] } : { items: [], nextBefore: null });
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const flush = () => act(async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); });

async function mount({ path = "/stats#strategy" } = {}) {
  const ctx = {};
  const player = fakePlayer({ player: { userName: "alice", email: "a@example.com", firstName: "", lastName: "" }, getShoeKey: () => "key" });
  const Probe = () => { ctx.state = useGameState(); ctx.actions = useGameActions(); ctx.strategies = useStrategies(); ctx.betting = useBetting(); ctx.nav = useNavigate(); ctx.at = useLocation().pathname; return null; };
  const ui = () => (
    <MemoryRouter initialEntries={["/game", path]} initialIndex={1}>
      <PlayerContext.Provider value={{ ...player }}>
        <GameProvider>
          <Probe />
          <Routes><Route path="/stats" element={<Stats />} /><Route path="/settings" element={<Settings />} /><Route path="*" element={null} /></Routes>
        </GameProvider>
      </PlayerContext.Provider>
    </MemoryRouter>
  );
  const view = render(ui());
  await flush();
  ctx.signOut = async () => { player.player = null; view.rerender(ui()); await flush(); };
  ctx.signIn = async () => { player.player = { userName: "alice", email: "a@example.com", firstName: "", lastName: "" }; view.rerender(ui()); await flush(); };
  ctx.go = async (to) => { act(() => ctx.nav(to)); await flush(); };
  return ctx;
}

const button = (name) => screen.getByRole("button", { name });
const press = async (name) => { fireEvent.click(button(name)); await flush(); };
const menu = async (item) => {
  fireEvent.click(button("Menu"));
  fireEvent.click(within(screen.getByRole("navigation", { name: "Menu" })).getByRole("button", { name: item }));
  await flush();
};
const section = (name) => screen.getByRole("button", { name: new RegExp(`^${name}`) });
const toggle = async (name) => { fireEvent.click(section(name)); await flush(); };
const dialog = (name) => screen.queryByRole("dialog", name && { name });
const inDialog = async (name) => { fireEvent.click(within(dialog()).getByRole("button", { name })); await flush(); };
const bar = () => screen.queryByRole("region", { name: "Unsaved changes" });
const count = () => Number(bar()?.querySelector(".dirty-txt").textContent.match(/^\d+/)[0] ?? 0);
const save = () => press("Save changes");
const savable = () => button("Save changes").getAttribute("aria-disabled") === "false";
const note = () => document.querySelector(".s-head .s-note")?.textContent ?? "";
const unload = () => { const e = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
const radio = (group, name) => within(screen.getByRole("radiogroup", { name: group })).getByRole("radio", { name });
const pick = async (group, name) => { fireEvent.click(radio(group, name)); await flush(); };
const flip = async (name) => { fireEvent.click(screen.getByRole("switch", { name })); await flush(); };
const odds = () => screen.getByRole("switch", { name: /^Show odds/ }).checked;
const nameIn = (editor) => within(screen.getByRole("group", { name: editor })).getByLabelText("Name");
const rename = (editor, value) => fireEvent.change(nameIn(editor), { target: { value } });
const expanded = (name) => button(name).getAttribute("aria-expanded");

const KINDS = [
  { noun: "strategy", create: "New strategy", editor: "Strategy editor", item: "Alpha", puts: strategyPuts, put: "putStrategy", key: "bj.strategyDraft" },
  { noun: "betting strategy", create: "New betting strategy", editor: "Betting strategy editor", item: "Ladder", puts: planPuts, put: "putPlan", key: "bj.bettingDraft" },
];

describe.each(KINDS)("C16: the $noun editor", ({ create, editor, item, puts, key }) => {
  const group = () => screen.queryByRole("group", { name: editor });
  const edit = `Edit ${item}`;

  it("opens and closes from New, and from an item's Edit, saying so with aria-expanded and giving the button the focus", async () => {
    await mount();
    for (const name of [create, edit]) {
      expect([expanded(name), group()], name).toEqual(["false", null]);
      await press(name);
      expect([expanded(name), !!group()], name).toEqual(["true", true]);
      await press(name);
      expect([expanded(name), group(), dialog(), bar()], name).toEqual(["false", null, null, null]);
      expect(document.activeElement, name).toBe(button(name));
    }
    expect(puts()).toEqual([]);
  });

  it("asks before its own button closes a changed editor", async () => {
    await mount();
    for (const name of [create, edit]) {
      await press(name);
      rename(editor, "Changed");
      await press(name);
      expect(dialog("Discard your changes?"), name).toBeTruthy();
      await inDialog("Keep editing");
      expect(nameIn(editor).value, name).toBe("Changed");
      await press(name);
      await inDialog("Discard");
      expect([group(), expanded(name), bar()], name).toEqual([null, "false", null]);
    }
  });

  it("is closed by New after Duplicate, and still after the new one is saved", async () => {
    await mount();
    await press(edit);
    await press("Duplicate");
    expect([expanded(create), expanded(edit)]).toEqual(["true", "false"]);
    await save();
    expect(puts()).toHaveLength(1);
    expect([expanded(create), expanded(`Edit ${item} copy`)]).toEqual(["true", "true"]);
    await press(create);
    expect([group(), dialog()]).toEqual([null, null]);
  });

  it.each([
    ["its section is closed", () => toggle("Strategy"), () => toggle("Strategy")],
    ["another section opens", () => toggle("Overview"), () => toggle("Strategy")],
    ["Analytics is left for the table", () => press("Table"), (ctx) => ctx.go("/stats#strategy")],
    ["Analytics is left for Settings", () => press("Settings"), (ctx) => ctx.go("/stats#strategy")],
    ["the browser goes Back", (ctx) => ctx.go(-1), (ctx) => ctx.go("/stats#strategy")],
  ])("a clean one closes when %s, without asking", async (_, leave, back) => {
    const ctx = await mount();
    for (const name of [create, edit]) {
      await press(name);
      await leave(ctx);
      expect(dialog(), name).toBeNull();
      await back(ctx);
      expect([!!group(), expanded(name)], name).toEqual([false, "false"]);
    }
    expect(puts()).toEqual([]);
  });

  it("a clean one stays open over a change of Range or Rules", async () => {
    await mount();
    await press(edit);
    fireEvent.change(screen.getByLabelText("Range"), { target: { value: "30" } });
    fireEvent.change(screen.getByLabelText("Rules"), { target: { value: "Europe" } });
    await flush();
    expect(nameIn(editor).value).toBe(item);
  });

  it("a changed one outlives its section (dot and bar stay), another section and browser Back; nothing is sent", async () => {
    const ctx = await mount();
    await press(edit);
    rename(editor, "Changed");
    await toggle("Strategy");
    expect(section("Strategy").textContent).toContain("unsaved changes");
    expect(count()).toBe(1);
    await toggle("Overview");
    expect(count()).toBe(1);
    await ctx.go(-1); // Back cannot be asked about: the draft is simply kept
    expect([ctx.at, dialog()]).toEqual(["/game", null]);
    await ctx.go("/stats#strategy");
    expect(nameIn(editor).value).toBe("Changed");
    expect(puts()).toEqual([]);
  });

  it.each(["Table", "Settings"])("a changed one makes %s ask; Discard and leave drops it and the kept copy", async (link) => {
    const ctx = await mount();
    await press(edit);
    rename(editor, "Changed");
    await press(link);
    expect(dialog("Discard your changes?")).toBeTruthy();
    await inDialog("Keep editing");
    expect([ctx.at, nameIn(editor).value]).toEqual(["/stats", "Changed"]);
    expect(sessionStorage.getItem(key)).not.toBeNull();
    await press(link);
    await inDialog("Discard and leave");
    expect(ctx.at).toBe(link === "Table" ? "/game" : "/settings");
    expect([sessionStorage.getItem(key), unload()]).toEqual([null, false]);
    await ctx.go("/stats#strategy");
    expect(group()).toBeNull();
    expect(puts()).toEqual([]);
  });

  it("is handed back after an expired session with the button that closes it", async () => {
    const ctx = await mount();
    await press(create);
    rename(editor, "Half done");
    await ctx.signOut();
    await ctx.signIn();
    await ctx.go("/stats#strategy");
    expect([nameIn(editor).value, expanded(create), count()]).toEqual(["Half done", "true", 1]);
    await press(create);
    expect(dialog("Discard your changes?")).toBeTruthy();
  });
});

describe("C18: the choices are drafts until the bar saves them", () => {
  it("holds all six without saving or touching the table, then sends one PUT and says Saved", async () => {
    const ctx = await mount();
    const before = ctx.state.settings;
    const picks = [
      () => pick("Strategy help", "Coach"), () => pick("Suggested move", "Tip bar only"), () => flip(/^Show odds/),
      () => pick("Strategy", "Alpha"), () => pick("Betting strategy", "Martingale"), () => flip(/^Bet suggestions/),
    ];
    for (const [i, choose] of picks.entries()) {
      await choose();
      expect(count()).toBe(i + 1);
    }
    expect(bar().textContent).toContain("6 unsaved changes");
    expect(section("Strategy").textContent).toContain("unsaved changes");
    expect([settingsSaves(), ctx.state.settings, unload()]).toEqual([[], before, true]);
    await save();
    expect(settingsSaves()).toHaveLength(1);
    expect(settingsSaves()[0]).toMatchObject({ strategyHelp: "coach", moveHint: "tipbar", showOdds: true, strategyId: ID(1), bettingId: "martingale", suggestBets: false });
    expect([note(), bar(), unload()]).toEqual(["Saved", null, false]);
    expect(ctx.state.settings.strategyHelp).toBe("coach");
    expect(section("Strategy").textContent).not.toContain("unsaved changes");
  });

  it("sends only the keys that differ from what is saved: one picked back is not a change", async () => {
    const view = renderUI(<Stats />, { path: "/stats#strategy", player: { getShoeKey: () => "key" } });
    await flush();
    await pick("Strategy help", "Coach");
    await flip(/^Show odds/);
    await flip(/^Show odds/);
    await flip(/^Bet suggestions/);
    expect(count()).toBe(2);
    await save();
    expect(view.gameActions.changeSettings.mock.calls).toEqual([[{ strategyHelp: "coach", suggestBets: false }]]);
  });

  it("has no bar, question or warning once everything is picked back", async () => {
    const ctx = await mount();
    await flip(/^Show odds/);
    await flip(/^Show odds/);
    expect([bar(), unload()]).toEqual([null, false]);
    await press("Table");
    expect([dialog(), ctx.at, settingsSaves()]).toEqual([null, "/game", []]);
  });

  it("Discard puts the controls back and sends nothing", async () => {
    await mount();
    await flip(/^Show odds/);
    await pick("Strategy", "Alpha");
    await press("Discard");
    expect([bar(), odds(), radio("Strategy", "Basic strategy").getAttribute("aria-checked"), settingsSaves()]).toEqual([null, false, "true", []]);
  });

  it("keeps the draft over closing the section and changing the filters", async () => {
    await mount();
    await flip(/^Show odds/);
    await toggle("Strategy");
    expect(count()).toBe(1);
    await toggle("Overview");
    fireEvent.change(screen.getByLabelText("Range"), { target: { value: "30" } });
    fireEvent.change(screen.getByLabelText("Rules"), { target: { value: "Europe" } });
    await flush();
    await toggle("Strategy");
    expect([odds(), count(), settingsSaves()]).toEqual([true, 1, []]);
  });

  it("keeps an edit made while the save is on its way, never says Saved over it, and holds a second press", async () => {
    const held = deferred();
    server.saveSettings = () => held.promise;
    await mount();
    await flip(/^Show odds/);
    await save();
    expect([bar(), settingsSaves().length]).toEqual([null, 1]); // sent: nothing left in the bar
    await flip(/^Show odds/); // back off while true is still out: a change again
    await flip(/^Bet suggestions/);
    expect([count(), savable()]).toEqual([2, false]);
    await save();
    expect(settingsSaves()).toHaveLength(1);
    server.saveSettings = ok({});
    held.resolve(reply(200, {}));
    await flush();
    expect([note(), count(), savable(), odds()]).toEqual(["", 2, true, false]);
    await save();
    expect(settingsSaves().at(-1)).toEqual({ showOdds: false, suggestBets: false }); // only what changed since the first save
    expect([note(), bar()]).toEqual(["Saved", null]);
  });

  it("asks nothing for a menu item that stays on /stats, and keeps the draft", async () => {
    await mount();
    await flip(/^Show odds/);
    await menu("Strategy");
    await menu("Analytics");
    expect([dialog(), odds(), count()]).toEqual([null, true, 1]);
  });

  it.each([
    ["the Table button", () => press("Table"), "/game"],
    ["the Settings button", () => press("Settings"), "/settings"],
    ["the menu's Settings", () => menu("Settings"), "/settings"],
    ["the menu's Home", () => menu("Home"), "/"],
  ])("%s asks Discard your changes? first", async (_, leave, to) => {
    const ctx = await mount();
    await flip(/^Show odds/);
    await leave();
    expect(dialog("Discard your changes?").textContent).toContain("You have changes in Analytics that aren't saved.");
    await inDialog("Keep editing");
    expect([ctx.at, odds(), count()]).toEqual(["/stats", true, 1]);
    await leave();
    await inDialog("Discard and leave");
    expect(ctx.at).toBe(to);
    expect([settingsSaves(), ctx.state.settings.showOdds, unload()]).toEqual([[], false, false]);
  });

  it("the menu's Log out asks only 'Log out?', which says the changes will be lost, and discards nothing before the yes (#260)", async () => {
    const ctx = await mount();
    await flip(/^Show odds/);
    await menu("Log out");
    expect(dialog("Discard your changes?")).toBeNull();
    expect(dialog("Log out?").textContent).toContain("Your balance stays on your account. Unsaved changes will be lost.");
    expect([odds(), count(), unload()]).toEqual([true, 1, true]);
    await inDialog("Stay logged in");
    expect([ctx.at, dialog(), odds(), count()]).toEqual(["/stats", null, true, 1]);
    await menu("Log out");
    await inDialog("Log out");
    expect([ctx.at, settingsSaves(), ctx.state.settings.showOdds, unload()]).toEqual(["/", [], false, false]);
  });

  it("the rules sheet's Change rules link asks too", async () => {
    const ctx = await mount();
    await flip(/^Show odds/);
    await menu("Table rules");
    fireEvent.click(await screen.findByRole("link", { name: "Change rules" }));
    await flush();
    expect([ctx.at, dialog("Discard your changes?") !== null]).toEqual(["/stats", true]);
    await inDialog("Discard and leave");
    expect([ctx.at, section("Table rules").getAttribute("aria-expanded")]).toEqual(["/settings", "true"]);
    expect([settingsSaves(), ctx.state.settings.showOdds, unload()]).toEqual([[], false, false]);
  });
});

const words = () => document.getElementById(dialog("Log out?").getAttribute("aria-describedby")).textContent;

describe("L10: Log out with unsaved work (#260)", () => {
  it("on Analytics with changed choices and an edited draft it says 'Unsaved changes', and keeps both on Stay logged in", async () => {
    const ctx = await mount();
    await flip(/^Show odds/);
    await press("New strategy");
    rename("Strategy editor", "Half done");
    await menu("Log out");
    expect(words()).toContain(" Unsaved changes will be lost.");
    expect(words()).not.toContain("strategy changes");
    await inDialog("Stay logged in");
    expect([count(), odds(), ctx.strategies.draft.name]).toEqual([2, true, "Half done"]);
  });

  it("on Settings with its own changes and a strategy draft it says 'Unsaved changes', and keeps both on Stay logged in", async () => {
    const ctx = await mount();
    await press("New strategy");
    rename("Strategy editor", "Half done");
    await ctx.go("/settings");
    await toggle("Gameplay");
    await flip(/show the count/i);
    await menu("Log out");
    expect(words()).toContain(" Unsaved changes will be lost.");
    expect(words()).not.toContain("strategy changes");
    await inDialog("Stay logged in");
    expect([count(), ctx.strategies.draft.name, sessionStorage.getItem("bj.strategyDraft") !== null]).toEqual([1, "Half done", true]);
  });
});

describe("L11: an untouched new draft (#260)", () => {
  const dirtyText = () => bar().querySelector(".dirty-txt").textContent;

  it.each(KINDS)("a new $noun is named and not counted, asks nothing on leaving, and Discard drops it", async ({ noun, create, editor, puts }) => {
    const ctx = await mount();
    await press(create);
    expect([dirtyText(), savable(), unload()]).toEqual([`New ${noun} not saved`, true, false]);
    await press("Discard");
    expect([bar(), screen.queryByRole("group", { name: editor }), puts()]).toEqual([null, null, []]);
    await press(create);
    await press("Table");
    expect([dialog(), ctx.at]).toEqual([null, "/game"]);
  });

  it.each(KINDS)("Save sends an untouched new $noun", async ({ create, puts }) => {
    await mount();
    await press(create);
    await save();
    expect([puts().length, note(), bar()]).toEqual([1, "Saved", null]);
  });

  it("says 'New strategies' for both, and counts only real changes beside them", async () => {
    await mount();
    await press("New strategy");
    await press("New betting strategy");
    expect([dirtyText(), unload()]).toEqual(["New strategies not saved", false]);
    await flip(/^Show odds/);
    expect(dirtyText()).toBe("1 unsaved change");
    rename("Strategy editor", "Mine");
    expect(dirtyText()).toBe("2 unsaved changes");
  });

  it("Log out does not claim unsaved changes for it", async () => {
    await mount();
    await press("New strategy");
    await menu("Log out");
    expect(words()).not.toContain("Unsaved");
  });
});

describe("L25: the automatic chunk reload and Analytics' unsaved work (#260)", () => {
  // lazyReload's own question before it reloads
  const reloadBlocked = () => { const e = Object.assign(new Event("beforeunload", { cancelable: true }), { autoReload: true }); window.dispatchEvent(e); return e.defaultPrevented; };

  it.each(KINDS)("a kept $noun draft alone does not block it, and still warns a closed tab", async ({ create, editor }) => {
    await mount();
    await press(create);
    rename(editor, "Changed");
    expect([reloadBlocked(), unload()]).toEqual([false, true]);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("full"); });
    rename(editor, "Not kept");
    expect([reloadBlocked(), unload()]).toEqual([true, true]);
    vi.restoreAllMocks();
  });

  it("unsaved choices still block it and warn a closed tab", async () => {
    await mount();
    await flip(/^Show odds/);
    expect([reloadBlocked(), unload()]).toEqual([true, true]);
  });
});

// One bar saves three parts: the choices, the strategy draft and the betting strategy draft. `fails` names the parts the server refuses.
describe("C18: a part that fails is kept and named, the rest still saves", () => {
  const CHOICES = "Couldn't save your strategy settings to your account. They apply here until you reload.";
  const STRATEGY = "Your strategy isn't saved yet.";
  const PLAN = "Your betting strategy isn't saved yet.";
  const three = async () => {
    const ctx = await mount();
    await flip(/^Show odds/);
    await press("New strategy");
    rename("Strategy editor", "Mine");
    await press("New betting strategy");
    rename("Betting strategy editor", "Ladder two");
    expect(count()).toBe(3);
    return ctx;
  };

  it.each([
    ["the choices", ["choices"], CHOICES],
    ["the strategy", ["strategy"], STRATEGY],
    ["the betting strategy", ["plan"], PLAN],
    ["both editors", ["strategy", "plan"], `${STRATEGY} ${PLAN}`],
    ["everything", ["choices", "strategy", "plan"], `${STRATEGY} ${PLAN} ${CHOICES}`],
  ])("refused: %s", async (_, fails, words) => {
    const KEYS = { choices: "saveSettings", strategy: "putStrategy", plan: "putPlan" };
    for (const part of fails) server[KEYS[part]] = boom;
    await three();
    await save();
    expect([settingsSaves().length, strategyPuts().length, planPuts().length]).toEqual([1, 1, 1]);
    expect(note()).toBe(words);
    expect(screen.queryByText("Saved")).toBeNull();
    expect([count(), savable()]).toEqual([fails.length, true]);
    // then the server takes it: only the failed parts go again
    for (const part of fails) server[KEYS[part]] = ok({});
    await save();
    const sends = (part) => (fails.includes(part) ? 2 : 1);
    expect([settingsSaves().length, strategyPuts().length, planPuts().length]).toEqual([sends("choices"), sends("strategy"), sends("plan")]);
    expect([note(), bar(), unload()]).toEqual(["Saved", null, false]);
  });

  it.each([
    ["strategy", "Strategy editor", "putStrategy", strategyPuts, planPuts, STRATEGY],
    ["betting strategy", "Betting strategy editor", "putPlan", planPuts, strategyPuts, PLAN],
  ])("invalid: the %s is not sent and is named; the rest saves", async (_, editor, __, own, other, words) => {
    await three();
    rename(editor, "");
    await save();
    expect([settingsSaves().length, own().length, other().length]).toEqual([1, 0, 1]);
    expect([note(), count(), savable()]).toEqual([words, 1, false]); // nothing left that could be sent
    expect(screen.queryByText("Saved")).toBeNull();
    await save();
    expect(own()).toHaveLength(0);
  });

  it("drops only the discarded part from the message: the other refused one stays named", async () => {
    server.putStrategy = boom;
    server.putPlan = boom;
    await mount();
    await press("New strategy");
    await press("New betting strategy");
    await save();
    expect(note()).toBe(`${STRATEGY} ${PLAN}`);
    fireEvent.click(within(screen.getByRole("group", { name: "Strategy editor" })).getByRole("button", { name: "Close" }));
    await flush();
    expect(screen.queryByRole("group", { name: "Strategy editor" })).toBeNull();
    // the other, still as it was opened, is named in the bar and not counted (#260)
    expect([note(), bar().querySelector(".dirty-txt").textContent]).toEqual([PLAN, "New betting strategy not saved"]);
  });

  it("opens the Strategy section to show a refused editor while it was closed", async () => {
    server.putStrategy = boom;
    await mount();
    await press("New strategy");
    rename("Strategy editor", "Mine");
    await toggle("Strategy");
    await save();
    expect(section("Strategy").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("alert").textContent).toBe("Couldn't save the strategy. Try again.");
  });

  it("after a failed choice save, leaving still asks, and Discard puts the account's values back on the table and sends them", async () => {
    server.saveSettings = boom;
    const ctx = await mount();
    await flip(/^Show odds/);
    await save();
    expect([ctx.state.settings.showOdds, count()]).toEqual([true, 1]); // applies here, not saved
    await press("Table");
    expect(dialog("Discard your changes?")).toBeTruthy();
    await inDialog("Keep editing");
    server.saveSettings = ok({});
    await press("Discard");
    expect([ctx.state.settings.showOdds, odds(), bar(), note()]).toEqual([false, false, null, ""]);
    expect(settingsSaves().at(-1).showOdds).toBe(false);
  });

  it("a second failed save keeps the account's own value to go back to", async () => {
    server.saveSettings = boom;
    const ctx = await mount();
    await flip(/^Show odds/);
    await save();
    await save();
    expect([count(), note()]).toEqual([1, CHOICES]);
    server.saveSettings = ok({});
    await press("Discard");
    expect(ctx.state.settings.showOdds).toBe(false);
  });

  it("the bar's Discard drops the choices and both editors", async () => {
    await three();
    await press("Discard");
    expect([bar(), odds(), screen.queryByRole("group", { name: /editor$/ })]).toEqual([null, false, null]);
    expect([settingsSaves(), strategyPuts(), planPuts()]).toEqual([[], [], []]);
  });

  it.each([
    ["strategy", "Strategy", "Alpha", "Delete strategy"],
    ["betting strategy", "Betting strategy", "Ladder", "Delete betting strategy"],
  ])("drops a %s that was only picked in the draft once it is deleted", async (_, group, name, confirm) => {
    const ctx = await mount();
    const before = ctx.state.settings;
    await pick(group, name);
    expect(count()).toBe(1);
    await press(`Edit ${name}`);
    await press("Delete");
    await inDialog(confirm);
    expect([bar(), settingsSaves(), ctx.state.settings, unload()]).toEqual([null, [], before, false]);
  });
});

// A live region put on the page with its text already in it is not announced: both are there first, and only their text changes (#260).
describe("the spoken lines are on the page before their words", () => {
  const heard = () => document.querySelector(".settings-screen > [aria-live]");
  const status = () => within(document.querySelector(".s-head")).getByRole("status");

  it("first change, second change, Discard, a failed save, Saved, and an untouched new draft", async () => {
    server.saveSettings = boom;
    await mount();
    const [live, head] = [heard(), status()];
    const same = () => expect([heard() === live, status() === head]).toEqual([true, true]);
    expect([live.textContent, head.textContent]).toEqual(["", ""]);
    await pick("Strategy", "Alpha");
    expect(live.textContent).toBe("Unsaved changes: 1");
    await flip(/^Show odds/);
    expect(live.textContent).toBe("Unsaved changes: 2");
    await press("Discard");
    expect(live.textContent).toBe("");
    same();
    await flip(/^Show odds/);
    await save();
    expect(head.textContent).toBe("Couldn't save your strategy settings to your account. They apply here until you reload.");
    same();
    server.saveSettings = ok({});
    await save();
    expect([head.textContent, live.textContent]).toEqual(["Saved", ""]);
    same();
    await press("New strategy");
    expect([live.textContent, head.textContent]).toEqual(["New strategy not saved", ""]);
    same();
  });
});

// The head's message is about the last save. Once the player has changed something and thrown it away, "Saved" (or the old failure) must not
// come back as if it were about that.
describe("C18: the head never talks about work that was thrown away", () => {
  it("does not bring Saved back after later edits are discarded in the editor", async () => {
    await mount();
    await flip(/^Show odds/);
    await save();
    expect(note()).toBe("Saved");
    await press("New strategy");
    rename("Strategy editor", "Never saved");
    await press("New strategy"); // closes it, asking first
    await inDialog("Discard");
    expect([bar(), strategyPuts()]).toEqual([null, []]);
    expect(note()).not.toBe("Saved");
  });

  it("drops the failure once the refused draft is discarded in the editor", async () => {
    server.putStrategy = boom;
    await mount();
    await press("New strategy");
    rename("Strategy editor", "Mine");
    await save();
    expect(note()).toBe("Your strategy isn't saved yet.");
    await press("Close");
    await inDialog("Discard");
    expect([bar(), screen.queryByRole("group", { name: "Strategy editor" })]).toEqual([null, null]);
    expect(note()).toBe("");
  });
});

// The values Discard sends back after a failed save are meant to be the account's own. Before the saved settings have loaded the page only
// has the defaults, which the account never had.
describe("C18: Discard never writes over the account's settings", () => {
  afterEach(() => vi.useRealTimers());

  it("after a save refused because the settings had not loaded, and then a late load", async () => {
    vi.useFakeTimers();
    server.settings = boom;
    const ctx = await mount();
    await pick("Strategy help", "Post Round Tips");
    await save();
    expect(note()).toBe("Your saved settings haven't loaded, so this wasn't saved. It applies here until they load.");
    server.settings = ok({ v: 5, strategyHelp: "coach" }); // what the account has had all along
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await flush();
    expect(ctx.state.settings.strategyHelp).toBe("coach");
    await press("Discard");
    expect(ctx.state.settings.strategyHelp).toBe("coach");
    expect(settingsSaves().filter((body) => body.strategyHelp !== "coach")).toEqual([]);
  });

  it("before any load: Discard puts the table's value back, sends nothing and clears the bar and the message", async () => {
    server.settings = boom;
    const ctx = await mount();
    await pick("Strategy help", "Coach");
    await save();
    expect([ctx.state.settings.strategyHelp, count()]).toEqual(["coach", 1]);
    expect(note()).not.toBe("");
    await press("Discard");
    expect([ctx.state.settings.strategyHelp, bar(), note(), unload(), settingsSaves()]).toEqual(["off", null, "", false, []]);
  });

  it("refused unloaded, then loaded, then refused again: Discard sends the account's value, never the default", async () => {
    vi.useFakeTimers();
    server.settings = boom;
    const ctx = await mount();
    await pick("Strategy help", "Post Round Tips");
    await save(); // refused: not loaded
    server.settings = ok({ v: 5, strategyHelp: "coach" });
    await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
    await flush();
    server.saveSettings = boom;
    await pick("Strategy help", "Post Round Tips");
    await save(); // refused: by the server
    expect([ctx.state.settings.strategyHelp, count()]).toEqual(["check", 1]);
    server.saveSettings = ok({});
    await press("Discard");
    expect([ctx.state.settings.strategyHelp, bar()]).toEqual(["coach", null]);
    expect(settingsSaves().map((body) => body.strategyHelp)).toEqual(["check", "coach"]);
  });
});

describe("C18: the bar's last corners", () => {
  // jsdom has no focus ring: say whether the focus came from the keyboard
  const ring = (on) => {
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, "matches").mockImplementation(function focusVisible(selector) {
      return selector === ":focus-visible" ? on : matches.call(this, selector);
    });
  };
  afterEach(() => vi.restoreAllMocks());

  it.each([["the keyboard", true, 1], ["the mouse", false, 0]])("gives the section header the focus when the bar goes, and moves the page only for %s", async (_, keyboard, scrolls) => {
    ring(keyboard);
    await mount();
    const header = section("Strategy");
    header.scrollIntoView = vi.fn();
    await flip(/^Show odds/);
    button("Discard").focus();
    await press("Discard");
    expect(document.activeElement).toBe(header);
    expect(header.scrollIntoView).toHaveBeenCalledTimes(scrolls);
  });

  it("says nothing, least of all Saved, when a sign-out overtakes the choices' save", async () => {
    const view = renderUI(<Stats />, { path: "/stats#strategy", player: { getShoeKey: () => "key" } });
    view.gameActions.changeSettings.mockResolvedValue(false); // signed out meanwhile (#212)
    await flush();
    await flip(/^Show odds/);
    await save();
    expect(view.gameActions.changeSettings).toHaveBeenCalledTimes(1);
    expect(note()).toBe("");
  });

  it("a Discard whose own send is refused as well still drops the change here", async () => {
    server.saveSettings = boom;
    const ctx = await mount();
    await flip(/^Show odds/);
    await save();
    await press("Discard");
    expect([ctx.state.settings.showOdds, bar(), note()]).toEqual([false, null, ""]);
    expect(settingsSaves().map((body) => body.showOdds)).toEqual([true, false]);
  });
});

// The account holds every setting after any accepted save, not only one made from the bar.
describe("C18: an accepted save of anything settles a failed choice", () => {
  it("Show odds refused, then a felt saved elsewhere: no bar, message or warning, and Show odds is never sent back off", async () => {
    server.saveSettings = boom;
    const ctx = await mount();
    await flip(/^Show odds/);
    await save();
    expect([count(), note() !== "", unload()]).toEqual([1, true, true]);
    server.saveSettings = ok({});
    act(() => { ctx.actions.changeSettings({ feltTheme: "blue" }); });
    await flush();
    expect([bar(), note(), unload(), odds()]).toEqual([null, "", false, true]);
    await press("Table");
    expect([dialog(), ctx.at]).toEqual([null, "/game"]);
    expect(settingsSaves().map((body) => body.showOdds)).toEqual([true, true]);
  });

  it("a save answered after a sign-out is not taken for what the next sign-in's account holds", async () => {
    const held = deferred();
    server.saveSettings = () => held.promise;
    const ctx = await mount();
    act(() => { ctx.actions.changeSettings({ showOdds: true }); });
    await flush();
    await ctx.signOut();
    expect(ctx.state.savedSettings).toBeUndefined();
    server.settings = ok({ v: 5 });
    await ctx.signIn();
    expect(ctx.state.savedSettings.showOdds).toBe(false);
    held.resolve(reply(200, {}));
    await flush();
    expect(ctx.state.savedSettings.showOdds).toBe(false);
  });
});

// A save answers later than the press: by then the player may be somewhere else.
describe.each(KINDS)("C16: the $noun editor and a save answered after the player has left", ({ noun, editor, item, put }) => {
  const group = () => screen.queryByRole("group", { name: editor });
  const LEAVE = {
    "closing the section": { leave: () => toggle("Strategy"), back: () => toggle("Strategy") },
    "the browser's Back": { leave: (ctx) => ctx.go(-1), back: (ctx) => ctx.go("/stats#strategy") },
  };
  const held = async () => {
    const answer = deferred();
    server[put] = () => answer.promise;
    const ctx = await mount();
    await press(`Edit ${item}`);
    rename(editor, "Renamed");
    await save();
    return { ctx, answer: async (response) => { answer.resolve(response); await flush(); } };
  };

  it.each(Object.keys(LEAVE))("saved after %s: coming back shows no editor", async (way) => {
    const { ctx, answer } = await held();
    await LEAVE[way].leave(ctx);
    await answer(reply(200, {}));
    await LEAVE[way].back(ctx);
    expect(section("Strategy").getAttribute("aria-expanded")).toBe("true");
    expect([group(), bar()]).toEqual([null, null]);
  });

  it.each(Object.keys(LEAVE))("changed again before %s: the editor and the change stay", async (way) => {
    const { ctx, answer } = await held();
    rename(editor, "Changed since");
    await LEAVE[way].leave(ctx);
    await answer(reply(200, {}));
    await LEAVE[way].back(ctx);
    expect([nameIn(editor).value, count()]).toEqual(["Changed since", 1]);
  });

  it("refused after another section was opened: Strategy opens again with the editor's error", async () => {
    const { answer } = await held();
    await toggle("Overview");
    expect(section("Strategy").getAttribute("aria-expanded")).toBe("false");
    await answer(boom());
    expect(section("Strategy").getAttribute("aria-expanded")).toBe("true");
    expect(within(group()).getByRole("alert").textContent).toBe(`Couldn't save the ${noun}. Try again.`);
    expect([note(), nameIn(editor).value, count()]).toEqual([`Your ${noun} isn't saved yet.`, "Renamed", 1]);
  });
});
