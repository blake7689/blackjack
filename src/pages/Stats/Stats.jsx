import { useCallback, useState } from "react";
import { useNavigate } from "react-router-dom";
import { LoadingScreen, SignedOut } from "../../components/PageScreens/PageScreens";
import { HintLayer, PageHead, Section } from "../../components/SettingsControls/Controls";
import { Icon } from "../../components/TopBar/TableMenu";
import { useGameState } from "../../hooks/useGame";
import { useNavActions } from "../../hooks/useNavActions";
import { usePlayer } from "../../hooks/usePlayer";
import { useSections } from "../../hooks/useSections";
import { useBetting, useStrategies } from "../../hooks/useStrategies";
import { getSessionStart } from "../../utils/playerEngine";
import { RULE_PRESETS } from "../../utils/rulePresets";
import { RANGES, rangeStart } from "../../utils/stats";
import History from "./History";
import Overview from "./Overview";
import Simulator from "./Simulator";
import Strategy from "./Strategy";
import "./Stats.css";

// Analytics (#15): Settings' shell. One filter row scopes every section (the simulator only its "Your play" line); a section is mounted, and so
// fetched, only while it is open. //
const SECTIONS = ["overview", "history", "strategy", "simulator"];
const PARTS = [
  ["overview", "Overview", "Net, accuracy and bankroll", Overview],
  ["history", "History", "Rounds by shoe", History],
  ["strategy", "Strategy", "Tips, betting and accuracy", Strategy],
  ["simulator", "Simulator", "Thousands of hands in seconds", Simulator],
];

// Nothing is drawn until the saved settings are in (`starting`): the simulator's form copies them, and a strategy picked before would be lost (#238).
export default function Stats() {
  const { player, notice } = usePlayer();
  const { starting } = useGameState();
  if (!player) return <SignedOut notice={notice} to="see your stats" />;
  return starting ? <LoadingScreen /> : <Analytics />;
}

function Analytics() {
  const { getShoeKey } = usePlayer();
  const nav = useNavigate();
  const { goSettings } = useNavActions();
  const { open, toggle } = useSections(SECTIONS);
  const strategies = useStrategies();
  const betting = useBetting();
  const dirty = strategies.dirty || betting.dirty; // unsaved editor work, kept while the section is closed
  const [range, setRange] = useState("all");
  const [preset, setPreset] = useState("");
  // What a section's requests are scoped by, asked at each load; null = nothing to fetch (Session with no round yet, or the section has gone).
  const scope = useCallback(async (stale) => {
    if (range !== "session") return { from: rangeStart(range), preset };
    const from = await getSessionStart(getShoeKey(), stale);
    return from && !stale() ? { from, preset } : null;
  }, [range, preset, getShoeKey]);

  return (
    <HintLayer className="settings-screen stats">
      <PageHead title="Analytics" onBack={() => nav("/game")}>
        <button type="button" className="icon-btn" aria-label="Settings" onClick={() => goSettings()}><Icon id="i-settings" /></button>
      </PageHead>
      <div className="s-body">
        <div className="st-filters">
          <div>
            <label htmlFor="st-range">Range</label>
            <select id="st-range" value={range} onChange={(e) => setRange(e.target.value)}>
              {RANGES.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="st-rules">Rules</label>
            <select id="st-rules" value={preset} onChange={(e) => setPreset(e.target.value)}>
              <option value="">All</option>
              {Object.keys(RULE_PRESETS).map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </div>
        </div>
        {PARTS.map(([id, title, summary, part]) => {
          const Body = part;
          return (
            <Section key={id} id={id} title={title} summary={summary} dirty={dirty && id === "strategy"} open={open === id} onToggle={toggle(id)}>
              {/* keyed by the filters: a change starts the section over, so an older answer has nowhere to land. The simulator is not: that would end a run. */}
              {open === id && <Body key={id === "simulator" ? id : `${range}|${preset}`} scope={scope} byRound={range === "session"} preset={preset} />}
            </Section>
          );
        })}
      </div>
    </HintLayer>
  );
}
