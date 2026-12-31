// Show odds on screen (#15, criteria 16, 5 and 12; #252): the setting, the dock's figures, the tip line and the missed cells' cost. The table's
// figures come from the round's stored answers (utils/_tests_/askOdds.js: the worker's own code); GameProvider's asking is in oddsAnswers.test.jsx.
// /stats still asks the worker itself: a fake that records the job and answers when a test says so.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useState } from "react";
import { screen, fireEvent, act, render, waitFor } from "@testing-library/react";
import GameBoard from "../components/GameBoard/GameBoard";
import Dock from "../components/Dock/Dock";
import TipLine from "../components/TipLine/TipLine";
import Strategy from "../pages/Stats/Strategy";
import Stats from "../pages/Stats/Stats";
import { renderUI, finishAnimations } from "./testUtils";
import { gameReducer, initialGameState } from "../utils/gameReducer";
import { RULE_PRESETS } from "../utils/rulePresets";
import { GamePhases } from "../utils/constants/gamePhases";
import { analyse } from "../utils/odds/analysis";
import { handOdds, composition } from "../utils/odds/odds";
import { answered } from "../utils/_tests_/askOdds";
import { missCost } from "../utils/odds/cost";
import { oddsRequest, oddsView, percent } from "../utils/odds/view";
import { stackedShoe, outOfCards, confirmBets } from "../utils/_tests_/stackedShoe";

const jobs = [];
let worker = null;
class FakeWorker {
  constructor(url, options) { this.url = String(url); this.options = options; worker = this; }
  postMessage(job) { jobs.push(job); }
  terminate() {}
}
// The worker's answers to one job (Split arrives in a second message, after a timer).
const reply = (job = jobs.at(-1)) => act(async () => {
  analyse(job, (data) => worker.onmessage({ data }));
  await new Promise((resolve) => setTimeout(resolve, 0));
});

beforeEach(() => { jobs.length = 0; vi.stubGlobal("Worker", FakeWorker); });
afterEach(() => vi.unstubAllGlobals());

const run = (state, ...actions) => actions.reduce((s, a) => gameReducer(s, { refill: outOfCards, credits: 1000, ...a }), state);
function dealt(codes, rules = {}, bets = [10]) {
  let s = run(initialGameState, { type: "START_GAME", shoe: stackedShoe(codes) });
  s = run(s, { type: "SET_SETTING", values: { ...RULE_PRESETS.Vegas, showOdds: true, tableMessages: "all", handSpots: bets.length, ...rules } }); // renderUI sets "all", and the stored answers are keyed by the whole settings
  s = run(s, ...bets.map((amount, spot) => ({ type: "ADD_BET", amount, spot })), { type: "DEAL" });
  s = confirmBets(s);
  return { ...run(s, { type: "DEAL_DONE" }), seenIds: ["x"] };
}
const me = { userName: "tester", credits: 1000 };
const board = (game) => renderUI(<GameBoard />, { game, player: { player: me } });
const key = (container, label) => [...container.querySelectorAll(".dock .key")].find((k) => k.querySelector("span").textContent === label);
const figure = (container, label) => key(container, label).querySelector("small")?.textContent;
const tip = (container) => container.querySelector(".tip-line");
const expected = (state, move) => `${percent(handOdds(state.hands[state.selectedHandIndex], state.dealer.cards[0], composition(6, state.seenValues), state.settings).win[move])} to win`;
// Puts a state on the board that is already up, and waits for its new cards to land.
function put(view, next) {
  Object.assign(view.gameState, next);
  view.rerender(<GameBoard />);
  return waitFor(() => { finishAnimations(); expect(view.container.querySelector(".board.busy")).toBeNull(); }, { timeout: 4000 });
}

// The board with a state's answer on it, once its cards have landed.
async function shown(state, next = answered(state)) {
  const view = board(state);
  await put(view, next);
  return view;
}

