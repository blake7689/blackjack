import { describe, it, expect, vi, afterEach } from "vitest";
import { screen, fireEvent, within, act } from "@testing-library/react";
import { renderUI, testPlayer } from "./testUtils";
import TopBar from "../components/TopBar/TopBar";
import { stackedShoe } from "../utils/_tests_/stackedShoe";
import { GamePhases } from "../utils/constants/gamePhases";
import { HandStatus } from "../utils/constants/handStatus";
import { HandResult } from "../utils/constants/handResult";
import { initialGameState } from "../utils/gameReducer";
import { markLanded } from "../utils/cardAnimation";

// The table's top bar (#81): balance, menu, count, Settings. (The hidden top-up taps are tested in topUp.test.jsx.)
const menu = () => document.querySelector("nav.menu");
const menuButton = () => screen.getByRole("button", { name: "Menu" });
const figures = () => [...document.querySelectorAll(".count b")].map((b) => b.textContent);
const hand = (codes, extra = {}) => ({ tag: "h", cards: stackedShoe(codes), hiddenCards: [], bet: 10, status: HandStatus.PLAYING, result: HandResult.NONE, totals: [20], total: 20, ...extra });

describe("the balance", () => {
  it("shows the balance under a label, in #bal, and a +/- badge for the last change", () => {
    const { container, rerender } = renderUI(<TopBar />, { player: { player: { ...testPlayer, credits: 1234 }, creditChange: { delta: 20, seq: 1 } } });
    expect(container.querySelector("#bal").textContent).toBe("$1,234");
    expect(screen.getByText("Balance")).toBeTruthy();
    expect(screen.getByText("+$20").className).toContain("up");
    expect(container.querySelector(".bal").classList.contains("changing")).toBe(true);
    rerender(<TopBar />);
  });

  it("shows a loss badge, no badge without a recent change, and cents as two places", () => {
    const { container } = renderUI(<TopBar />, { player: { creditChange: { delta: -10, seq: 2 } } });
    expect(screen.getByText("-$10").className).toContain("down");
    renderUI(<TopBar />, { player: { player: { ...testPlayer, credits: 12.5 } } });
    expect(document.querySelectorAll("#bal")[1].textContent).toBe("$12.50");
    expect(container.querySelectorAll(".delta")).toHaveLength(1);
  });

  // #252: from 10 characters the balance is marked, and on a narrow phone the wordmark then steps aside (TopBar.css).
  it.each([[9_999_999, "$9,999,999", true], [999_999, "$999,999", false], [99_999_999.5, "$99,999,999.50", true], [12_345.5, "$12,345.50", true], [9_999.5, "$9,999.50", false], [1_000_000, "$1,000,000", true]])("marks a long balance: %s shows as %s, long %s", (credits, text, long) => {
    const { container } = renderUI(<TopBar />, { player: { player: { ...testPlayer, credits } } });
    expect(container.querySelector("#bal").textContent).toBe(text);
    expect(container.querySelector(".bal").classList.contains("long")).toBe(long);
  });

  it("reads $0 with no player", () => {
    const { container } = renderUI(<TopBar />, { player: { player: null } });
    expect(container.querySelector("#bal").textContent).toBe("$0");
  });
});

