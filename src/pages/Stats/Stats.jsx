import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { LoadingScreen, SignedOut } from "../../components/PageScreens/PageScreens";
import ConfirmDialog from "../../components/SettingsControls/ConfirmDialog";
import { HintLayer, PageHead, Section } from "../../components/SettingsControls/Controls";
import SaveBar from "../../components/SettingsControls/SaveBar";
import { Icon } from "../../components/TopBar/TableMenu";
import { useGameState } from "../../hooks/useGame";
import { useNavActions } from "../../hooks/useNavActions";
import { usePlayer } from "../../hooks/usePlayer";
import { useSections } from "../../hooks/useSections";
import { useBetting, useStrategies } from "../../hooks/useStrategies";
import { useStrategyForm } from "../../hooks/useStrategyForm";
import { leaveGuard } from "../../utils/leaveGuard";
import { getSessionStart } from "../../utils/playerEngine";
import { CUSTOM, RULE_PRESETS } from "../../utils/rulePresets";
import { RANGES, rangeStart } from "../../utils/stats";
import History from "./History";
import Overview from "./Overview";
import Simulator from "./Simulator";
import Strategy from "./Strategy";
import "./Stats.css";

// Analytics (#15): Settings' shell. One filter row scopes every section (the simulator only its "Your play" line); a section is mounted, and so
// fetched, only while it is open. The one thing edited here, the Strategy section's choices and editors, saves from the page's bar (#256). //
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
  const { open, toggle, reveal } = useSections(SECTIONS);
  const openNow = useRef(open); // a save's refusal answers later: by then another section may be open
  useEffect(() => { openNow.current = open; });
  const form = useStrategyForm(() => { if (openNow.current !== "strategy") reveal("strategy"); });
  // Leaving the Strategy section, or the page, closes its editors, unless they hold unsaved edits. A filter change is not leaving.
  const { closeClean: closeStrategy, dirty: strategyDirty } = useStrategies();
  const { closeClean: closePlan, dirty: planDirty } = useBetting();
  const closeEditors = useCallback(() => { closeStrategy?.(); closePlan?.(); }, [closeStrategy, closePlan]);
  // `dirty`: a save answered after the leaving makes a kept editor clean, on another section or with the page gone (then: on the next visit).
  useEffect(() => { if (open !== "strategy") closeEditors(); }, [open, closeEditors, strategyDirty, planDirty]);
  useEffect(() => { closeEditors(); return closeEditors; }, [closeEditors]);
  const [range, setRange] = useState("all");
  const [preset, setPreset] = useState("");
  // What a section's requests are scoped by, asked at each load; null = nothing to fetch (Session with no round yet, or the section has gone).
  const scope = useCallback(async (stale) => {
    if (range !== "session") return { from: rangeStart(range), preset };
    const from = await getSessionStart(getShoeKey(), stale);
    return from && !stale() ? { from, preset } : null;
  }, [range, preset, getShoeKey]);

  const toTable = () => nav("/game");
  return (
    <HintLayer className="settings-screen stats">
      <PageHead title="Analytics" onBack={() => (leaveGuard.ask ? leaveGuard.ask(toTable) : toTable())}>
        <button type="button" className="icon-btn" aria-label="Settings" onClick={() => goSettings()}><Icon id="i-settings" /></button>
        {form.notice && <div role="status" className={`s-note${form.notice.error ? " error" : ""}`}>{form.notice.text}</div>}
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
              {[...Object.keys(RULE_PRESETS), CUSTOM].map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </div>
        </div>
        {PARTS.map(([id, title, summary, part]) => {
          const Body = part;
          return (
            <Section key={id} id={id} title={title} summary={summary} dirty={form.count > 0 && id === "strategy"} open={open === id} onToggle={toggle(id)}>
              {/* keyed by the filters: a change starts the section over, so an older answer has nowhere to land. The simulator is not: that would end a run. */}
              {open === id && <Body key={id === "simulator" ? id : `${range}|${preset}`} scope={scope} byRound={range === "session"} preset={preset}
                edits={form.edits} onPick={form.pick} />}
            </Section>
          );
        })}
      </div>

      <SaveBar count={form.count} note={form.note} canSave={form.canSave} saving={form.saving} onSave={form.save} onDiscard={form.discard} section={open ?? "strategy"} />
      {/* here, not in an editor: one at a time, and the section may be closed. Neither button is safe to press blind: the heading takes the focus */}
      {form.conflict && !form.leaving && (
        <ConfirmDialog key={`${form.conflict.noun} ${form.conflict.deleted}`} title={form.conflict.title} body={form.conflict.message}
          safe={form.conflict.deleted ? "Discard mine" : "Load that version"} danger="Save mine anyway"
          first="h2"
          onSafe={form.conflict.take} onDanger={form.conflict.keepMine} onEscape={form.conflict.later} />
      )}
      {form.leaving && (
        <ConfirmDialog title="Discard your changes?" body="You have changes in Analytics that aren't saved." safe="Keep editing" danger="Discard and leave"
          onSafe={form.stay} onDanger={() => { form.discard(); form.stay(); form.leaving.go(); }} />
      )}
    </HintLayer>
  );
}
