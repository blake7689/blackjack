// The tip line, Coach's ring and Check's announcement on the table (#3 phase 2; criteria 5-8).
import { describe, it, expect, vi } from "vitest";
import { screen, fireEvent, render, act, cleanup } from "@testing-library/react";
import TipLine from "../components/TipLine/TipLine";
import Dock from "../components/Dock/Dock";
import GameBoard from "../components/GameBoard/GameBoard";
import { StrategyProvider } from "../providers/StrategyProvider";
import { STRATEGIES, UNLOADED } from "../utils/strategy/recommend";
import { StrategiesContext } from "../context/StrategiesContext";
import { renderUI } from "./testUtils";
import { gameReducer, initialGameState, nextAutoAction } from "../utils/gameReducer";
import { RULE_PRESETS } from "../utils/rulePresets";
import { GamePhases } from "../utils/constants/gamePhases";
import { stackedShoe, outOfCards, confirmBets } from "../utils/_tests_/stackedShoe";

const TIP = { text: "Double", why: "Because.", whyName: "Why this move", key: "1:2:Double", rec: ["double"] };
const why = () => screen.getByRole("button", { name: "Why this move" });
const bubble = () => screen.queryByRole("note");

describe("TipLine", () => {
  it("before play puts the session and the next bet on a row each, \"moves\" set apart so a narrow screen can drop it", () => {
    const lines = [["Session +$75", "6 won, 4 lost", "92% correct moves"], ["Suggested bet $50"]];
    const { container } = render(<TipLine tip={{ text: lines.flat().join(" · "), rec: [], lines }} />);
    const rows = [...container.querySelectorAll(".tip-row")];
    expect(rows.map((r) => r.textContent)).toEqual(["Session +$75 · 6 won, 4 lost · 92% correct moves", "Suggested bet $50"]);
    expect(rows[0].querySelector(".tip-long").textContent).toBe(" moves");
    expect(rows[1].querySelector(".tip-long")).toBeNull();
  });

  it("sets a round's tip apart as a sentence that may wrap, with the bet's row under it", () => {
    const lines = ["Nicely done!", ["Suggested: sit out"]];
    const { container } = render(<TipLine tip={{ text: "Nicely done! · Suggested: sit out", rec: [], lines }} />);
    const rows = [...container.querySelectorAll(".tip-row")];
    expect(rows.map((r) => [r.textContent, r.classList.contains("tip-said")])).toEqual([["Nicely done!", true], ["Suggested: sit out", false]]);
  });

  it("is an empty slot with help off", () => {
    const { container } = render(<TipLine tip={null} />);
    expect(container.innerHTML).toBe('<div class="tip-line"></div>');
  });

  it("keeps its line when there is nothing to say, with no why", () => {
    const { container } = render(<TipLine tip={{ text: "", rec: [] }} />);
    expect(container.querySelector(".tip-line").className).toBe("tip-line on");
    expect(container.querySelector(".tip-text").textContent).toBe("");
    expect(screen.queryByRole("button")).toBeNull();
  });

  // #252: one "i" at every width and with any number of figures, so the #250 "why" / "why this move" / "why?" lengths are gone.
  it.each([[0], [6], [7]])("with %i figures the button is an \"i\" named by the tip", (n) => {
    const list = Array.from({ length: n }, (_, i) => ({ move: `m${i}`, label: "Hit", text: "1%", after: " to win" }));
    render(<TipLine tip={{ ...TIP, whyName: "About these figures" }} odds={{ bust: "", list }} />);
    const button = screen.getByRole("button", { name: "About these figures" });
    expect(button.textContent).toBe("i");
    expect(button.firstChild.getAttribute("aria-hidden")).toBe("true");
  });

  it.each([["same", "Same as basic strategy"], ["differs", "Not what basic strategy says"]])("the \"b\" that is %s is blue or grey by its class and said in words", (b, words) => {
    const { container } = render(<TipLine tip={{ ...TIP, b }} />);
    const mark = container.querySelector(".tip-b");
    expect(mark.className).toBe(`tip-b ${b}`);
    expect(mark.querySelector("[aria-hidden]").textContent).toBe("b");
    expect(mark.querySelector(".sr-only").textContent).toBe(words);
  });

  it("is in order: the \"b\", the tip, the \"i\", the label, then the dealer's bust chance", () => {
    const { container } = render(<TipLine tip={{ ...TIP, b: "differs", label: { kind: "rule", text: "Your rule" } }} odds={{ bust: "Dealer busts 23%", list: [] }} />);
    expect([...container.querySelector(".tip-tip").children].map((e) => e.className)).toEqual(["tip-icons", "tip-text", "tip-label rule"]);
    expect([...container.querySelector(".tip-icons").children].map((e) => e.className)).toEqual(["tip-b differs", "why"]);
    expect([...container.querySelector(".tip-words").children].map((e) => e.className)).toEqual(["tip-tip", "tip-bust"]);
    expect(container.querySelector(".tip-bust").textContent).toBe("Dealer busts 23%");
  });

  it("with no \"b\" and no label there is neither", () => {
    const { container } = render(<TipLine tip={{ ...TIP, b: undefined, label: null }} />);
    expect(container.querySelector(".tip-b, .tip-label")).toBeNull();
  });

  it("why opens a bubble, takes focus into it, and closes on a second tap", () => {
    render(<TipLine tip={TIP} />);
    expect(why().getAttribute("aria-expanded")).toBe("false");
    expect(bubble()).toBeNull();
    fireEvent.click(why());
    expect(why().getAttribute("aria-expanded")).toBe("true");
    expect(bubble().textContent).toBe("Because.");
    expect(document.activeElement).toBe(bubble());
    fireEvent.click(why());
    expect(bubble()).toBeNull();
  });

  it("closes on Escape, giving focus back to why, and ignores other keys", () => {
    render(<TipLine tip={TIP} />);
    fireEvent.click(why());
    fireEvent.keyDown(document.body, { key: "x" });
    expect(bubble()).not.toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(bubble()).toBeNull();
    expect(document.activeElement).toBe(why());
  });

  it("closes on a tap outside, not on a tap on the bubble or the button, and lets go of the page when closed", () => {
    const remove = vi.spyOn(document, "removeEventListener");
    render(<><TipLine tip={TIP} /><p>outside</p></>);
    fireEvent.click(why());
    fireEvent.pointerDown(bubble());
    fireEvent.pointerDown(why());
    expect(bubble()).not.toBeNull();
    fireEvent.pointerDown(screen.getByText("outside"));
    expect(bubble()).toBeNull();
    expect(remove.mock.calls.map(([type]) => type)).toEqual(["keydown", "pointerdown"]);
    remove.mockRestore();
  });

  it("closes when focus leaves both why and the bubble, not between them or to nowhere", () => {
    render(<><TipLine tip={TIP} /><button type="button">next</button></>);
    const next = screen.getByRole("button", { name: "next" });
    fireEvent.click(why());
    act(() => why().focus());
    act(() => bubble().focus());
    act(() => bubble().blur());
    expect(bubble()).not.toBeNull();
    act(() => bubble().focus());
    act(() => next.focus());
    expect(bubble()).toBeNull();
    fireEvent.click(why());
    act(() => why().focus());
    act(() => next.focus());
    expect(bubble()).toBeNull();
  });

  it("closes when the advice changes (its key), and stays open while it does not", () => {
    const { rerender } = render(<TipLine tip={TIP} />);
    fireEvent.click(why());
    rerender(<TipLine tip={{ ...TIP }} />);
    expect(bubble()).not.toBeNull();
    rerender(<TipLine tip={{ ...TIP, key: "1:3:Hit", why: "Now this." }} />);
    expect(bubble()).toBeNull();
    expect(why().getAttribute("aria-expanded")).toBe("false");
  });
});