describe("Show odds off and on (criterion 5)", () => {
  it.each([
    [false, "off", "tip-line"],
    [true, "off", "tip-line on odds play"], // "play": an "i" or figures, so the words start at the left
    [false, "coach", "tip-line on play"],
    [true, "coach", "tip-line on odds play"],
    [true, "check", "tip-line on odds play"],
    [false, "check", "tip-line on"],
  ])("odds %s, help %s: the tip line is '%s' before the answer", (showOdds, strategyHelp, classes) => {
    const { container } = board(dealt(["10", "6", "4", "9"], { showOdds, strategyHelp }));
    expect(tip(container).className).toBe(classes);
    expect(container.querySelector(".board").classList.contains("tips")).toBe(classes !== "tip-line");
    expect(container.querySelectorAll(".key.odds").length > 0).toBe(showOdds);
    if (classes === "tip-line") expect(tip(container).childNodes).toHaveLength(0);
    expect(jobs).toEqual([]); // the board asks nothing: GameProvider does
  });
});

describe("figures on your turn (criterion 16)", () => {
  it("keeps the place with a hidden blank line until the answer, then shows each legal move's chance of winning, the best average bold, and the dealer's bust chance", async () => {
    const state = dealt(["10", "6", "4", "9"]);
    const view = board(state);
    const { container } = view;
    const dots = [...container.querySelectorAll(".key.odds small")];
    expect(dots.map((d) => [d.textContent, d.getAttribute("aria-hidden")])).toEqual(dots.map(() => ["\u00a0", "true"]));
    expect(dots).toHaveLength(5); // Double, Split, Surrender, Stand, Hit
    expect(screen.getByRole("button", { name: "Hit" })).toBeTruthy();
    expect(tip(container).querySelector(".tip-bust")).toBeNull();
    expect(tip(container).querySelector(".tip-figs")).toBeNull();

    await put(view, answered(state));
    for (const [label, move] of [["Double", "double"], ["Stand", "stand"], ["Hit", "hit"]]) expect(figure(container, label)).toBe(expected(state, move));
    expect(figure(container, "Surrender")).toBe("$5 back"); // the money kept, not a chance
    expect(figure(container, "Split")).toBe("\u00a0"); // not a pair: the place only
    expect(container.querySelector(".key.odds small.best").closest(".key").querySelector("span").textContent).toBe("Stand");
    expect(container.querySelectorAll(".key.odds small.best")).toHaveLength(1);
    expect(screen.getByRole("button", { name: new RegExp(`^Stand ?${expected(state, "stand").replace(" to", " ?to")}$`) })).toBeTruthy(); // part of the key's name
    expect(tip(container).querySelector(".tip-bust").textContent).toMatch(/^Dealer busts \d+%$/);
    expect(tip(container).querySelector(".tip-figs").textContent).toBe(
      `Double ${expected(state, "double")} · Surrender $5 back · Stand ${expected(state, "stand")} · Hit ${expected(state, "hit")}`);
    expect(tip(container).querySelector(".tip-figs .best").textContent).toBe(`Stand ${expected(state, "stand")}`);
    expect(tip(container).classList.contains("figs")).toBe(true);
    expect(container.textContent).not.toContain("¢");
  });

  it("marks the best only once Split, which comes second, has arrived", async () => {
    const state = dealt(["8", "6", "8", "9"]);
    const view = await shown(state, answered(state, 1));
    const { container } = view;
    expect(figure(container, "Split")).toBe("\u00a0");
    expect(container.querySelector(".key.odds small.best")).toBeNull();
    await put(view, answered(state));
    expect(figure(container, "Split")).toBe(`≈about ${expected(state, "split")}`); // approximate (#250): "≈" on show, "about" read out
    expect(figure(container, "Stand")).toBe(expected(state, "stand")); // the first message's figures stay
    expect(container.querySelector(".key.odds small.best").closest(".key").querySelector("span").textContent).toBe("Split");
  });

  it("never shows the figures of an earlier hand's question", async () => {
    const first = dealt(["10", "6", "4", "9"]);
    const next = dealt(["10", "6", "9", "7"]);
    const stale = answered(first);
    const view = await shown(next, { ...next, answers: stale.answers });
    expect(figure(view.container, "Stand")).toBe("\u00a0");
    await put(view, { ...answered(next), answers: { ...stale.answers, ...answered(next).answers } });
    expect(figure(view.container, "Stand")).toBe(expected(next, "stand"));
  });

  it("signed out, shows only the moves that cost nothing more", async () => {
    const state = dealt(["10", "6", "4", "9"]);
    const view = renderUI(<GameBoard />, { game: state, player: { player: null } });
    await put(view, answered(state));
    const { container } = view;
    expect(figure(container, "Double")).toBe("\u00a0");
    expect(figure(container, "Stand")).not.toBe("\u00a0");
  });

  it("shows nothing but the places while the dealer plays, and no place without Show odds", () => {
    const state = answered(dealt(["10", "6", "4", "9"]));
    const { container } = board({ ...state, phase: GamePhases.DEALER_TURN });
    expect([...container.querySelectorAll(".key.odds small")].every((s) => s.textContent === "\u00a0")).toBe(true);
    expect(tip(container).textContent).toBe("");
  });

  it("while a card is flying shows no figure, even with the answer in", () => {
    const state = dealt(["10", "6", "4", "9"]);
    expect(oddsView(state, { credits: 1000, busy: true }, { dealerBust: 0.4, stand: 0 })).toBeNull();
    const { container } = renderUI(<Dock busy figures={undefined} />, { game: state, player: { player: me } });
    expect([...container.querySelectorAll(".key.odds small")].map((s) => s.textContent)).toEqual(["\u00a0", "\u00a0", "\u00a0", "\u00a0", "\u00a0"]);
  });

  it("with several spots shows the hand whose turn it is, and after a split each half", async () => {
    let state = dealt(["8", "10", "6", "8", "7", "9", "3", "10"], {}, [10, 10]);
    expect(JSON.parse(oddsRequest(state)).hand.cards.map((c) => c.value)).toEqual([8, 8]);
    const view = await shown(state);
    expect(figure(view.container, "Split")).toBe(`≈about ${expected(state, "split")}`);
    const show = (next) => { state = next; return put(view, answered(next)); };
    await show({ ...confirmBets(run(state, { type: "SPLIT", handIdx: 0 })), seenIds: ["x"] });
    expect(JSON.parse(oddsRequest(state)).hand).toMatchObject({ isSplit: true, baseStake: 10 });
    expect(figure(view.container, "Hit")).toBe(expected(state, "hit"));
    state = confirmBets(run(state, { type: "STAND", handIdx: 0 }));
    await put(view, state);
    expect(oddsRequest(state)).toBeNull(); // the split-off hand waits for its card
    expect(figure(view.container, "Hit")).toBe("\u00a0");
    await show(run(state, { type: "DEAL_SPLIT_CARD" }));
    expect(JSON.parse(oddsRequest(state)).hand).toMatchObject({ isSplit: true, baseStake: 0 });
    expect(figure(view.container, "Hit")).toBe(expected(state, "hit"));
    await show(run(state, { type: "STAND", handIdx: 1 }));
    expect(state.selectedHandIndex).toBe(2);
    expect(JSON.parse(oddsRequest(state)).hand).toMatchObject({ cards: [{ value: 10 }, { value: 7 }] });
    expect(figure(view.container, "Stand")).toBe(expected(state, "stand"));
  });
});

