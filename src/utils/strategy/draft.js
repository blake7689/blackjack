// The strategy editor's working copy (#3): a record's fields, with the bet ramp split into what its inputs hold.
import { SurrenderOptions } from "../constants/ruleOptions";
import { appliesTo, DEVIATIONS } from "./deviations";
import { signedCount } from "./explain";

const DEFAULT_RAMP = "25:1,1,2,4,8";

// What a save sends.
export const recordOf = ({ id, name, chart, deviations, bet, unit, units }) => ({ id, name: name.trim(), chart, deviations, betRamp: bet ? `${unit}:${units.join(",")}` : null });

// `base` is the record as last saved (or opened): the draft is dirty while its record differs.
export const isDirty = (draft) => !!draft && JSON.stringify(recordOf(draft)) !== draft.base;

export function draftOf({ id, name, chart, deviations, betRamp }, exists) {
  const [unit, units] = (betRamp ?? DEFAULT_RAMP).split(":");
  const draft = { id, name, chart, deviations, bet: betRamp != null, unit, units: units.split(","), exists, error: "", note: "" };
  return { ...draft, base: JSON.stringify(recordOf(draft)) };
}

export const rampInvalid = ({ bet, unit, units }) => bet && !(/^\d{1,5}$/.test(unit) && Number(unit) >= 1 && units.every((u) => /^\d{1,3}$/.test(u)));

// "<name> copy" in at most 40 UTF-16 units (what the server counts): the name is cut to 35, never ending on half a surrogate pair.
export const copyName = (name) => `${name.trim().slice(0, 35).replace(/[\uD800-\uDBFF]$/, "")} copy`;

const PLAYS = { H: "hit", S: "stand", D: "double", d: "double", P: "split", p: "split", R: "hit", r: "stand", q: "split" };

// The count rules that change a chart cell's move under the table's rules (#252), for the editor's marks: [{ mark, text }]. `code` is the cell's
// chart letter. Today these are the standard deviations, as `recommend` plays them; the player's own (`countRules`) are to be listed here too.
export function countRulesAt(cell, code, deviations, settings) {
  if (!deviations) return [];
  const canGiveUp = settings.surrender !== SurrenderOptions.NONE;
  const surrenders = canGiveUp && "Rrq".includes(code);
  const otherwise = code === "p" && !settings.doubleAfterSplit ? "hit" : PLAYS[code]; // the move where surrender can't be made
  const pair = /^p(\d+)v(.+)$/.exec(cell);
  const cells = pair && otherwise !== "split" ? [cell, `h${pair[1] * 2}v${pair[2]}`] : [cell]; // a pair not split is also its total
  const rules = DEVIATIONS.filter((d) => cells.includes(d.cell) && appliesTo(d, settings) && (canGiveUp || d.action !== "surrender"));
  const behindSurrender = surrenders || rules.some((d) => d.action === "surrender");
  return rules.flatMap(({ action, index, below, noneBelow }) => {
    const under = { mark: `<${index}`, when: `under count ${signedCount(index)}` };
    const from = { mark: `${index < 0 ? "" : "+"}${index}`, when: `at count ${signedCount(index)} or more` };
    if (action === "surrender") {
      if (!surrenders) return [{ mark: from.mark, text: `${from.when}, surrender` }];
      // under the index a surrender becomes a hit; an "else stand" hand that can't surrender still stands
      return noneBelow ? [{ mark: under.mark, text: `${under.when}, hit${otherwise === "hit" ? "" : " when you can surrender"}` }] : []; // else the chart surrenders anyway
    }
    if (action === otherwise) return [];
    const { mark, when } = below ? under : from;
    return [{ mark, text: `${when}, ${action}${behindSurrender ? " when you can't surrender" : ""}` }];
  });
}
