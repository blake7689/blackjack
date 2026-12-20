// `npm run sim:check` (#3): basic strategy over 1,000,000 rounds per rules preset, against houseEdge.js's estimate. A preset passes
// when the estimate is inside the run's 95% range. Takes a few minutes; the seed is fixed, so a run repeats exactly.
// `npm run sim:check -- [rounds] [seed]` runs other samples (defaults 1000000 and 1).
import { fileURLToPath } from "node:url";
import { runnerImport } from "vite";

const [ROUNDS = 1_000_000, SEED = 1] = process.argv.slice(2).map(Number);
if (!(Number.isInteger(ROUNDS) && ROUNDS > 1 && Number.isInteger(SEED) && SEED >= 0 && SEED <= 0xffffffff)) throw new Error("usage: sim-check [rounds] [seed]");
const load = async (path) => (await runnerImport(fileURLToPath(new URL(`../src/utils/${path}`, import.meta.url)))).module;

const { RULE_PRESETS } = await load("rulePresets.js");
const { houseEdge } = await load("houseEdge.js");
const { cleanParams } = await load("sim/params.js");
const { playRun } = await load("sim/driver.js");
const { figures } = await load("sim/summary.js");

console.log(`Basic strategy, ${ROUNDS.toLocaleString("en-US")} rounds, 1 spot, flat bet, endless bankroll, seed ${SEED}. House edge in % of the first bet.`);
for (const [preset, rules] of Object.entries(RULE_PRESETS)) {
  const started = Date.now();
  const params = cleanParams({ v: 1, rules, spots: 1, rounds: 800, bankroll: 1, bet: 1, seed: SEED, strategy: {} });
  const { ev, ci } = figures(playRun({ ...params, rounds: ROUNDS, bankroll: Infinity }), 1);
  const estimate = houseEdge(params.rules);
  const pass = Math.abs(-ev - estimate) <= ci; // a bet of 1: money per 100 hands is percent of the bet
  if (!pass) process.exitCode = 1;
  console.log(`${pass ? "PASS" : "FAIL"}  ${preset.padEnd(14)} simulated ${(-ev).toFixed(3)}  95% ${(-ev - ci).toFixed(3)} to ${(-ev + ci).toFixed(3)}  estimate ${estimate.toFixed(3)}  (${Math.round((Date.now() - started) / 1000)} s)`);
}
