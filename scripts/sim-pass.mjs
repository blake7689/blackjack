// The pass rule of `npm run sim:check` (scripts/sim-check.mjs, where the reason is written). Pure.
export const Z = 3.09; // two-sided 99.8%

// `tally`: the pooled per-round samples of a flat bet of 1 (rounds, net, sum of squares). `estimate` and the answers are in % of the bet.
export function judge({ rounds, net, squares }, estimate) {
  const mean = net / rounds;
  const half = (100 * Z * Math.sqrt((squares - rounds * mean * mean) / (rounds - 1))) / Math.sqrt(rounds);
  const edge = -100 * mean;
  return { edge, half, pass: Math.abs(edge - estimate) <= half };
}
