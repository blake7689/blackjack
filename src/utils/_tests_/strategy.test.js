// recommend, deviations, offers, grading and explain (#3 phase 1; criteria 2 and 3, and the pure logic behind 6 and 7).
import { describe, it, expect } from "vitest";
import { handActions } from "../blackjackLogic";
import { RULE_PRESETS } from "../rulePresets";
import { recommend, recommendOffer, recommendDecision, gradeDecision, blockedChoice, STRATEGIES } from "../strategy/recommend";
import { explain } from "../strategy/explain";
import { appliesTo, DEVIATIONS } from "../strategy/deviations";
import { initialGameState } from "../gameReducer";

const basic = STRATEGIES.basic;
const counting = STRATEGIES["basic-dev"];
const vegas = { ...initialGameState.settings, ...RULE_PRESETS.Vegas };
const card = (rank) => ({ rank, value: rank === "ace" || rank === "A" ? 11 : Number(rank) || 10 });
const cards = (ranks) => ranks.split(" ").map(card);

// A hand asked about as the table would: legal = handActions for the settings (handCount = hands of its spot).
function ask(ranks, up, { strategy = basic, settings = vegas, tc = 0, handCount = 1, credits = Infinity, ...more } = {}) {
  const hand = { cards: cards(ranks), bet: 10, ...more };
  const dealer = { cards: [card(up)] };
  return recommend(hand, card(up), handActions(hand, dealer, handCount, credits, settings), strategy, tc, settings);
}
const action = (...args) => ask(...args).action;

describe("fallbacks when a chart move is not legal", () => {
  const rules = (patch) => ({ settings: { ...vegas, ...patch } });

  it("D becomes Hit: hard 9 with doubleOn 10-11, after a split without DAS, three cards, no credits", () => {
    expect(action("4 5", "6")).toBe("double");
    expect(action("4 5", "6", rules({ doubleOn: "10-11" }))).toBe("hit");
    expect(action("6 4", "6", rules({ doubleOn: "10-11" }))).toBe("double");
    expect(action("6 5", "6", { isSplit: true, ...rules({ doubleAfterSplit: false }) })).toBe("hit");
    expect(action("6 5", "6", { isSplit: true })).toBe("double");
    expect(action("2 3 6", "6")).toBe("hit");
    expect(action("6 5", "6", { credits: 5 })).toBe("hit");
  });

  it("Ds becomes Stand", () => {
    expect(action("A 7", "6")).toBe("double");
    expect(action("A 2 5", "6")).toBe("stand");
    expect(action("A 7", "6", rules({ doubleOn: "9-11" }))).toBe("stand");
  });

  it("Ph becomes Hit without DAS", () => {
    expect(action("2 2", "2")).toBe("split");
    expect(action("2 2", "2", rules({ doubleAfterSplit: false }))).toBe("hit");
  });

  // Published single-deck charts (bj_1d_s17 / bj_1d_h17 .gif): Pd = split if DAS else double, Ps = else stand, Ph = else hit.
  it("without DAS the single-deck split cells fall back to their other move", () => {
    const das = (on) => ({ settings: { ...vegas, deckCount: 1, doubleAfterSplit: on } });
    for (const up of ["5", "6"]) expect([action("4 4", up, das(true)), action("4 4", up, das(false))]).toEqual(["split", "double"]);
    expect([action("4 4", "4", das(true)), action("4 4", "4", das(false))]).toEqual(["split", "hit"]);
    expect([action("9 9", "ace", das(true)), action("9 9", "ace", das(false))]).toEqual(["split", "stand"]);
  });

  it("two decks, H17: 8,8 against an ace is surrendered only without DAS", () => {
    const das = (on) => ({ settings: { ...vegas, deckCount: 2, doubleAfterSplit: on } });
    expect([action("8 8", "ace", das(true)), action("8 8", "ace", das(false))]).toEqual(["split", "surrender"]);
  });

  it("a custom chart may hold a split letter on a hand that cannot split: it hits", () => {
    const all = (code) => ({ strategy: { id: "c", chart: code.repeat(340), deviations: false } });
    expect(action("10 6", "10", all("P"))).toBe("hit");
    expect(action("10 4 2", "10", all("q"))).toBe("hit");
  });

  it("surrender falls back when off, or not offered on this hand", () => {
    expect(action("10 6", "10")).toBe("surrender");
    expect(action("10 6", "10", rules({ surrender: "none" }))).toBe("hit");
    expect(action("10 4 2", "10")).toBe("hit");
    expect(action("10 6", "10", { isSplit: true })).toBe("hit");
    expect(action("10 7", "A")).toBe("surrender"); // Rs
    expect(action("10 7", "A", rules({ surrender: "none" }))).toBe("stand");
    expect(action("8 8", "A")).toBe("surrender"); // Rp
    expect(action("8 8", "A", rules({ surrender: "none" }))).toBe("split");
    expect(action("10 6", "A", rules({ surrender: "earlyNoAce", dealerHoleBehaviour: "drawAfter" }))).toBe("hit");
  });

  it("a pair past maxSplitHands (of its spot) is played by its total", () => {
    const noSurrender = rules({ surrender: "none", maxSplitHands: 3 });
    expect(action("8 8", "10", { ...noSurrender, handCount: 2 })).toBe("split");
    expect(action("8 8", "10", { ...noSurrender, handCount: 3 })).toBe("hit"); // hard 16
    expect(action("A A", "6", { ...noSurrender, handCount: 3 })).toBe("hit"); // soft 12
    expect(action("2 2", "5", { ...noSurrender, handCount: 3 })).toBe("hit"); // hard 4
    expect(action("10 10", "5", { ...noSurrender, handCount: 3 })).toBe("stand");
    expect(action("8 8", "10", { ...rules({ surrender: "none", maxSplitHands: 0 }), handCount: 9 })).toBe("split");
  });

  it("hard and soft 21 stand, and split aces that may not be hit stand", () => {
    expect(action("7 7 7", "10")).toBe("stand");
    expect(action("A 5 5", "10")).toBe("stand");
    expect(action("A 5", "6", { isSplit: true, cards: [card("ace"), card("5")] })).toBe("stand");
  });
});

