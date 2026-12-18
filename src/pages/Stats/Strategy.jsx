import { useCallback, useState } from "react";
import LineChart from "../../components/Charts/LineChart";
import { Radio, Row } from "../../components/SettingsControls/Controls";
import { useGameActions, useGameState } from "../../hooks/useGame";
import { getRecentRounds, getRoundStats } from "../../utils/playerEngine";
import { APP_SETTINGS } from "../../utils/ruleCatalog";
import { dayLabel, percent, topMisses } from "../../utils/stats";
import { STRATEGIES } from "../../utils/strategy/recommend";
import Loadable from "./Loadable";

const asPercent = (n) => `${n}%`;

// The active strategy (the setting Settings > Gameplay has too), accuracy by day and the most missed chart cells of the latest 1,000 rounds. //
export default function Strategy({ scope }) {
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
                  ? <ol className="misses">{misses.map((m) => <li key={m.cell}>{m.text}</li>)}</ol>
                  : <p className="note">No misses</p>}
              </div>
            </>
          );
        }}
      </Loadable>
    </>
  );
}
