import { useCallback, useState } from "react";
import LineChart from "../../components/Charts/LineChart";
import { Group, Radio, Row, Switch } from "../../components/SettingsControls/Controls";
import BettingPicker from "../../components/StrategyPicker/BettingPicker";
import StrategyPicker from "../../components/StrategyPicker/StrategyPicker";
import { useAnalysis } from "../../hooks/useAnalysis";
import { useGameActions, useGameState } from "../../hooks/useGame";
import { getRecentRounds, getRoundStats } from "../../utils/playerEngine";
import { APP_SETTINGS, HOUSE_EDGE_NOTE, MOVE_HINTS, MOVE_HINTS_OFF, oddsNote, STRATEGY_HELP, UNLOADED_SAVE } from "../../utils/ruleCatalog";
import { dayLabel, percent, topMisses } from "../../utils/stats";
import { RULE_PRESETS } from "../../utils/rulePresets";
import BettingEditor from "./BettingEditor";
import Editor from "./Editor";
import Loadable from "./Loadable";

const asPercent = (n) => `${n}%`;
const FAILED_SAVE = "Couldn't save to your account. The strategy applies here until you reload.";

// The missed cells, each with what it costs per $1 on a full shoe of `rules` once the worker has worked it out. A cost of nothing or less
// (a count deviation a full shoe doesn't bear out), or a move these rules don't have, shows none.
function Misses({ misses, rules }) {
  const answer = useAnalysis(JSON.stringify({ type: "costs", rules, cells: misses.map(({ cell, misses: made }) => ({ cell, misses: made })) }));
  return (
    <ol className="misses">
      {misses.map(({ cell, text }) => {
        const share = Math.round((answer?.costs[cell] ?? 0) * 100);
        return <li key={cell}>{text}{share > 0 && ` · ≈ −${share}% of the bet each`}</li>;
      })}
    </ol>
  );
}

const hintOf = (choices, value) => choices.find((c) => c.value === value).hint;

// Every strategy setting (#3, #252; saved at once), accuracy by day and the most missed chart cells of the latest 1,000 rounds, then the player's
// own strategies and betting strategies (there with no round played too). //
export default function Strategy({ scope, preset }) {
  const { settings, settingsUnloaded } = useGameState();
  const { changeSettings } = useGameActions();
  const [failed, setFailed] = useState("");
  const pick = (values) => {
    setFailed("");
    changeSettings(values).catch(() => setFailed(settingsUnloaded ? UNLOADED_SAVE : FAILED_SAVE));
  };
  const text = (key) => APP_SETTINGS[key];
  const coach = settings.strategyHelp === "coach";
  const load = useCallback(async (stale) => {
    const query = await scope(stale);
    if (!query) return { stats: { rounds: 0 } };
    const [stats, recent] = await Promise.all([getRoundStats(query), getRecentRounds(query, stale)]);
    return { stats, recent };
  }, [scope]);

  return (
    <>
      <Group title="Tips">
        <Row id="strategyHelp" label={text("strategyHelp").label} hint={text("strategyHelp").hint} note={hintOf(STRATEGY_HELP, settings.strategyHelp)}>
          {STRATEGY_HELP.map(({ value, label }) => <Radio key={value} checked={settings.strategyHelp === value} data-pick-help={value} onClick={() => pick({ strategyHelp: value })}><span>{label}</span></Radio>)}
        </Row>
        {/* only Coach shows a move before you play: otherwise the choice is kept, dimmed but focusable, and says why */}
        <Row id="moveHint" label={text("moveHint").label} hint={text("moveHint").hint} note={coach ? hintOf(MOVE_HINTS, settings.moveHint) : MOVE_HINTS_OFF}>
          {MOVE_HINTS.map(({ value, label }) => (
            <Radio key={value} checked={settings.moveHint === value} aria-disabled={!coach || undefined} data-pick-hint={value} onClick={() => coach && pick({ moveHint: value })}><span>{label}</span></Radio>
          ))}
        </Row>
        <Switch id="showOdds" label={text("showOdds").label} hint={text("showOdds").hint} note={oddsNote(settings.showOdds)} checked={settings.showOdds} onChange={(showOdds) => pick({ showOdds })} />
      </Group>
      <Group title="Playing">
        <StrategyPicker value={settings.strategyId} bettingId={settings.bettingId} suggest={settings.suggestBets} onPick={(strategyId) => pick({ strategyId })} />
      </Group>
      <Group title="Betting">
        <BettingPicker value={settings.bettingId} strategyId={settings.strategyId} help={settings.strategyHelp} suggest={settings.suggestBets} onPick={(bettingId) => pick({ bettingId })} />
        <Switch id="suggestBets" label={text("suggestBets").label} hint={text("suggestBets").hint} checked={settings.suggestBets} onChange={(suggestBets) => pick({ suggestBets })} />
        <p className="note">{HOUSE_EDGE_NOTE}</p>
      </Group>
      {failed && <p className="st-err" role="alert">{failed}</p>}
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
      <Editor />
      <BettingEditor />
    </>
  );
}
