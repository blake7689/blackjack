import { useCallback, useState } from "react";
import LineChart from "../../components/Charts/LineChart";
import { Radio, Row } from "../../components/SettingsControls/Controls";
import { useAnalysis } from "../../hooks/useAnalysis";
import { useGameActions, useGameState } from "../../hooks/useGame";
import { getRecentRounds, getRoundStats } from "../../utils/playerEngine";
import { APP_SETTINGS } from "../../utils/ruleCatalog";
import { dayLabel, percent, topMisses } from "../../utils/stats";
import { RULE_PRESETS } from "../../utils/rulePresets";
import { STRATEGIES } from "../../utils/strategy/recommend";
import Loadable from "./Loadable";

const asPercent = (n) => `${n}%`;

// The missed cells, each with what it costs per $1 on a full shoe of `rules` once the worker has worked it out. A cost of nothing or less
// (a count deviation a full shoe doesn't bear out), or a move these rules don't have, shows none.
function Misses({ misses, rules }) {
  const answer = useAnalysis(JSON.stringify({ type: "costs", rules, cells: misses.map(({ cell, misses: made }) => ({ cell, misses: made })) }));
  return (
    <ol className="misses">
      {misses.map(({ cell, text }) => {
        const cents = Math.round((answer?.costs[cell] ?? 0) * 100);
        return <li key={cell}>{text}{cents > 0 && ` · ≈ −${cents}¢ each`}</li>;
      })}
    </ol>
  );
}

// The active strategy (the setting Settings > Gameplay has too), accuracy by day and the most missed chart cells of the latest 1,000 rounds. //
export default function Strategy({ scope, preset }) {
  const { settings } = useGameState();
  const { changeSettings } = useGameActions();
  const [failed, setFailed] = useState(false);
  const pick = (strategyId) => {
    setFailed(false);
    changeSettings({ strategyId }).catch(() => setFailed(true));
  };
  const load = useCallback(async (stale) => {
    const query = await scope(stale);
    if (!query) return { stats: { rounds: 0 } };
    const [stats, recent] = await Promise.all([getRoundStats(query), getRecentRounds(query, stale)]);
    return { stats, recent };
  }, [scope]);
  const { label, hint } = APP_SETTINGS.strategyId;

  return (
    <>
      <Row id="strategyId" label={label} hint={hint}>
        {Object.values(STRATEGIES).map(({ id, name }) => <Radio key={id} checked={settings.strategyId === id} data-pick-strategy={id} onClick={() => pick(id)}><span>{name}</span></Radio>)}
      </Row>
      {failed && <p className="st-err" role="alert">Couldn&apos;t save to your account. The strategy applies here until you reload.</p>}
      <Loadable load={load} isEmpty={({ stats }) => !stats.rounds}>
        {({ stats, recent }) => {
          // A day with nothing graded has no accuracy: it is left out, not drawn as 0%.
          const days = stats.daily.filter((d) => d.decisions > 0).map((d) => ({ label: dayLabel(d.date), value: percent(d.decisions - d.misses, d.decisions) }));
          const misses = topMisses(recent.items);
          return (
            <>
              {days.length > 0
                ? <LineChart title="Accuracy by day" points={days} max={100} format={asPercent} head={["Day", "Accuracy"]} />
                : <p className="st-msg">No graded decisions yet</p>}
              <div className="grp">
                <h3>Most missed{recent.more && " (last 1,000 rounds)"}</h3>
                {misses.length > 0
                  ? <Misses misses={misses} rules={{ ...settings, ...RULE_PRESETS[preset] }} />
                  : <p className="note">No misses</p>}
              </div>
            </>
          );
        }}
      </Loadable>
    </>
  );
}