// ---- the Dock's ring ----

const run = (state, ...actions) => actions.reduce((s, a) => gameReducer(s, { refill: outOfCards, credits: 1000, ...a }), state);
// A dealt round past the deal step, one spot. Cards: player, up, player, hole.
function dealt(codes, { help = "coach", rules = {} } = {}) {
  let s = run(initialGameState, { type: "START_GAME", shoe: stackedShoe(codes) });
  s = run(s, { type: "SET_SETTING", values: { ...RULE_PRESETS.Vegas, strategyHelp: help, ...rules } });
  s = run(s, { type: "ADD_BET", amount: 10 }, { type: "DEAL" });
  s = confirmBets(s);
  return { ...run(s, { type: "DEAL_DONE" }), seenIds: ["x"] };
}
const key = (name) => screen.getByRole("button", { name: new RegExp(`^${name.replace("$", "\\$")}`) });
const description = (el) => document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent ?? null;
const ringed = (c) => [...c.querySelectorAll(".key.rec")].map((k) => k.querySelector("span").textContent);

describe("Coach's ring on the dock keys", () => {
  const dock = (game, recs) => renderUI(<Dock busy={false} recs={recs} />, { game, player: { player: { userName: "tester", credits: 1000 } } });

  it.each([["hit", "Hit"], ["stand", "Stand"], ["double", "Double"], ["surrender", "Surrender"]])("rings %s on the %s key and describes it as Recommended", (move, label) => {
    const { container } = dock(dealt(["6", "6", "5", "7"]), [move]);
    expect(ringed(container)).toEqual([label]);
    expect(description(key(label))).toBe("Recommended");
    expect(document.querySelectorAll("[aria-describedby]")).toHaveLength(1);
  });

  it("rings Split", () => {
    const { container } = dock(dealt(["8", "6", "8", "7"]), ["split"]);
    expect(ringed(container)).toEqual(["Split"]);
  });

  it("never marks a dimmed key", () => {
    const { container } = dock(dealt(["10", "6", "6", "7"]), ["split"]); // not a pair
    expect(ringed(container)).toEqual([]);
    expect(key("Split").hasAttribute("aria-describedby")).toBe(false);
  });

  it.each([["insurance", "Insurance $5"], ["surrender", "Surrender"], ["decline", "No thanks"]])("at the offers rings %s", (move, label) => {
    const { container } = dock(dealt(["10", "A", "6", "7"], { rules: { surrender: "early" } }), [move]);
    expect(ringed(container)).toEqual([label]);
    expect(description(key(label))).toBe("Recommended");
  });

  it("rings every offer the strategy takes, Even money included", () => {
    const { container } = dock(dealt(["A", "A", "K", "7"], { rules: { blackjackPaysImmediately: false } }), ["evenMoney"]);
    expect(ringed(container)).toEqual(["Even money"]);
  });

  it("with no recommendation there is no ring and no hidden description", () => {
    const { container } = dock(dealt(["6", "6", "5", "7"]));
    expect(container.querySelector(".rec")).toBeNull();
    expect(screen.queryByText("Recommended")).toBeNull();
    expect(container.querySelector("footer [hidden]")).toBeNull();
  });
});

