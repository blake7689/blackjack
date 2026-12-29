// Strategy help end to end in jsdom (#3 phase 2): the two Gameplay controls, and the active strategy through the real GameProvider.
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import Settings from "../pages/Settings";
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

describe("Settings > Gameplay: Strategy help and Strategy", () => {
  const open = (game = {}) => {
    const changeSettings = vi.fn(() => Promise.resolve());
    const view = renderUI(<Settings />, { path: "/settings#play", game: { phase: GamePhases.PRE_DEAL, ...game }, actions: { changeSettings } });
    return { ...view, changeSettings };
  };
  const group = (name) => screen.getByRole("radiogroup", { name });
  const names = (name) => within(group(name)).getAllByRole("radio").map((r) => r.textContent);
  const checked = (name) => within(group(name)).getAllByRole("radio").filter((r) => r.getAttribute("aria-checked") === "true").map((r) => r.textContent);
  const pick = (name, option) => fireEvent.click(within(group(name)).getByRole("radio", { name: option }));
  const save = () => fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

  it("offers Off / Coach / Post Round Tips and the two built-in strategies, Off and Basic checked", () => {
    open();
    expect(names("Strategy help")).toEqual(["Off", "Coach", "Post Round Tips"]);
    expect(names("Strategy")).toEqual(["Basic strategy", "Basic + deviations"]);
    expect([checked("Strategy help"), checked("Strategy")]).toEqual([["Off"], ["Basic strategy"]]);
    expect([...document.querySelectorAll("[data-pick-help]")].map((e) => e.dataset.pickHelp)).toEqual(["off", "coach", "check"]);
    expect([...document.querySelectorAll("[data-pick-strategy]")].map((e) => e.dataset.pickStrategy)).toEqual(["basic", "basic-dev"]);
  });

  it("saves only what changed, with no new shoe asked for mid-round", async () => {
    const { changeSettings } = open({ phase: GamePhases.PLAYER_TURN });
    pick("Strategy help", "Coach");
    pick("Strategy", "Basic + deviations");
    save();
    await flush();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(changeSettings.mock.calls).toEqual([[{ strategyHelp: "coach", strategyId: "basic-dev" }]]);
  });

  it("has Bet suggestions on, and saves it switched off (#252)", async () => {
    const { changeSettings } = open();
    const toggle = screen.getByRole("switch", { name: /^Bet suggestions/ });
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    save();
    await flush();
    expect(changeSettings.mock.calls).toEqual([[{ suggestBets: false }]]);
  });

  it("is a Gameplay change, not a table rule: the rules preset stays", () => {
    open();
    pick("Strategy help", "Post Round Tips");
    expect(screen.getByRole("button", { name: /^Gameplay/ }).textContent).toContain("unsaved changes");
    expect(screen.getByRole("button", { name: /^Table rules/ }).textContent).not.toContain("unsaved");
  });

  it("checks Basic, which is what plays, for a saved one that is not in the list", () => {
    open({ settings: { ...initialGameState.settings, strategyId: GUID } });
    expect(checked("Strategy")).toEqual(["Basic strategy"]);
    expect(note("strategyId")).toBe("Always plays the same hand the same way.");
  });

  // #252: the chosen option's line is on the page and is part of the control's description, after the "i" text.
  const note = (id) => document.getElementById(`nt-${id}`)?.textContent;
  const describedIds = (el) => el.getAttribute("aria-describedby").split(" ");

  it.each([
    ["Off", "No tips."],
    ["Coach", "Shows the best move before you play, and a tip after each round."],
    ["Post Round Tips", "Quiet while you play, then a tip after each round."],
  ])("says under Strategy help what %s does, and describes the control with it", (option, words) => {
    open();
    pick("Strategy help", option);
    expect(note("strategyHelp")).toBe(words);
    expect(describedIds(group("Strategy help"))).toEqual(["hd-strategyHelp", "nt-strategyHelp"]);
    expect(document.getElementById("nt-strategyHelp").className).toBe("note");
  });

  it("says under Strategy what the chosen one does, following the pick", () => {
    open();
    expect(note("strategyId")).toBe("Always plays the same hand the same way.");
    pick("Strategy", "Basic + deviations");
    expect(note("strategyId")).toContain("Changes up to 22 plays when the count calls for it");
    expect(describedIds(group("Strategy"))).toEqual(["hd-strategyId", "nt-strategyId"]);
  });

  it.each([[false, "Your own chart."], [true, "Your own chart. It also makes the count plays, but squares you changed keep your move."]])("says under Strategy what a player's own does (deviations %s)", (deviations, words) => {
    const mine = { id: GUID, name: "Mine", chart: "S".repeat(340), deviations, betRamp: null };
    renderUI(
      <StrategiesContext.Provider value={{ all: [...Object.values(STRATEGIES), mine], custom: [mine], status: "loaded", dirty: false }}><Settings /></StrategiesContext.Provider>,
      { path: "/settings#play", game: { phase: GamePhases.PRE_DEAL, settings: { ...initialGameState.settings, strategyId: GUID } } },
    );
    expect(checked("Strategy")).toEqual(["Mine"]);
    expect(note("strategyId")).toBe(words);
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
