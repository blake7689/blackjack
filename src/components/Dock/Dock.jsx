import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { GamePhases } from "../../utils/constants/gamePhases";
import { HandStatus } from "../../utils/constants/handStatus";
import { SurrenderOptions } from "../../utils/constants/ruleOptions";
import { cents, handActions, insuranceStake, roundNet, spotHands } from "../../utils/blackjackLogic";
import { rebetSpots } from "../../utils/gameReducer";
import { effectiveChip, visibleChips } from "../../utils/chips";
import { money, signed } from "../../utils/money";
import { OPEN_LAYER } from "../../utils/constants/layers";
import { Chip } from "../Chip/Chip";
import FigureText from "../FigureText/FigureText";
import { usePlayer } from "../../hooks/usePlayer";
import { useGameState, useGameActions } from "../../hooks/useGame";
import "./Dock.css";

const NOTHING = { hit: false, double: false, triple: false, split: false, surrender: false }; // not your turn: every action dimmed

// Keys never act from these (typing, a dialog); Space and Enter also keep their own action on a focused control. `OPEN_LAYER`: a dialog or the menu is open.
const NOT_FOR_THE_TABLE = "input, textarea, select, dialog, [role='dialog'], [contenteditable]";
const OWN_ACTION = "button, a, summary, [role='button']";

const Icon = ({ id }) => <svg aria-hidden="true" focusable="false"><use href={`#${id}`} /></svg>;

// A key never leaves the layout: an action that can't be taken now is dimmed with aria-disabled (it still takes focus and
// keeps its place). `focus` marks the key the dock moves focus to when the phase changes (see Dock). `icon` and `hotkey` (the keyboard
// shortcut: its `aria-keyshortcuts`, and the hint shown on desktop) are decoration: the label or `name` is the accessible name. A `name` that does not hold the
// label's words (2x) gets the label as generated content (.glyph), so axe's label-content-name-mismatch has no visible text to compare. The hotkey hint is
// generated content too (kbd[data-text]): as real text it would count as visible label text and mismatch `name` (Deal). //
// `rec`: { id, line } when Coach suggests this key (#3): `id` of the hidden "Recommended", `line` draws the underline (Suggested move). A dimmed key is never marked.
// `figure` (#15): the key holds an odds line. null until there is a figure to show, so nothing moves when it arrives. A key with a `sub` of
// its own has no figure; `best` marks that line instead.
function Key({ label, name, sub, best, figure, kind = "", off = false, focus = false, icon, hotkey, bar, rec, onClick }) {
  const marked = off ? undefined : rec;
  return (
    <button type="button" className={`key ${kind}${figure === undefined ? "" : " odds"}${marked?.line ? " rec" : ""}`} aria-label={name} aria-describedby={marked?.id} aria-keyshortcuts={hotkey} aria-disabled={off || undefined} data-focus={focus || undefined}
      onClick={off ? undefined : onClick}>
      {icon && <Icon id={icon} />}
      <span>{label}</span>
      {sub && <small className={best ? "best" : undefined}>{sub}</small>}
      {figure === null && <small aria-hidden="true">{"\u00a0"}</small>}
      {figure && <small className={figure.best ? "best" : undefined}>{figure.label === "Play on" && "Play on "}<FigureText {...figure} /></small>}
      {hotkey && <kbd aria-hidden="true" data-text={hotkey} />}
      {bar && <span className="bar" aria-hidden="true"><i key={bar.at} style={{ animationDuration: `${bar.ms}ms` }} /></span>}
    </button>
  );
}

