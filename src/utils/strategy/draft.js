// The strategy editor's working copy (#3): a record's fields, with the bet ramp split into what its inputs hold.
import { canDouble, earlyOffer } from "../blackjackLogic";
import { SurrenderOptions } from "../constants/ruleOptions";
import { appliesTo, chartBeats, DEVIATIONS, differsAtH17, listRules, MAX_CELL_RULES, MAX_RULES, MAX_TEXT, parseRule, readRules, rulesFor, ruleText, sameMove, surrendersFirst } from "./deviations";
import { signedCount } from "./explain";
import { card } from "./recommend";

const DEFAULT_RAMP = "25:1,1,2,4,8";

// What a save sends. `countRules` only when the player has their own list: missing = the standard rules (and a PUT without it clears it).
export const recordOf = ({ id, name, chart, deviations, bet, unit, units, countRules }) => ({
  id, name: name.trim(), chart, deviations, betRamp: bet ? `${unit}:${units.join(",")}` : null, ...(typeof countRules === "string" && { countRules }),
});

// `base` is the record as last saved (or opened): the draft is dirty while its record differs.
export const isDirty = (draft) => !!draft && JSON.stringify(recordOf(draft)) !== draft.base;

// `updatedAt`: the version the draft was opened from, which its save names (#256). Not part of the record, so it never makes a draft dirty.
export function draftOf({ id, name, chart, deviations, betRamp, countRules = null, updatedAt }, exists) {
  const [unit, units] = (betRamp ?? DEFAULT_RAMP).split(":");
  const draft = { id, name, chart, deviations, bet: betRamp != null, unit, units: units.split(","), countRules, exists, ...(updatedAt && { updatedAt }), error: "", note: "" };
  return { ...draft, base: JSON.stringify(recordOf(draft)) };
}

export const rampInvalid = ({ bet, unit, units }) => bet && !(/^\d{1,5}$/.test(unit) && Number(unit) >= 1 && units.every((u) => /^\d{1,3}$/.test(u)));

// A refused save or delete in plain words. The edits stay on screen either way.
export function writeFailure(err, verb, noun) {
  if (!err.status) return `No connection, so this wasn't ${verb}d. Try again.`;
  if (err.status === 429) return "Too many requests. Wait a moment, then try again.";
  if (err.status === 404) return `This ${noun} can't be saved to your account. Use Duplicate to save a copy.`;
  if (err.status === 400 || err.status === 409) return err.message;
  return `Couldn't ${verb} the ${noun}. Try again.`;
}

// "<name> copy" in at most 40 UTF-16 units (what the server counts): the name is cut to 35, never ending on half a surrogate pair.
export const copyName = (name) => `${name.trim().slice(0, 35).replace(/[\uD800-\uDBFF]$/, "")} copy`;

const PLAYS = { H: "hit", S: "stand", D: "double", d: "double", P: "split", p: "split", R: "hit", r: "stand", q: "split" };

// ---- count rules (#252) ----

// The text after `old` (a rule's text, null to add) gives way to `next` (null to remove). The standard list is written out on the first change.
export function changeRules(countRules, old, next) {
  const list = listRules(countRules).map(ruleText);
  const at = list.indexOf(old);
  if (at < 0) list.push(next);
  else if (next) list[at] = next;
  else list.splice(at, 1);
  return list.join(",");
}

// A rule from rulesFor as the list holds it: not what it shows where the dealer hits soft 17, or with a table's letter.
export const storedAs = (rule) => rule.stored ?? ruleText(rule);

// A cell's rules as this table shows them.
function shownAt(countRules, cell, settings) {
  const { own, standard } = rulesFor(countRules, settings);
  return [...own, ...standard].filter((r) => r.cell === cell);
}

const FULL = `A strategy holds up to ${MAX_RULES} count rules. Remove one first.`;

// Why no rule can be added to `cell`, in words; null when one can.
export function noRoom(countRules, cell, settings) {
  if (shownAt(countRules, cell, settings).length >= MAX_CELL_RULES) return `A cell takes up to ${MAX_CELL_RULES} count rules${differsAtH17(cell) ? " for each kind of table" : ""}.`;
  return listRules(countRules).length >= MAX_RULES ? FULL : null;
}

