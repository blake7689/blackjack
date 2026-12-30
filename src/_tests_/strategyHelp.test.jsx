// Strategy help end to end in jsdom (#3 phase 2): the settings in /stats > Strategy, and the active strategy through the real GameProvider.
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import Settings from "../pages/Settings";
import Strategy from "../pages/Stats/Strategy";
import { HintLayer } from "../components/SettingsControls/Controls";
import { GameProvider } from "../providers/GameProvider";
import { PlayerContext } from "../context/PlayerContext";
import { useGameState, useGameActions } from "../hooks/useGame";
import { initialGameState, sanitizeSettings } from "../utils/gameReducer";
import { STRATEGIES } from "../utils/strategy/recommend";
import { StrategiesContext } from "../context/StrategiesContext";
import { GamePhases } from "../utils/constants/gamePhases";
import { renderUI } from "./testUtils";

const remote = vi.hoisted(() => ({ getSettings: vi.fn(), saveSettings: vi.fn(() => Promise.resolve()) }));
vi.mock("../utils/playerEngine", () => ({ getSettings: remote.getSettings, saveSettings: remote.saveSettings, getStrategies: () => Promise.resolve([]), getBettingStrategies: () => Promise.resolve([]) }));
vi.mock("../utils/api", () => ({ getToken: () => "token" }));

const GUID = "0f8fad5b-d9cb-469f-a165-70867728950e";
const flush = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });

describe("saved strategy settings", () => {
  it("are off and basic by default", () => {
    expect(sanitizeSettings(undefined)).toMatchObject({ strategyHelp: "off", strategyId: "basic" });
    expect(sanitizeSettings({ v: 1 })).toMatchObject({ strategyHelp: "off", strategyId: "basic" });
  });

  it("suggest bets unless switched off (#252)", () => {
    expect(sanitizeSettings({ v: 5 }).suggestBets).toBe(true);
    expect(sanitizeSettings({ v: 5, suggestBets: false }).suggestBets).toBe(false);
    expect(sanitizeSettings({ v: 5, suggestBets: "false" }).suggestBets).toBe(true);
  });

  it.each(["off", "coach", "check"])("keeps help %s", (strategyHelp) => {
    expect(sanitizeSettings({ strategyHelp }).strategyHelp).toBe(strategyHelp);
  });

  it.each(["basic", "basic-dev", GUID, GUID.toUpperCase()])("keeps the strategy id %s", (strategyId) => {
    expect(sanitizeSettings({ strategyId }).strategyId).toBe(strategyId);
  });

  it.each([["on"], [true], [1], [null]])("drops help %s", (strategyHelp) => {
    expect(sanitizeSettings({ strategyHelp }).strategyHelp).toBe("off");
  });

  it.each(["", "basics", "basic-dev2", `${GUID}0`, `x${GUID}`, "0f8fad5b", "<script>", 7, null])("drops the strategy id %s", (strategyId) => {
    expect(sanitizeSettings({ strategyId }).strategyId).toBe("basic");
  });
});