describe("figures at the offers (criterion 16)", () => {
  const offers = (container, label) => [...container.querySelectorAll(".dock .key.offer")].find((k) => k.querySelector("span").textContent.startsWith(label));
  const no = () => screen.getByRole("button", { name: /^No thanks/ }).querySelector("small");

  it("insurance: the chance the dealer has blackjack; refusing it has no figure and no place", async () => {
    const state = dealt(["10", "A", "6", "7"]);
    expect(JSON.parse(oddsRequest(state)).type).toBe("offers");
    const { container } = await shown(state);
    expect(offers(container, "Insurance").querySelector("small").textContent).toBe("31% chance of dealer blackjack"); // 95 tens of 309
    expect(no()).toBeNull();
    expect(tip(container).querySelector(".tip-bust").textContent).toBe("Dealer busts 14%"); // ace up, the dealer hits soft 17, before the peek
    expect(tip(container).querySelector(".tip-figs").textContent).toBe("Dealer blackjack 31%"); // never under "No insurance" as "Insurance 31%"
  });

  it("even money: 100% to win, not marked, as playing on is worth more", async () => {
    const { container } = await shown(dealt(["A", "A", "K", "7"], { blackjackPaysImmediately: false }));
    const small = offers(container, "Even money").querySelector("small");
    expect(small.textContent).toBe("100% to win");
    expect(small.classList.contains("best")).toBe(false);
    expect(no().classList.contains("best")).toBe(true);
    expect(tip(container).querySelector(".tip-figs").textContent).toBe("Even money 100% to win · No thanks 69% to win"); // 1 - 95/309
  });

  it("insurance and early surrender together: No thanks says the chance of winning by playing on, Surrender the money", async () => {
    const { container } = await shown(dealt(["10", "A", "6", "7"], { surrender: "early" }));
    expect(offers(container, "Surrender").querySelector(".best").textContent).toBe("$5 back");
    expect(no().textContent).toMatch(/^Play on \d+% to win$/);
  });

  it("early surrender on a hand worth playing: No thanks is bold, not Surrender", async () => {
    const { container } = await shown(dealt(["2", "10", "3", "7"], { surrender: "early" }));
    expect(offers(container, "Surrender").querySelector(".best")).toBeNull();
    expect(screen.getByRole("button", { name: /^No thanks/ }).querySelector("small.best").textContent).toMatch(/^\d+% to win$/);
  });

  it("early surrender: the key says what it gives back once, with no second figure line", async () => {
    const { container } = await shown(dealt(["10", "10", "6", "7"], { surrender: "early" }));
    expect([...offers(container, "Surrender").querySelectorAll("small")].map((e) => e.textContent)).toEqual(["$5 back"]);
  });
});

