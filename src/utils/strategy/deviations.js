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
// "<cell><g|b><index><action>[h|s]" joined by ",": g = at the index or above, b = under it; h / s = only where the dealer hits / stands on
// soft 17, no letter = both (#260). null = the standard list above; "" = none. The API takes the same pattern.
export const MAX_RULES = 40;
export const MAX_TEXT = 500; // characters, as the API
export const MAX_CELL_RULES = 3; // for each kind of table
const LETTERS = { H: "hit", S: "stand", D: "double", P: "split", R: "surrender", I: "insurance" };
const INDEX = "0|-?(?:[1-9]|1[0-9]|20)";
const RULE = new RegExp(`^(?:((?:h(?:[5-9]|1[0-9]|20)|s(?:1[3-9]|20)|p(?:[2-9]|10|A))v(?:[2-9]|10|A))([gb])(${INDEX})([HSDPR])([hs]?)|insg(${INDEX})I)$`);

export function parseRule(text) {
  const parts = RULE.exec(text);
  if (!parts) return null;
  const [, cell, way, index, letter, table, insurance] = parts;
  if (!cell) return { cell: INSURANCE.cell, index: Number(insurance), action: INSURANCE.action };
  return { cell, index: Number(index), action: LETTERS[letter], ...(way === "b" && { below: true }), ...(table && { table }) };
}

export const ruleText = ({ cell, index, action, below, table = "" }) =>
  `${cell === INSURANCE.cell ? "ins" : cell}${below ? "b" : "g"}${index}${Object.keys(LETTERS).find((letter) => LETTERS[letter] === action)}${table}`;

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

const H17_FIGURES = DEVIATIONS.map((d) => (H17[d.cell] ? { ...d, ...H17[d.cell] } : d));
export const sameMove = (a, b) => a.cell === b.cell && !a.below === !b.below && a.action === b.action;

// What one stored rule is at a table with these standard `figures`: [the list it goes in, the rule]. `stored` is its text, where the rule
// read does not spell it. A rule with no letter is the standard one by its stored text (so takes the table's figure); a lettered one is the
// figure as typed, and the standard one only where it equals the table's.
function readRule({ table, ...rule }, figures) {
  const stored = ruleText({ ...rule, table });
  const named = table && { stored };
  const i = DEVIATIONS.findIndex((d) => sameMove(d, rule));
  const j = table ? figures.findIndex((d) => sameMove(d, rule) && d.index === rule.index) : DEVIATIONS[i]?.index === rule.index ? i : -1;
  if (j >= 0) return ["standard", !table && figures[j] === DEVIATIONS[j] ? figures[j] : { ...figures[j], stored }];
  if (i < 0) return ["own", { ...rule, own: true, ...named }];
  // a moved standard rule keeps the player's count
  return ["standard", { ...DEVIATIONS[i], index: rule.index, own: true, ...(figures[i].noneBelow && { noneBelow: true }), ...named }];
}

// The standard rules in the order recommend's byCount tries them: surrenders first (DEVIATIONS itself keeps its order for STANDARD_RULES).
export const surrendersFirst = (rules) => [...rules].sort((a, b) => (b.action === "surrender") - (a.action === "surrender"));

// { own, standard } at a kind of table ("h" dealer hits soft 17, "s" stands). `standard`: the standard rules kept, and the moved ones (a
// standard rule's cell, way and move at another index, `own` too). `own`: every other rule of the player's, in the order it is tried: "at or
// above" from the highest index down, then "under" from the lowest up.
export function readRules(countRules, table) {
  const here = listRules(countRules).filter((r) => !r.table || r.table === table);
  const typed = here.filter((r) => r.table);
  const figures = table === "h" ? H17_FIGURES : DEVIATIONS;
  const found = { own: [], standard: [] };
  for (const rule of here) {
    const [list, read] = readRule(rule, figures);
    // a rule for this table alone takes the place of the one for both: same cell, way and move, as stored or as read here
    if (!rule.table && typed.some((t) => sameMove(t, rule) || sameMove(t, read))) continue;
    found[list].push(read);
  }
  // #260 L12: 11 v A's H17 figure is another shape ("hit under"), so a player's own "hit under" rule there is their version of it: the
  // figure read from the standard rule steps aside here only, and stays in the text for a stand-on-17 table
  if (found.own.some((r) => r.cell === "h11vA" && r.below && r.action === "hit")) found.standard = found.standard.filter((r) => r.stored !== "h11vAg1D");
  found.own.sort((a, b) => !!a.below - !!b.below || (a.below ? a.index - b.index : b.index - a.index));
  return found;
}

const parsed = { h: new Map(), s: new Map() }; // text -> rules: each strategy's text is parsed once, not per decision
// readRules for the table's `settings` (none = the dealer stands on soft 17); null or missing = the standard list.
export function rulesFor(countRules, settings) {
  const table = settings?.dealerHitsSoft17 ? "h" : "s";
  const text = typeof countRules === "string" ? countRules : STANDARD_RULES;
  if (!parsed[table].has(text)) parsed[table].set(text, readRules(text, table));
  return parsed[table].get(text);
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
