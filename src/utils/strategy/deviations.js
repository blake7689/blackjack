// Hi-Lo count deviations from basic strategy: the Illustrious 18 and the Fab 4 surrenders (#3). `index` is compared with the
// displayed (rounded) true count: taken at or above it, or under it with `below`. They do not vary with the table rules, except `noneBelow`:
// the Fab 4 are late-surrender indexes, so it applies with late surrender only (early surrender on 15 against a ten holds at any count).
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
