// A finished run as the page shows it and the server stores it (#3): { v: 1, ...figures, basic: figures | null, cells, step, series }.
// `figures`: rounds (with money on them), dealt, hands (a split counts twice), net, staked (initial bets only), ev and sd per 100 hands
// dealt to spots, in money (ci: ev's 95% half width), wins, losses (surrenders too), pushes, blackjacks, drawdown, brokeAt (round or null).
// ev, ci and sd (and `cells`) cover the whole length asked for, `evRounds` rounds with money on them, whatever the bankroll; the other
// figures and the series are the session as played, which stops when it goes broke.
// `cells`: [chart cell, strategy's move, basic's move, times, cost per $1 bet or null]. `series[i]`: net after min((i + 1) * step, dealt)
// rounds, whole units, from 0 before the first.
import { cents } from "../blackjackLogic";
import { missCost } from "../odds/cost";
import { basicChart } from "../strategy/charts";
import { minimumBet, playRun, SERIES_POINTS } from "./driver";

export const SUMMARY_LIMIT = 4000; // characters: what the runs API stores
const CELLS = 10;
const COUNTS = ["rounds", "dealt", "hands", "net", "staked", "wins", "losses", "pushes", "blackjacks", "drawdown"];

// From the per-round samples. Every counted round dealt one hand to each of `spots`, so ev compares with the house edge.
export function figures(tally, spots) {
  const { rounds, net, squares } = tally.full ?? tally;
  const mean = rounds ? net / rounds : 0;
  const sd = rounds > 1 ? Math.sqrt(Math.max(0, (squares - rounds * mean * mean) / (rounds - 1))) : null;
  return {
    ...Object.fromEntries(COUNTS.map((key) => [key, tally[key]])),
    evRounds: rounds,
    ev: rounds ? cents((mean / spots) * 100) : null,
    ci: sd === null ? null : cents((1.96 * sd * 100) / (spots * Math.sqrt(rounds))),
    sd: sd === null ? null : cents(sd * Math.sqrt(100 / spots)),
    brokeAt: tally.brokeAt,
  };
}

// The dearest of the differences: how often each came up times what it costs.
function breakdown(differences, rules) {
  return [...differences].map(([key, times]) => {
    const [cell, move, basic] = key.split(" ");
    const cost = missCost(cell, [{ a: move, want: basic }], rules);
    return [cell, move, basic, times, cost === null ? null : Math.round(cost * 10000) / 10000];
  }).sort((x, y) => y[3] * (y[4] ?? 0) - x[3] * (x[4] ?? 0)).slice(0, CELLS);
}

// Halves the line's points until the summary fits what the server stores. Point i (0-based) is at round min((i + 1) * step, dealt): the odd
// indexes are on the doubled step, and the last point (at `dealt`) is kept even when its index is even.
export function fit(summary) {
  let fitted = summary;
  while (fitted.series.length > 1 && JSON.stringify(fitted).length > SUMMARY_LIMIT) {
    fitted = { ...fitted, step: fitted.step * 2, series: fitted.series.filter((_, i, all) => i % 2 === 1 || i === all.length - 1) };
  }
  return fitted;
}

// `params` as cleanParams returns it. `onProgress(share)`: 0 to 1, a hundred times or so. Anything but plain basic strategy is played
// twice: basic strategy at the smallest bet replays the same shoes for comparison.
export function runSimulation(params, onProgress) {
  const { rules, spots, rounds, strategy } = params;
  const basic = basicChart(rules);
  const plain = strategy.chart === basic && !strategy.deviations && !strategy.betRamp && !params.betting;
  const total = plain ? rounds : 2 * rounds;
  const every = Math.ceil(total / 100);
  const progress = (before) => onProgress && ((dealt) => (before + dealt) % every === 0 && onProgress((before + dealt) / total));

  const tally = playRun(params, { basic: strategy.chart === basic ? undefined : basic, onRound: progress(0) });
  const compare = plain ? null : playRun(
    { ...params, bet: minimumBet(params), betting: null, strategy: { ...strategy, chart: basic, deviations: false, betRamp: null } },
    { onRound: progress(rounds) },
  );
  return fit({
    v: 1,
    ...figures(tally, spots),
    basic: compare && figures(compare, spots),
    cells: breakdown(tally.differences, rules),
    step: tally.step,
    series: tally.series,
  });
}

const number = (v) => (Number.isFinite(v) ? v : 0);
const orNull = (v) => (Number.isFinite(v) ? v : null);
const text = (v) => (typeof v === "string" ? v.slice(0, 12) : "");
const list = (v, limit) => (Array.isArray(v) ? v.slice(0, limit) : []);

const readFigures = (f) => ({
  ...Object.fromEntries(COUNTS.map((key) => [key, number(f?.[key])])),
  evRounds: number(f?.evRounds ?? f?.rounds), ev: orNull(f?.ev), ci: orNull(f?.ci), sd: orNull(f?.sd), brokeAt: orNull(f?.brokeAt),
});

// A saved run's summary is client-written JSON the server returns as it got it: the same shape out, numbers and short strings only.
// null when it is not a version 1 summary.
export function readSummary(raw) {
  if (raw?.v !== 1) return null;
  return {
    v: 1,
    ...readFigures(raw),
    basic: raw.basic && typeof raw.basic === "object" ? readFigures(raw.basic) : null,
    cells: list(raw.cells, CELLS).map((row) => [text(row?.[0]), text(row?.[1]), text(row?.[2]), number(row?.[3]), orNull(row?.[4])]),
    step: Math.max(1, number(raw.step)),
    series: list(raw.series, SERIES_POINTS).map(number),
  };
}
