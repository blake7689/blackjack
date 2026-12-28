// The pass rule of `npm run sim:check` (#250): the estimate must be inside the run's 99.8% range.
import { describe, it, expect } from "vitest";
import { judge, Z } from "./sim-pass.mjs";

// A tally like the real one: the player `edge` percent behind over `rounds` flat bets of 1, squares about 1.3 x rounds (doubles, splits).
const tally = (rounds, edge) => {
  const losses = Math.round((rounds * (1 + edge / 100)) / 2);
  return { rounds, net: rounds - 2 * losses, squares: rounds * 1.3 };
};

describe("judge", () => {
  it("uses the two-sided 99.8% multiple of the standard error", () => {
    expect(Z).toBe(3.09);
    // four bets of +-1, net 0: variance 4/3, so 100 * 3.09 * sqrt(4/3) / 2
    expect(judge({ rounds: 4, net: 0, squares: 4 }, 0).half).toBeCloseTo(178.401, 3);
  });

  it("reports the house edge as what the player lost, in percent", () => {
    expect(judge(tally(5_000_000, 0.5), 0.5).edge).toBeCloseTo(0.5, 3);
  });

  it("passes a correct estimate and fails a wrong one, above or below", () => {
    const run = tally(10_000_000, 0.5); // the real check's size: +-0.111%
    expect(judge(run, 0.45).pass).toBe(true);
    expect(judge(run, 0.72).pass).toBe(false); // a 0.22% rule error: dealer hits soft 17
    expect(judge(run, 0.28).pass).toBe(false);
  });

  it("draws the line at the edge of the range", () => {
    const run = tally(1_000_000, 0.5);
    const { edge, half } = judge(run, 0);
    for (const side of [1, -1]) {
      expect(judge(run, edge + side * half * 0.999999).pass).toBe(true);
      expect(judge(run, edge + side * half * 1.000001).pass).toBe(false);
    }
  });
});