// Why `next` can't be added (`old` null) or take `old`'s place, in words; null when it can.
export function ruleProblem(countRules, old, next, settings) {
  const rule = parseRule(next);
  const taken = shownAt(countRules, rule.cell, settings).some((r) => storedAs(r) !== old && r.index === rule.index && !r.below === !rule.below);
  if (taken) return "There is already a rule for that count.";
  return old === null ? noRoom(countRules, rule.cell, settings) : null;
}

const viewOf = (texts, table) => {
  const { own, standard } = readRules(texts.join(","), table);
  return [...own, ...standard];
};
const marked = (rule) => ruleText(rule) + (rule.own ? "*" : "");

// A change, addition (`old` null) or removal (`next` null) on one of the four cells is for the player's kind of table only (#260 L13): the
// other one plays as before, and this one shows what it did, less `old`, plus `next`. Tries every choice of rules for both tables (no letter),
// adds lettered ones where that falls short, and keeps the fewest rules, then the fewest letters, then the new rule in the old one's form and
// the fewest new texts (both so that a change and back is no change), then the other table's rules unlettered.
function forTable(countRules, cell, old, next, settings) {
  const mine = settings?.dealerHitsSoft17 ? "h" : "s";
  const other = mine === "h" ? "s" : "h";
  const list = listRules(countRules).map(ruleText);
  const here = list.filter((text) => parseRule(text).cell === cell);
  const at = old === null ? list.length : list.indexOf(old);
  // [rule, its place in the list]
  const entries = (table) => viewOf(here, table).map((r) => [r, list.indexOf(storedAs(r))]);
  const typed = next && viewOf([next + mine], mine)[0];
  // #260 L12: an added "hit under" of the player's own on 11 v A takes the place of the standard one on show (the H17 figure), however stored
  const aside = old === null && cell === "h11vA" && typed.own && typed.below && typed.action === "hit";
  const want = { [mine]: entries(mine).filter(([r]) => storedAs(r) !== old && !(aside && !r.own && r.below)), [other]: entries(other) };
  if (next) want[mine].push([typed, at]);

  // The choices for a rule for both tables: text -> its place in the list, the first one offered. So in this order: the ones stored, the other
  // table's (whose order must stay), the new one, then the rest.
  const pool = new Map();
  const offer = (text, place) => { if (!pool.has(text)) pool.set(text, place); };
  const standard = ruleText(DEVIATIONS.find((d) => d.cell === cell));
  const offerRules = (rules) => rules.forEach(([r, place]) => {
    offer(ruleText(r), place);
    if (!r.own) offer(standard, place); // the one text that reads as this table's figure
  });
  here.forEach((text) => { if (!/[hs]$/.test(text)) offer(text, list.indexOf(text)); });
  offerRules(want[other]);
  if (next) offer(next, at);
  here.forEach((text) => offer(text.replace(/[hs]$/, ""), list.indexOf(text)));
  offerRules(want[mine]);
  offer(standard, at);
  // The new rule keeps the old one's form: with no letter only if that was this table's alone and had none, else with this table's.
  const plain = old !== null && !old.endsWith(mine) && !want[other].some(([r]) => storedAs(r) === old);
  const otherForm = next && (plain ? next + mine : next);
  // shortcut: 2^n choices, so past 12 (only a list the editor did not write) the rest are only ever lettered
  const choices = [...pool].slice(0, 12);
  let best;
  for (let mask = 0; mask < 1 << choices.length; mask++) {
    const both = choices.filter((_, i) => mask & (1 << i));
    const texts = both.map(([text]) => text);
    // the lettered rules a table still needs: what it lacks, and what must take the place of one it should not show
    const lettered = [mine, other].flatMap((table) => {
      const added = new Map();
      for (;;) {
        const have = viewOf([...texts, ...added.keys()], table);
        const unwanted = have.filter((h) => !want[table].some(([r]) => marked(r) === marked(h)));
        const more = want[table].filter(([r]) => !added.has(ruleText(r) + table)
          && (!have.some((h) => marked(h) === marked(r)) || unwanted.some((u) => sameMove(u, r))));
        if (!more.length) return [...added];
        more.forEach(([r, place]) => added.set(ruleText(r) + table, place));
      }
    });
    const all = [...both, ...lettered];
    const result = all.map(([text]) => text);
    const same = (say) => [mine, other].every((table) => {
      const words = (rules) => [...new Set(rules.map(say))].sort().join();
      return words(viewOf(result, table)) === words(want[table].map(([r]) => r));
    });
    if (!same(ruleText)) continue; // mask 0 (all lettered) always passes
    // inexact: a figure that was the player's own reads as the table's standard one, the only way left to say it
    const count = (test) => result.filter(test).length;
    const score = (same(marked) ? 0 : 1e9) + result.length * 1e7 + count((text) => /[hs]$/.test(text)) * 1e5
      + (result.includes(otherForm) ? 1e4 : 0) + count((text) => !here.includes(text)) * 100 + count((text) => text.endsWith(other));
    if (!best || score < best.score) best = { score, all };
  }
  const rest = list.map((text, place) => [text, place]).filter(([text]) => !here.includes(text));
  return [...rest, ...best.all].sort(([x, i], [y, j]) => i - j || x.endsWith(mine) - y.endsWith(mine)).map(([text]) => text).join(",");
}