describe("/stats > Strategy: the strategy settings", () => {
  const noRounds = () => Promise.resolve(null);
  const ui = <HintLayer><Strategy scope={noRounds} preset="" /></HintLayer>;
  // Each pick saves at once; the fake applies it, and `pick` draws the page again as GameProvider's state would.
  const open = (settings = {}, { phase = GamePhases.PRE_DEAL, wrap = (x) => x } = {}) => {
    let view = null;
    const changeSettings = vi.fn((patch) => { view.gameState.settings = { ...view.gameState.settings, ...patch }; return Promise.resolve(); });
    view = renderUI(wrap(ui), { path: "/stats#strategy", game: { phase, settings: { ...initialGameState.settings, ...settings } }, actions: { changeSettings } });
    const redraw = () => view.rerender(wrap(<HintLayer><Strategy scope={noRounds} preset="" /></HintLayer>));
    return { ...view, changeSettings, redraw };
  };
  const group = (name) => screen.getByRole("radiogroup", { name });
  const names = (name) => within(group(name)).getAllByRole("radio").map((r) => r.textContent);
  const checked = (name) => within(group(name)).getAllByRole("radio").filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent);
  const pick = (view, name, option) => { fireEvent.click(within(group(name)).getByRole("radio", { name: option })); view.redraw(); };
  const note = (id) => document.getElementById(`nt-${id}`)?.textContent;
  const describedIds = (el) => el.getAttribute("aria-describedby").split(" ");

  it("offers Off / Coach / Post Round Tips and the two built-in strategies, Off and Basic checked", () => {
    open();
    expect(names("Strategy help")).toEqual(["Off", "Coach", "Post Round Tips"]);
    expect(names("Strategy")).toEqual(["Basic strategy", "Basic + deviations"]);
    expect([checked("Strategy help"), checked("Strategy")]).toEqual([["Off"], ["Basic strategy"]]);
    expect([...document.querySelectorAll("[data-pick-help]")].map((e) => e.dataset.pickHelp)).toEqual(["off", "coach", "check"]);
    expect([...document.querySelectorAll("[data-pick-strategy]")].map((e) => e.dataset.pickStrategy)).toEqual(["basic", "basic-dev"]);
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent).slice(0, 3)).toEqual(["Tips", "Playing", "Betting"]);
  });

  it("saves each pick at once, only that key, with no new shoe asked for mid-round", async () => {
    const view = open({}, { phase: GamePhases.PLAYER_TURN });
    pick(view, "Strategy help", "Coach");
    pick(view, "Strategy", "Basic + deviations");
    fireEvent.click(screen.getByRole("switch", { name: /^Bet suggestions/ }));
    fireEvent.click(screen.getByRole("switch", { name: /^Show odds/ }));
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(view.changeSettings.mock.calls).toEqual([[{ strategyHelp: "coach" }], [{ strategyId: "basic-dev" }], [{ suggestBets: false }], [{ showOdds: true }]]);
  });

  it("moves and picks with the arrow keys in each of its radio groups", () => {
    const view = open({ strategyHelp: "coach" });
    for (const name of ["Suggested move", "Strategy help", "Strategy", "Betting strategy"]) {
      const radios = () => within(group(name)).getAllByRole("radio");
      act(() => radios()[0].focus());
      fireEvent.keyDown(radios()[0], { key: "ArrowRight" });
      view.redraw();
      expect([document.activeElement, radios()[1].getAttribute("aria-checked")], name).toEqual([radios()[1], "true"]);
      fireEvent.keyDown(radios()[1], { key: "ArrowLeft" });
      view.redraw();
      expect([document.activeElement, radios()[0].getAttribute("aria-checked")], name).toEqual([radios()[0], "true"]);
    }
  });

  it("checks Basic, which is what plays, for a saved one that is not in the list", () => {
    open({ strategyId: GUID });
    expect(checked("Strategy")).toEqual(["Basic strategy"]);
    expect(note("strategyId")).toBe("Always plays the same hand the same way.");
  });

  // #252: the chosen option's line is on the page and is part of the control's description, after the "i" text.
  it.each([
    ["Off", "No tips."],
    ["Coach", "Shows the best move before you play, and a tip after each round."],
    ["Post Round Tips", "Quiet while you play, then a tip after each round."],
  ])("says under Strategy help what %s does, and describes the control with it", (option, words) => {
    const view = open();
    pick(view, "Strategy help", option);
    expect(note("strategyHelp")).toBe(words);
    expect(describedIds(group("Strategy help"))).toEqual(["hd-strategyHelp", "nt-strategyHelp"]);
    expect(document.getElementById("nt-strategyHelp").className).toBe("note");
  });

  it("says under Strategy what the chosen one does, following the pick", () => {
    const view = open();
    expect(note("strategyId")).toBe("Always plays the same hand the same way.");
    pick(view, "Strategy", "Basic + deviations");
    expect(note("strategyId")).toContain("Changes up to 22 plays when the count calls for it");
    expect(describedIds(group("Strategy"))).toEqual(["hd-strategyId", "nt-strategyId"]);
  });

  it.each([[false, "Your own chart."], [true, "Your own chart. It also makes the count plays, but squares you changed keep your move."]])("says under Strategy what a player's own does (deviations %s)", (deviations, words) => {
    const mine = { id: GUID, name: "Mine", chart: "S".repeat(340), deviations, betRamp: null };
    const context = { all: [...Object.values(STRATEGIES), mine], custom: [mine], status: "loaded", dirty: false, draft: null, writing: {}, setDraft: () => {} };
    open({ strategyId: GUID }, { wrap: (x) => <StrategiesContext.Provider value={context}>{x}</StrategiesContext.Provider> });
    expect(checked("Strategy")).toEqual(["Mine"]);
    expect(note("strategyId")).toBe(words);
  });

  // #252: how Coach marks its move. The choice does something only with Coach: otherwise it is dimmed, still focusable, and says why.
  const option = (name) => within(group("Suggested move")).getByRole("radio", { name });
  const state = () => ["Underline", "Tip bar only"].map((n) => [option(n).getAttribute("aria-checked"), option(n).getAttribute("aria-disabled")]);
  const described = () => describedIds(group("Suggested move")).map((id) => document.getElementById(id).textContent);
  const OFF = "Only with Coach, which shows the move before you play.";

  it.each([["off"], ["check"]])("with Strategy help %s both Suggested move options are aria-disabled, focusable, and neither a click nor an arrow picks one", (strategyHelp) => {
    const view = open({ strategyHelp });
    expect(state()).toEqual([["true", "true"], ["false", "true"]]);
    expect(described()).toEqual(["How Coach marks the suggested move", OFF]);
    for (const name of ["Underline", "Tip bar only"]) {
      expect(option(name).disabled).toBe(false); // focusable: never the disabled attribute
      expect(option(name).getAttribute("tabindex")).not.toBe("-1");
    }
    act(() => option("Underline").focus());
    fireEvent.keyDown(option("Underline"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(option("Tip bar only"));
    fireEvent.click(option("Tip bar only"));
    expect(state()).toEqual([["true", "true"], ["false", "true"]]);
    expect(view.changeSettings).not.toHaveBeenCalled();
  });

  it("with Coach the Suggested move can be picked, and the line under it follows", () => {
    const view = open({ strategyHelp: "coach" });
    expect(state()).toEqual([["true", null], ["false", null]]);
    expect(described()[1]).toBe("A thin line under the button.");
    pick(view, "Suggested move", "Tip bar only");
    expect(state()).toEqual([["false", null], ["true", null]]);
    expect(described()[1]).toBe("Nothing on the buttons; the tip bar says it.");
    pick(view, "Strategy help", "Off");
    expect(state()).toEqual([["false", "true"], ["true", "true"]]); // the choice is kept while dimmed
    expect(described()[1]).toBe(OFF);
  });

  it("is not in Settings any more: Gameplay has one link there, which a dirty draft guards", () => {
    renderUI(<Settings />, { path: "/settings#play", game: { phase: GamePhases.PRE_DEAL } });
    for (const name of ["Strategy help", "Suggested move", "Strategy", "Betting strategy"]) expect(screen.queryByRole("radiogroup", { name })).toBeNull();
    for (const name of [/^Bet suggestions/, /^Show odds/]) expect(screen.queryByRole("switch", { name })).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: /^Show hand totals/ }));
    fireEvent.click(screen.getByRole("link", { name: "Strategy settings" }));
    expect(screen.getByRole("dialog", { name: "Discard your changes?" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Discard and leave" }));
    expect(screen.getByTestId("location").textContent).toBe("/stats#strategy");
  });
});