// ---- on the table ----

const board = (game) => renderUI(<GameBoard />, { game, player: { player: { userName: "tester", credits: 1000 } } });
const tipText = (c) => c.querySelector(".tip-text")?.textContent;

describe("the table with Strategy help", () => {
  it("off: the slot is empty, nothing is ringed and the board has no tips class", () => {
    const { container } = board(dealt(["6", "6", "5", "7"], { help: "off" }));
    expect(container.querySelector(".tip-line").childNodes).toHaveLength(0);
    expect(container.querySelector(".tip-line.on, .rec, .board.tips")).toBeNull();
    expect(screen.queryByText("Recommended")).toBeNull();
    expect(container.querySelector(".msg .sr-only")).toBeNull();
  });

  it("Coach: the line, the ring and the why; the words stay out of the one live region", () => {
    const { container } = board(dealt(["6", "6", "5", "7"]));
    expect(tipText(container)).toBe("Double");
    expect(ringed(container)).toEqual(["Double"]);
    expect(container.querySelector(".board.tips")).not.toBeNull();
    expect(container.querySelectorAll("[aria-live], [role=status], [role=alert]")).toHaveLength(1);
    expect(container.querySelector(".msg").textContent).not.toContain("Double");
    fireEvent.click(why());
    expect(bubble().textContent).toContain("You have the edge: double against a 6.");
    expect(container.querySelector(".msg").textContent).not.toContain("edge");
    expect(container.querySelectorAll("[aria-live]")).toHaveLength(1);
  });

  it("Post Round Tips: nothing during the hand, then the line, read once in other words from the message line", () => {
    let s = dealt(["10", "10", "6", "7"], { help: "check", rules: { surrender: "none" } });
    const { container, gameState, rerender } = board(s);
    expect(tipText(container)).toBe("");
    expect(container.querySelector(".msg").textContent).toBe("Your move");
    s = run(s, { type: "STAND", handIdx: 0 });
    Object.assign(gameState, s);
    rerender(<GameBoard />);
    expect(tipText(container)).toBe(""); // not right after the move
    while (s.phase !== GamePhases.POST_ROUND) s = run(s, { type: nextAutoAction(s) });
    Object.assign(gameState, s);
    rerender(<GameBoard />);
    const line = "Worth knowing. Next time: hit 16 against a 10.";
    expect(tipText(container)).toBe(line);
    const heard = () => container.querySelector(".msg > .sr-only:last-child").textContent;
    expect(heard()).toBe(`Round tip: ${line}`);
    expect(screen.getByText(`Round tip: ${line}`)).toBeTruthy();
    expect(screen.getByText(line)).toBeTruthy(); // the line's exact words are found once
    expect(container.querySelectorAll("[aria-live], [role=status], [role=alert]")).toHaveLength(1);
    expect(container.querySelector(".rec")).toBeNull();

    // an odds answer that arrives late rewords the line on show; it is not read a second time
    const announcer = container.querySelector(".msg .sr-only span");
    Object.assign(gameState, { lastRound: { ...s.lastRound, n: 1, decisions: [] } });
    rerender(<GameBoard />);
    expect(tipText(container)).not.toBe(line);
    expect(heard()).toBe(`Round tip: ${line}`);
    expect(container.querySelector(".msg .sr-only span")).toBe(announcer);

    // the next round's is read
    Object.assign(gameState, { lastRound: { ...s.lastRound, n: 2 } });
    rerender(<GameBoard />);
    expect(heard()).toBe(`Round tip: ${tipText(container)}`);

    // the next bet takes it away
    Object.assign(gameState, { lastRound: null });
    rerender(<GameBoard />);
    expect(heard()).toBe("");
  });
});

