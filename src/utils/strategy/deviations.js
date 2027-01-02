// Hi-Lo count deviations from basic strategy: the Illustrious 18 and the Fab 4 surrenders (#3). `index` is compared with the
// displayed (rounded) true count: taken at or above it, or under it with `below`. The published indexes assume several decks, a dealer
// who stands on soft 17 and peeks, and late surrender; `appliesTo` leaves one out where the table's rules break its assumption. Where the
// dealer hits soft 17, `rulesFor` gives the four figures that differ (H17).
import { SurrenderOptions } from "../constants/ruleOptions";
import { basicChart, blackjackTakesAll } from "./charts";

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

export const holds = ({ index, below }, tc) => (below ? tc < index : tc >= index);

// ---- the player's own count rules (#252, strategy.countRules) ----
// "<cell><g|b><index><action>" joined by ",": g = at the index or above, b = under it. null = the standard list above; "" = none. The API
// takes the same pattern.
export const MAX_RULES = 40;
export const MAX_CELL_RULES = 3;
const LETTERS = { H: "hit", S: "stand", D: "double", P: "split", R: "surrender", I: "insurance" };
const INDEX = "0|-?(?:[1-9]|1[0-9]|20)";
const RULE = new RegExp(`^(?:((?:h(?:[5-9]|1[0-9]|20)|s(?:1[3-9]|20)|p(?:[2-9]|10|A))v(?:[2-9]|10|A))([gb])(${INDEX})([HSDPR])|insg(${INDEX})I)$`);

export function parseRule(text) {
  const parts = RULE.exec(text);
  if (!parts) return null;
  const [, cell, way, index, letter, insurance] = parts;
  if (!cell) return { cell: INSURANCE.cell, index: Number(insurance), action: INSURANCE.action };
  return { cell, index: Number(index), action: LETTERS[letter], ...(way === "b" && { below: true }) };
}

export const ruleText = ({ cell, index, action, below }) =>
  `${cell === INSURANCE.cell ? "ins" : cell}${below ? "b" : "g"}${index}${Object.keys(LETTERS).find((letter) => LETTERS[letter] === action)}`;

export const STANDARD_RULES = DEVIATIONS.map(ruleText).join(",");

export const validRules = (text) => typeof text === "string" && (text === "" || (text.split(",").length <= MAX_RULES && text.split(",").every((rule) => RULE.test(rule))));

export const listRules = (countRules) => (countRules ?? STANDARD_RULES).split(",").map(parseRule).filter(Boolean);

// The four figures that differ when the dealer hits soft 17. 11 vs A: basic strategy already doubles, so "double from -1" reads "hit under
// -1", and is still a double index (`doubles`). From https://www.blackjacktrainer.fyi/charts/deviations (6-deck H17; its stands-on-17 column
// equals DEVIATIONS on these hands); 10 and 15 vs A also https://blackjackstrategy.io/strategy/deviations and
// https://payoutcompass.com/games/blackjack/illustrious-18/.
// 11 vs A and 12 vs 6 also https://black-jack-training.com/learn/illustrious-18-fab-4 (6-deck H17; #260 L15).
const H17 = {
  h10vA: { index: 3 },
  h15vA: { index: -1, noneBelow: true },
  h12v6: { index: -3 },
  h11vA: { index: -1, action: "hit", below: true, doubles: true },
};

export const differsAtH17 = (cell) => Object.hasOwn(H17, cell);

// An unmoved standard rule takes the H17 figure and keeps the text it is stored as (`stored`); a moved one keeps the player's count.
function atH17(rule) {
  const figure = H17[rule.cell];
  if (!figure) return rule;
  if (!rule.own) return { ...rule, ...figure, stored: ruleText(rule) };
  return figure.noneBelow ? { ...rule, noneBelow: true } : rule;
}

const STANDARD = { own: [], standard: DEVIATIONS };
const parsed = new Map(); // text -> rules: each strategy's text is parsed once, not per decision

