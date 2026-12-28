// Show odds on screen (#15, criteria 16, 5 and 12): the setting, the dock's figures, the tip line and the missed cells' cost. The worker
// is a fake that records what it is asked and answers, when a test says so, with the worker's own code (utils/odds/analysis.js).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { screen, fireEvent, act, render, waitFor } from "@testing-library/react";
import GameBoard from "../components/GameBoard/GameBoard";
import Dock from "../components/Dock/Dock";
import TipLine from "../components/TipLine/TipLine";
import Settings from "../pages/Settings";
import Stats from "../pages/Stats/Stats";
import { renderUI, finishAnimations } from "./testUtils";
import { gameReducer, initialGameState } from "../utils/gameReducer";
import { RULE_PRESETS } from "../utils/rulePresets";
import { GamePhases } from "../utils/constants/gamePhases";
import { analyse } from "../utils/odds/analysis";
import { handOdds, composition } from "../utils/odds/odds";
import { missCost } from "../utils/odds/cost";
import { centsText, oddsView } from "../utils/odds/view";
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
  s = run(s, { type: "SET_SETTING", values: { ...RULE_PRESETS.Vegas, showOdds: true, handSpots: bets.length, ...rules } });
  s = run(s, ...bets.map((amount, spot) => ({ type: "ADD_BET", amount, spot })), { type: "DEAL" });
  s = confirmBets(s);
  return { ...run(s, { type: "DEAL_DONE" }), seenIds: ["x"] };
}
const me = { userName: "tester", credits: 1000 };
const board = (game) => renderUI(<GameBoard />, { game, player: { player: me } });
const key = (container, label) => [...container.querySelectorAll(".dock .key")].find((k) => k.querySelector("span").textContent === label);
const figure = (container, label) => key(container, label).querySelector("small")?.textContent;
const tip = (container) => container.querySelector(".tip-line");
const expected = (state, move) => centsText(handOdds(state.hands[state.selectedHandIndex], state.dealer.cards[0], composition(6, state.seenValues), state.settings)[move]);

describe("Show odds off and on (criterion 5)", () => {
  it.each([
    [false, "off", "tip-line"],
    [true, "off", "tip-line on odds"],
    [false, "coach", "tip-line on"],
    [true, "coach", "tip-line on odds"],
    [true, "check", "tip-line on odds"],
    [false, "check", "tip-line on"],
  ])("odds %s, help %s: the tip line is '%s' before the answer", (showOdds, strategyHelp, classes) => {
    const { container } = board(dealt(["10", "6", "4", "9"], { showOdds, strategyHelp }));
    expect(tip(container).className).toBe(classes);
    expect(container.querySelector(".board").classList.contains("tips")).toBe(classes !== "tip-line");
    expect(container.querySelectorAll(".key.odds").length > 0).toBe(showOdds);
    expect(jobs.length > 0).toBe(showOdds);
    if (classes === "tip-line") expect(tip(container).childNodes).toHaveLength(0);
  });
});