// { countRules }, or { error } where the API would refuse it: a lettered rule can make the text longer, even at a removal.
function fits(countRules) {
  if (countRules.split(",").length > MAX_RULES) return { error: FULL };
  if (countRules.length > MAX_TEXT) return { error: "Your count rules would be too long to save. Remove another rule first." };
  return { countRules };
}

// The editor's save: { error }, or { countRules, text } with `text` the rule as stored.
export function saveRule(countRules, old, next, settings) {
  const error = ruleProblem(countRules, old, next, settings);
  if (error) return { error };
  const { cell } = parseRule(next);
  const saved = fits(differsAtH17(cell) ? forTable(countRules, cell, old, next, settings) : changeRules(countRules, old, next));
  if (saved.error) return saved;
  const rule = shownAt(saved.countRules, cell, settings).find((r) => ruleText(r) === next);
  return { ...saved, text: rule ? storedAs(rule) : next };
}

// The editor's removal of a rule from rulesFor: { error } or { countRules }.
export function removeRule(countRules, rule, settings) {
  const old = storedAs(rule);
  return fits(differsAtH17(rule.cell) ? forTable(countRules, rule.cell, old, null, settings) : changeRules(countRules, old, null));
}

// Two cards that make the hand of a chart cell.
function twoCards(cell) {
  const [, type, row] = /^([hsp])(\d+|A)/.exec(cell);
  const n = row === "A" ? 11 : Number(row);
  const first = Math.min(10, n - 2);
  return { cards: (type === "p" ? [n, n] : type === "s" ? [11, n - 11] : [first, n - first]).map((value) => card(value)) };
}

// Why this table's rules or the player's `chart` never let `rule` (from rulesFor) act on the hand of `cell`, in words; null when it can.
export function unusedRule(rule, cell, settings, chart) {
  if (rule.cell === "insurance") return settings.insurance ? null : "your table offers no insurance";
  const up = cell.split("v")[1];
  if (rule.action === "split" && cell[0] !== "p") return "only a pair can be split";
  if (rule.action === "double" && !canDouble(twoCards(cell), settings)) return "your table doesn't allow doubling this hand";
  if (rule.action === "surrender") {
    if (settings.surrender === SurrenderOptions.NONE) return "your table has no surrender";
    if (earlyOffer(card(up === "A" ? "ace" : up), settings)) return "against this card surrender is offered before you play, from the chart alone";
    if (settings.surrender === SurrenderOptions.EARLY_NO_ACE && up === "A") return "your table has no surrender against an ace";
  }
  if (!rule.own && !appliesTo(rule, settings)) return "this standard figure doesn't hold under your table's rules";
  return chartBeats(rule, chart, settings, cell) ? "you changed this hand on your chart, which beats the standard figure" : null;
}

