import { Suspense, useState } from "react";
import { lazyReload } from "../utils/lazyReload";
import { Link } from "react-router-dom";
import { usePlayer } from "../hooks/usePlayer";
import { useGameState, useGameActions } from "../hooks/useGame";
import { useNavActions } from "../hooks/useNavActions";
import Wordmark from "../components/Wordmark/Wordmark";
import { LoadingScreen, Page } from "../components/PageScreens/PageScreens";

const RulesSheet = lazyReload(() => import("../components/RulesSheet/RulesSheet")); // #169

// Home (DESIGN section 8; no felt hero since L2-5: the wordmark, a column of actions and space). Signed in: Play starts the table, then Table rules, Settings and "Signed in as ... · Log out". Signed out: Log in, Create an account, Table rules.
// A player just signed in whose table is about to start sees Loading, never a flash of Home: a signed-in player opens on the table and reaches Home from its menu. //
export default function Home() {
  const { player, notice } = usePlayer();
  const { starting, settings } = useGameState();
  const { startGame } = useGameActions();
  const { logOut, confirm } = useNavActions();
  const [rules, setRules] = useState(false);

  if (starting) return <LoadingScreen />;

  return (
    <Page className="home">
      <h1>
        <Wordmark className="wm" />
        <span className="sr-only">Blakejack</span>
      </h1>
      {player ? (
        <>
          <div className="btn-col">
            <Link className="btn primary" to="/game" onClick={startGame}>Play</Link>
            <button type="button" className="btn" onClick={() => setRules(true)}>Table rules</button>
            <Link className="btn" to="/settings">Settings</Link>
          </div>
          <p className="signed">Signed in as {player.userName} · <button type="button" onClick={logOut}>Log out</button></p>
        </>
      ) : (
        <>
          {notice && <p className="alert" role="alert">{notice}</p>}
          <p className="signed">Please log in to start playing.</p>
          <div className="btn-col">
            <Link className="btn primary" to="/login">Log in</Link>
            <Link className="btn" to="/signup">Create an account</Link>
            <button type="button" className="btn" onClick={() => setRules(true)}>Table rules</button>
          </div>
        </>
      )}
      {rules && <Suspense fallback={null}><RulesSheet settings={settings} onClose={() => setRules(false)} /></Suspense>}
      {confirm}
    </Page>
  );
}
