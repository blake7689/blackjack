import { useCallback } from "react";
import BarRow from "../../components/Charts/BarRow";
import LineChart from "../../components/Charts/LineChart";
import Net from "../../components/Charts/Net";
import StatTile from "../../components/Charts/StatTile";
import { money, signed } from "../../utils/money";
import { cents } from "../../utils/blackjackLogic";
import { getRecentRounds, getRoundStats } from "../../utils/playerEngine";
import { dealerCards, netByDay, netByRound, NOT_KEPT, percent } from "../../utils/stats";
import Loadable from "./Loadable";

const RATES = [["Won", "wins"], ["Pushed", "pushes"], ["Lost", "losses"], ["Blackjacks", "blackjacks"]];

const count = (n) => n.toLocaleString("en-US");
const rounds = (n) => `${count(n)} ${n === 1 ? "round" : "rounds"}`;
const cardNames = (ups) => ups.map((up) => (up === 11 ? "Ace" : up)).join(", ");

function DealerTile({ label, card }) {
  return (
    <StatTile label={label}>
      {cardNames(card.ups)}
      <small>{money(cents(100 * (1 + card.rate)))} back per {money(100)} bet, {rounds(card.rounds)}</small>
    </StatTile>
  );
}

// What the missed moves gave up: an estimate, so it says so, and how many of the rounds with mistakes it covers.
function MistakeTile({ stats }) {
  const { mistakeCost, mistakeCostRounds: known, missRounds: missed, decisions } = stats;
  let value = money(mistakeCost);
  let note = known < missed ? `Estimate for ${count(known)} of ${rounds(missed)} with mistakes; the others have no estimate.` : `Estimate over ${rounds(missed)} with mistakes.`;
  if (!missed) [value, note] = decisions ? ["No mistakes", null] : ["—", "No moves to grade."];
  else if (!known) [value, note] = ["Not known", `No estimate for the ${rounds(missed)} with mistakes.`];
  return (
    <StatTile label="What mistakes cost" wide>
      {value}
      {note && <small>{note}</small>}
      {known > 0 && <small>What the strategy's moves were worth on average, less what yours were, on the cards seen at the time. Not money taken from you.</small>}
      {known > 0 && mistakeCost === 0 && <small>On the cards seen, your moves were worth about as much as the strategy's, or more.</small>}
    </StatTile>
  );
}

// The further figures (#252). A figure the API does not send is left out, never shown as 0.
function More({ stats }) {
  const { stake, net, biggestWin, biggestLoss, bestStreak, missRounds } = stats;
  const cards = dealerCards(stats.dealer);
  const compared = cards && cards.best.rate !== cards.worst.rate;
  return (
    <>
      <dl className="tiles">
        {stake > 0 && (
          <>
            <StatTile label="Total bet">{money(stake)}<small>Doubles, splits and insurance too.</small></StatTile>
            <StatTile label="Average bet">{money(cents(stake / stats.rounds))}<small>Per round.</small></StatTile>
            <StatTile label={`Return per ${money(100)} bet`}>
              {money(cents((100 * (stake + net)) / stake))}
              <small>What came back, stake included. Under {money(100)} is a loss.</small>
            </StatTile>
          </>
        )}
        {bestStreak != null && <StatTile label="Best winning streak">{bestStreak ? rounds(bestStreak) : "None"}<small>Won in a row; pushes skipped.</small></StatTile>}
        {biggestWin != null && <StatTile label="Biggest win">{biggestWin ? <Net value={biggestWin} /> : "None"}<small>In one round.</small></StatTile>}
        {biggestLoss != null && <StatTile label="Biggest loss">{biggestLoss ? <Net value={-biggestLoss} /> : "None"}<small>In one round.</small></StatTile>}
        {compared && (
          <>
            <DealerTile label="Best dealer card" card={cards.best} />
            <DealerTile label="Worst dealer card" card={cards.worst} />
          </>
        )}
        {missRounds != null && <MistakeTile stats={stats} />}
      </dl>
      {compared && <p className="note">Dealer cards are ranked by what came back per {money(100)} bet; 10 includes J, Q and K. Over few rounds this is mostly luck.</p>}
      {Array.isArray(stats.dealer) && !compared && <p className="note">Best and worst dealer card: nothing to compare yet.</p>}
      {cards && cards.covered < stats.rounds && <p className="note">The dealer card is on record for {count(cards.covered)} of {rounds(stats.rounds)}.</p>}
    </>
  );
}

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
          <p className="note">Win and loss rates count each hand, so a split counts twice.</p>
          <LineChart title={recent ? `Net by round${recent.more ? " (last 1,000 rounds)" : ""}` : "Net by day"} money format={signed}
            points={recent ? netByRound(recent.items) : netByDay(stats.daily)} head={[recent ? "Round" : "Day", "Net so far"]} />
          <More stats={stats} />
          <BarRow title="Outcome rates (share of hands)" head={["Outcome", "Hands", "Rate"]} rows={RATES.map(([label, key]) => ({
            label, share: percent(stats[key], stats.hands), detail: `${count(stats[key])} of ${count(stats.hands)} hands`,
          }))} />
          <p className="note">A blackjack also counts as won or pushed.</p>
          <p className="note">{NOT_KEPT}</p>
        </>
      )}
    </Loadable>
  );
}
