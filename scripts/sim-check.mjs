// `npm run sim:check` (#3): basic strategy per rules preset, against houseEdge.js's estimate. A preset passes when the estimate is inside
// the run's 99.8% range (sim-pass.mjs, z = 3.09); a miss exits 1. The rule is family-wise (#250): five presets at 95% each failed a correct
// engine about one run in four; at 99.8% each, all five together fail it about 1% of the time at most. The price: at the default length the
// range is about +-0.11% of the bet, so an error (engine or estimate) has to be larger than that to be caught half the time, and about
// 0.2% to be caught 99 times in 100 (the wrong soft-17 rule, 0.22%, is that size). By default each preset pools 10 seeds of 1,000,000 rounds
// (about 14 minutes). Seed rule: preset number p (0-based, in RULE_PRESETS order) uses seeds p*100+1 to p*100+10, so no two presets share
// one. The seeds are fixed, so a run repeats exactly. `-- <rounds>` plays that many rounds per pooled seed; `-- <rounds> <seed>` plays that
// one seed for every preset.
import { fileURLToPath } from "node:url";
import { runnerImport } from "vite";
import { judge } from "./sim-pass.mjs";

const [ROUNDS = 1_000_000, SEED] = process.argv.slice(2).map(Number);
const seedOk = SEED === undefined || (Number.isInteger(SEED) && SEED >= 0 && SEED <= 0xffffffff);
if (!(Number.isInteger(ROUNDS) && ROUNDS > 1 && seedOk)) throw new Error("usage: sim-check [rounds] [seed]");
const seedsFor = (p) => (SEED === undefined ? Array.from({ length: 10 }, (_, i) => p * 100 + i + 1) : [SEED]);
const count = (n) => n.toLocaleString("en-US");
const load = async (path) => (await runnerImport(fileURLToPath(new URL(`../src/utils/${path}`, import.meta.url)))).module;

const { RULE_PRESETS } = await load("rulePresets.js");
const { houseEdge } = await load("houseEdge.js");
const { cleanParams } = await load("sim/params.js");
const { playRun } = await load("sim/driver.js");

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
  const estimate = houseEdge(params.rules);
  const { edge, half, pass } = judge(pooled, estimate);
  if (!pass) process.exitCode = 1;
  console.log(`${pass ? "PASS" : "FAIL"}  ${preset.padEnd(14)} simulated ${edge.toFixed(3)}  99.8% ${(edge - half).toFixed(3)} to ${(edge + half).toFixed(3)}  estimate ${estimate.toFixed(3)}  seeds ${seeds.join(",")}, ${count(pooled.rounds)} rounds  (${Math.round((Date.now() - started) / 1000)} s)`);
}
console.log(`${count(total)} rounds in all.`);