describe("figures on your turn (criterion 16)", () => {
  it("keeps the place with a hidden dot until the answer, then shows each legal move's figure, the best bold, and the dealer's bust chance", async () => {
    const state = dealt(["10", "6", "4", "9"]);
    const { container } = board(state);
    expect(worker.options).toEqual({ type: "module" });
    expect(worker.url).toMatch(/analysis\.worker\.js/);
    const dots = [...container.querySelectorAll(".key.odds small")];
    expect(dots.map((d) => [d.textContent, d.getAttribute("aria-hidden")])).toEqual(dots.map(() => ["·", "true"]));
    expect(dots).toHaveLength(5); // Double, Split, Surrender, Stay, Hit
    expect(screen.getByRole("button", { name: "Hit" })).toBeTruthy();
    expect(tip(container).querySelector(".tip-bust")).toBeNull();
    expect(tip(container).querySelector(".tip-figs")).toBeNull();

    await reply();
    for (const [label, move] of [["Double", "double"], ["Surrender", "surrender"], ["Stay", "stand"], ["Hit", "hit"]]) expect(figure(container, label)).toBe(expected(state, move));
    expect(figure(container, "Split")).toBe("·"); // not a pair: the place only
    expect(container.querySelector(".key.odds small.best").closest(".key").querySelector("span").textContent).toBe("Stay");
    expect(container.querySelectorAll(".key.odds small.best")).toHaveLength(1);
    expect(screen.getByRole("button", { name: new RegExp(`^Stay ?\\${expected(state, "stand")}$`) })).toBeTruthy(); // part of the key's name
    expect(tip(container).querySelector(".tip-bust").textContent).toMatch(/^Dealer busts \d+%$/);
    expect(tip(container).querySelector(".tip-figs").textContent).toBe(
      `Double ${expected(state, "double")} · Surrender ${expected(state, "surrender")} · Stay ${expected(state, "stand")} · Hit ${expected(state, "hit")}`);
    expect(tip(container).querySelector(".tip-figs .best").textContent).toBe(`Stay ${expected(state, "stand")}`);
    expect(tip(container).classList.contains("figs")).toBe(true);
  });

  it("marks the best only once Split, which comes second, has arrived", async () => {
    const state = dealt(["8", "6", "8", "9"]);
    const { container } = board(state);
    const job = jobs.at(-1);
    const messages = [];
    analyse(job, (m) => messages.push(m));
    act(() => worker.onmessage({ data: messages[0] }));
    expect(figure(container, "Split")).toBe("·");
    expect(container.querySelector(".key.odds small.best")).toBeNull();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    act(() => worker.onmessage({ data: messages[1] }));
    expect(figure(container, "Split")).toBe(`≈about ${expected(state, "split")}`); // approximate (#250): "≈" on show, "about" read out
    expect(figure(container, "Stay")).toBe(expected(state, "stand")); // the first message's figures stay
    expect(container.querySelector(".key.odds small.best").closest(".key").querySelector("span").textContent).toBe("Split");
  });

  it("never shows an earlier hand's late answer", async () => {
    const view = board(dealt(["10", "6", "4", "9"]));
    const first = jobs.at(-1);
    const next = dealt(["10", "6", "9", "7"]);
    Object.assign(view.gameState, next);
    view.rerender(<GameBoard />);
    const landed = () => waitFor(() => { finishAnimations(); expect(view.container.querySelector(".board.busy")).toBeNull(); }, { timeout: 4000 }); // the new cards land
    await landed();
    expect(jobs.at(-1).id).toBeGreaterThan(first.id);
    await reply(first);
    expect(figure(view.container, "Stay")).toBe("·");
    await reply();
    expect(figure(view.container, "Stay")).toBe(expected(next, "stand"));
    await reply(first);
    expect(figure(view.container, "Stay")).toBe(expected(next, "stand"));
  });

  it("signed out, shows only the moves that cost nothing more", async () => {
    const { container } = renderUI(<GameBoard />, { game: dealt(["10", "6", "4", "9"]), player: { player: null } });
    await reply();
    expect(figure(container, "Double")).toBe("·");
    expect(figure(container, "Stay")).not.toBe("·");
  });

  it("shows nothing but the places while the dealer plays, and no place without Show odds", () => {
    const state = dealt(["10", "6", "4", "9"]);
    const { container } = board({ ...state, phase: GamePhases.DEALER_TURN });
    expect(jobs).toEqual([]);
    expect([...container.querySelectorAll(".key.odds small")].every((s) => s.textContent === "·")).toBe(true);
    expect(tip(container).textContent).toBe("");
  });

  it("while a card is flying shows no figure, even with the answer in", () => {
    const state = dealt(["10", "6", "4", "9"]);
    expect(oddsView(state, { credits: 1000, busy: true }, { dealerBust: 0.4, stand: 0 })).toBeNull();
    const { container } = renderUI(<Dock busy figures={undefined} />, { game: state, player: { player: me } });
    expect([...container.querySelectorAll(".key.odds small")].map((s) => s.textContent)).toEqual(["·", "·", "·", "·", "·"]);
  });

  it("with several spots asks about the hand whose turn it is, and after a split about each half", async () => {
    let state = dealt(["8", "10", "6", "8", "7", "9", "3", "10"], {}, [10, 10]);
    const view = board(state);
    expect(jobs.at(-1).hand.cards.map((c) => c.value)).toEqual([8, 8]);
    await reply();
    expect(figure(view.container, "Split")).toBe(`≈about ${expected(state, "split")}`);
    const show = (next) => { state = next; Object.assign(view.gameState, next); view.rerender(<GameBoard />); return waitFor(() => { finishAnimations(); expect(view.container.querySelector(".board.busy")).toBeNull(); }, { timeout: 4000 }); };
    await show({ ...confirmBets(run(state, { type: "SPLIT", handIdx: 0 })), seenIds: ["x"] });
    expect(jobs.at(-1).hand).toMatchObject({ isSplit: true, baseStake: 10 });
    await reply();
    expect(figure(view.container, "Hit")).toBe(expected(state, "hit"));
    await show(confirmBets(run(state, { type: "STAND", handIdx: 0 })));
    expect(figure(view.container, "Hit")).toBe("·"); // the split-off hand waits for its card
    const asked = jobs.length;
    await show(run(state, { type: "DEAL_SPLIT_CARD" }));
    expect(jobs).toHaveLength(asked + 1);
    expect(jobs.at(-1).hand).toMatchObject({ isSplit: true, baseStake: 0 });
    await reply();
    expect(figure(view.container, "Hit")).toBe(expected(state, "hit"));
    await show(run(state, { type: "STAND", handIdx: 1 }));
    expect(state.selectedHandIndex).toBe(2);
    expect(jobs.at(-1).hand).toMatchObject({ cards: [{ value: 10 }, { value: 7 }] });
    expect(jobs.at(-1).hand.isSplit).toBeFalsy();
    await reply();
    expect(figure(view.container, "Stay")).toBe(expected(state, "stand"));
  });
});