describe("Suggested move (#252)", () => {
  const HAND = ["6", "6", "5", "7"];

  it("Underline draws the line under the key; Tip bar only draws none, says the same words and still tells a screen reader the key", () => {
    const line = board(dealt(HAND, { rules: { moveHint: "underline" } }));
    expect(ringed(line.container)).toEqual(["Double"]);
    expect(description(key("Double"))).toBe("Recommended");
    line.unmount();
    const { container } = board(dealt(HAND, { rules: { moveHint: "tipbar" } }));
    expect(tipText(container)).toBe("Double");
    expect(container.querySelector(".rec")).toBeNull();
    expect(description(key("Double"))).toBe("Recommended");
    expect(screen.getByText("Recommended").hidden).toBe(true); // a description only, nothing on show
    expect(container.querySelectorAll("footer [aria-describedby]")).toHaveLength(1);
    // never on a key that can't be pressed
    for (const name of ["Stand", "Hit", "Split"]) expect(key(name).hasAttribute("aria-describedby"), name).toBe(false);
  });

  it.each([["underline", ["Surrender"]], ["tipbar", []]])("at the offers, %s marks %j", (moveHint, marked) => {
    const { container } = board(dealt(["10", "A", "6", "7"], { rules: { surrender: "early", moveHint } }));
    expect(tipText(container)).toBe("No insurance · Surrender");
    expect(ringed(container)).toEqual(marked);
    expect(description(key("Surrender"))).toBe("Recommended");
  });
});

