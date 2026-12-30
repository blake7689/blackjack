// The chart letters (utils/strategy/charts.js) as the editor shows them (#3): a short code for a narrow cell, and plain words.
export const CODES = {
  H: { short: "H", name: "Hit" },
  S: { short: "S", name: "Stand" },
  D: { short: "D", name: "Double, else hit" },
  d: { short: "Ds", name: "Double, else stand" },
  P: { short: "P", name: "Split" },
  p: { short: "Ph", name: "Split if you can double after, else hit" },
  R: { short: "Rh", name: "Surrender, else hit" },
  r: { short: "Rs", name: "Surrender, else stand" },
  q: { short: "Rp", name: "Surrender, else split" },
};

// The letters that split: offered on pair cells only (a cell already holding one still shows it).
export const PAIR_ONLY = ["P", "p", "q"];

// The five true counts a bet ramp or a betting strategy takes a figure for.
export const COUNTS = ["1 or less", "2", "3", "4", "5 or more"];
