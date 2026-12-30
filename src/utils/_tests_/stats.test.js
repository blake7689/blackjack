import { describe, it, expect } from "vitest";
import { rangeStart, netOf, percent, netByRound, netByDay, dayLabel, timeLabel, readDetail, RESULT_TAGS, decisionText, topMisses, groupByShoe } from "../stats";
import { HandResult } from "../constants/handResult";

const round = (stake, payout, detail) => ({ stake, payout, detail });
const missed = (...d) => round(10, 0, { hands: [{ d }] });
const d = (a, want, cell) => ({ a, want, cell });

describe("ranges and figures", () => {
  it("rangeStart: days back for 7 and 30, nothing for All", () => {
    const now = Date.parse("2026-12-18T12:00:00.000Z");
    expect(rangeStart("7", now)).toBe("2026-12-11T12:00:00.000Z");
    expect(rangeStart("30", now)).toBe("2026-11-18T12:00:00.000Z");
    expect(rangeStart("all", now)).toBeUndefined();
    expect(Date.parse(rangeStart("7"))).toBeLessThan(Date.now()); // the clock by default
  });

  it("netOf is payout less stake, to the cent; percent rounds to the nearest, never to a false 0 or 100", () => {
    expect(netOf(round(10, 22))).toBe(12);
    expect(netOf(round(0.1, 0.3))).toBe(0.2);
    expect([percent(2, 3), percent(2, 75), percent(199, 200), percent(1, 300), percent(0, 5), percent(5, 5)]).toEqual([67, 3, 99, 1, 0, 100]);
  });

  it("the bankroll line runs from 0, oldest first, to the cent", () => {
    expect(netByRound([round(10, 10.2), round(10, 10.1)])).toEqual([{ label: "Start", value: 0 }, { label: "Round 1", value: 0.1 }, { label: "Round 2", value: 0.3 }]);
    expect(netByDay([{ date: "2026-12-17", net: -5 }, { date: "2026-12-18", net: 8 }]).map((p) => p.value)).toEqual([0, -5, 3]);
  });

  it("a day is shown as its own UTC date, a time as a local one", () => {
    expect(dayLabel("2026-12-31")).toBe(new Date(Date.UTC(2026, 11, 31)).toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" }));
    expect(dayLabel("2026-12-31")).toContain("31");
    expect(timeLabel("2026-12-18T10:30:00Z")).toBe(new Date("2026-12-18T10:30:00Z").toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }));
  });
});

// `detail` is client-written JSON the server returns as it got it.
describe("readDetail", () => {
  const empty = { decks: null, dealer: [], hands: [] };

  it.each([undefined, null, "x", 1, [], {}, { decks: "6", dealer: "A", hands: {} }, { decks: 1.5, dealer: { cards: 5 }, hands: "x" }])("reads %j as nothing", (detail) => {
    expect(readDetail(detail)).toEqual(empty);
  });

  it("keeps only strings and whole numbers of the right type", () => {
    const hands = [null, { spot: "2", cards: [["x"]], result: 5, d: "no" }, { spot: 2, d: [null, { a: 1, want: "hit", cell: {} }] }];
    expect(readDetail({ decks: 6, dealer: { cards: ["A♠", 7, null, { a: 1 }] }, hands })).toEqual({
      decks: 6, dealer: ["A♠", "", "", ""],
      hands: [
        { spot: 0, cards: [], result: "", decisions: [] },
        { spot: 0, cards: [""], result: "", decisions: [] },
        { spot: 2, cards: [], result: "", decisions: [{ a: "", want: "", cell: "", offer: "" }, { a: "", want: "hit", cell: "", offer: "" }] },
      ],
    });
  });

  it("has a tag for each result and none for a name from Object", () => {
    expect([HandResult.WIN, HandResult.LOSE, HandResult.PUSH, HandResult.SURRENDER, "refused"].map((r) => RESULT_TAGS.get(r))).toEqual([
      ["win", "Win"], ["lose", "Lose"], ["push", "Push"], ["surrender", "Surrender"], ["refused", "Refused"],
    ]);
    expect(RESULT_TAGS.get("constructor")).toBeUndefined();
    expect(RESULT_TAGS.get(HandResult.NONE)).toBeUndefined();
  });
});