describe("custom 340-letter charts", () => {
  const custom = (index, code, fill = "S") => ({ id: "c", chart: Array.from({ length: 340 }, (_, i) => (i === index ? code : fill)).join(""), deviations: false });

  // [hand, up card, row, column]: rows hard 5-20 (0-15), soft 13-20 (16-23), pairs 2-10 then A (24-33); columns 2-10 then A.
  it.each([
    ["2 3", "2", 0, 0], ["10 6", "10", 11, 8], ["10 9", "ace", 14, 9], ["A 2", "2", 16, 0], ["A 9", "ace", 23, 9],
    ["2 2", "2", 24, 0], ["9 9", "ace", 31, 9], ["king queen", "7", 32, 5], ["A A", "ace", 33, 9], ["A A", "2", 33, 0],
  ])("%s against %s reads row %i, column %i", (ranks, up, row, column) => {
    const hit = custom(row * 10 + column, "H");
    expect(action(ranks, up, { strategy: hit })).toBe("hit");
    expect(action(ranks, up, { strategy: custom((row * 10 + column + 1) % 340, "H") })).toBe("stand");
  });

  it("ignores the table's rules for the chart, not for what is legal", () => {
    expect(action("10 6", "10", { strategy: custom(0, "S", "R") })).toBe("surrender");
    expect(action("10 6", "10", { strategy: custom(0, "S", "D"), settings: { ...vegas, doubleOn: "10-11" } })).toBe("hit");
  });
});

