import { useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { usePlayer } from "./usePlayer";
import { useGameActions } from "./useGame";
import { useBetting, useStrategies } from "./useStrategies";
import ConfirmDialog from "../components/SettingsControls/ConfirmDialog";
import LeaveWords from "../components/SettingsControls/LeaveWords";
import { GamePhases } from "../utils/constants/gamePhases";
import { leaveGuard } from "../utils/leaveGuard";

// The moves Home, Settings' Table / Log out buttons and the table's top bar menu share: Home (asks first once cards are out), Analytics, Settings (`goSettings("rules")`
// opens that section: /settings#rules; `goStats("strategy")` likewise) and Log out (asks first). All but Log out first ask the page to confirm discarding unsaved changes (Settings, Analytics);
// Log out says in its own question that they will be lost, and discards nothing before the answer (#260). The asks are
// styled confirms (#87: the safe button first, the danger outline): `confirm` is the dialog to render (null when none is open). //
export function useNavActions() {
  const { logout, hasUnpaidPayout, hasUnpaidTopUp, changingPassword } = usePlayer();
  const { getPhase, resetGame, hasWaitingSave, sendWaitingSave } = useGameActions();
  const loc = useLocation();
  const nav = useNavigate();
  const [asking, setAsking] = useState(null);
  const strategies = useStrategies();
  const betting = useBetting();
  const drafts = [strategies.dirty && "strategy", betting.dirty && "betting"].filter(Boolean).join(" and ");

  const goHome = () => {
    if (loc.pathname === "/") return;
    const leave = () => { resetGame(); nav("/"); };
    const phase = getPhase();
    // Nothing is dealt before the deal, and the reset refunds the circle: no need to ask.
    if (phase !== GamePhases.NONE && phase !== GamePhases.PRE_DEAL) {
      setAsking({ title: "Leave game and return Home?", body: () => <LeaveWords />, safe: "Keep playing", danger: "Leave", go: leave });
    } else leave();
  };

  const goSettings = (section) => nav(section ? `/settings#${section}` : "/settings");

  const goStats = (section) => nav(section ? `/stats#${section}` : "/stats");

  // On a page that holds unsaved changes, one line for all of them, drafts included; elsewhere, which editors' drafts are unsaved.
  const lost = (drafts) => (leaveGuard.ask ? " Unsaved changes will be lost." : drafts && ` Unsaved ${drafts} changes will be lost.`);

  const logOut = () => setAsking({
    title: "Log out?", body: (drafts) => <>{hasUnpaidPayout() ? "A payout is still being sent. It will be sent when you sign in again, if you don't close this tab first." : "Your balance stays on your account."}{hasUnpaidTopUp() && " A top-up is still being sent and may not go through."}{hasWaitingSave?.() && " A settings change is still being saved and may not go through."}<LeaveWords handOnly />{lost(drafts)}</>, safe: "Stay logged in", danger: "Log out",
    go: () => {
      if (!changingPassword) sendWaitingSave?.(); // a request now would wait for the new token, then go with whatever there is
      resetGame();
      logout();
      nav("/");
    },
  });

  const guarded = (go) => (...args) => (leaveGuard.ask ? leaveGuard.ask(() => go(...args)) : go(...args));
  const confirm = asking && (
    <ConfirmDialog title={asking.title} body={asking.body(drafts)} safe={asking.safe} danger={asking.danger}
      onSafe={() => setAsking(null)} onDanger={() => { setAsking(null); asking.go(); }} />
  );
  // on Analytics, going to one of its sections leaves nothing behind
  return { goHome: guarded(goHome), goSettings: guarded(goSettings), goStats: loc.pathname === "/stats" ? goStats : guarded(goStats), logOut, confirm };
}