describe("decision wording", () => {
  it("ticks a match (a triple counts as a double) and says what was wanted otherwise", () => {
    expect(decisionText({ a: "stand", want: "stand" })).toBe("✓ Stand");
    expect(decisionText({ a: "triple", want: "double" })).toBe("✓ Triple");
    expect(decisionText({ a: "stand", want: "hit" })).toBe("Stand — wanted Hit");
    expect(decisionText({ a: "decline", want: "insurance" })).toBe("Declined — wanted Insurance");
    expect(decisionText({ a: "insurance", want: "decline" })).toBe("Insurance — wanted Decline");
    expect(decisionText({ a: "odd", want: "evenMoney" })).toBe("odd — wanted Even money");
  });

  it("names the offer that was declined; a round stored without it still reads Declined", () => {
    expect(["insurance", "evenMoney", "surrender"].map((offer) => decisionText({ a: "decline", want: "decline", offer }))).toEqual([
      "✓ Declined insurance", "✓ Declined even money", "✓ Declined surrender",
    ]);
    expect(decisionText({ a: "decline", want: "evenMoney", offer: "evenMoney" })).toBe("Declined even money — wanted Even money");
    expect([undefined, "", "constructor"].map((offer) => decisionText({ a: "decline", want: "decline", offer }))).toEqual(["✓ Declined", "✓ Declined", "✓ Declined"]);
    expect(decisionText({ a: "insurance", want: "insurance", offer: "insurance" })).toBe("✓ Insurance");
  });
});

describe("topMisses", () => {
  it("says the cell, what the player did how often, and what was wanted; correct choices are not misses", () => {
    const rounds = Array.from({ length: 4 }, () => missed(d("stand", "hit", "h16v10"), d("hit", "hit", "h12v2"), d("triple", "double", "h11v6")));
    expect(topMisses(rounds)).toEqual([{ cell: "h16v10", text: "Hard 16 vs 10 · stood 4× · wanted Hit", misses: Array(4).fill({ a: "stand", want: "hit" }) }]);
  });

  it("merges the different moves and answers of one cell, and orders by count", () => {
    const rounds = [
      missed(d("stand", "hit", "s18v9"), d("insurance", "decline", "insurance")),
      missed(d("stand", "double", "p8vA"), d("stand", "surrender", "p8vA"), d("double", "split", "p8vA")),
      missed(d("surrender", "split", "pAvA"), d("surrender", "split", "pAvA")),
    ];
    expect(topMisses(rounds).map((m) => m.text)).toEqual([
      "Pair of 8s vs A · stood 2×, doubled 1× · wanted Double or Surrender or Split",
      "Pair of aces vs A · surrendered 2× · wanted Split",
      "Soft 18 vs 9 · stood 1× · wanted Hit",
      "Insurance · took insurance 1× · wanted Decline",
    ]);
  });

  it("lists at most ten, and leaves an odd cell, move or round as it is", () => {
    const many = Array.from({ length: 12 }, (_, i) => missed(d("stand", "hit", `h${i + 5}v2`)));
    expect(topMisses(many)).toHaveLength(10);
    expect(topMisses([missed(d("fold", "hit", "xyz")), { detail: null }])).toEqual([{ cell: "xyz", text: "Xyz · fold 1× · wanted Hit", misses: [{ a: "fold", want: "hit" }] }]);
    expect(topMisses([])).toEqual([]);
  });
});

describe("groupByShoe", () => {
  it("keeps the order: the newest shoe first, its rounds newest first", () => {
    const rounds = [{ id: 3, shoeId: "b" }, { id: 2, shoeId: "a" }, { id: 1, shoeId: "a" }];
    expect(groupByShoe(rounds).map((g) => g.map((r) => r.id))).toEqual([[3], [2, 1]]);
    expect(groupByShoe([])).toEqual([]);
  });
});