describe("the balance counts to a new value and shows its change (#83)", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  const credits = (n) => ({ ...testPlayer, credits: n });
  const shown = () => document.querySelector("#bal").textContent;
  const dollars = () => Number(shown().replace(/[$,]/g, ""));
  const settleTo = (view, n, extra = {}) => { Object.assign(view.playerCtx, { player: credits(n), ...extra }); act(() => view.rerender(<TopBar />)); };

  it("counts up to the new value in whole dollars over 700 ms, ending exactly on it; the real balance is the new value at once", () => {
    vi.useFakeTimers();
    const view = renderUI(<TopBar />, { player: { player: credits(100) } });
    expect(shown()).toBe("$100");
    settleTo(view, 200);
    expect(view.playerCtx.player.credits).toBe(200); // only the figure counts: nothing waits for it
    act(() => { vi.advanceTimersByTime(350); });
    expect(dollars()).toBeGreaterThan(100);
    expect(dollars()).toBeLessThan(200);
    expect(Number.isInteger(dollars())).toBe(true);
    act(() => { vi.advanceTimersByTime(400); });
    expect(shown()).toBe("$200");
    act(() => { vi.advanceTimersByTime(2000); });
    expect(shown()).toBe("$200"); // and stays
  });

  it("counts down too, and a new value mid-count carries on from the figure on screen", () => {
    vi.useFakeTimers();
    const view = renderUI(<TopBar />, { player: { player: credits(200) } });
    settleTo(view, 100);
    act(() => { vi.advanceTimersByTime(200); });
    const mid = dollars();
    expect(mid).toBeLessThan(200);
    expect(mid).toBeGreaterThan(100);
    settleTo(view, 300);
    act(() => { vi.advanceTimersByTime(16); });
    expect(dollars()).toBeGreaterThanOrEqual(mid - 5); // from where it was, not from 200 or 100
    expect(dollars()).toBeLessThan(300);
    act(() => { vi.advanceTimersByTime(800); });
    expect(shown()).toBe("$300");
  });

  it("reduced motion, the first value and signing out change the figure at once", () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const view = renderUI(<TopBar />, { player: { player: credits(100) } });
    settleTo(view, 500);
    expect(shown()).toBe("$500");
    settleTo(view, 100);
    expect(shown()).toBe("$100");
    vi.unstubAllGlobals();
    settleTo(view, null);
    expect(shown()).toBe("$0");
    settleTo(view, 700); // from nothing to a value: no count from zero
    expect(shown()).toBe("$700");
  });

  it("the count stops with the bar (no frame left running)", () => {
    vi.useFakeTimers();
    const view = renderUI(<TopBar />, { player: { player: credits(100) } });
    settleTo(view, 900);
    act(() => { vi.advanceTimersByTime(100); });
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("the change badge shows 2.6 s, then fades for 400 ms; a newer change starts it again; the balance figure never moves", () => {
    vi.useFakeTimers();
    const view = renderUI(<TopBar />, { player: { player: credits(100), creditChange: { delta: -25, seq: 1 } } });
    const badge = () => screen.getByText("-$25");
    expect(badge().classList.contains("out")).toBe(false);
    act(() => { vi.advanceTimersByTime(2599); });
    expect(badge().classList.contains("out")).toBe(false);
    act(() => { vi.advanceTimersByTime(1); });
    expect(badge().classList.contains("out")).toBe(true);
    settleTo(view, 100, { creditChange: { delta: 50, seq: 2 } });
    expect(screen.getByText("+$50").classList.contains("out")).toBe(false); // a new badge, on show again
    expect(shown()).toBe("$100");
  });
});

describe("the count", () => {
  it("is Hi-Lo over the cards on the table, with the true count, signed", () => {
    renderUI(<TopBar />, { game: { runningCount: 3, shoe: stackedShoe(Array(52).fill("7")), hands: [], dealer: { cards: [] } } });
    expect(figures()).toEqual(["+3", "+3"]);
    expect(screen.getByRole("group", { name: "Card count" })).toBeTruthy();
  });

  it("is hidden when the setting is off", () => {
    renderUI(<TopBar />, { game: { settings: { ...initialGameState.settings, showCardCount: false } } });
    expect(screen.queryByRole("group", { name: "Card count" })).toBeNull();
  });

  it("moves only as cards land face up: it leaves out the cards still on their way", () => {
    const five = hand(["5"]);
    const game = { runningCount: 1, shoe: stackedShoe(Array(52).fill("7")), hands: [five], dealer: { cards: [] } };
    const { rerender, gameState } = renderUI(<TopBar />, { game });
    expect(figures()).toEqual(["0", "0"]); // the 5 has not landed: not counted yet
    act(() => markLanded(five.cards[0].id));
    expect(figures()).toEqual(["+1", "+1"]);
    const [king] = stackedShoe(["K"]);
    gameState.runningCount = 0;
    gameState.dealer = { cards: [king] };
    rerender(<TopBar />);
    expect(figures()).toEqual(["+1", "+1"]); // the king (-1) is on its way
    act(() => markLanded(king.id));
    expect(figures()).toEqual(["0", "0"]);
  });
});