// The chip rack (#82, DESIGN section 5): the enabled chips the balance covers, whole chips only. Evenly spaced when they fit; otherwise it scrolls by
// whole chips (its width holds k chips exactly, the fades sit in the padding) with a chevron toward more, so a chip at rest is never cut. A tap selects
// a chip (accent ring, aria-pressed). The scroll classes and --rgap / --rpad are set here by hand, not through React, so a render never undoes them. //
function ChipRack({ chips, chip, onTap, off }) {
  const wrapRef = useRef(null);
  const rackRef = useRef(null);
  const list = chips.join();
  // `off` is toggled by hand too: a className set by React would wipe the scroll classes below when it changes (a rack that mounted while the table swept lost its scrolling, #238)
  useLayoutEffect(() => { wrapRef.current.classList.toggle("off", !!off); }, [off]);
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const rack = rackRef.current;
    const more = () => {
      wrap.classList.toggle("more-l", rack.scrollLeft > 2);
      wrap.classList.toggle("more-r", rack.scrollLeft < rack.scrollWidth - rack.clientWidth - 2);
    };
    const fit = () => {
      wrap.classList.remove("scroll", "more-l", "more-r");
      const n = rack.children.length;
      if (!n) return;
      const rc = rack.children[0].offsetWidth;
      if (n * rc + (n - 1) * Math.max(2, parseFloat(getComputedStyle(rack).columnGap) || 0) <= rack.clientWidth) return; // fits with the rack's own gap
      wrap.classList.add("scroll");
      const width = wrap.clientWidth; // the scrolling rack may take a different width: measured again
      const gap = 8;
      const k = Math.max(1, Math.floor((width - 28 + gap) / (rc + gap)));
      wrap.style.setProperty("--rgap", `${gap}px`);
      wrap.style.setProperty("--rpad", `${Math.floor((width - (k * (rc + gap) - gap)) / 2)}px`);
      const selected = rack.querySelector('[aria-pressed="true"]');
      if (selected) rack.scrollLeft = Math.max(0, [...rack.children].indexOf(selected) - k + 1) * (rc + gap);
      more();
    };
    fit();
    rack.addEventListener("scroll", more, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    observer?.observe(wrap.closest(".dock-in"));
    window.addEventListener("resize", fit);
    return () => { rack.removeEventListener("scroll", more); observer?.disconnect(); window.removeEventListener("resize", fit); };
  }, [list]);
  return (
    <div className="rack-wrap" ref={wrapRef}>
      <div className="rack" role="group" aria-label="Chips" ref={rackRef}>
        {chips.map((v, i) => (
          <button key={v} type="button" className="rc" data-chip={v} data-key={i < 9 ? i + 1 : undefined} aria-pressed={v === chip} aria-disabled={off || undefined} aria-label={`${money(v)} chip`} onClick={off ? undefined : () => onTap(v)}>
            <Chip value={v} />
          </button>
        ))}
      </div>
    </div>
  );
}