// The standard rules in the order recommend's byCount tries them: surrenders first (DEVIATIONS itself keeps its order for STANDARD_RULES).
export const surrendersFirst = (rules) => [...rules].sort((a, b) => (b.action === "surrender") - (a.action === "surrender"));

// { own, standard }. `standard`: the standard rules kept, and the moved ones (a standard rule's cell, way and move at another index, `own`
// too). `own`: every other rule of the player's, in the order it is tried: "at or above" from the highest index down, then "under" from the
// lowest up. With the table's `settings`, the standard figures are the ones for its soft 17 rule.
const hitting = new WeakMap(); // what `written` gave -> the same for a dealer who hits soft 17
export function rulesFor(countRules, settings) {
  const found = written(countRules);
  if (!settings?.dealerHitsSoft17) return found;
  if (!hitting.has(found)) {
    // #260 L12: 11 v A's H17 figure is another shape ("hit under"), so a player's own "hit under" rule there is their version of it: the
    // standard one steps aside here only, and stays in the text for a stand-on-17 table
    const theirs = found.own.some((r) => r.cell === "h11vA" && r.below && r.action === "hit");
    hitting.set(found, { own: found.own, standard: found.standard.map(atH17).filter((r) => !(theirs && r.doubles)) });
  }
  return hitting.get(found);
}

function written(countRules) {
  if (typeof countRules !== "string") return STANDARD;
  let found = parsed.get(countRules);
  if (found) return found;
  found = { own: [], standard: [] };
  for (const rule of listRules(countRules)) {
    const like = DEVIATIONS.find((d) => d.cell === rule.cell && !d.below === !rule.below && d.action === rule.action);
    if (!like) found.own.push({ ...rule, own: true });
    else found.standard.push(like.index === rule.index ? like : { ...like, index: rule.index, own: true });
  }
  found.own.sort((a, b) => !!a.below - !!b.below || (a.below ? a.index - b.index : b.index - a.index));
  parsed.set(countRules, found);
  return found;
}

// Against a ten or an ace a surrender index is for late surrender, and a double or split index needs a dealer blackjack that cannot take
// the added stake. Insurance has its own path and always holds.
export function appliesTo({ cell, action, doubles }, settings) {
  const up = cell.split("v")[1];
  if (up !== "A" && up !== "10") return true;
  if (action === "surrender") return settings.surrender === SurrenderOptions.LATE;
  return !((action === "double" || action === "split" || doubles) && blackjackTakesAll(settings));
}

// Where a cell ("h16v10", "s18v9", "p8vA") sits in a chart's letters (charts.js).
const ROW_OF = { h: -5, s: 3, p: 22 };
function place(cell) {
  const [, type, row, up] = /^([hsp])(\d+|A)v(\d+|A)$/.exec(cell);
  const value = (rank) => (rank === "A" ? 11 : Number(rank));
  return (value(row) + ROW_OF[type]) * 10 + value(up) - 2;
}

const basics = new WeakMap(); // settings -> basic chart: the simulator asks this every hand

// Whether the player's change to their chart beats this standard figure (#252): their chart differs from basic strategy on the rule's cell
// or on the one the hand is played from (`from`, e.g. a changed pair row). Never their own rules or moved indexes (`own`), nor insurance.
export function chartBeats(rule, chart, settings, from = rule.cell) {
  if (rule.own || !chart || rule.cell === INSURANCE.cell) return false;
  if (!basics.has(settings)) basics.set(settings, basicChart(settings));
  const basic = basics.get(settings);
  return [rule.cell, from].some((cell) => chart[place(cell)] !== basic[place(cell)]);
}

// Whether a rule from rulesFor acts at this table on a hand played from `from`, under `chart` (null = basic strategy).
export const inForce = (rule, chart, settings, from) => !!rule.own || (appliesTo(rule, settings) && !chartBeats(rule, chart, settings, from));
