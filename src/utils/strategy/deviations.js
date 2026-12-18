// Hi-Lo count deviations from basic strategy: the Illustrious 18 and the Fab 4 surrenders (#3). `index` is compared with the
// displayed (rounded) true count: taken at or above it, or under it with `below`. The published indexes assume several decks, a dealer
// who stands on soft 17 and peeks, and late surrender; `appliesTo` leaves one out where the table's rules break its assumption.
import { SurrenderOptions } from "../constants/ruleOptions";
import { blackjackTakesAll } from "./charts";

export const INSURANCE = { cell: "insurance", index: 3, action: "insurance" }; // even money follows it

export const DEVIATIONS = [
  INSURANCE,
  { cell: "h16v10", index: 1, action: "stand" },
  { cell: "h15v10", index: 4, action: "stand" },
  { cell: "p10v5", index: 5, action: "split" },
  { cell: "p10v6", index: 4, action: "split" },
  { cell: "h10v10", index: 4, action: "double" },
  { cell: "h12v3", index: 2, action: "stand" },
  { cell: "h12v2", index: 3, action: "stand" },
  { cell: "h11vA", index: 1, action: "double" },
  { cell: "h9v2", index: 1, action: "double" },
  { cell: "h10vA", index: 4, action: "double" },
  { cell: "h9v7", index: 3, action: "double" },
  { cell: "h16v9", index: 5, action: "stand" },
  { cell: "h13v2", index: -1, action: "hit", below: true },
  { cell: "h12v4", index: 0, action: "hit", below: true },
  { cell: "h12v5", index: -2, action: "hit", below: true },
  { cell: "h12v6", index: -1, action: "hit", below: true },
  { cell: "h13v3", index: -2, action: "hit", below: true },
  { cell: "h14v10", index: 3, action: "surrender" },
  { cell: "h15v10", index: 0, action: "surrender", noneBelow: true }, // under it, don't make the chart's late surrender
  { cell: "h15v9", index: 2, action: "surrender" },
  { cell: "h15vA", index: 1, action: "surrender" },
];

// Against an ace (and 12 vs 6) the index is for S17. Against a ten or an ace a surrender index is for late surrender, and a double or split
// index needs a dealer blackjack that cannot take the added stake. Insurance has its own path and always holds.
export function appliesTo({ cell, action }, settings) {
  const up = cell.split("v")[1];
  if ((up === "A" || cell === "h12v6") && settings.dealerHitsSoft17) return false;
  if (up !== "A" && up !== "10") return true;
  if (action === "surrender") return settings.surrender === SurrenderOptions.LATE;
  return !((action === "double" || action === "split") && blackjackTakesAll(settings));
}