describe("count deviations", () => {
  // Every index, at it and one short of it. Surrender off here, so the plays behind the Fab 4 show through.
  const noSurrender = { ...vegas, surrender: "none" };
  const s17 = { ...noSurrender, dealerHitsSoft17: false }; // 11 vs A, soft 17 rules: the chart hits
  it.each([
    // hand, up, index, at or above, below, settings
    ["10 6", "10", 1, "stand", "hit"], ["10 5", "10", 4, "stand", "hit"], ["10 10", "5", 5, "split", "stand"], ["10 10", "6", 4, "split", "stand"],
    ["6 4", "10", 4, "double", "hit"], ["10 2", "3", 2, "stand", "hit"], ["10 2", "2", 3, "stand", "hit"], ["6 5", "ace", 1, "double", "hit", s17],
    ["4 5", "2", 1, "double", "hit"], ["6 4", "ace", 4, "double", "hit", s17], ["4 5", "7", 3, "double", "hit"], ["10 6", "9", 5, "stand", "hit"],
    // the "below" indexes: the chart's stand holds at the index and above, hit under it
    ["10 3", "2", -1, "stand", "hit"], ["10 2", "4", 0, "stand", "hit"], ["10 2", "5", -2, "stand", "hit"], ["10 2", "6", -1, "stand", "hit", s17],
    ["10 3", "3", -2, "stand", "hit"],
  ])("%s against %s turns at TC %i", (ranks, up, index, atOrAbove, under, settings = noSurrender) => {
    const at = (tc) => action(ranks, up, { strategy: counting, settings, tc });
    expect(at(index)).toBe(atOrAbove);
    expect(at(index - 1)).toBe(under);
    expect(at(index + 6)).toBe(atOrAbove);
    expect(at(index - 6)).toBe(under);
  });

  it("criterion 3: 16 vs 10 stands at +4 and hits at 0 when surrender is not legal", () => {
    expect(action("10 4 2", "10", { strategy: counting, tc: 4 })).toBe("stand");
    expect(action("10 4 2", "10", { strategy: counting, tc: 0 })).toBe("hit");
    expect(action("10 6", "10", { strategy: counting, tc: 4, settings: noSurrender })).toBe("stand");
  });

  it("a legal surrender beats the 16 vs 10 stand, at any count", () => {
    for (const tc of [-5, 0, 1, 4, 9]) expect(action("10 6", "10", { strategy: counting, tc })).toBe("surrender");
  });

  it("leaves a double out where a dealer blackjack would take the added stake", () => {
    const enhc = { ...s17, dealerHoleBehaviour: "drawAfter", noHoleCardLoss: "all" };
    for (const tc of [1, 4, 20]) {
      expect(action("6 5", "ace", { strategy: counting, settings: enhc, tc })).toBe("hit");
      expect(action("6 4", "10", { strategy: counting, settings: enhc, tc })).toBe("hit");
    }
    expect(action("6 4", "10", { strategy: counting, settings: { ...enhc, noHoleCardLoss: "original" }, tc: 4 })).toBe("double");
    expect(action("4 5", "2", { strategy: counting, settings: enhc, tc: 1 })).toBe("double"); // no dealer blackjack behind a 2
  });

  it("leaves the ace and 12 vs 6 indexes out when the dealer hits soft 17", () => {
    expect(action("6 4", "ace", { strategy: counting, settings: noSurrender, tc: 9 })).toBe("hit");
    expect(action("10 2", "6", { strategy: counting, settings: noSurrender, tc: -9 })).toBe("stand");
  });

  it("uses a surrender index against a ten or an ace with late surrender only, against a 9 with any", () => {
    const early = { ...vegas, surrender: "early", dealerHoleBehaviour: "drawAfter" };
    expect(ask("8 6", "10", { strategy: counting, settings: early, tc: 9 }).deviation).toBeUndefined();
    expect(ask("10 5", "9", { strategy: counting, settings: early, tc: 2 }).deviation).toMatchObject({ cell: "h15v9" });
  });

  // Each gate of appliesTo on its own (which rules a published index assumes).
  const gate = (cell, move, patch) => appliesTo({ cell, action: move }, { ...vegas, dealerHitsSoft17: false, ...patch });
  const europeanAll = [{ dealerHoleBehaviour: "drawAfter", noHoleCardLoss: "all" }, { dealerHoleBehaviour: "drawEarly_NoCheck", noHoleCardLoss: "all" }];
  const nothingExtraLost = [{}, { noHoleCardLoss: "all" }, { dealerHoleBehaviour: "drawAfter", noHoleCardLoss: "original" }];

  it.each(["h11vA", "h10vA", "h15vA", "h12v6"])("the %s index needs a dealer who stands on soft 17", (cell) => {
    const move = cell === "h15vA" ? "surrender" : cell === "h12v6" ? "hit" : "double";
    expect(gate(cell, move, {})).toBe(true);
    expect(gate(cell, move, { dealerHitsSoft17: true })).toBe(false);
  });

  it("H17 leaves every other index in", () => {
    for (const d of DEVIATIONS.filter((x) => !/vA$|h12v6/.test(x.cell))) expect([d.cell, gate(d.cell, d.action, { dealerHitsSoft17: true })]).toEqual([d.cell, true]);
  });

  it.each(["h14v10", "h15v10", "h15vA"])("the %s surrender index needs late surrender", (cell) => {
    expect(gate(cell, "surrender", { surrender: "late" })).toBe(true);
    for (const surrender of ["none", "early", "earlyNoAce"]) expect(gate(cell, "surrender", { surrender })).toBe(false);
  });

  it("the 15 vs 9 surrender index holds with any surrender rule", () => {
    for (const surrender of ["late", "early", "earlyNoAce"]) expect(gate("h15v9", "surrender", { surrender })).toBe(true);
  });

  it.each([["h10v10", "double"], ["h10vA", "double"], ["h11vA", "double"], ["p10v10", "split"], ["p8vA", "split"]])(
    "the %s %s index needs a dealer blackjack that cannot take the added stake", (cell, move) => {
      for (const patch of europeanAll) expect(gate(cell, move, patch)).toBe(false);
      for (const patch of nothingExtraLost) expect(gate(cell, move, patch)).toBe(true);
    });

  it("hit, stand and insurance indexes, and doubles or splits against other cards, survive ENHC", () => {
    const [enhc] = europeanAll;
    expect(gate("h16v10", "stand", enhc)).toBe(true);
    expect(gate("h15v10", "stand", enhc)).toBe(true);
    expect(gate("p10v5", "split", enhc)).toBe(true);
    expect(gate("h9v7", "double", enhc)).toBe(true);
    expect(gate("insurance", "insurance", { ...enhc, dealerHitsSoft17: true, surrender: "none" })).toBe(true);
    expect(recommendOffer("insurance", { cards: cards("10 7") }, card("ace"), {}, counting, 3, { ...vegas, ...enhc }).action).toBe("insurance");
  });

  it("15 vs 10: the don't-surrender side of the index is for late surrender only", () => {
    expect(ask("10 5", "10", { strategy: counting, tc: -1 })).toMatchObject({ action: "hit", deviation: { below: true } });
    const early = { ...vegas, surrender: "early", dealerHoleBehaviour: "drawAfter" };
    expect(ask("10 5", "10", { strategy: counting, settings: early, tc: -1 })).toEqual({ action: "surrender", cell: "h15v10" });
  });

  it("basic strategy ignores the count", () => {
    expect(ask("10 4 2", "10", { tc: 9 })).toEqual({ action: "hit", cell: "h16v10" });
  });

  it.each([
    ["8 6", "10", 3, "surrender", "hit"], ["10 5", "9", 2, "surrender", "hit"],
  ])("Fab 4: %s against %s surrenders from TC %i", (ranks, up, index, from, under) => {
    expect(action(ranks, up, { strategy: counting, tc: index })).toBe(from);
    expect(action(ranks, up, { strategy: counting, tc: index - 1 })).toBe(under);
  });

  it("15 vs ace surrenders from +1 where the chart does not (S17)", () => {
    const settings = { ...vegas, dealerHitsSoft17: false };
    expect(action("10 5", "ace", { strategy: counting, settings, tc: 1 })).toBe("surrender");
    expect(action("10 5", "ace", { strategy: counting, settings, tc: 0 })).toBe("hit");
  });

  it("15 vs 10: late surrender is dropped under TC 0, early surrender is not", () => {
    expect(action("10 5", "10", { strategy: counting, tc: 0 })).toBe("surrender");
    expect(ask("10 5", "10", { strategy: counting, tc: -1 })).toEqual({ action: "hit", cell: "h15v10", deviation: expect.objectContaining({ tc: -1, below: true }) });
    const early = { ...vegas, surrender: "early", dealerHoleBehaviour: "drawAfter" };
    expect(action("10 5", "10", { strategy: counting, settings: early, tc: -1 })).toBe("surrender");
    expect(action("10 5", "10", { strategy: counting, tc: 4 })).toBe("surrender"); // surrender before the +4 stand
  });

  it("an unsplit pair also takes its total's deviation", () => {
    expect(action("5 5", "10", { strategy: counting, tc: 4 })).toBe("double");
    expect(ask("5 5", "10", { strategy: counting, tc: 4 }).cell).toBe("p5v10");
    expect(action("7 7", "10", { strategy: counting, tc: 3 })).toBe("surrender");
    expect(action("8 8", "10", { strategy: counting, tc: 4 })).toBe("split"); // a split pair is not a 16
  });

  it("a pair hit for want of DAS takes its total's deviation: 6,6 vs 2 stands from +3", () => {
    const settings = { ...vegas, doubleAfterSplit: false };
    expect(action("6 6", "2", { strategy: counting, settings, tc: 2 })).toBe("hit");
    expect(ask("6 6", "2", { strategy: counting, settings, tc: 3 })).toEqual({ action: "stand", cell: "p6v2", deviation: expect.objectContaining({ cell: "h12v2", tc: 3 }) });
    expect(action("6 6", "2", { strategy: counting, tc: 3 })).toBe("split"); // with DAS it is split, not a 12
  });

  it("says so only when the count changed the move", () => {
    expect(ask("10 4 2", "10", { strategy: counting, tc: 4 }).deviation).toMatchObject({ cell: "h16v10", index: 1, tc: 4 });
    expect(ask("10 4 2", "10", { strategy: counting, tc: 0 }).deviation).toBeUndefined();
    expect(ask("10 6", "10", { strategy: counting, tc: 4 }).deviation).toBeUndefined();
  });
});