describe("the tip line's figures", () => {
  const list = [{ move: "stand", label: "Stand", text: "16%", after: " to win", best: false }, { move: "hit", label: "Hit", text: "52%", after: " to win", best: true }];

  it("lists them after the words and the bust chance, the best marked", () => {
    const { container } = render(<TipLine tip={{ text: "Hit", why: "Because.", whyName: "Why this move", key: "1", rec: [] }} odds={{ bust: "Dealer busts 35%", list }} />);
    expect(container.querySelector(".tip-line").className).toBe("tip-line on odds figs play");
    expect(container.querySelector(".tip-words").textContent).toBe("iHitDealer busts 35%Stand 16% to win · Hit 52% to win");
    expect(container.querySelector(".tip-figs .best").textContent).toBe("Hit 52% to win");
  });

  it("with no figures there is no figs class and no bust or figure piece", () => {
    const { container } = render(<TipLine tip={{ text: "Basic strategy: Stand · 16 vs 10", rec: [] }} odds={{ bust: "", list: [] }} />);
    expect(container.querySelector(".tip-line").className).toBe("tip-line on odds play");
    expect(container.querySelector(".tip-bust")).toBeNull();
    expect(container.querySelector(".tip-figs")).toBeNull();
  });

  it("is still the empty slot when both help and odds are off", () => {
    const { container } = render(<TipLine tip={null} odds={null} />);
    expect(container.innerHTML).toBe('<div class="tip-line"></div>');
  });
});

describe("/stats > Strategy: Show odds", () => {
  const noRounds = () => Promise.resolve(null);
  // The page holds the pick until its save bar (#256): `onPick` is what the section hands up.
  function Page({ onPick }) {
    const [edits, setEdits] = useState({});
    return <Strategy scope={noRounds} preset="" edits={edits} onPick={(patch) => { onPick(patch); setEdits((e) => ({ ...e, ...patch })); }} />;
  }

  it("is off by default, hands up only that key, even mid-round, and saves nothing itself", () => {
    const onPick = vi.fn();
    const view = renderUI(<Page onPick={onPick} />, { game: { phase: GamePhases.PLAYER_TURN } });
    const toggle = screen.getByRole("switch", { name: /^Show odds/ });
    expect(toggle.checked).toBe(false);
    // the "i" text, then the line that says what the chosen state does (#252)
    const described = () => toggle.getAttribute("aria-describedby").split(" ").map((id) => document.getElementById(id).textContent);
    expect(described()).toEqual(["Each move's chance of winning", "No figures on the moves."]);
    fireEvent.click(toggle);
    expect(onPick.mock.calls).toEqual([[{ showOdds: true }]]);
    expect(view.gameActions.changeSettings).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(described()).toEqual(["Each move's chance of winning", "Each move shows your chance of winning. A push (tie) is not a win. Split is per hand."]);
    expect(document.getElementById("nt-showOdds").className).toBe("note");
  });
});