// The fixed-height bottom dock: the same height in every state, so the table never resizes. One of four faces by phase:
// betting (before the deal), offers (insurance, even money, surrender), your move (the action bar, dimmed until it is your turn)
// and results (the net, the balance, Next hand). `busy`: a card is still flying, so the keys that act wait. `held`: Next hand waits (GameBoard's hold, #252).
// Betting (#82): the chip rack, then Undo, Clear, Rebet, 2x and Deal. `chip` is the selected chip (GameBoard holds it: the bet circle bets it too) and
// `onChip` picks one. A tap on a chip selects it; a second tap on it within 400 ms (timed by hand: a touch fires no dblclick) bets it on the first
// circle. Keys 1-9 do the same by rack position (1, 1 = select, bet), U undoes, C clears, B rebets, X doubles. `shuffling` (#83): the betting keys
// wait (the Deal key still says "Deal", L2-4); a tap on the dock skips the shuffle (useShuffle listens for it); the rack and keys are dimmed and refuse bets (#147).
// While auto deal waits to deal or to continue, GameProvider's `autoBar` ({ type, ms, at }) gives Deal or Next hand a bar that fills over that wait (L2-4);
// the keyboard hints show only with the `showKeyHints` setting (L2-3, the `hints` class: Dock.css).
// Several spots (#59): a double tap and the keys 1-9 bet into `spot`, the circle selected on the table; Rebet restores every spot and 2x doubles every spot. //
export default function Dock({ busy, chip: picked, onChip = () => {}, shuffling = false, spot = 0, recs = [], figures = [], held = false }) {
  const { player } = usePlayer();
  const state = useGameState();
  const { phase, hands, dealer, offers, selectedHandIndex, betCircle, betSpots, betHistory, settings, autoDealPaused, autoBar, payoutNotice, payoutNoticeOld } = state;
  const actions = useGameActions();
  const ref = useRef(null);
  const recId = useId();
  const rec = (move) => (recs.includes(move) ? { id: recId, line: settings.moveHint === "underline" } : undefined); // Coach's key or keys (#3)
  const fig = (move) => (settings.showOdds ? figures.find((f) => f.move === move) ?? null : undefined); // Show odds (#15)
  const credits = player ? player.credits : 0; // a signed-out player has nothing to bet or double with
  // The betting face is up from the first moment of Next hand (#147), but nothing bets while the table shuffles or the cards are swept (END_ROUND): `wait`.
  // It is the one place that refuses a bet, so the rack, the keys 1-9, a double tap, Rebet and 2x all obey it (the bet circle gets `canBet` from GameBoard).
  const ending = phase === GamePhases.END_ROUND;
  const betting = phase === GamePhases.PRE_DEAL || ending;
  const wait = shuffling || ending;
  const chips = visibleChips(settings.chipValues, credits);
  const chip = effectiveChip(chips, picked);
  const lastTap = useRef({ chip: 0, at: 0 });
  const lastKey = useRef("");
  const betChip = (v) => (spot ? actions.addBet(v, spot) : actions.addBet(v));
  const several = settings.handSpots > 1;
  const rebet = rebetSpots(state);
  const rebetStake = cents(rebet.reduce((sum, v) => sum + v, 0));
  const tapChip = (v) => {
    const now = performance.now();
    const twice = lastTap.current.chip === v && now - lastTap.current.at < 400;
    lastTap.current = twice ? { chip: 0, at: 0 } : { chip: v, at: now };
    onChip(v);
    if (twice) betChip(v);
  };
  // The keyboard (DESIGN section 8) and the buttons share one table: `bind` registers a key's letter with the same `off` flag and action as its button
  // (a dimmed or absent key does nothing) and gives the button its props. Space and Enter are one key (Deal, Next hand).
  const keys = {};
  const bind = (hotkey, off, run) => { keys[hotkey.toLowerCase()] = { off, run }; return { hotkey, off, onClick: run }; };
  // The listener is attached once and calls the latest handler through a ref, so a render never unbinds it between two key presses. The ref is set in a
  // layout effect, not a passive one: a key pressed in the gap between a commit and its passive effects (the shuffle's end) must see the new `wait` (#147).
  const onKey = useRef(null);
  useLayoutEffect(() => {
    onKey.current = (e) => {
      if (e.repeat && (e.key === "Enter" || e.key === " ") && ref.current.contains(e.target)) e.preventDefault(); // held, it would go on to press each key the focus moves to: Next hand, then Deal, then Hit
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || e.target.closest?.(NOT_FOR_THE_TABLE) || document.querySelector(OPEN_LAYER)) return;
      const k = e.key === " " || e.key === "Enter" ? "space" : e.key.toLowerCase();
      const prev = lastKey.current;
      lastKey.current = k;
      if (betting && /^[1-9]$/.test(k)) {
        const v = chips[Number(k) - 1];
        if (v === undefined || wait) return;
        if (prev === k && chip === v) { lastKey.current = ""; betChip(v); } else onChip(v);
        return;
      }
      if (k === "space" && e.target.closest?.(OWN_ACTION)) return;
      const key = keys[k];
      if (key && !key.off) { e.preventDefault(); key.run(); }
    };
  });
  useEffect(() => {
    const listener = (e) => onKey.current(e);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, []);

  // Focus follows the phase (offers: the first offer; your move: Hit; results: Next hand; the sweep: Deal), but only when it was on nothing
  // or already in the dock: never pulled from Settings, a menu or a dialog. It also runs when the open offers change: the focused
  // offer unmounts when taken, and focus would fall to the page. It runs again when `busy` clears, so a move that waited on a flying card still lands,
  // and when the next spot is asked (#59), whose open offers can look the same as the last one's. At the sweep only from nothing: Pause, there before and after, keeps it.
  const asked = phase === GamePhases.OFFERS ? selectedHandIndex : -1;
  const openOffers = offers ? `${!!offers.insurance}${!!offers.evenMoney}${!!offers.surrender}` : "";
  useEffect(() => {
    const active = document.activeElement;
    if (active && active !== document.body && (ending || !ref.current.contains(active))) return;
    ref.current.querySelector("[data-focus]")?.focus({ preventScroll: true });
  }, [phase, openOffers, asked, busy, ending]);

  const autoOn = settings.autoDeal && settings.resetInitialBet; // Pause / Resume shows between rounds while auto deal is on
  const pause = autoOn && (
    <Key key="pause" label={autoDealPaused ? "Resume" : "Pause"} icon={autoDealPaused ? "i-play" : "i-pause"} name={autoDealPaused ? "Resume auto deal" : "Pause auto deal"}
      onClick={autoDealPaused ? actions.resumeAutoDeal : actions.pauseAutoDeal} />
  );
  let face, rowA, rowB, acting = false;

  if (betting) {
    face = "betting";
    // Out of credits: the rack is a note and nothing that bets is live (the hidden top-up is the only way on). Chips still in the circle keep the rack.
    rowA = chips.length || betCircle > 0
      ? <ChipRack chips={chips} chip={chip} onTap={tapChip} off={wait} />
      : <div className="dock-note"><Icon id="i-info" /><span>Out of credits. Your balance is {money(credits)}.</span></div>;
    rowB = (
      <>
        <Key label="Undo" icon="i-undo" {...bind("U", wait || betHistory.length === 0, actions.undoBet)} />
        <Key label="Clear" icon="i-clear" {...bind("C", wait || betCircle === 0, actions.clearBet)} />
        <Key label="Rebet" icon="i-rebet" {...bind("B", wait || betCircle > 0 || rebetStake <= 0 || credits < rebetStake, () => (several ? actions.addSpots(rebet) : actions.addBet(rebetStake)))} />
        <Key label={<span className="glyph" data-text="2x" />} name="Double every bet" {...bind("X", wait || betCircle === 0 || credits < betCircle, () => (several ? actions.addSpots(betSpots) : actions.addBet(betCircle)))} />
        {pause}
        <Key label="Deal" kind="primary big wider" focus={ending} bar={autoBar?.type === "DEAL" ? autoBar : undefined} {...bind("Space", wait || betCircle === 0 || !player, actions.deal)} />
      </>
    );
  } else if (phase === GamePhases.OFFERS) {
    face = "offers";
    acting = true;
    const half = insuranceStake(hands[selectedHandIndex].bet); // the hand being asked
    const open = [
      // `short`: an earlier spot's insurance may have taken what this one's would cost
      offers.insurance && { id: "insurance", figure: fig("insurance"), hotkey: "I", label: `Insurance ${money(half)}`, icon: "i-shield", short: credits < half, run: actions.takeInsurance },
      offers.evenMoney && { id: "evenMoney", figure: fig("evenMoney"), hotkey: "E", label: "Even money", icon: "i-money", run: actions.evenMoney },
      // its second line already says what it gives back: no second figure
      offers.surrender && { id: "surrender", best: fig("surrender")?.best, hotkey: "R", label: "Surrender", icon: "i-surrender", sub: `${money(half)} back`, run: () => actions.surrender(selectedHandIndex) },
    ].filter(Boolean);
    const declined = offers.insurance && !offers.evenMoney && !offers.surrender ? undefined : fig("decline"); // refusing insurance has no chance to show
    rowA = open.map((o, i) => <Key key={o.id} label={o.label} icon={o.icon} sub={o.sub} best={o.best} figure={o.figure} kind="offer" focus={i === 0} rec={rec(o.id)} {...bind(o.hotkey, busy || !!o.short, o.run)} />);
    rowB = <Key label="No thanks" figure={declined} kind={offers.insurance && offers.surrender ? "solid big playon" : "solid big"} rec={rec("decline")} {...bind("N", busy, actions.declineOffers)} />;
  } else if (phase === GamePhases.POST_ROUND) {
    face = "results";
    const net = roundNet(hands);
    const refused = !!payoutNotice && !payoutNoticeOld; // this round's payout was refused: no win or loss amount (#207)
    const long = signed(net).length + money(credits).length > 22; // #252: two large amounts on a narrow phone take a smaller size (Dock.css)
    rowA = (
      <div className={`summary${long ? " long" : ""}`}>
        <div className="s-l">
          <small>{refused ? "Payout refused" : net > 0 ? "You won" : net < 0 ? "You lost" : "Even round"}</small>
          <b className={refused ? undefined : net > 0 ? "up" : net < 0 ? "down" : undefined}>{refused ? "Not paid" : signed(net)}</b>
        </div>
        <div className="s-r">Balance<b>{money(credits)}</b></div>
      </div>
    );
    rowB = (
      <>
        {pause}
        {/* its own key (and Pause's): without one React turns it into Clear, focus and all, and the next Enter clears the bet (Q4, #238) */}
        <Key key="next" label="Next hand" icon="i-next" kind="primary big wider" focus bar={autoBar?.type === "CONTINUE" ? autoBar : undefined} {...bind("Space", held, actions.continueRound)} />
      </>
    );
  } else {
    face = "play";
    acting = true;
    const sel = selectedHandIndex;
    // Only on your turn, on a hand still in play with its cards dealt (a split hand waits for its card), and no card in flight.
    const yours = !busy && phase === GamePhases.PLAYER_TURN && hands[sel]?.status === HandStatus.PLAYING && !hands[sel].awaitingCard;
    const can = yours ? handActions(hands[sel], dealer, spotHands(hands, hands[sel].spot), credits, settings) : NOTHING;
    rowA = (
      <>
        <Key label="Double" figure={fig("double")} icon="i-double" rec={rec("double")} {...bind("D", !can.double, () => actions.double(sel))} />
        <Key label="Split" figure={fig("split")} icon="i-split" rec={rec("split")} {...bind("P", !can.split, () => actions.split(sel))} />
        {settings.surrender !== SurrenderOptions.NONE && <Key label="Surrender" figure={fig("surrender")} kind={money(insuranceStake(hands[sel]?.bet ?? 0)).length > 6 ? "sur long" : "sur"} icon="i-surrender" rec={rec("surrender")} {...bind("R", !can.surrender, () => actions.surrender(sel))} />}
        {settings.tripleDown && <Key label="Triple" figure={fig("triple")} icon="i-triple" {...bind("T", !can.triple, () => actions.triple(sel))} />}
      </>
    );
    rowB = (
      <>
        <Key label="Stand" figure={fig("stand")} icon="i-stay" rec={rec("stand")} kind="solid big" {...bind("S", !yours, () => actions.stand(sel))} />
        <Key label="Hit" figure={fig("hit")} icon="i-hit" rec={rec("hit")} kind="primary big" focus={phase === GamePhases.PLAYER_TURN} {...bind("H", !can.hit, () => actions.hit(sel))} />
      </>
    );
  }

  // .options-wrap: the hook for "the keys that act wait while cards fly" (the e2e tests watch it; .board.busy .options-wrap is inert).
  return (
    <footer className={`dock${settings.showKeyHints ? " hints" : ""}`} aria-label="Controls">
      <div ref={ref} className={`dock-in${acting ? " options-wrap" : ""}`} data-face={face}
        role={face === "offers" ? "group" : undefined} aria-label={face === "offers" ? "Offers" : undefined}>
        <div className="dock-row">{rowA}</div>
        <div className="dock-row">{rowB}</div>
      </div>
      {recs.length > 0 && <span id={recId} hidden>Recommended</span>}
    </footer>
  );
}
