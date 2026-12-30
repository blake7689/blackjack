// The effective move of every two-card hand against published basic strategy, per rule preset and deck count (#3, criterion 1). The charts are in publishedCharts.js.
import { describe, it, expect } from "vitest";
import { handActions } from "../blackjackLogic";
import { RULE_PRESETS } from "../rulePresets";
import { recommend, STRATEGIES } from "../strategy/recommend";
import { initialGameState } from "../gameReducer";
import { chartFor, HANDS, LEGEND, UPS } from "./publishedCharts";

const LETTER = { hit: "H", stand: "S", double: "D", split: "P", surrender: "R" };

const card = (rank) => ({ rank, value: rank === "ace" ? 11 : Number(rank) || 10 });
const COMPOSITION = { 5: "2 3", 6: "2 4", 7: "3 4", 8: "3 5", 9: "4 5", 10: "4 6", 11: "5 6", 12: "10 2", 13: "10 3",
  14: "10 4", 15: "10 5", 16: "10 6", 17: "10 7", 18: "10 8", 19: "10 9" };
const ranksOf = (hand) => {
  if (COMPOSITION[hand]) return COMPOSITION[hand].split(" ");
  return [...hand].map((c) => ({ A: "ace", T: "10" })[c] ?? c);
};

describe("built-in chart equals published basic strategy", () => {
  const cases = Object.keys(RULE_PRESETS).flatMap((preset) => [1, 2, 6].map((decks) => [preset, decks]));

  it.each(cases)("%s, %i deck(s)", (preset, decks) => {
    const settings = { ...initialGameState.settings, ...RULE_PRESETS[preset], deckCount: decks };
    const chart = chartFor[preset](decks);
    const expected = {};
    const actual = {};
    for (const name of HANDS) {
      const hand = { cards: ranksOf(name).map(card), bet: 10 };
      expected[name] = "";
      actual[name] = "";
      UPS.forEach((up, i) => {
        const dealer = { cards: [card(up)] };
        const can = handActions(hand, dealer, 1, Infinity, settings);
        expected[name] += LEGEND[chart[name][i]](can);
        actual[name] += LETTER[recommend(hand, card(up), can, STRATEGIES.basic, 0, settings).action];
      });
    }
    expect(actual).toEqual(expected);
  });
});