describe("offers", () => {
  const offer = (name, ranks, up, { strategy = basic, tc = 0, settings = { ...vegas, surrender: "early" }, credits = Infinity } = {}) => {
    const hand = { cards: cards(ranks), bet: 10 };
    return recommendOffer(name, hand, card(up), handActions(hand, { cards: [card(up)] }, 1, credits, settings), strategy, tc, settings);
  };

  it.each(["insurance", "evenMoney"])("%s is declined by basic strategy and taken from +3 with deviations", (name) => {
    expect(offer(name, "10 6", "ace", { tc: 10 })).toEqual({ offer: name, action: "decline", cell: "insurance" });
    expect(offer(name, "10 6", "ace", { strategy: counting, tc: 0 }).action).toBe("decline");
    expect(offer(name, "10 6", "ace", { strategy: counting, tc: 2 }).action).toBe("decline");
    expect(offer(name, "10 6", "ace", { strategy: counting, tc: 3 })).toEqual({ offer: name, action: name, cell: "insurance", deviation: { cell: "insurance", index: 3, action: "insurance", tc: 3 } });
    expect(offer(name, "10 6", "ace", { strategy: counting, tc: 4 }).action).toBe(name);
  });

  it("early surrender follows the chart, and no count", () => {
    expect(offer("surrender", "10 6", "10")).toEqual({ offer: "surrender", action: "surrender", cell: "h16v10" });
    expect(offer("surrender", "3 2", "ace").action).toBe("surrender");
    expect(offer("surrender", "8 8", "ace").action).toBe("surrender");
    expect(offer("surrender", "9 9", "10").action).toBe("decline");
    expect(offer("surrender", "10 2", "10", { strategy: counting, tc: 9 }).action).toBe("decline");
  });

  it("a pair that cannot be split is offered surrender as its total", () => {
    const sevens = (credits) => offer("surrender", "6 6", "10", { credits }).action;
    expect(sevens(Infinity)).toBe("decline");
    expect(offer("surrender", "8 8", "10", { settings: { ...vegas, surrender: "early", deckCount: 1 } }).action).toBe("decline");
    expect(offer("surrender", "8 8", "10", { settings: { ...vegas, surrender: "early", deckCount: 1 }, credits: 0 }).action).toBe("surrender");
  });
});