describe("figures at the offers (criterion 16)", () => {
  const offers = (container, label) => [...container.querySelectorAll(".dock .key.offer")].find((k) => k.querySelector("span").textContent.startsWith(label));

  it("insurance: what it is worth per $1 of the bet", async () => {
    const { container } = board(dealt(["10", "A", "6", "7"]));
    expect(jobs.at(-1).type).toBe("offers");
    await reply();
    expect(offers(container, "Insurance").querySelector("small").textContent).toBe("−4¢"); // 95 tens of 309: (3 x 95/309 - 1) / 2
    expect(tip(container).querySelector(".tip-bust").textContent).toBe("Dealer busts 14%"); // ace up, the dealer hits soft 17, before the peek
  });

  it("even money: +100¢, not marked, as playing on is worth more", async () => {
    const { container } = board(dealt(["A", "A", "K", "7"], { blackjackPaysImmediately: false }));
    await reply();
    const small = offers(container, "Even money").querySelector("small");
    expect(small.textContent).toBe("+100¢");
    expect(small.classList.contains("best")).toBe(false);
    expect(tip(container).querySelector(".tip-figs").textContent).toBe("Even money +100¢ · No thanks +104¢");
  });

  it("insurance and early surrender together: No thanks says what playing on is worth, against Surrender", async () => {
    const { container } = board(dealt(["10", "A", "6", "7"], { surrender: "early" }));
    await reply();
    expect(offers(container, "Surrender").querySelector(".best").textContent).toBe("−50¢");
    expect(screen.getByRole("button", { name: /^No thanks/ }).querySelector("small").textContent).toMatch(/^Play on −\d+¢$/);
  });

  it("early surrender on a hand worth playing: No thanks is bold, not Surrender", async () => {
    const { container } = board(dealt(["2", "10", "3", "7"], { surrender: "early" }));
    await reply();
    expect(offers(container, "Surrender").querySelector(".best")).toBeNull();
    expect(screen.getByRole("button", { name: /^No thanks/ }).querySelector("small.best").textContent).toMatch(/^−\d+¢$/);
  });

  // Criterion 16: every legal button shows a figure. Known gap when written (phase 5 review): the key shows only "$5 back".
  it("early surrender: the key shows −50¢", async () => {
    const { container } = board(dealt(["10", "10", "6", "7"], { surrender: "early" }));
    await reply();
    expect(offers(container, "Surrender").textContent).toContain("−50¢");
  });
});

