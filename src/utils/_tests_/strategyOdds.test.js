// The two helps must agree (#3, #15): Coach rings the chart's move and Show odds bolds the best figure, so on a full shoe the ringed move is
// never worth noticeably less than the bold one. The chart is by total and the odds by the exact cards, so a few hands differ by a hair.
import { describe, it, expect } from "vitest";
import { handOdds, composition, card } from "../odds/odds";
import { recommend, STRATEGIES } from "../strategy/recommend";
import { handActions } from "../blackjackLogic";
import { RULE_PRESETS } from "../rulePresets";

const VALUES = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const TOLERANCE = 0.001; // a tenth of a cent per $1

describe("Coach's ring and the best odds figure agree", () => {
  it.each(Object.keys(RULE_PRESETS))("%s, every two-card hand against every up card", { timeout: 60000 }, (preset) => {
    const settings = RULE_PRESETS[preset];
    const apart = [];
    for (const up of VALUES) for (const a of VALUES) for (const b of VALUES) {
      if (b < a || a + b === 21) continue;
      const hand = { cards: [card(a), card(b)], bet: 10 };
      const legal = handActions(hand, { cards: [card(up)] }, 1, 1000, settings);
      const odds = handOdds(hand, card(up), composition(settings.deckCount, [a, b, up]), settings);
      const moves = ["stand", ...["hit", "double", "split", "surrender"].filter((move) => legal[move])];
      const best = Math.max(...moves.map((move) => odds[move]));
      const ringed = recommend(hand, card(up), legal, STRATEGIES.basic, 0, settings).action;
      if (!(best - odds[ringed] <= TOLERANCE)) apart.push(`${a},${b} v ${up}: ring ${ringed} ${odds[ringed]}, best ${best}`);
    }
    expect(apart).toEqual([]);
  });
});