// Whether a rule listed above `rules[at]` (a cell's, in the order tried) plays wherever it would: same way, a range as wide, and a move
// that can always be made when this one's can.
export function isCovered(rules, at, cell, settings, chart) {
  const { index, below, action, noneBelow } = rules[at];
  return !noneBelow && rules.slice(0, at).some((r) => !r.below === !below && (below ? r.index >= index : r.index <= index)
    && ["hit", "stand", action].includes(r.action) && !unusedRule(r, cell, settings, chart));
}

// The chart's move where surrender can't be made, and the cells whose count rules act on `cell`: a pair not split is also its total.
function acting(cell, code, settings) {
  const otherwise = code === "p" && !settings.doubleAfterSplit ? "hit" : PLAYS[code];
  const pair = /^p(\d+)v(.+)$/.exec(cell);
  const total = pair && `h${pair[1] * 2}v${pair[2]}`;
  return { otherwise, total, cells: pair && otherwise !== "split" ? [cell, total] : [cell] };
}

// What a standard hit, stand or double on `cell` adds to its words where surrender is tried first: by the chart, or by a standard figure.
export function afterSurrender(cell, code, settings, countRules, chart) {
  const { cells } = acting(cell, code, settings);
  const first = (settings.surrender !== SurrenderOptions.NONE && "Rrq".includes(code))
    || rulesFor(countRules, settings).standard.some((d) => d.action === "surrender" && cells.includes(d.cell) && !unusedRule(d, cell, settings, chart));
  return first ? " when you can't surrender" : "";
}

// The count rules that act on a chart cell under the table's rules, for the editor's marks: [{ mark, text }], in the order `recommend` takes
// them (the first that fits is played). `code` is the cell's chart letter. A standard rule that leaves the move as it is goes unmarked.
export function countRulesAt(cell, code, deviations, settings, countRules, chart) {
  if (!deviations) return [];
  const canGiveUp = settings.surrender !== SurrenderOptions.NONE;
  const surrenders = canGiveUp && "Rrq".includes(code);
  const { otherwise, total, cells } = acting(cell, code, settings);
  // nor is a "surrender else split" pair while it surrenders: the player's rules for its total (which beat a surrender) apply then
  const ownCells = total && surrenders && code === "q" ? [cell, total] : cells;
  const { own, standard } = rulesFor(countRules, settings);
  const usable = (rule) => !unusedRule(rule, cell, settings, chart);
  const under = (index) => ({ mark: `<${index}`, when: `under count ${signedCount(index)}` });
  const from = (index) => ({ mark: `${index < 0 ? "" : "+"}${index}`, when: `at count ${signedCount(index)} or more` });
  const mine = ownCells.flatMap((c) => own.filter((r) => r.cell === c)).filter(usable).map((r) => {
    const { mark, when } = r.below ? under(r.index) : from(r.index);
    return { mark, text: `${when}, ${r.action}${cells.includes(r.cell) ? "" : " when you can surrender"}` };
  });
  const rules = surrendersFirst(standard).filter((d) => cells.includes(d.cell) && usable(d));
  const behind = afterSurrender(cell, code, settings, countRules, chart);
  return mine.concat(rules.flatMap(({ action, index, below, noneBelow, own: moved }) => {
    if (action === "surrender") {
      const { mark, when } = from(index);
      if (!surrenders) return [{ mark, text: `${when}, surrender` }];
      // under the index a surrender becomes a hit; an "else stand" hand that can't surrender still stands
      return noneBelow ? [{ mark: under(index).mark, text: `${under(index).when}, hit${otherwise === "hit" ? "" : " when you can surrender"}` }] : []; // else the chart surrenders anyway
    }
    if (action === otherwise && !moved) return [];
    const { mark, when } = below ? under(index) : from(index);
    return [{ mark, text: `${when}, ${action}${behind}` }];
  }));
}