describe("the tip line's figures", () => {
  const list = [{ move: "stand", label: "Stay", text: "−16¢", best: false }, { move: "hit", label: "Hit", text: "+2¢", best: true }];

  it("lists them after the words and the bust chance, the best marked", () => {
    const { container } = render(<TipLine tip={{ text: "Hit · hard 9 vs 2", why: "Because.", key: "1", rec: [] }} odds={{ bust: "Dealer busts 35%", list }} />);
    expect(container.querySelector(".tip-line").className).toBe("tip-line on odds figs");
    expect(container.querySelector(".tip-words").textContent).toBe("Hit · hard 9 vs 2why this moveDealer busts 35%Stay −16¢ · Hit +2¢");
    expect(container.querySelector(".tip-text").className).toBe("tip-text said"); // hidden from sight at 320 px only (TipLine.css)
    expect(container.querySelector(".tip-figs .best").textContent).toBe("Hit +2¢");
  });

  it("a Check miss is never the hidden kind, and no figures means no figs class", () => {
    const { container } = render(<TipLine tip={{ text: "Basic strategy: Stand · 16 vs 10", rec: [] }} odds={{ bust: "", list: [] }} />);
    expect(container.querySelector(".tip-line").className).toBe("tip-line on odds");
    expect(container.querySelector(".tip-text").className).toBe("tip-text");
    expect(container.querySelector(".tip-bust")).toBeNull();
    expect(container.querySelector(".tip-figs")).toBeNull();
  });

  it("is still the empty slot when both help and odds are off", () => {
    const { container } = render(<TipLine tip={null} odds={null} />);
    expect(container.innerHTML).toBe('<div class="tip-line"></div>');
  });
});

