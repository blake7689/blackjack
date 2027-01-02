// The strategy editor's working copy (#3): a record's fields, with the bet ramp split into what its inputs hold.
import { canDouble, earlyOffer } from "../blackjackLogic";
import { SurrenderOptions } from "../constants/ruleOptions";
import { appliesTo, chartBeats, listRules, MAX_CELL_RULES, MAX_RULES, parseRule, rulesFor, ruleText, surrendersFirst } from "./deviations";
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

// Why no rule can be added to `cell`, in words; null when one can.
export function noRoom(countRules, cell) {
  const list = listRules(countRules);
  if (list.filter((r) => r.cell === cell).length >= MAX_CELL_RULES) return `A cell takes up to ${MAX_CELL_RULES} count rules.`;
  return list.length >= MAX_RULES ? `A strategy holds up to ${MAX_RULES} count rules. Remove one first.` : null;
}

// Why `next` can't be added (`old` null) or take `old`'s place, in words; null when it can.
export function ruleProblem(countRules, old, next, settings) {
  const rule = parseRule(next);
  // stored as the standard rule, it would be read back as this table's figure, not the count picked
  if (rulesFor(next, settings).standard[0]?.stored) return "That is the standard figure for a dealer who stands on soft 17; your table has its own. Pick another count.";
  // both as stored and as shown at this table
  const taken = [...listRules(countRules), ...rulesFor(countRules, settings).standard]
    .some((r) => (r.stored ?? ruleText(r)) !== old && r.cell === rule.cell && r.index === rule.index && !r.below === !rule.below);
  if (taken) return "There is already a rule for that count.";
  return old === null ? noRoom(countRules, rule.cell) : null;
}

// The editor's save (#260 L12-L14): { error }, or { countRules, text } with `text` the rule as stored. One list serves both soft 17 rules, and
// a standard rule is known by its stand-on-17 text.
export function saveRule(countRules, old, next, settings) {
  // changing hit soft 17's 11 v A "hit under" adds a rule, so h11vAg1D stays listed for a dealer who stands. The new one is listed there too, and
  // above +1 it is still tried first: the stored text has no table tag.
  const adds = rulesFor(countRules, settings).standard.some((r) => r.stored === old && r.doubles);
  const replaced = adds ? null : old;
  const error = ruleProblem(countRules, replaced, next, settings);
  if (error) return { error };
  // the figure this table shows for a removed standard rule brings that rule back, without a Reset, unless an own rule would hide it
  const like = rulesFor(null, settings).standard.find((r) => r.stored && ruleText(r) === next);
  const back = like && !listRules(countRules).map(ruleText).includes(like.stored)
    && rulesFor(changeRules(countRules, replaced, like.stored), settings).standard.some((r) => r.stored === like.stored);
  const text = back ? like.stored : next;
  return { countRules: changeRules(countRules, replaced, text), text };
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
    || rulesFor(countRules).standard.some((d) => d.action === "surrender" && cells.includes(d.cell) && !unusedRule(d, cell, settings, chart));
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
