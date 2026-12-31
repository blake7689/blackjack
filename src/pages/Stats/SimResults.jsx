import { useEffect, useState } from "react";
import LineChart from "../../components/Charts/LineChart";
import Net from "../../components/Charts/Net";
import StatTile from "../../components/Charts/StatTile";
import { cents } from "../../utils/blackjackLogic";
import { money, signed } from "../../utils/money";
import { getRoundStats } from "../../utils/playerEngine";
import { CUSTOM, rulePresetOf } from "../../utils/rulePresets";
import { HOUSE_EDGE_NOTE } from "../../utils/ruleCatalog";
import { differenceText, runTitle } from "../../utils/sim/view";
import { percent } from "../../utils/stats";

// A simulated expected value never shows without its 95% range; under two rounds there is neither.
export function Ev({ figures }) {
  if (figures?.ev == null || figures.ci == null) return "—";
  return (
    <>
      <Net value={figures.ev} /> per 100 hands ± {money(figures.ci)}
      {Math.abs(figures.ev) <= figures.ci && <small className="ev-close">Too close to tell if this wins or loses.</small>}
    </>
  );
}

const count = (n) => n.toLocaleString("en-US");
const rate = (part, whole) => (whole ? `${percent(part, whole)}%` : "—");
const broke = (round) => (round === null ? "No" : round ? `Round ${count(round)}` : "Before the first round");

const FIGURES = [
  ["SD per 100 hands", (f) => (f.sd === null ? "—" : money(f.sd))],
  ["Rounds", (f) => count(f.rounds)],
  ["Hands", (f) => count(f.hands)],
  ["Largest drawdown", (f) => money(f.drawdown)],
  ["Went broke", (f) => broke(f.brokeAt)],
  ["Won", (f) => rate(f.wins, f.hands)],
  ["Pushed", (f) => rate(f.pushes, f.hands)],
  ["Lost", (f) => rate(f.losses, f.hands)],
  ["Blackjacks", (f) => rate(f.blackjacks, f.hands)],
];
// Beside basic strategy the headline two are compared as well.
const COMPARED = [["Net", (f) => <Net value={f.net} />], ["EV", (f) => <Ev figures={f} />], ...FIGURES];

// The player's own real result under the same preset, over the page's Range. Nothing when there are no rounds or the call fails.
function YourPlay({ preset, scope }) {
  const [stats, setStats] = useState(null);
  useEffect(() => {
    let stale = false;
    setStats(null);
    const load = async () => {
      const query = await scope(() => stale);
      if (!query) return;
      const answer = await getRoundStats({ from: query.from, preset });
      if (!stale && answer.hands > 0) setStats(answer);
    };
    load().catch(() => {});
    return () => { stale = true; };
  }, [preset, scope]);

  return stats && (
    <>
      <p className="sim-play">
        Your play on {preset}, at your own bets: <Net value={cents((stats.net / stats.hands) * 100)} /> per 100 hands over {count(stats.hands)} hands
      </p>
      {/* the stats API sends no spot count, so this figure cannot be made the way the run's is */}
      <p className="note">Here a split counts as two hands. The run's expected value counts only hands dealt to spots, so don't compare the two directly.</p>
    </>
  );
}

// A run's figures: `summary` as the worker or readSummary gives it, `params` as cleanParams does (null when a stored run's cannot be read). //
export default function SimResults({ params, summary, scope }) {
  const { basic, cells, series, step, dealt } = summary;
  const columns = basic ? [summary, basic] : [summary];
  const points = [{ label: "Start", value: 0 }, ...series.map((value, i) => ({ label: `Round ${count(Math.min((i + 1) * step, dealt))}`, value }))];
  const preset = params ? rulePresetOf(params.rules) : CUSTOM;
  const betting = params?.betting; // a betting strategy (#252): the runs differ in how much they bet, so say that too
  const rows = betting ? [...FIGURES, ["Average bet", (f) => (f.rounds ? money(cents(f.staked / (f.rounds * params.spots))) : "—")]] : FIGURES;

  return (
    <div className="sim-res">
      {params && (
        <>
          <p className="sim-what">{runTitle(params)}</p>
          <p className="note">
            {params.spots} spot{params.spots > 1 ? "s" : ""}, bankroll {money(params.bankroll)}, {betting ? `bets by ${betting.name}` : params.strategy.betRamp ? "bets by the ramp" : `bet ${money(params.bet)}`}, seed {params.seed}
          </p>
        </>
      )}
      <dl className="tiles sim-tiles">
        <StatTile label="Net"><Net value={summary.net} /></StatTile>
        <StatTile label="Expected value"><Ev figures={summary} /></StatTile>
      </dl>
      {/* each column that went broke, the comparison included. No round count: evRounds leaves out the rounds a bet ramp sat out. */}
      {columns.map(({ brokeAt, evRounds, rounds }, i) => brokeAt !== null && evRounds > rounds && (
        <p className="note" key={i}>
          {i ? "Basic strategy" : "This run"} went broke {brokeAt ? `at round ${count(brokeAt)}` : "before the first round"}. Its expected value{!i && cells.length > 0 ? ", SD and differences from basic" : " and SD"} cover the whole run; its other figures stop there.
        </p>
      ))}
      {summary.evRounds < 10000 && <p className="note">Too short to tell strategies apart</p>}
      <table className="figs">
        <caption>{!basic ? "This run" : betting ? "This run beside basic strategy at a flat bet on the same shoes" : "This run beside basic strategy on the same shoes"}</caption>
        {basic && <thead><tr><td /><th scope="col">This run</th><th scope="col">Basic</th></tr></thead>}
        <tbody>
          {(basic ? [...COMPARED.slice(0, 2), ...rows] : rows).map(([name, show]) => (
            <tr key={name}><th scope="row">{name}</th>{columns.map((figures, i) => <td key={i}>{show(figures)}</td>)}</tr>
          ))}
        </tbody>
      </table>
      <p className="note">Rates count hands: a split counts twice.</p>
      {betting && <p className="note">{HOUSE_EDGE_NOTE}</p>}
      <LineChart title="Bankroll: net by round" money format={signed} points={points} head={["Round", "Net so far"]} />
      {series.length < dealt && <p className="note">The line skips some rounds, so a short dip may not show. Largest drawdown counts every round.</p>}
      {cells.length > 0 && (
        <>
          <h4>Where it differs from basic strategy</h4>
          <ul className="misses">{cells.map((row, i) => <li key={i}>{differenceText(row)}</li>)}</ul>
        </>
      )}
      {preset !== CUSTOM && <YourPlay preset={preset} scope={scope} />}
    </div>
  );
}