describe("the missed cells' cost on /stats (criterion 12)", () => {
  const miss = (a, want, cell) => ({ a, want, cell });
  const hand = (d) => ({ spot: 0, cards: ["10♠", "6♥"], stake: 10, result: "Lose", d });
  const rows = [
    miss("stand", "hit", "h11vA"), miss("stand", "hit", "h11vA"), miss("hit", "stand", "h16v10"), miss("stand", "double", "h11v6"), miss("stand", "split", "h12v4"),
  ];
  const items = [{ id: 1, createdAt: "2026-12-18T10:00:00Z", shoeId: "a", preset: "Vegas", spots: 1, hands: 1, stake: 10, payout: 0, detail: { decks: 6, dealer: { cards: ["10♦", "9♣"], total: 19 }, hands: [hand(rows)] } }];
  const stats = { rounds: 1, hands: 1, wins: 0, losses: 1, pushes: 0, blackjacks: 0, stake: 10, net: -10, decisions: 5, misses: 5, daily: [{ date: "2026-12-18", rounds: 1, net: -10, decisions: 5, misses: 5 }] };
  const list = () => [...document.querySelectorAll(".misses li")].map((li) => li.textContent);
  const flush = () => act(async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); });

  beforeEach(() => vi.stubGlobal("fetch", vi.fn(async (url) => {
    const body = String(url).includes("/rounds/stats") ? stats : { items, nextBefore: null };
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) };
  })));

  const cost = (cell, rules) => {
    const made = rows.filter((r) => r.cell === cell).map(({ a, want }) => ({ a, want }));
    const cents = Math.round((missCost(cell, made, rules) ?? 0) * 100);
    return cents > 0 ? ` · ≈ −${cents}% of the bet each` : "";
  };
  const lines = (rules) => [
    `Hard 11 vs A · stood 2× · wanted Hit${cost("h11vA", rules)}`,
    `Hard 16 vs 10 · hit 1× · wanted Stand${cost("h16v10", rules)}`,
    `Hard 11 vs 6 · stood 1× · wanted Double${cost("h11v6", rules)}`,
    `Hard 12 vs 4 · stood 1× · wanted Split${cost("h12v4", rules)}`,
  ];

  it("shows the plain list until the worker answers, then each cell's cost, none where it costs nothing or cannot be priced; a preset filter prices with that preset", async () => {
    const view = renderUI(<Stats />, { path: "/stats", player: { player: me, getShoeKey: () => "key" } });
    fireEvent.click(screen.getByRole("button", { name: /^Strategy/ }));
    await flush();
    const current = view.gameState.settings;
    expect(list()).toEqual(lines(current).map((l) => l.replace(/ · ≈.*$/, "")));
    const job = jobs.at(-1);
    expect(job).toMatchObject({ type: "costs", rules: { dealerHoleBehaviour: current.dealerHoleBehaviour } });
    await reply(job);
    expect(list()).toEqual(lines(current));
    expect(list()[0]).toMatch(/≈ −\d+% of the bet each$/);
    expect(list()[1]).not.toContain("≈"); // hitting 16 vs 10 is better on a full shoe: nothing lost
    expect(list()[3]).not.toContain("≈"); // a hard 12 is no pair to split

    fireEvent.change(screen.getByLabelText("Rules"), { target: { value: "Europe" } });
    await flush();
    const europe = { ...current, ...RULE_PRESETS.Europe };
    expect(jobs.at(-1).rules).toMatchObject(RULE_PRESETS.Europe);
    await reply();
    expect(list()).toEqual(lines(europe));
    expect(lines(europe)).not.toEqual(lines(current));
  });

  // #256 D6: the Custom rounds were played under some table of the player's own, so no preset's rules may price them.
  const customRounds = async (settings) => {
    const view = renderUI(<Stats />, { path: "/stats", player: { player: me, getShoeKey: () => "key" }, game: { settings: { ...initialGameState.settings, ...settings } } });
    fireEvent.click(screen.getByRole("button", { name: /^Strategy/ }));
    await flush();
    jobs.length = 0;
    fireEvent.change(screen.getByLabelText("Rules"), { target: { value: "Custom" } });
    await flush();
    return view;
  };

  it("under the Custom filter prices with today's rules when they are Custom too", async () => {
    const view = await customRounds({ blackjackPayout: "6:5" });
    expect(jobs.at(-1).rules).toEqual(view.gameState.settings);
    await reply();
    expect(list()).toEqual(lines(view.gameState.settings));
    expect(list()[0]).toContain("≈");
  });

  it("under the Custom filter shows no cost while today's rules are a preset's: not that preset's figures", async () => {
    await customRounds({});
    expect(list()).toHaveLength(4);
    expect(jobs).toEqual([]); // nothing asked, so no figure can arrive
    expect(list().join()).not.toContain("≈");
    fireEvent.change(screen.getByLabelText("Rules"), { target: { value: "Vegas" } }); // and back: priced again
    await flush();
    await reply();
    expect(list()[0]).toContain("≈");
  });
});