describe("even money on a blackjack that pays 6:5 (#252)", () => {
  const six = { ...vegas, blackjackPayout: "6:5", blackjackPaysImmediately: false };
  const hand = { cards: cards("ace king"), bet: 10 };
  const chart = { id: "c", chart: "S".repeat(340), deviations: false };
  const ask = (offer, strategy, tc, settings = six) => recommendOffer(offer, hand, card("ace"), {}, strategy, tc, settings);

  it.each([-10, 0, 2, 3, 10])("is taken at a count of %i by every strategy, and says why", (tc) => {
    for (const strategy of [basic, counting, chart]) {
      expect(ask("evenMoney", strategy, tc)).toEqual({ offer: "evenMoney", action: "evenMoney", cell: "insurance", sixToFive: true });
    }
  });

  it("changes nothing at 3:2, or for insurance at 6:5", () => {
    expect(ask("evenMoney", basic, 0, { ...six, blackjackPayout: "3:2" })).toMatchObject({ action: "decline" });
    expect(ask("insurance", basic, 9)).toEqual({ offer: "insurance", action: "decline", cell: "insurance" });
    expect(ask("insurance", counting, 3).action).toBe("insurance");
  });

  it("is graded so: declining it is a miss, taking it a match", () => {
    const made = (action) => ({ phase: "offer", offer: "evenMoney", action, ranks: ["ace", "king"], up: "ace", tc: 0, legal: {} });
    expect(gradeDecision(made("evenMoney"), basic, six)).toEqual({ match: true, wanted: "evenMoney" });
    expect(gradeDecision(made("decline"), basic, six)).toEqual({ match: false, wanted: "evenMoney" });
    expect(gradeDecision(made("decline"), basic, { ...six, blackjackPayout: "3:2" })).toEqual({ match: true, wanted: "decline" });
  });
});

