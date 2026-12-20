// `npm run sim:check` (#3): basic strategy per rules preset, against houseEdge.js's estimate. A preset passes when the estimate is inside
// the run's 95% range; a miss exits 1. By default each preset pools 5 seeds of 1,000,000 rounds (about 7 minutes). Seed rule: preset
// number p (0-based, in RULE_PRESETS order) uses seeds p*100+1 to p*100+5, so no two presets share one. The seeds are fixed, so a run
// repeats exactly. `-- <rounds>` plays that many rounds per pooled seed; `-- <rounds> <seed>` plays that one seed for every preset.
import { fileURLToPath } from "node:url";
import { runnerImport } from "vite";

const [ROUNDS = 1_000_000, SEED] = process.argv.slice(2).map(Number);
const seedOk = SEED === undefined || (Number.isInteger(SEED) && SEED >= 0 && SEED <= 0xffffffff);
if (!(Number.isInteger(ROUNDS) && ROUNDS > 1 && seedOk)) throw new Error("usage: sim-check [rounds] [seed]");
const seedsFor = (p) => (SEED === undefined ? [1, 2, 3, 4, 5].map((n) => p * 100 + n) : [SEED]);
const count = (n) => n.toLocaleString("en-US");
const load = async (path) => (await runnerImport(fileURLToPath(new URL(`../src/utils/${path}`, import.meta.url)))).module;

const { RULE_PRESETS } = await load("rulePresets.js");
const { houseEdge } = await load("houseEdge.js");
const { cleanParams } = await load("sim/params.js");
const { playRun } = await load("sim/driver.js");
const { figures } = await load("sim/summary.js");

console.log("Basic strategy, 1 spot, flat bet, endless bankroll. House edge in % of the first bet.");
let total = 0;
for (const [p, [preset, rules]] of Object.entries(RULE_PRESETS).entries()) {
  const started = Date.now();
  const seeds = seedsFor(p);
  const pooled = { rounds: 0, net: 0, squares: 0 };
  let params;
  for (const seed of seeds) {
    params = cleanParams({ v: 1, rules, spots: 1, rounds: 800, bankroll: 1, bet: 1, seed, strategy: {} });
    const tally = playRun({ ...params, rounds: ROUNDS, bankroll: Infinity });
    for (const key of Object.keys(pooled)) pooled[key] += tally[key];
  }
  total += pooled.rounds;
  const { ev, ci } = figures(pooled, 1);
  const estimate = houseEdge(params.rules);
  const pass = Math.abs(-ev - estimate) <= ci; // a bet of 1: money per 100 hands is percent of the bet
  if (!pass) process.exitCode = 1;
  console.log(`${pass ? "PASS" : "FAIL"}  ${preset.padEnd(14)} simulated ${(-ev).toFixed(3)}  95% ${(-ev - ci).toFixed(3)} to ${(-ev + ci).toFixed(3)}  estimate ${estimate.toFixed(3)}  seeds ${seeds.join(",")}, ${count(pooled.rounds)} rounds  (${Math.round((Date.now() - started) / 1000)} s)`);
}
console.log(`${count(total)} rounds in all.`);