// Round 1 (#250): best moves whose average returns are the same to the cent are all marked, and only Split reads as approximate.
describe("equal average returns and the approximate Split figure (#250)", () => {
  const WIN = { double: 0.11, split: 0.296, stand: 0.22, hit: 0.33, triple: 0.05 };
  const ALL = { dealerBust: 0.2, double: -0.9, split: -0.9, surrender: -0.5, stand: -0.9, hit: -0.9, win: WIN };
  const view = (state, answer) => oddsView(state, { credits: 1000, busy: false }, answer);
  const best = (state, answer) => view(state, answer).list.filter((f) => f.best).map((f) => f.move);

  it.each([
    ["Hit and Surrender both read −50¢ a dollar", { hit: -0.4951, surrender: -0.5 }, ["surrender", "hit"]],
    ["three read the same", { hit: -0.504, stand: -0.5, surrender: -0.5 }, ["surrender", "stand", "hit"]],
    ["a cent apart is not the same", { hit: -0.494, surrender: -0.5 }, ["hit"]],
    ["only the best group, never an equal pair below it", { hit: 0.1, stand: -0.9, double: -0.9 }, ["hit"]],
  ])("on your turn, %s", (_, moves, marked) => {
    expect(best(dealt(["7", "10", "8", "9"], { surrender: "late" }), { ...ALL, ...moves })).toEqual(marked);
  });

  it("Split is marked when its cents equal the top's, and no other move is approximate", () => {
    const state = dealt(["8", "6", "8", "9"], { surrender: "late" });
    const { list } = view(state, { ...ALL, split: 0.296, hit: 0.3 });
    expect(list.filter((f) => f.best).map((f) => [f.move, f.text])).toEqual([["split", "30%"], ["hit", "33%"]]);
    expect(list.filter((f) => f.approx).map((f) => f.move)).toEqual(["split"]);
  });

  it("nothing is marked while Split is still to come", () => {
    const state = dealt(["8", "6", "8", "9"], { surrender: "late" });
    expect(best(state, { dealerBust: 0.4, double: -0.5, surrender: -0.5, stand: -0.5, hit: -0.5, win: WIN })).toEqual([]);
  });

  it.each([
    ["is approximate when Split is the best move", { split: 0.3 }, true],
    ["is exact when another move is best", { split: -0.95 }, undefined],
  ])("early surrender: the figure for playing on %s", (_, moves, approx) => {
    const state = dealt(["8", "10", "8", "7"], { surrender: "early" });
    expect(view(state, { ...ALL, natural: 0, ...moves }).list.find((f) => f.move === "decline").approx).toBe(approx);
  });

  // surrender against what playing on is worth: (1 - natural) * top - natural
  it.each([
    [-0.496, ["surrender", "decline"]],
    [-0.504, ["surrender", "decline"]],
    [-0.494, ["decline"]],
    [-0.506, ["surrender"]],
  ])("early surrender against No thanks worth %s", (on, marked) => {
    const state = dealt(["10", "10", "6", "7"], { surrender: "early" });
    expect(state.phase).toBe(GamePhases.OFFERS);
    expect(best(state, { ...ALL, natural: 0, double: -2, stand: on, hit: -2, surrender: -0.5 })).toEqual(marked);
  });

  it("playing on wins only when the dealer turns out to have no blackjack", () => {
    const state = dealt(["10", "10", "6", "7"], { surrender: "early" });
    expect(view(state, { ...ALL, natural: 0.25, stand: -0.4 }).list.find((f) => f.move === "decline").text).toBe("17%"); // 0.75 x 22%
  });

  it.each([
    [1.004, 1, ["evenMoney", "decline"]],
    [0.996, 1, ["evenMoney", "decline"]],
    [1, 1.04, ["decline"]],
    [1, 0.96, ["evenMoney"]],
  ])("even money %s against No thanks %s", (evenMoney, declineEvenMoney, marked) => {
    const state = dealt(["A", "A", "K", "7"], { blackjackPaysImmediately: false });
    expect(best(state, { dealerBust: 0.2, insurance: 0, evenMoney, declineEvenMoney, win: { evenMoney: 1, declineEvenMoney: 0.69 } })).toEqual(marked);
  });

  // Insurance alone has no other figure to compare with: it is marked when worth taking (level or better, to the cent per $1).
  it.each([
    [0.004, ["insurance"]],
    [-0.004, ["insurance"]],
    [0.006, ["insurance"]],
    [-0.006, []],
  ])("insurance worth %s", (insurance, marked) => {
    expect(best(dealt(["10", "A", "6", "7"]), { dealerBust: 0.2, insurance, win: { insurance: 0.33 } })).toEqual(marked);
  });

  const TIED = { dealerBust: 0.4, double: 0.3, split: 0.3, surrender: -0.5, stand: 0.3, hit: -0.9, win: { double: 0.41, split: 0.42, stand: 0.43, hit: 0.2 } };
  const stored = (state, result) => [{ type: "ODDS_ASKED", request: oddsRequest(state) }, { type: "ODDS_ANSWER", request: oddsRequest(state), result }].reduce(gameReducer, state);
  const bold = (container) => [...container.querySelectorAll(".key.odds small.best")].map((e) => e.closest(".key").querySelector("span").textContent);
  const ringed = (container) => [...container.querySelectorAll(".key.rec")].map((k) => k.querySelector("span").textContent);

  it("on screen: every tied key is bold, and Split reads \"about\" on the key and the tip line", async () => {
    const state = dealt(["8", "6", "8", "9"], { surrender: "late" });
    const { container } = await shown(state, stored(state, TIED));
    expect(bold(container)).toEqual(["Double", "Split", "Stand"]);
    expect([...tip(container).querySelectorAll(".tip-figs .best")].map((e) => e.textContent)).toEqual(["Double 41% to win", "Split ≈about 42% to win", "Stand 43% to win"]);
    expect(screen.getByRole("button", { name: /^Split ?about ?42% ?to win$/ })).toBe(key(container, "Split")); // jsdom drops the inline spaces; e2e reads the real name
    for (const scope of [key(container, "Split"), tip(container)]) {
      const sign = [...scope.querySelectorAll("[aria-hidden]")].find((e) => e.textContent === "≈");
      expect(sign.nextSibling.className).toBe("sr-only");
      expect(sign.nextSibling.textContent).toBe("about ");
    }
  });

  it("on screen with Coach: no key is bold, and Coach marks its one move", async () => {
    const state = dealt(["8", "6", "8", "9"], { surrender: "late", strategyHelp: "coach" });
    const { container } = await shown(state, stored(state, TIED));
    expect(bold(container)).toEqual([]);
    expect(tip(container).querySelector(".tip-figs .best")).toBeNull();
    expect(ringed(container)).toEqual(["Split"]);
  });
});