describe("the menu", () => {
  it("is closed to begin with, opens and closes from its button, and names its state", () => {
    renderUI(<TopBar />);
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");
    expect(menu().hidden).toBe(true);
    expect(screen.queryByRole("button", { name: "Log out" })).toBeNull(); // hidden: not in the accessibility tree
    fireEvent.click(menuButton());
    expect(menuButton().getAttribute("aria-expanded")).toBe("true");
    expect(menu().hidden).toBe(false);
    expect(within(menu()).getAllByRole("button").map((b) => b.textContent.trim())).toEqual(["Home", "Table rules", "Analytics", "Settings", "Log out"]);
    fireEvent.click(menuButton());
    expect(menu().hidden).toBe(true);
  });

  it("closes on Escape (focus back on the button) and on a press outside, but not on one inside", () => {
    renderUI(<TopBar />);
    fireEvent.click(menuButton());
    fireEvent.mouseDown(menu());
    expect(menu().hidden).toBe(false);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(menu().hidden).toBe(true);
    expect(document.activeElement).toBe(menuButton());
    fireEvent.click(menuButton());
    fireEvent.keyDown(document, { key: "Enter" });
    expect(menu().hidden).toBe(false);
    fireEvent.mouseDown(document.body);
    expect(menu().hidden).toBe(true);
  });

  it("Table rules asks the board to open the rules sheet (it stays on the table), puts focus on the menu button for the sheet to return to, and closes the menu", () => {
    const onRules = vi.fn();
    renderUI(<TopBar onRules={onRules} />, { path: "/game" });
    fireEvent.click(menuButton());
    fireEvent.click(screen.getByRole("button", { name: "Table rules" }));
    expect(onRules).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(menuButton());
    expect(screen.getByTestId("location").textContent).toBe("/game");
    expect(menu().hidden).toBe(true);
  });

  it("the menu button is aria-expanded while the menu is open, and Escape returns focus to it", () => {
    renderUI(<TopBar />);
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(menuButton());
    expect(menuButton().getAttribute("aria-expanded")).toBe("true");
    screen.getByRole("button", { name: "Home" }).focus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(menuButton().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(menuButton());
  });

  it("the Settings key and the menu's Settings both open Settings and close the menu", () => {
    renderUI(<TopBar />, { path: "/game" });
    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByTestId("location").textContent).toBe("/settings");
    fireEvent.click(menuButton());
    fireEvent.click(within(menu()).getByRole("button", { name: "Settings" }));
    expect(menu().hidden).toBe(true);
  });

  it("Analytics opens /stats and closes the menu", () => {
    renderUI(<TopBar />, { path: "/game" });
    fireEvent.click(menuButton());
    fireEvent.click(screen.getByRole("button", { name: "Analytics" }));
    expect(menu().hidden).toBe(true);
    expect(screen.getByTestId("location").textContent).toBe("/stats");
  });

  it("Home resets the game and goes Home (asking first, in a dialog, once cards are out)", () => {
    const { gameActions } = renderUI(<TopBar />, { path: "/game", actions: { getPhase: () => GamePhases.PLAYER_TURN } });
    fireEvent.click(menuButton());
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    const dialog = screen.getByRole("dialog", { name: "Leave game and return Home?" });
    expect(within(dialog).getByText("This hand ends and any bets on it are lost.")).toBeTruthy();
    expect(gameActions.resetGame).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep playing" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(gameActions.resetGame).not.toHaveBeenCalled();
    fireEvent.click(menuButton());
    fireEvent.click(screen.getByRole("button", { name: "Home" }));
    fireEvent.click(screen.getByRole("button", { name: "Leave" }));
    expect(gameActions.resetGame).toHaveBeenCalledOnce();
    expect(screen.getByTestId("location").textContent).toBe("/");
  });

  it("Log out asks in a dialog, then signs out and goes Home", () => {
    const { playerCtx, gameActions } = renderUI(<TopBar />, { path: "/game" });
    fireEvent.click(menuButton());
    fireEvent.click(screen.getByRole("button", { name: "Log out" }));
    expect(playerCtx.logout).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole("dialog", { name: "Log out?" })).getByRole("button", { name: "Log out" }));
    expect(playerCtx.logout).toHaveBeenCalledOnce();
    expect(gameActions.resetGame).toHaveBeenCalledOnce();
    expect(screen.getByTestId("location").textContent).toBe("/");
  });

  it("the felt swatches are a radio group on the saved felt; a pick applies it, and a failed save is swallowed", async () => {
    const changeSettings = vi.fn(() => Promise.reject(new Error("offline")));
    renderUI(<TopBar />, { game: { settings: { ...initialGameState.settings, feltTheme: "blue" } }, actions: { changeSettings } });
    fireEvent.click(menuButton());
    const group = screen.getByRole("radiogroup", { name: "Felt" });
    expect(within(group).getAllByRole("radio").map((r) => [r.getAttribute("aria-label"), r.getAttribute("aria-checked")])).toEqual([["Green", "false"], ["Blue", "true"], ["Red", "false"]]);
    await act(async () => { fireEvent.click(within(group).getByRole("radio", { name: "Red" })); });
    expect(changeSettings).toHaveBeenCalledWith({ feltTheme: "red" });
  });

  it("arrow keys move along the felts and pick the one they land on, wrapping", async () => {
    const changeSettings = vi.fn(() => Promise.resolve());
    renderUI(<TopBar />, { game: { settings: { ...initialGameState.settings, feltTheme: "green" } }, actions: { changeSettings } });
    fireEvent.click(menuButton());
    const felt = (name) => screen.getByRole("radio", { name });
    act(() => felt("Green").focus());
    for (const [key, name] of [["ArrowRight", "Blue"], ["ArrowDown", "Red"], ["ArrowRight", "Green"], ["ArrowLeft", "Red"], ["ArrowUp", "Blue"]]) {
      await act(async () => { fireEvent.keyDown(document.activeElement, { key }); });
      expect(document.activeElement, key).toBe(felt(name));
      expect(changeSettings).toHaveBeenLastCalledWith({ feltTheme: name.toLowerCase() });
    }
    fireEvent.keyDown(document.activeElement, { key: "a" }); // not an arrow
    expect(changeSettings).toHaveBeenCalledTimes(5);
  });
});
