import { memo, useCallback, useEffect, useRef, useState } from "react";
import Wordmark from "../Wordmark/Wordmark";
import TopUpPrompt from "../TopUpPrompt/TopUpPrompt";
import TableMenu, { Icon } from "./TableMenu";
import { usePlayer } from "../../hooks/usePlayer";
import { useGameState } from "../../hooks/useGame";
import { useLanded } from "../../hooks/useLanded";
import { useNavActions } from "../../hooks/useNavActions";
import { cardsRemaining, shownTrueCount } from "../../utils/cards";
import { reducedMotion } from "../../utils/cardAnimation";
import { money, signed } from "../../utils/money";
import { OPEN_LAYER } from "../../utils/constants/layers";
import { TOP_UP_BELOW } from "../../utils/constants/topUp";
import "./TopBar.css";

const TAPS = 7;
const TAP_WINDOW_MS = 3000;
const signedFigure = (n) => (n > 0 ? `+${n}` : String(n));
const COUNT_MS = 700; // the balance counts to its new value (whole dollars, ease-out): a display tween only, the ledger never waits for it
const BADGE_MS = 2600;

// The figure the balance shows: `credits` itself, reached by counting from what is on screen (a new value mid-count carries on from there). The first
// value, signing in or out, and reduced motion are at once. //
function useCountUp(credits) {
  const [shown, setShown] = useState(credits);
  const now = useRef(credits);
  useEffect(() => {
    const from = now.current;
    if (from === credits) return;
    if (from === null || credits === null || reducedMotion()) { now.current = credits; setShown(credits); return; }
    const t0 = performance.now();
    let raf;
    const tick = (t) => {
      const p = Math.min(1, (t - t0) / COUNT_MS);
      now.current = p < 1 ? Math.round(from + (credits - from) * (1 - (1 - p) ** 3)) : credits;
      setShown(now.current);
      if (p < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [credits]);
  return shown;
}

// The balance, centred on the bar. It is also the hidden top-up's tap target (#90): 7 taps within 3 s open the code prompt while `tapEnabled`
// (set by GameBoard: idle, signed in, low) and no ledger call is unanswered (asked at each tap: it reads refs). The server's balance is read first
// (#260): the prompt opens only if that is low too and all of this still holds. Nothing about that is in the page before then: plain text, no role, tabindex or aria on it. The
// change badge takes the label's place on phones and sits after the number on wide screens; the number never moves. `id="bal"` is the live smoke's hook. //
const Balance = memo(function Balance({ player, tapEnabled }) {
  const { creditChange, hasUnpaidPayout, readBalance } = usePlayer();
  const delta = creditChange?.delta;
  const [asking, setAsking] = useState(false);
  const taps = useRef([]);
  const reading = useRef(false);
  const enabled = useRef(tapEnabled); // as it is when the balance read answers
  useEffect(() => { enabled.current = tapEnabled; }, [tapEnabled]);
  const shown = useCountUp(player ? player.credits : null);
  // The badge shows 2.6 s, then fades over 400 ms (PlayerProvider drops it after 3 s); a newer change starts it again.
  const [fading, setFading] = useState(false);
  useEffect(() => {
    setFading(false);
    if (!creditChange) return;
    const timer = setTimeout(() => setFading(true), BADGE_MS);
    return () => clearTimeout(timer);
  }, [creditChange]);

  const amount = money(shown ?? 0);

  const handleTap = async () => {
    if (reading.current || !tapEnabled || hasUnpaidPayout(true)) return;
    const now = Date.now();
    taps.current = [...taps.current, now].filter((t) => now - t < TAP_WINDOW_MS).slice(-TAPS);
    if (taps.current.length < TAPS) return;
    taps.current = [];
    reading.current = true;
    const credits = await readBalance();
    reading.current = false;
    if (credits !== null && credits < TOP_UP_BELOW && enabled.current && !hasUnpaidPayout(true) && !document.querySelector(OPEN_LAYER)) setAsking(true);
  };
  const closePrompt = useCallback(() => setAsking(false), []);

  return (
    <>
      <div className={`bal${delta !== undefined ? " changing" : ""}${amount.length > 9 ? " long" : ""}`} onClick={handleTap}>
        <span className="bal-top">
          <span className="bal-lbl">Balance</span>
          {delta !== undefined && <span key={creditChange.seq} className={`delta num pop ${delta > 0 ? "up" : "down"}${fading ? " out" : ""}`}>{signed(delta)}</span>}
        </span>
        <b id="bal" className="num">{amount}</b>
      </div>
      {asking && <TopUpPrompt onClose={closePrompt} />}
    </>
  );
});

// Hi-Lo over the cards seen face up, and the true count (running count per deck left). Live and never blank: both move as each card
// lands face up (the hole card when it turns), because the figures leave out the cards still on their way. (A card of the shoe before a mid-round
// refill was never in them.) Fixed-width figures, so the box never moves. //
function Count() {
  const { runningCount, uncounted, shoe, hands, dealer } = useGameState();
  const onTable = [...hands.flatMap((h) => h.cards), ...dealer.cards];
  const { has } = useLanded(onTable); // subscribes to landings
  const flying = onTable.filter((c) => !has(c.id) && !uncounted.includes(c.id));
  const running = runningCount - flying.reduce((sum, c) => sum + c.count, 0);
  const trueCount = shownTrueCount(running, cardsRemaining(shoe) + flying.length);
  return (
    <div className="count" role="group" aria-label="Card count" title="Hi-Lo running count, and the true count (running count per deck left in the shoe)">
      <span><i>Count</i><b className="num">{signedFigure(running)}</b></span>
      <span><i>True</i><b className="num">{signedFigure(trueCount)}</b></span>
    </div>
  );
}

// The table's top bar (#81, DESIGN section 5): one quiet row in three columns with equal outer ones, so the balance sits on the bar's centre.
// Left: the menu (TableMenu) and the wordmark. Right: the count and Settings. //
export default function TopBar({ tapEnabled = false, onRules }) {
  const { player } = usePlayer();
  const { settings } = useGameState();
  const { goSettings } = useNavActions();

  return (
    <header className="top">
      <div className="top-in">
        <div className="bar-l">
          <TableMenu onRules={onRules} />
          <Wordmark className="wm top-wm" />
          <span className="sr-only">Blakejack</span>
        </div>
        <Balance player={player} tapEnabled={tapEnabled} />
        <div className="top-r">
          {settings.showCardCount && <Count />}
          <button type="button" className="icon-btn" aria-label="Settings" onClick={() => goSettings()}><Icon id="i-settings" /></button>
        </div>
      </div>
    </header>
  );
}