describe("the chart's first choice that cannot be made (blockedChoice, #252)", () => {
  const chart = (code) => ({ id: "c", chart: code.repeat(340), deviations: false });
  const none = { hit: true, double: false, split: false, surrender: false };
  const blocked = (ranks, code, legal = none, patch = {}) => blockedChoice({ cards: cards(ranks) }, card("10"), legal, chart(code), { ...vegas, ...patch });

  it.each([["D", "double"], ["d", "double"], ["P", "split"], ["R", "surrender"], ["r", "surrender"], ["q", "surrender"]])("chart letter %s names %s", (code, move) => {
    expect(blocked("10 6", code)).toBe(move);
  });

  it.each(["H", "S"])("chart letter %s is never blocked", (code) => expect(blocked("10 6", code)).toBeNull());

  it("names nothing where the choice can be made", () => {
    expect(blocked("10 6", "D", { ...none, double: true })).toBeNull();
    expect(blocked("8 8", "P", { ...none, split: true })).toBeNull();
    expect(blocked("10 6", "R", { ...none, surrender: true })).toBeNull();
  });

  it("p is a split only where doubling after a split is allowed", () => {
    expect(blocked("2 2", "p", none, { doubleAfterSplit: true })).toBe("split");
    expect(blocked("2 2", "p", none, { doubleAfterSplit: false })).toBeNull();
  });

  it("never names surrender at a table with none; q then means split", () => {
    expect(blocked("10 6", "R", none, { surrender: "none" })).toBeNull();
    expect(blocked("8 8", "q", none, { surrender: "none" })).toBe("split");
    expect(blocked("8 8", "q", { ...none, split: true }, { surrender: "none" })).toBeNull();
  });

  // vegas peeks, so early surrender against a ten is offered at the deal; once declined it is not a move the player "can't" make
  it.each(["early", "earlyNoAce"])("never names surrender after %s surrender was offered and declined; a split hand, never offered it, still does", (surrender) => {
    expect(blocked("10 6", "R", none, { surrender })).toBeNull();
    expect(blocked("10 4 2", "R", none, { surrender })).toBeNull();
    expect(blockedChoice({ cards: cards("10 6"), isSplit: true }, card("10"), none, chart("R"), { ...vegas, surrender })).toBe("surrender");
  });

  it("still names surrender where it was never offered: no peek, or an up card that gets no offer", () => {
    expect(blocked("10 4 2", "R", none, { surrender: "early", dealerHoleBehaviour: "drawAfter" })).toBe("surrender");
    expect(blockedChoice({ cards: cards("10 4 2") }, card("9"), none, chart("R"), { ...vegas, surrender: "early" })).toBe("surrender");
  });

  it("reads a pair from its pair row even when it cannot be split", () => {
    expect(blockedChoice({ cards: cards("8 8") }, card("6"), none, basic, vegas)).toBe("split");
    expect(blockedChoice({ cards: cards("5 5") }, card("6"), none, basic, vegas)).toBe("double");
  });
});

