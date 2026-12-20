// What a simulator run depends on (#3), and the one cleaner for it. Saved params come back from the server as client-written JSON, so
// nothing reaches the driver without passing here (a huge `rounds` would hang the worker).
import { sanitizeSettings, SETTINGS_VERSION } from "../gameReducer";
import { RULE_PRESETS } from "../rulePresets";
import { basicChart } from "../strategy/charts";

export const SIM_ROUNDS = [800, 10000, 100000];
export const MAX_BET = 1e6; // per spot, a ramp's bet included
export const MAX_BANKROLL = 1e9;

const RULE_KEYS = [...Object.keys(RULE_PRESETS.Vegas), "includeCutCard"];
const CHART = /^[HSDdPpRrq]{340}$/;
const RAMP = /^\d{1,5}:\d{1,3}(,\d{1,3}){4}$/;

const money = (value, max) => {
  const rounded = typeof value === "number" ? Math.round(value * 100) / 100 : 0;
  return rounded > 0 && rounded <= max ? rounded : null;
};

// { v: 1, rules, spots, rounds, bankroll, bet, seed, strategy: { name, chart, deviations, betRamp } }, or null when it cannot be run.
// `rules` may be a whole settings object (only the table rules are kept); a missing or null chart is basic strategy's for those rules.
export function cleanParams(raw) {
  const { v, rules, spots, rounds, seed, strategy } = raw ?? {};
  const bankroll = money(raw?.bankroll, MAX_BANKROLL);
  const bet = money(raw?.bet, MAX_BET);
  if (v !== 1 || !rules || typeof rules !== "object" || !strategy || typeof strategy !== "object") return null;
  if (!SIM_ROUNDS.includes(rounds) || ![1, 2, 3].includes(spots) || bankroll === null || bet === null) return null;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) return null;

  const settings = sanitizeSettings({ ...rules, v: SETTINGS_VERSION });
  const cleanRules = Object.fromEntries(RULE_KEYS.map((key) => [key, settings[key]]));
  const chart = strategy.chart ?? basicChart(cleanRules);
  const betRamp = strategy.betRamp ?? null;
  if (typeof chart !== "string" || !CHART.test(chart)) return null;
  if (betRamp !== null && !(typeof betRamp === "string" && RAMP.test(betRamp))) return null;

  return {
    v: 1, rules: cleanRules, spots, rounds, bankroll, bet, seed,
    strategy: { name: typeof strategy.name === "string" ? strategy.name.slice(0, 40) : "", chart, deviations: strategy.deviations === true, betRamp },
  };
}