// #252: the Surrender key says the money it keeps, never a chance; a long amount gets more of the row (Dock.css).
describe("the Surrender key's money", () => {
  const dock = (bet, figures) => {
    const state = dealt(["10", "10", "6", "7"], { rules: { showOdds: true } });
    const game = { ...state, hands: [{ ...state.hands[0], bet }] };
    return renderUI(<Dock busy={false} figures={figures} />, { game, player: { player: { userName: "tester", credits: 100000 } } }).container.querySelector(".key.sur");
  };

  it.each([[10, "key sur odds"], [1998, "key sur odds"], [25000, "key sur long odds"]])("with a bet of %i is \"%s\"", (bet, classes) => {
    expect(dock(bet).className).toBe(classes);
  });

  it("shows the money with \"back\" in its own span, and nothing about winning", () => {
    const small = dock(10, [{ move: "surrender", label: "Surrender", text: "$5", unit: " back", best: true }]).querySelector("small");
    expect(small.textContent).toBe("$5 back");
    expect(small.querySelector(".unit").textContent).toBe(" back");
    expect(small.className).toBe("best");
    expect(small.querySelector(".sr-only")).toBeNull();
  });
});

describe("StrategyProvider", () => {
  const mount = (strategyId, active = STRATEGIES.basic) => {
    const dispatch = vi.fn();
    const ui = (id, record) => <StrategyProvider strategyId={id} active={record} dispatch={dispatch}>table</StrategyProvider>;
    const view = renderUI(ui(strategyId, active), { player: { player: null } }); // signed out: the built-ins, nothing fetched
    return { dispatch, rerender: (id, record) => view.rerender(ui(id, record)) };
  };

  it("puts the chosen built-in in the reducer, once", () => {
    const { dispatch, rerender } = mount("basic-dev");
    expect(dispatch.mock.calls).toEqual([[{ type: "SET_STRATEGY", strategy: STRATEGIES["basic-dev"] }]]);
    rerender("basic-dev", STRATEGIES["basic-dev"]);
    expect(dispatch).toHaveBeenCalledTimes(1);
    rerender("basic-dev", STRATEGIES.basic); // SIGN_OUT put basic back
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it.each(["basic", "0f8fad5b-d9cb-469f-a165-70867728950e", "constructor", "__proto__", "", undefined])("%s plays basic", (id) => {
    expect(mount(id).dispatch).not.toHaveBeenCalled();
    expect(mount(id, STRATEGIES["basic-dev"]).dispatch.mock.calls).toEqual([[{ type: "SET_STRATEGY", strategy: STRATEGIES.basic }]]);
  });
});

describe("the table's tip line when the chosen strategy cannot be loaded (#256)", () => {
  const NOTE = "Couldn't load your strategy. No tips yet, still trying.";
  const board = (status) => {
    const game = {
      ...initialGameState, phase: GamePhases.PRE_DEAL, seenIds: ["x"], strategy: UNLOADED,
      settings: { ...initialGameState.settings, strategyHelp: "coach", strategyId: "0f8fad5b-d9cb-469f-a165-70867728950e" },
    };
    const list = { all: Object.values(STRATEGIES), custom: [], status, dirty: false };
    return renderUI(<StrategiesContext.Provider value={list}><GameBoard /></StrategiesContext.Provider>, { game });
  };

  it("says so while the load has failed, not while it is loading or once it is in", () => {
    board("failed");
    expect(document.querySelector(".tip-line").textContent).toContain(NOTE);
    for (const status of ["loading", "loaded"]) {
      cleanup();
      board(status);
      expect(screen.queryByText(NOTE)).toBeNull();
    }
  });
});
