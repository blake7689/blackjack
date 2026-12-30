// The words the Simulator section (#3) puts on a run. Pure; `params` as cleanParams returns it.
import { CUSTOM, rulePresetOf } from "../rulePresets";
import { cellName, wantedName } from "../stats";

export const LENGTHS = [[800, "10 hours (800 rounds)", "10 hours"], [10000, "10,000 rounds", "10,000 rounds"], [100000, "100,000 rounds", "100,000 rounds"]];

const rulesName = (rules) => {
  const preset = rulePresetOf(rules);
  return preset === CUSTOM ? "Custom rules" : preset;
};

export const runTitle = ({ strategy, betting, rules, rounds }) => [strategy.name, betting?.name, rulesName(rules), LENGTHS.find(([value]) => value === rounds)[2]].filter(Boolean).join(" · ");

// The title as a run's name: at most the 60 UTF-16 units the server takes, never ending on half a surrogate pair.
export const defaultName = (params) => runTitle(params).slice(0, 60).replace(/[\uD800-\uDBFF]$/, "");

// One row of summary.cells: "Hard 16 vs 10 · Stand instead of Hit · 412× · ≈ −3% of the bet each". A cost of nothing or less, or none worked out, shows none.
export function differenceText([cell, move, basic, times, cost]) {
  const share = Math.round((cost ?? 0) * 100);
  return `${cellName(cell)} · ${wantedName(move)} instead of ${wantedName(basic)} · ${times.toLocaleString("en-US")}×${share > 0 ? ` · ≈ −${share}% of the bet each` : ""}`;
}
