import { useReducer, useEffect, useRef, useCallback, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { GameStateContext, GameActionsContext } from "../context/GameContext";
import { gameReducer, initialGameState, nextAutoAction, RESET_SETTINGS, SETTINGS_VERSION, sanitizeSettings } from "../utils/gameReducer";
import { GamePhases } from "../utils/constants/gamePhases";
import { createShoe } from "../utils/cards";
import { usePlayer } from "../hooks/usePlayer";
import { COLD_START_TIMEOUT_MS, getToken } from "../utils/api";
import { getSettings, patchSettings, saveSettings } from "../utils/playerEngine";
import { stepWait } from "../utils/cardAnimation";
import { useTheme } from "../hooks/useTheme";
import { StrategyProvider } from "./StrategyProvider";
import { askWorker, startWorker } from "../hooks/useAnalysis";
import { oddsRequest } from "../utils/odds/view";
import { retryWait } from "../utils/retryWait";
import { readLook, saveLook } from "../utils/theme";
import { setCurrency } from "../utils/money";
import { NoticeDialog } from "../components/PageScreens/PageScreens";

const ENTRY_ROUTES = new Set(["/", "/login", "/signup"]);
// The least the automatic deal waits while a refused payout is on the line (#207): the deal wipes it.
const REFUSED_PAYOUT_READ_MS = 4000;
// The least auto deal shows each hand of the results before taking the cards (#252).
const HAND_READ_MS = 1000;
// The least a round's tip stays up under auto deal with Post Round Tips (#256). The deal's delay shows it too, so the results wait only for the rest.
const TIP_READ_MS = 3000;
const warnUnsaved = (e) => { e.preventDefault(); e.returnValue = ""; }; // its own function: a shared one would let one warning remove another's

export function GameProvider({ children }) {
  const [state, dispatch] = useReducer(gameReducer, initialGameState, (s) => ({ ...s, settings: readLook(s.settings) })); // starts with the last look, so no flash before the saved settings load
  const { player, getCredits, applyCreditEvent, refusedResend, holdUnsettled, giveUpRound } = usePlayer();
  const signedIn = player != null;
  const { deckCount, includeCutCard, playTimeout, autoDealDelay } = state.settings;
  const { pathname } = useLocation();
  const nav = useNavigate();
  const onGame = pathname === "/game";
  // Signed in and the table not yet started: the player is about to land on it (see the settings effect below).
  const [started, setStarted] = useState(false);
  useTheme(state.settings); // <html> data-felt / data-accent / data-mode / .no-totals follow the saved settings
  const { feltTheme, accent, mode, showTotals } = state.settings;
  setCurrency(state.settings.currency); // in render, like setSoundPrefs: every money string below this provider reads the symbol it sets
  useEffect(() => saveLook({ feltTheme, accent, mode, showTotals }), [feltTheme, accent, mode, showTotals]); // read back at boot (main.jsx)

  // Read only from event handlers (never during render), so lagging one commit behind is fine.
  const stateRef = useRef(state);
  useEffect(() => { stateRef.current = state; }, [state]);
  const signedInRef = useRef(signedIn);
  useEffect(() => { signedInRef.current = signedIn; }, [signedIn]);
  const whereRef = useRef({ pathname, nav });
  useEffect(() => { whereRef.current = { pathname, nav }; }, [pathname, nav]);

  const makeShoe = useCallback(() => createShoe(deckCount, includeCutCard), [deckCount, includeCutCard]);

  // On sign-in (or a restored session), load the player's saved settings. A failed load keeps what's there and is retried in the background (#196), and while
  // nothing has loaded a signed-in change is applied here but never saved: it would overwrite the stored table with defaults.
  // Then, once per sign-in or restore (never on a later visit to Home), the table starts and a player still on "/" lands on it (DESIGN
  // section 8); a failed load starts it with the settings it has. The sign-in pages count as entry routes too: whereRef lags the route commit
  // (Login's nav("/") may not have rendered yet), so a player can still read "/login" here (#144). //
  const loadedRef = useRef(false);
  const savesRef = useRef({}); // this sign-in's settings saves (`save`, below)
  const [savedSettings, setSavedSettings] = useState(); // what the account holds: loaded, then each accepted save. Undefined until the load.
  const load = useCallback((saved) => {
    const settings = sanitizeSettings(saved);
    dispatch({ type: "LOAD_SETTINGS", saved, shoe: createShoe(settings.deckCount, settings.includeCutCard) });
    loadedRef.current = true;
    savesRef.current.full = saved?.v !== SETTINGS_VERSION; // the first save writes the whole object (`save`)
    setSavedSettings(settings);
    return settings;
  }, []);
  // null: nothing wrong. {}: the first load failed, retrying. { saved }: a retry answered; it waits for a break between rounds.
  const [late, setLate] = useState(null);
  // The sentence of a settings save that failed after the page that made it had gone (#260): said in a dialog, never over a hand in play.
  const [failedSave, setFailedSave] = useState(null);
  useEffect(() => {
    loadedRef.current = false;
    savesRef.current = {};
    setSavedSettings(undefined);
    setLate(null);
    setFailedSave(null);
    if (!signedIn) { setStarted(false); dispatch({ type: "SIGN_OUT" }); return; }
    let current = true;
    let timer;
    const retry = (attempt) => {
      timer = setTimeout(() => getSettings().then(
        (saved) => { if (current) setLate({ saved }); },
        () => { if (current) retry(attempt + 1); },
      ), retryWait(attempt));
    };
    const begin = (settings) => {
      dispatch({ type: "START_GAME", shoe: createShoe(settings.deckCount, settings.includeCutCard) });
      setStarted(true);
      const { pathname: at, nav: go } = whereRef.current;
      if (ENTRY_ROUTES.has(at)) go("/game", { replace: true });
    };
    getSettings().then((saved) => {
      if (current) begin(load(saved));
    }, () => {
      if (!current) return;
      setLate({});
      begin(stateRef.current.settings);
      retry(0);
    });
    return () => { current = false; clearTimeout(timer); };
  }, [signedIn, load]);

  // A late answer never changes the rules under a round in progress: it is applied only before a deal. `signedIn`: a sign-out in the same commit wins.
  useEffect(() => {
    if (!signedIn || !late || !("saved" in late) || (state.phase !== GamePhases.NONE && state.phase !== GamePhases.PRE_DEAL)) return;
    load(late.saved);
    setLate(null);
  }, [signedIn, late, state.phase, load]);

  // Apply each credit event from the reducer exactly once. The server's answer to a bet comes back as an action. //
  const appliedSeq = useRef(0);
  useEffect(() => {
    for (const event of state.creditEvents) {
      if (event.seq <= appliedSeq.current) continue;
      const payout = event.kind === "settle" ? event.amount : undefined; // kept here: state.creditEvents is cut to the last 20
      applyCreditEvent(event, (seq, outcome) => dispatch({ type: outcome === "rejected" ? "BET_REJECTED" : "BET_CONFIRMED", seq, payout }));
      appliedSeq.current = event.seq;
    }
  }, [state.creditEvents, applyCreditEvent]);

  // The built-in betting strategies' unit follows the balance (#260). Declared after the credit events, so the credits and this render's circle agree;
  // they are added here, as the reducer's circle may already hold a bet queued ahead of this action.
  const { betCircle, phase, betStep, betUnit } = state;
  useEffect(() => {
    if (signedIn) dispatch({ type: "SIZE_BETS", balance: getCredits() + betCircle });
  }, [signedIn, player?.credits, betCircle, phase, betStep, betUnit, getCredits]);

  // A sign-out asks for the settle it would lose (#256): the reducer is pure, so this is what paying the results on show would emit.
  // At Log out stateRef still holds them: resetGame's render comes after logout() has asked.
  useEffect(() => holdUnsettled?.(() => gameReducer(stateRef.current, { type: "FINISH_RESULTS" })
    .creditEvents.find((event) => event.kind === "settle" && event.seq > appliedSeq.current)), [holdUnsettled]);

  // A payout kept over a sign-out and then refused (#256): an earlier round's notice. It survives START_GAME; SIGN_OUT clears it.
  useEffect(() => {
    if (refusedResend) dispatch({ type: "BET_REJECTED", payout: refusedResend.payout, earlier: true });
  }, [refusedResend]);

  // Each decision's odds (#15, #252): asked at every one, whether or not anything shows them, and kept in the round's state by question, so an
  // answer that arrives after the player has acted, or while the board is not on screen, is not lost. Nothing waits for one. The worker
  // starts with the table, so the first figures don't wait for it to load.
  const tableUp = state.phase !== GamePhases.NONE;
  useEffect(() => { if (tableUp) startWorker(); }, [tableUp]);
  const question = oddsRequest(state);
  useEffect(() => {
    if (!question) return;
    dispatch({ type: "ODDS_ASKED", request: question });
    askWorker(question, (result) => dispatch({ type: "ODDS_ANSWER", request: question, result }));
  }, [question]);

  // One timer drives the automatic steps (dealer, settle, results, next round), each after Rate of Play or, while a card is still moving, after it lands (stepWait).
  // Auto deal's CONTINUE takes the cards, so it also waits at least the auto deal delay and a moment per hand (#252), and longer for a tip (TIP_READ_MS). Its cleanup cancels it
  // whenever the state moves on or the provider unmounts, so a stale step can never fire into a new game.
  // Auto deal's own steps (CONTINUE, DEAL) wait while the player is off the game page; gating here clears the timer in the same commit.
  const next = nextAutoAction(state);
  const auto = (next === "CONTINUE" || next === "DEAL") && !onGame ? null : next;
  const autoKey = auto && `${auto}|${state.dealer.cards.length}|${state.dealer.status}|${state.selectedHandIndex}`; // the hand: two split hands can wait for a card one after the other
  // `autoBar` (L2-4): while auto deal's own DEAL or CONTINUE step waits, the length of that wait for the countdown bar on the Deal / Next hand key, and when it began (a new object each time the timer restarts).
  const [autoBar, setAutoBar] = useState(null);
  const unread = auto === "DEAL" ? state.payoutNotice : null; // a dependency below: a refusal that arrives while the deal waits restarts the wait
  const toRead = auto === "CONTINUE" ? state.hands.length : 0;
  const tipped = auto === "CONTINUE" && state.settings.strategyHelp === "check" && !!state.lastRound;
  useEffect(() => {
    if (!autoKey) return;
    const type = autoKey.split("|")[0];
    const least = Math.max(unread ? REFUSED_PAYOUT_READ_MS : 0, toRead ? Math.max(Number(autoDealDelay), toRead * HAND_READ_MS) : 0,
      tipped ? TIP_READ_MS - Number(autoDealDelay) : 0);
    const wait = Math.max(stepWait(Number(type === "DEAL" ? autoDealDelay : playTimeout)), least);
    const timer = setTimeout(() => {
      dispatch({ type, auto: true, refill: makeShoe, credits: getCredits(), shoe: type === "END_ROUND" ? makeShoe() : undefined });
    }, wait);
    if (type === "DEAL" || type === "CONTINUE") setAutoBar({ type, ms: wait, at: performance.now() });
    return () => { clearTimeout(timer); setAutoBar(null); };
  }, [autoKey, unread, toRead, tipped, playTimeout, autoDealDelay, makeShoe, getCredits]);

  // A hand in play is lost by a reload (L2-12): the browser asks first. Between rounds (nothing dealt yet, or the round settled) it does not.
  const inPlay = ![GamePhases.NONE, GamePhases.PRE_DEAL, GamePhases.POST_ROUND, GamePhases.END_ROUND].includes(state.phase);
  useEffect(() => {
    if (!inPlay) return undefined;
    const warn = (e) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [inPlay]);

  // Leaving the game page cancels a pending deal (it is not a pause: coming back carries on with the next round). //
  useEffect(() => {
    if (!onGame) dispatch({ type: "CANCEL_AUTO_DEAL" });
  }, [onGame, state.autoDealPending]);

  // Saves only the changed keys (#256), one save at a time (#238): two on the way could land in either order. Waiting saves merge their keys, and a
  // failed save's keys go with the next one. Every caller's promise ends as the save that carried its values does; one that fails while a newer one
  // waits ends as that one. A save still waiting at a sign-out is never sent by this queue (it would reach the next account; Log out sends it first,
  // `sendWaitingSave`) and resolves false, as does one that fails after its sign-in ended (#260).
  // An account whose object has no `v`, or an older one, is first written whole with `v` (`all`): a PATCH would leave it without keys `v` vouches for.
  const save = useCallback((values, all) => {
    const queue = savesRef.current;
    queue.changes = { ...queue.changes, ...values };
    queue.newest = all;
    const send = (afterFailure) => {
      queue.waiting = null;
      // No token after a failed save: a 401 whose sign-out has not rendered yet. Otherwise send without one and get that 401 (#256).
      if (queue !== savesRef.current || (afterFailure && !getToken())) return false;
      const changes = queue.changes;
      queue.changes = {};
      queue.onWire = changes;
      let accepted = changes;
      const writeWhole = async () => {
        const body = queue.newest;
        const token = getToken();
        const stored = await getSettings(COLD_START_TIMEOUT_MS); // again: another tab may have written it whole already
        if (queue !== savesRef.current || (token && !getToken())) return false; // signed out meanwhile
        const old = stored?.v !== SETTINGS_VERSION;
        if (old) accepted = body;
        const answer = await (old ? saveSettings({ v: SETTINGS_VERSION, ...body }) : patchSettings(changes));
        queue.full = false;
        return answer;
      };
      const sent = queue.full ? writeWhole() : patchSettings(changes);
      sent.then((answer) => {
        queue.sent = null;
        if (answer !== false && queue === savesRef.current) setSavedSettings((was) => ({ ...was, ...accepted })); // not after a sign-out
      }, () => {
        queue.sent = null;
        queue.changes = { ...changes, ...queue.changes }; // newer values win
      });
      queue.sent = sent;
      return sent.catch((err) => (queue !== savesRef.current ? false : queue.waiting ?? Promise.reject(err)));
    };
    if (!queue.sent && !queue.waiting) return send();
    queue.waiting ??= queue.sent.then(() => send(), () => send(true));
    return queue.waiting;
  }, []);

  // Saves unsent or unanswered: closing the tab would lose them, so the browser asks first (#256).
  const unsavedRef = useRef(0);
  const warnWhileUnsaved = useCallback((saving) => {
    unsavedRef.current += 1;
    window.addEventListener("beforeunload", warnUnsaved);
    const done = () => { if (--unsavedRef.current === 0) window.removeEventListener("beforeunload", warnUnsaved); };
    saving.then(done, done);
    return saving;
  }, []);
  useEffect(() => () => window.removeEventListener("beforeunload", warnUnsaved), []);

  const actions = useMemo(() => ({
    startGame: () => dispatch({ type: "START_GAME", shoe: makeShoe() }),
    resetGame: (phase = GamePhases.NONE) => {
      giveUpRound?.(); // a round in play goes with the table
      dispatch({ type: "RESET_GAME", shoe: makeShoe(), phase });
    },
    addBet: (amount, spot = 0) => dispatch({ type: "ADD_BET", amount, spot, credits: getCredits() }),
    addSpots: (spots) => dispatch({ type: "ADD_BET", spots, credits: getCredits() }), // an amount per spot
    undoBet: () => dispatch({ type: "UNDO_BET" }),
    clearBet: () => dispatch({ type: "CLEAR_BET" }),
    deal: () => dispatch({ type: "DEAL", refill: makeShoe, credits: getCredits() }), // credits: only insurance reads it (affordable?)
    // credits on every choice: the decision log records which moves were affordable
    hit: (handIdx) => dispatch({ type: "HIT", handIdx, credits: getCredits(), refill: makeShoe }),
    stand: (handIdx) => dispatch({ type: "STAND", handIdx, credits: getCredits() }),
    double: (handIdx) => dispatch({ type: "DOUBLE", handIdx, credits: getCredits(), refill: makeShoe }),
    triple: (handIdx) => dispatch({ type: "TRIPLE", handIdx, credits: getCredits(), refill: makeShoe }),
    split: (handIdx) => dispatch({ type: "SPLIT", handIdx, credits: getCredits(), refill: makeShoe }),
    surrender: (handIdx) => dispatch({ type: "SURRENDER", handIdx, credits: getCredits() }),
    takeInsurance: () => dispatch({ type: "TAKE_INSURANCE", credits: getCredits() }),
    evenMoney: () => dispatch({ type: "EVEN_MONEY", credits: getCredits() }),
    declineOffers: () => dispatch({ type: "DECLINE_OFFERS", credits: getCredits() }),
    continueRound: () => dispatch({ type: "CONTINUE" }),
    pauseAutoDeal: () => dispatch({ type: "PAUSE_AUTO_DEAL" }),
    resumeAutoDeal: () => dispatch({ type: "RESUME_AUTO_DEAL" }),
    // Table settings deal a fresh shoe built with the new values and reset the table.
    changeSetting: (key, value) => actions.changeSettings({ [key]: value }),
    // Applies at once; when signed in, also saves the changed keys (`save`). The promise rejects if the save fails, and is false when a sign-out dropped it.
    changeSettings: (values) => {
      const next = { ...stateRef.current.settings, ...values };
      stateRef.current = { ...stateRef.current, settings: next }; // a second change before this one renders builds on it
      const shoe = Object.keys(values).some((k) => RESET_SETTINGS.includes(k)) ? createShoe(next.deckCount, next.includeCutCard) : undefined;
      if (shoe) giveUpRound?.();
      dispatch({ type: "SET_SETTING", values, shoe });
      if (!signedInRef.current) return Promise.resolve(); // a guest keeps them here only
      return loadedRef.current ? warnWhileUnsaved(save(values, next)) : Promise.reject(new Error("Settings have not loaded yet"));
    },
    getPhase: () => stateRef.current.phase,
    hasWaitingSave: () => !!savesRef.current.waiting, // queued behind the one on the wire: a sign-out would drop it
    // Log out, before it clears the token: what waits goes now, with the keys on the wire (they may never arrive; what waits wins). Not the
    // whole-object write of an old account: it reads the stored settings first, and would not get that far.
    sendWaitingSave: () => {
      const { waiting, full, onWire, changes } = savesRef.current;
      if (waiting && !full && getToken()) warnWhileUnsaved(patchSettings({ ...onWire, ...changes }));
    },
    // Taken before a save's answers are awaited: the teller speaks only while the sign-in that saved is still on (its queue, and a token).
    saveFailureTeller: () => {
      const queue = savesRef.current;
      return (text) => { if (queue === savesRef.current && getToken()) setFailedSave(text); };
    },
  }), [makeShoe, getCredits, save, warnWhileUnsaved, giveUpRound]);

  // `starting`: signed in but the table not started yet, so Home shows Loading instead of its Start Game button (a provider flag, not round state).
  const starting = signedIn && !started;
  const settingsUnloaded = signedIn && late !== null; // from a failed first load until the saved settings are applied: the table says so
  const shown = useMemo(() => ({ ...state, starting, settingsUnloaded, autoBar, savedSettings }), [state, starting, settingsUnloaded, autoBar, savedSettings]);

  return (
    <GameActionsContext.Provider value={actions}>
      <GameStateContext.Provider value={shown}>
        <StrategyProvider strategyId={state.settings.strategyId} active={state.strategy} bettingId={state.settings.bettingId} betting={state.betting} dispatch={dispatch}>{children}</StrategyProvider>
        {failedSave && !inPlay && <NoticeDialog title={failedSave} onClose={() => setFailedSave(null)} />}
      </GameStateContext.Provider>
    </GameActionsContext.Provider>
  );
}