describe("Settings > Gameplay: Show odds", () => {
  const open = () => {
    const view = renderUI(<Settings />, { path: "/settings#play", game: { phase: GamePhases.PRE_DEAL }, player: { player: { ...me, email: "t@example.com", firstName: "T", lastName: "E" } } });
    return view;
  };

  it("is off by default, saves only that key, and asks for no new shoe even mid-round", async () => {
    const view = renderUI(<Settings />, { path: "/settings#play", game: { phase: GamePhases.PLAYER_TURN } });
    const toggle = screen.getByRole("switch", { name: /^Show odds/ });
    expect(toggle.checked).toBe(false);
    // the "i" text, then the line that says what the chosen state does (#252)
    const described = () => toggle.getAttribute("aria-describedby").split(" ").map((id) => document.getElementById(id).textContent);
    expect(described()).toEqual(["Each move's chance of winning", "No figures on the moves."]);
    fireEvent.click(toggle);
    expect(described()).toEqual(["Each move's chance of winning", "Each move shows its chance of winning."]);
    expect(document.getElementById("nt-showOdds").className).toBe("note");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save changes" })); });
    expect(view.gameActions.changeSettings).toHaveBeenCalledWith({ showOdds: true });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("does not count as a table rule", () => {
    open();
    const rules = () => screen.getByRole("button", { name: /^Table rules/ }).textContent;
    const before = rules();
    fireEvent.click(screen.getByRole("switch", { name: /^Show odds/ }));
    expect(rules()).toBe(before);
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
    return cents > 0 ? ` · ≈ −${cents}¢ each` : "";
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
    expect(list()[0]).toMatch(/≈ −\d+¢ each$/);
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
});

// Round 1 (#250): best moves whose figures read the same are all marked, and only Split reads as approximate.
describe("equal shown figures and the approximate Split figure (#250)", () => {
  const ALL = { dealerBust: 0.2, double: -0.9, split: -0.9, surrender: -0.5, stand: -0.9, hit: -0.9 };
  const view = (state, answer) => oddsView(state, { credits: 1000, busy: false }, answer);
  const best = (state, answer) => view(state, answer).list.filter((f) => f.best).map((f) => f.move);
  const answerWith = (result) => act(async () => { worker.onmessage({ data: { id: jobs.at(-1).id, result } }); });

  it.each([
    ["Hit and Surrender both read −50¢", { hit: -0.4951, surrender: -0.5 }, ["surrender", "hit"]],
    ["three read the same", { hit: -0.504, stand: -0.5, surrender: -0.5 }, ["surrender", "stand", "hit"]],
    ["a cent apart is not the same", { hit: -0.494, surrender: -0.5 }, ["hit"]],
    ["only the best group, never an equal pair below it", { hit: 0.1, stand: -0.9, double: -0.9 }, ["hit"]],
  ])("on your turn, %s", (_, moves, marked) => {
    expect(best(dealt(["7", "10", "8", "9"], { surrender: "late" }), { ...ALL, ...moves })).toEqual(marked);
  });

  it("Split is marked when its cents equal the top's, and no other move is approximate", () => {
    const state = dealt(["8", "6", "8", "9"], { surrender: "late" });
    const { list } = view(state, { ...ALL, split: 0.296, hit: 0.3 });
    expect(list.filter((f) => f.best).map((f) => [f.move, f.text])).toEqual([["split", "+30¢"], ["hit", "+30¢"]]);
    expect(list.filter((f) => f.approx).map((f) => f.move)).toEqual(["split"]);
  });

  it("nothing is marked while Split is still to come", () => {
    const state = dealt(["8", "6", "8", "9"], { surrender: "late" });
    expect(best(state, { dealerBust: 0.4, double: -0.5, surrender: -0.5, stand: -0.5, hit: -0.5 })).toEqual([]);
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
    expect(best(state, { dealerBust: 0.2, natural: 0, double: -2, stand: on, hit: -2, surrender: -0.5 })).toEqual(marked);
  });

  it.each([
    [1.004, 1, ["evenMoney", "decline"]],
    [0.996, 1, ["evenMoney", "decline"]],
    [1, 1.04, ["decline"]],
    [1, 0.96, ["evenMoney"]],
  ])("even money %s against No thanks %s", (evenMoney, declineEvenMoney, marked) => {
    const state = dealt(["A", "A", "K", "7"], { blackjackPaysImmediately: false });
    expect(best(state, { dealerBust: 0.2, insurance: 0, evenMoney, declineEvenMoney })).toEqual(marked);
  });

  it.each([
    [0.004, ["insurance", "decline"]],
    [-0.004, ["insurance", "decline"]],
    [0.006, ["insurance"]],
    [-0.006, ["decline"]],
  ])("insurance worth %s against No thanks", (insurance, marked) => {
    expect(best(dealt(["10", "A", "6", "7"]), { dealerBust: 0.2, insurance })).toEqual(marked);
  });

  it("on screen: every tied key is bold, Coach's ring stays on its one move, and Split reads \"about\" on the key and the tip line", async () => {
    const state = dealt(["8", "6", "8", "9"], { surrender: "late", strategyHelp: "coach" });
    const { container } = board(state);
    await answerWith({ dealerBust: 0.4, double: 0.3, split: 0.3, surrender: -0.5, stand: 0.3, hit: -0.9 });
    const bold = [...container.querySelectorAll(".key.odds small.best")].map((e) => e.closest(".key").querySelector("span").textContent);
    expect(bold).toEqual(["Double", "Split", "Stay"]);
    expect([...container.querySelectorAll(".key.rec")].map((k) => k.querySelector("span").textContent)).toEqual(["Split"]);
    expect([...tip(container).querySelectorAll(".tip-figs .best")].map((e) => e.textContent)).toEqual(["Double +30¢", "Split ≈about +30¢", "Stay +30¢"]);

    expect(screen.getByRole("button", { name: /^Split ?about ?\+30¢$/ })).toBe(key(container, "Split")); // jsdom drops the inline spaces; e2e reads the real name
    for (const scope of [key(container, "Split"), tip(container)]) {
      const sign = [...scope.querySelectorAll("[aria-hidden]")].find((e) => e.textContent === "≈");
      expect(sign.nextSibling.className).toBe("sr-only");
      expect(sign.nextSibling.textContent).toBe("about ");
    }
    expect(container.querySelectorAll(".dock .sr-only, .tip-figs .sr-only")).toHaveLength(2); // Split only
  });
});