describe("the active strategy through GameProvider", () => {
  async function mount(saved) {
    remote.getSettings.mockResolvedValue(saved);
    const ctx = {};
    const Probe = () => { ctx.state = useGameState(); ctx.actions = useGameActions(); return null; };
    const player = { player: { userName: "alice" }, getCredits: () => 100, applyCreditEvent: vi.fn() };
    const ui = () => <MemoryRouter initialEntries={["/game"]}><PlayerContext.Provider value={{ ...player }}><GameProvider><Probe /></GameProvider></PlayerContext.Provider></MemoryRouter>;
    const view = render(ui());
    await flush();
    ctx.signOut = async () => { player.player = null; view.rerender(ui()); await flush(); };
    ctx.signIn = async () => { player.player = { userName: "bob" }; view.rerender(ui()); await flush(); };
    return ctx;
  }

  it("follows the saved strategy and a later change of it", async () => {
    const ctx = await mount({ strategyId: "basic-dev" });
    expect(ctx.state.strategy).toBe(STRATEGIES["basic-dev"]);
    act(() => { ctx.actions.changeSetting("strategyId", "basic"); });
    await flush();
    expect(ctx.state.strategy).toBe(STRATEGIES.basic);
  });

  it("loads Bet suggestions as they were saved (#252)", async () => {
    const ctx = await mount({ suggestBets: false });
    expect(ctx.state.settings.suggestBets).toBe(false);
  });

  it("plays basic for a saved strategy it does not know, keeping the saved id", async () => {
    const ctx = await mount({ strategyId: GUID });
    expect(ctx.state.strategy).toBe(STRATEGIES.basic);
    expect(ctx.state.settings.strategyId).toBe(GUID);
  });

  it("applies it again after a sign-out, and then the next account's", async () => {
    const ctx = await mount({ strategyId: "basic-dev", strategyHelp: "coach" });
    await ctx.signOut();
    expect(ctx.state.settings.strategyId).toBe("basic-dev"); // settings survive sign-out
    expect(ctx.state.strategy).toBe(STRATEGIES["basic-dev"]); // SIGN_OUT put basic back; the provider re-applied it
    expect(ctx.state.session).toEqual(initialGameState.session);
    remote.getSettings.mockResolvedValue({ strategyId: "basic" });
    await ctx.signIn();
    expect(ctx.state.strategy).toBe(STRATEGIES.basic);
  });
});
