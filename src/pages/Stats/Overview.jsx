import { useCallback } from "react";
import BarRow from "../../components/Charts/BarRow";
import LineChart from "../../components/Charts/LineChart";
import Net from "../../components/Charts/Net";
import StatTile from "../../components/Charts/StatTile";
import { signed } from "../../utils/money";
import { getRecentRounds, getRoundStats } from "../../utils/playerEngine";
import { netByDay, netByRound, NOT_KEPT, percent } from "../../utils/stats";
import Loadable from "./Loadable";

const RATES = [["Won", "wins"], ["Pushed", "pushes"], ["Lost", "losses"], ["Blackjacks", "blackjacks"]];

// The four headline figures, the bankroll line (by round for the session, else by day) and the outcome rates. //
export default function Overview({ scope, byRound }) {
  const load = useCallback(async (stale) => {
    const query = await scope(stale);
    if (!query) return { stats: { rounds: 0 } };
    const [stats, recent] = await Promise.all([getRoundStats(query), byRound ? getRecentRounds(query, stale) : null]);
    return { stats, recent };
  }, [scope, byRound]);

  return (
    <Loadable load={load} isEmpty={({ stats }) => !stats.rounds}>
      {({ stats, recent }) => (
        <>
          <dl className="tiles">
            <StatTile label="Net"><Net value={stats.net} /></StatTile>
            <StatTile label="Rounds">{stats.rounds.toLocaleString("en-US")}</StatTile>
            <StatTile label="Hands">{stats.hands.toLocaleString("en-US")}</StatTile>
            <StatTile label="Accuracy">{stats.decisions ? `${percent(stats.decisions - stats.misses, stats.decisions)}%` : "—"}</StatTile>
          </dl>
          <p className="note">Net counts rounds. Rates count hands: a split counts twice.</p>
          <LineChart title={recent ? `Net by round${recent.more ? " (last 1,000 rounds)" : ""}` : "Net by day"} money format={signed}
            points={recent ? netByRound(recent.items) : netByDay(stats.daily)} head={[recent ? "Round" : "Day", "Net so far"]} />
          <BarRow title="Outcome rates (share of hands)" head={["Outcome", "Hands", "Rate"]} rows={RATES.map(([label, key]) => ({
            label, share: percent(stats[key], stats.hands), detail: `${stats[key]} of ${stats.hands} hands`,
          }))} />
          <p className="note">A blackjack also counts as won or pushed.</p>
          <p className="note">{NOT_KEPT}</p>
        </>
      )}
    </Loadable>
  );
}