describe("grading", () => {
  const legal = { hit: true, double: true, triple: true, split: false, surrender: true };
  const decision = (patch) => ({ phase: "play", ranks: ["6", "5"], up: "6", tc: 0, legal, ...patch });

  it("a triple counts as a double; a face-down double is logged as double", () => {
    expect(gradeDecision(decision({ action: "double" }), basic, vegas)).toEqual({ match: true, wanted: "double" });
    expect(gradeDecision(decision({ action: "triple" }), basic, vegas)).toEqual({ match: true, wanted: "double" });
    expect(gradeDecision(decision({ action: "hit" }), basic, vegas)).toEqual({ match: false, wanted: "double" });
    expect(gradeDecision(decision({ action: "triple", ranks: ["10", "6"] }), basic, vegas).match).toBe(false);
  });

  it("reads picture cards and aces from the logged ranks", () => {
    expect(recommendDecision(decision({ ranks: ["king", "6"], up: "queen" }), basic, vegas)).toMatchObject({ action: "surrender", cell: "h16v10" });
    expect(recommendDecision(decision({ ranks: ["ace", "7"], up: "ace" }), basic, vegas).cell).toBe("s18vA");
  });

  it("grades offers, with the count of that moment", () => {
    const offer = (name, taken, tc = 0) => gradeDecision(decision({ phase: "offer", offer: name, action: taken, ranks: ["10", "6"], up: "ace", tc }), counting, vegas);
    expect(offer("insurance", "decline")).toEqual({ match: true, wanted: "decline" });
    expect(offer("insurance", "insurance")).toEqual({ match: false, wanted: "decline" });
    expect(offer("insurance", "insurance", 3)).toEqual({ match: true, wanted: "insurance" });
    expect(offer("evenMoney", "evenMoney", 3).match).toBe(true);
    expect(offer("surrender", "surrender").match).toBe(true);
    expect(offer("surrender", "decline")).toEqual({ match: false, wanted: "surrender" });
  });
});

describe("explain", () => {
  // the published index of a play, at a count that makes it
  const dev = (cell, action, tc) => ({ ...DEVIATIONS.find((d) => d.cell === cell && d.action === action), tc });
  it.each([
    [{ action: "stand", cell: "h16v10", deviation: dev("h16v10", "stand", 4) }, "The count is +4. From +1 up, stand here."],
    [{ action: "insurance", cell: "insurance", offer: "insurance", deviation: dev("insurance", "insurance", 3) }, "The count is +3. From +3 up, insurance pays off."],
    [{ action: "evenMoney", cell: "insurance", offer: "evenMoney", deviation: dev("insurance", "insurance", 5) }, "The count is +5. From +3 up, take even money."],
    [{ action: "hit", cell: "h12v4", deviation: { ...dev("h12v4", "hit", -1), below: true } }, "The count is -1. Under 0, hit here."],
    [{ action: "hit", cell: "h13v2", deviation: dev("h13v2", "hit", -2) }, "The count is -2. Under -1, hit here."],
    [{ action: "surrender", cell: "h15v10", deviation: dev("h15v10", "surrender", 0) }, "The count is 0. From 0 up, surrender here."],
    [{ action: "split", cell: "p10v6", deviation: dev("p10v6", "split", 4) }, "The count is +4. From +4 up, split here."],
    [{ action: "double", cell: "h9v7", deviation: dev("h9v7", "double", 6) }, "The count is +6. From +3 up, double here."],
    [{ action: "decline", offer: "insurance", cell: "insurance" }, "Insurance loses money unless the shoe is rich in tens."],
    [{ action: "decline", offer: "evenMoney", cell: "insurance" }, "Keeping your blackjack earns more over time than even money."],
    [{ action: "decline", offer: "surrender", cell: "h12v10" }, "This hand is worth more than half your bet, so play it."],
    [{ action: "evenMoney", offer: "evenMoney", cell: "insurance", sixToFive: true }, "Blackjack pays only 6:5 here, so a sure 1 to 1 is worth more."],
    [{ action: "surrender", cell: "h16v10" }, "This hand loses so often that getting half back is the better deal."],
    [{ action: "split", cell: "pAv6" }, "Split aces and eights: two new hands do better than a 12 or a 16."],
    [{ action: "split", cell: "p8v10" }, "Split aces and eights: two new hands do better than a 12 or a 16."],
    [{ action: "split", cell: "p9v8" }, "Against an 8, two hands do better than playing this pair as one."],
    [{ action: "split", cell: "p2v7" }, "Against a 7, two hands do better than playing this pair as one."],
    [{ action: "stand", cell: "p10v6" }, "Keep your 20: splitting trades a very strong hand for two weaker ones."],
    [{ action: "double", cell: "p5v6" }, "You have the edge here, so double your bet against a 6."],
    [{ action: "hit", cell: "p5v10" }, "One card can't bust you, so take it."],
    [{ action: "double", cell: "s17v4" }, "A soft hand can't bust with one more card, so double against a weak 4."],
    [{ action: "double", cell: "h11vA" }, "You have the edge here, so double your bet against an ace."],
    [{ action: "hit", cell: "s18v9" }, "A soft hand can't bust with one more card, and it can still improve."],
    [{ action: "hit", cell: "pAv10" }, "A soft hand can't bust with one more card, and it can still improve."],
    [{ action: "hit", cell: "h11v10" }, "One card can't bust you, so take it."],
    [{ action: "hit", cell: "p4v10" }, "One card can't bust you, so take it."],
    [{ action: "hit", cell: "h16v10" }, "Standing on 16 against a 10 loses more money over time than taking a card."],
    [{ action: "stand", cell: "s19v10" }, "Your soft 19 is already strong enough to stand on."],
    [{ action: "stand", cell: "h17vA" }, "17 is strong enough: another card is more likely to hurt than help."],
    [{ action: "stand", cell: "p9v7" }, "18 is strong enough: another card is more likely to hurt than help."],
    [{ action: "stand", cell: "h13v6" }, "The dealer's 6 busts often, so don't risk busting first."],
    [{ action: "stand", cell: "h16vA" }, "Standing is the best choice for 16 against an ace."],
  ])("%j", (rec, sentence) => {
    expect(explain(rec)).toBe(sentence);
  });

  it("says the player's own chart where it differs from basic strategy, and basic's reason where it agrees", () => {
    expect(explain({ action: "stand", cell: "h11v6" }, "double")).toBe("Your own chart says to stand here.");
    expect(explain({ action: "decline", offer: "surrender", cell: "h16v10" }, "surrender")).toBe("Your own chart says not to surrender here.");
    expect(explain({ action: "surrender", offer: "surrender", cell: "p10v10" }, "decline")).toBe("Your own chart says to surrender here.");
    expect(explain({ action: "hit", cell: "h16v10" }, "hit")).toBe("Standing on 16 against a 10 loses more money over time than taking a card.");
  });

  it("has a sentence for every two-card hand of every preset, at a low and a high count", () => {
    const ranks = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "ace"];
    for (const preset of Object.values(RULE_PRESETS)) {
      for (const first of ranks) for (const second of ranks) for (const up of ranks) for (const tc of [-6, 6]) {
        const sentence = explain(ask(`${first} ${second}`, up, { strategy: counting, settings: { ...vegas, ...preset }, tc }));
        expect(sentence).toMatch(/^[A-Z0-9].*\.$/);
        expect(sentence).not.toMatch(/undefined|NaN/);
      }
    }
  });
});
