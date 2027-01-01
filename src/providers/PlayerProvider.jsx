import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { PlayerContext } from "../context/PlayerContext";
import { getToken, setUnauthorizedHandler, COLD_START_TIMEOUT_MS } from "../utils/api";
import {
  getMe, loginPlayer, registerPlayer, updateProfile, changePassword as changePasswordApi,
  deleteMe, logoutPlayer, placeBet, settleRound, topUp as topUpApi,
} from "../utils/playerEngine";
import { newRequestId, sendLedgerCall } from "../utils/ledgerCall";
import { decided, isFresh, loadKept, payoutOf, saveKept } from "../utils/keptCalls";

const warnUnpaid = (e) => { e.preventDefault(); e.returnValue = ""; };
// Who a kept payout is for (#256): name and email together, so a name freed by a rename never pulls another account's calls. A replayed bet would be charged to them.
const identityOf = (p) => JSON.stringify([p.userName, p.email]);
// How long a re-sent call waits out a server that keeps answering with an error (#260) before later bets go ahead of it.
const GIVE_UP_MS = 30_000;
const sendJob = ({ kind, amount, newRound, requestId, round, roundId }) => (kind === "bet"
  ? placeBet(amount, newRound, requestId, roundId)
  : settleRound(amount, requestId, round, roundId));

// A sign-up whose answer was lost says "already taken" on the next try (#256). `lost` holds the username and email of this tab's unanswered
// sign-ups, compared as the server does; only then is the account asked for, with this submit's password, which proves it is theirs.
async function signUp(payload, lost) {
  try {
    return await registerPlayer(payload);
  } catch (err) {
    const details = JSON.stringify([payload.userName, payload.email].map((v) => String(v).trim().toLowerCase()));
    if (err.accepted || !err.status || err.status >= 500) lost.add(details);
    if (err.status !== 400 || !lost.has(details) || !err.message.includes("already taken")) throw err;
    return loginPlayer({ usernameOrEmail: payload.userName.trim(), password: payload.password }).catch((refused) => {
      throw new Error(refused.status === 401 ? `${err.message} If your last try got through, log in with the password you used then.` : `${err.message} Your account may have been created. Try logging in.`);
    });
  }
}

export function PlayerProvider({ children }) {
  const [player, setPlayer] = useState(null);
  const [creditChange, setCreditChange] = useState(null);
  // A re-sent payout the server refused (#256), for the game to tell: a new object each time, cleared by every sign-in and sign-out.
  const [refusedResend, setRefusedResend] = useState(null);
  // The latest player, updated synchronously so back-to-back credit changes never read a stale balance.
  const playerRef = useRef(null);
  // Displayed balance = the server's last answer + chips moved locally but not yet staked (unsent)
  // + optimistic changes whose ledger call hasn't answered yet (pending).
  const unsentRef = useRef(0);
  const pendingRef = useRef(0);
  // Ledger calls run one at a time, in the order the game made them; each sign-in starts its own queue (#260).
  const queueRef = useRef(Promise.resolve());
  // Set when a round's opening bet is refused: the rest of that round's bets are then dropped unsent.
  const roundRefusedRef = useRef(false);
  // The API keeps a stake per round (#238). A round's opening bet makes its id; each bet and settle reads it when applied, so queued and retried calls keep their own.
  const roundIdRef = useRef();
  const stakedRef = useRef(); // the last round the server took a bet on: still `roundIdRef`'s = a round it has not settled
  // The round a table reset threw away (Leave game, a new shoe): no settle comes for it, and the 401 notice leaves it out, however late its bets are answered.
  const givenUpRef = useRef();
  const giveUpRound = useCallback(() => { givenUpRef.current = roundIdRef.current; }, []);
  const [reconnecting, setReconnecting] = useState(false);
  // A saved session is being restored (up to a cold API start): the table shows Loading, not Home, until it is answered.
  const [restoring, setRestoring] = useState(() => !!getToken());
  // The restore got no answer (network, timeout, 5xx): the app shows its Error screen (Try again / Home) instead of acting signed out (#87).
  const [restoreFailed, setRestoreFailed] = useState(false);
  // A message for the Login page (e.g. after a password change we could not sign back in from); cleared by the next sign-in.
  const [notice, setNotice] = useState(null);
  // Counts sign-ins and sign-outs: "same player" for queued work means the same count, not the same token,
  // because a password change swaps the token without changing the player (#171).
  const sessionRef = useRef(0);
  // Tells this sign-in's shoes apart in the round history (#15): a ref with a random id, so the reducer stays pure and Math.random is not drawn.
  const shoeKeyRef = useRef("");
  const getShoeKey = useCallback(() => shoeKeyRef.current, []); // the Analytics page finds this sign-in's rounds by it

  // Ledger bets and settles not answered yet, in queue order, and those kept for their player by a sign-out (#256), a re-send given up or a
  // page reload (#260). `countUnpaid` stores both, so it follows every change to them.
  const openRef = useRef(new Set());
  const [loaded] = useState(loadKept); // read before anything can store over it
  const owedRef = useRef(loaded);
  // How the game tells a sign-out of a settle not applied yet (#256): its results are on show, so the round is decided.
  const unsettledRef = useRef(null);
  const holdUnsettled = useCallback((get) => {
    unsettledRef.current = get;
    return () => { unsettledRef.current = null; };
  }, []);
  const changingRef = useRef(false); // a password change is running (`changePassword`)
  const signingInRef = useRef(false); // a log-in or sign-up is running (`signInOnce`)
  const deletingRef = useRef(new Set()); // per account deletion that is out, the account's identities (`deletePlayer`)
  // Payouts sent or queued and not answered yet. A closed tab loses them and any kept ones, a reload an unanswered top-up, so it warns.
  const unpaidRef = useRef(0);
  const topUpsRef = useRef(0); // top-ups unanswered: not reset by a sign-out, the server may still apply one (#256)
  const ownTopUpsRef = useRef(0); // this sign-in's: what a reload or a Log out would drop
  const countUnpaid = useCallback((n) => {
    unpaidRef.current = n;
    if (n > 0 || owedRef.current.size || ownTopUpsRef.current > 0) window.addEventListener("beforeunload", warnUnpaid);
    else window.removeEventListener("beforeunload", warnUnpaid);
    const stored = new Map(owedRef.current);
    const open = decided([...openRef.current]);
    if (open.length) {
      const who = identityOf(playerRef.current);
      stored.set(who, [...(stored.get(who) ?? []), ...open]);
    }
    saveKept(stored);
  }, []);
  useEffect(() => {
    countUnpaid(unpaidRef.current); // warns for what was loaded
    return () => window.removeEventListener("beforeunload", warnUnpaid);
  }, [countUnpaid]);
  // `orAnyCall` (the hidden top-up): also true while any bet, settle or top-up is unanswered. The shown balance may then be under the server's (a bet it
  // may yet refuse, which a cleared table no longer lists; a top-up whose prompt was closed, #256).
  // Without it: a payout still to be sent, one kept for the signed-in player included (a re-send given up, #260).
  const hasUnpaidPayout = useCallback((orAnyCall) => unpaidRef.current > 0 || (orAnyCall
    ? openRef.current.size > 0 || topUpsRef.current > 0
    : !!playerRef.current && !!owedRef.current.get(identityOf(playerRef.current))?.some(payoutOf)), []);
  const hasUnpaidTopUp = useCallback(() => ownTopUpsRef.current > 0, []); // for the Log out confirm: a sign-out drops a queued one

  // A late yes (#260): the call was on its way at a sign-out. The kept copy is forgotten, under whatever name it is kept (a late rename moves it),
  // except the signed-in player's: that re-send reads the balance after it. While a sign-in runs its player is not known yet, so it waits for the end.
  const lateRef = useRef(new Set());
  const paid = useCallback((requestId) => {
    if (signingInRef.current) {
      lateRef.current.add(requestId);
      return;
    }
    const mine = playerRef.current && identityOf(playerRef.current);
    for (const [who, jobs] of owedRef.current) {
      if (who === mine) continue;
      const left = jobs.filter((job) => job.requestId !== requestId);
      if (left.length) owedRef.current.set(who, left);
      else owedRef.current.delete(who);
    }
    countUnpaid(unpaidRef.current);
  }, [countUnpaid]);

  const setCredits = useCallback((credits) => {
    playerRef.current = { ...playerRef.current, credits };
    setPlayer(playerRef.current);
  }, []);

  // A top-up's ledger call has no seq, so it matches nothing.
  const dropBadge = useCallback((seq) => setCreditChange((prev) => (seq && prev?.settle === seq ? null : prev)), []);

  // Sends one ledger call after the ones before it (the queue stays serial, so a retrying call blocks the rest),
  // then shows the server's balance plus local changes. It stops quietly if the player signed out or changed
  // since it was queued, so one player's retry is never charged to another. report(seq, outcome) tells the game.
  // `job`: a bet or settle (utils/keptCalls); without one it is the top-up's `call`, never kept.
  // `resend`: a kept job (#256), sent again with the same requestId.
  const enqueue = useCallback(({ seq, job, call, optimistic, resend }, report) => {
    const session = sessionRef.current;
    // Only for this sign-in (#256): a call from before a sign-out must not put "Reconnecting..." on, or take it off, under the next.
    const waiting = (on) => { if (sessionRef.current === session) setReconnecting(on); };
    const payout = payoutOf(job);
    const newRound = job?.kind === "bet" ? job.newRound : undefined;
    let counted = !!payout; // still part of `unpaidRef`
    if (job) {
      openRef.current.add(job);
      countUnpaid(unpaidRef.current + (payout ? 1 : 0));
    }
    const stop = () => !playerRef.current || sessionRef.current !== session;
    // A re-send the server said yes to is paid, even while the balance after it cannot be read (#260): no longer kept, counted or warned of.
    const forget = () => {
      openRef.current.delete(job);
      countUnpaid(unpaidRef.current - (counted ? 1 : 0));
      counted = false;
    };
    // A replayed answer holds the balance of its own time (#256): a re-send reads today's after the call, and both are retried until they answer.
    // A refused read is not a refused call, so it counts as no answer; a 401 still ends it, and a server error still counts toward giving up (#260).
    const once = job ? async () => {
      const res = await sendJob(job);
      if (stop()) paid(job.requestId);
      else if (resend) forget();
      return res;
    } : call;
    const send = resend
      ? () => once().then(() => getMe().catch((err) => {
        throw err.status === 401 || err.status === 408 || err.status === 429 || err.status >= 500 ? err : new Error("The balance was not read", { cause: err });
      }))
      : once;
    // The server would not answer for a re-sent call: its round is kept again, in order, and what is queued behind it goes ahead (#260).
    const keepAgain = () => {
      const who = identityOf(playerRef.current);
      const round = [...openRef.current].filter((other) => other.roundId === job.roundId);
      if (!round.length) return; // paid, only its balance read is missing: nothing to keep
      round.forEach((other) => openRef.current.delete(other));
      owedRef.current.set(who, [...(owedRef.current.get(who) ?? []), ...round]);
      countUnpaid(unpaidRef.current);
    };
    const answered = () => {
      if (!job) return;
      openRef.current.delete(job);
      countUnpaid(unpaidRef.current);
    };
    pendingRef.current += optimistic;
    queueRef.current = queueRef.current.then(async () => {
      if (stop()) return report(seq, "confirmed"); // the sign-out reset the balances and kept what is owed
      if (resend && !openRef.current.has(job)) return; // kept again with its round: a settle must not go before its bet
      const reload = async () => {
        try {
          const { credits } = await getMe();
          if (!stop()) setCredits(credits + unsentRef.current + pendingRef.current);
        } catch (err) {
          console.error("Reloading the balance failed", err);
        }
      };
      // What the catch below must still do if a step throws: release the pending amount, undo the optimistic change.
      let held = optimistic;
      let undo = optimistic;
      let outcome;
      try {
        if (newRound) roundRefusedRef.current = false;
        const skipped = newRound === false && roundRefusedRef.current;
        let res;
        ({ outcome, res } = skipped
          ? { outcome: "rejected" }
          : await sendLedgerCall(send, { shouldStop: stop, onReconnecting: waiting, giveUpAfter: resend ? GIVE_UP_MS : undefined }));
        waiting(false);
        if (outcome === "dropped" || stop()) return report(seq, "confirmed"); // balances were reset by the sign-out
        if (outcome === "gaveUp") return keepAgain();
        answered();
        pendingRef.current -= held;
        held = 0;
        if (outcome === "confirmed") {
          if (!resend && job?.kind === "bet") stakedRef.current = job.roundId;
          setCredits(res.credits + unsentRef.current + pendingRef.current);
          return report(seq, "confirmed");
        }
        if (job) console.error("Ledger call refused; the game drops it", seq);
        if (newRound) roundRefusedRef.current = true;
        setCredits(playerRef.current.credits - undo); // undo the optimistic change even if the reload below fails
        dropBadge(seq);
        undo = 0;
        if (!skipped) await reload();
        report(seq, stop() ? "confirmed" : "rejected"); // signed out during the reload: the refusal must not reach the next table (#195)
      } catch (err) {
        // sendLedgerCall handles its own errors, so this ran after the server answered. The chain must never reject:
        // that would skip every later bet, settle and top-up. A confirmed call was applied, so report it as such.
        console.error("Ledger step failed", seq, err);
        waiting(false);
        if (stop()) return report(seq, "confirmed"); // as above; the sign-out already reset the balances
        answered();
        pendingRef.current -= held;
        if (outcome === "confirmed") {
          await reload();
          return report(seq, "confirmed");
        }
        setCredits(playerRef.current.credits - undo);
        dropBadge(seq);
        report(seq, "rejected");
      }
    }).finally(() => {
      if (counted && sessionRef.current === session) countUnpaid(unpaidRef.current - 1); // a sign-out already reset the count
    });
  }, [setCredits, dropBadge, countUnpaid, paid]);

  // Sends what was kept for `who`, who must be the player signed in (#256).
  // The game is told only of a refused payout: the outcome is never "rejected" after a sign-out, so it reaches no other player.
  const sendOwed = useCallback((who) => {
    const jobs = (owedRef.current.get(who) ?? []).filter(isFresh);
    owedRef.current.delete(who);
    jobs.forEach((job) => enqueue({ job, resend: true, optimistic: 0 }, (_, outcome) => {
      if (outcome === "rejected" && payoutOf(job)) setRefusedResend({ payout: job.amount });
    }));
    countUnpaid(unpaidRef.current); // a kept lost round counts for no payout, so nothing else would end its warning
  }, [enqueue, countUnpaid]);

  // A settle's job. Its requestId, summary and roundId are fixed here, so every retry and re-send is the very same.
  const settleJob = useCallback((event) => {
    // The history's summary (#15) is optional and built once. Nothing here may stop or change the settle.
    let round;
    if (event.round) {
      const { shoeSeq, ...summary } = event.round;
      round = { ...summary, shoeId: `${shoeKeyRef.current}:${shoeSeq}` };
    }
    const job = { kind: "settle", amount: event.amount, requestId: newRequestId(), round, roundId: roundIdRef.current, at: Date.now() };
    roundIdRef.current = undefined; // over: from here unpaidRef tells whether it is still owed
    return job;
  }, []);

  // A sign-out keeps every unanswered call of a decided round, one with a settle not answered or its results on show (#256), lost ones included (the
  // history counts them); the same player's next sign-in sends them before anything new. A round with no settle is dropped.
  const signIn = useCallback((p) => {
    const leaving = playerRef.current;
    if (leaving) {
      const kept = decided([...openRef.current]);
      const event = unsettledRef.current?.();
      if (event) {
        const job = settleJob(event);
        kept.push(job);
        // With the token still there (Log out) it also goes now, not waited for: a yes forgets it (`paid`), anything else leaves it kept. Not during
        // a password change: the request would wait for the swap and then go with whatever token there is by then.
        if (getToken() && !changingRef.current) sendJob(job).then(() => paid(job.requestId), () => {});
      }
      // After what is already kept for them (a re-send given up, #260).
      if (kept.length) owedRef.current.set(identityOf(leaving), [...(owedRef.current.get(identityOf(leaving)) ?? []), ...kept]);
    }
    openRef.current.clear();
    ownTopUpsRef.current = 0;
    sessionRef.current += 1;
    countUnpaid(0);
    setRefusedResend(null);
    setReconnecting(false);
    if (p) {
      setNotice(null);
      shoeKeyRef.current = newRequestId();
    }
    playerRef.current = p;
    unsentRef.current = 0;
    pendingRef.current = 0;
    roundRefusedRef.current = false;
    roundIdRef.current = undefined;
    queueRef.current = Promise.resolve(); // nothing waits behind the last sign-in's calls (#260)
    if (p) sendOwed(identityOf(p));
    setPlayer(p);
    return p;
  }, [countUnpaid, sendOwed, settleJob, paid]);

  // Restore a session after a page refresh; an expired token (401, which clears it) just leaves you signed out; any other failure keeps the token and
  // sets `restoreFailed`. Ignore a late answer if you logged out or in as someone else meanwhile (the session changed).
  const restore = useCallback(() => {
    if (!getToken()) return;
    const session = sessionRef.current;
    const same = () => sessionRef.current === session && !!getToken(); // no sign-in or sign-out since, and the token was not cleared (a 401)
    setRestoring(true);
    setRestoreFailed(false);
    // then(ok, fail), not then().catch(): only getMe's own failure means "no answer"; an error while signing in is a bug, logged, not an Error screen.
    getMe(COLD_START_TIMEOUT_MS).then((p) => { if (same()) signIn(p); }, () => { if (same()) setRestoreFailed(true); })
      .catch((error) => console.error("Restoring the session failed", error))
      .finally(() => setRestoring(false));
  }, [signIn]);
  useEffect(restore, [restore]);
  const skipRestore = useCallback(() => setRestoreFailed(false), []);

  // Any signed-in request that gets 401 signs you out here, and says so (#238); not on a load with an expired token, when nobody was signed in yet.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      const held = unsettledRef.current?.(); // results on show: paid after the next sign-in, so owed, not in play
      const owed = hasUnpaidPayout() || held?.amount > 0 ? " A payout is still owed. It will be sent when you sign in again, if you don't close this tab first." : "";
      const inPlay = !held && roundIdRef.current && roundIdRef.current !== givenUpRef.current && stakedRef.current === roundIdRef.current ? " A round in play may not have been paid." : "";
      if (playerRef.current) setNotice(`You were signed out.${owed}${inPlay}`);
      signIn(null);
    });
    return () => setUnauthorizedHandler(() => {});
  }, [signIn, hasUnpaidPayout]);

  // One sign-in at a time (#204): two would share the one stored token, and GameProvider only resets between accounts through a sign-out.
  const signInOnce = useCallback(async (request, payload) => {
    if (signingInRef.current) throw new Error("Another sign-in is still in progress. Please wait for it to finish.");
    signingInRef.current = true;
    try {
      return signIn(await request(payload));
    } finally {
      signingInRef.current = false;
      // Yeses that came meanwhile: the player signed in has theirs in the queue again; after a failed sign-in all are forgotten.
      lateRef.current.forEach(paid);
      lateRef.current.clear();
    }
  }, [signIn, paid]);
  const login = useCallback((credentials) => signInOnce(loginPlayer, credentials), [signInOnce]);
  const lostSignUpsRef = useRef(new Set()); // never the password
  const addPlayer = useCallback((payload) => signInOnce((p) => signUp(p, lostSignUpsRef.current), payload), [signInOnce]);
  // updatePlayer and deletePlayer resolve false when the session changed while the request was out: the answer is another account's (#212).
  const updatePlayer = useCallback(async (profile) => {
    const session = sessionRef.current;
    const who = identityOf(playerRef.current);
    let updated;
    try {
      updated = await updateProfile(profile);
    } catch (err) {
      if (sessionRef.current !== session) return false;
      throw err;
    }
    // The server renamed the account that asked, so what is owed to it follows the new name (#256).
    const renamed = identityOf(updated);
    deletingRef.current.forEach((names) => { if (names.has(who)) names.add(renamed); });
    const kept = owedRef.current.get(who);
    if (kept) {
      owedRef.current.delete(who);
      owedRef.current.set(renamed, [...kept, ...(owedRef.current.get(renamed) ?? [])]);
    }
    const same = sessionRef.current === session;
    if (same) {
      playerRef.current = { ...updated, credits: playerRef.current.credits };
      setPlayer(playerRef.current);
    } else if (kept && playerRef.current && identityOf(playerRef.current) === renamed) sendOwed(renamed); // its player is already back under it
    countUnpaid(unpaidRef.current); // stores it under the new name
    return same && playerRef.current;
  }, [sendOwed, countUnpaid]);
  // One change at a time (#196): the first revokes the token, so a second request would 401 and sign the player out. Held here, not in
  // Settings, so it survives leaving that page. A press while one runs sends nothing and resolves false.
  const [changingPassword, setChangingPassword] = useState(false);
  const changePassword = useCallback(async (currentPassword, newPassword) => {
    if (changingRef.current) return false;
    changingRef.current = true;
    setChangingPassword(true);
    try {
      if (await changePasswordApi(currentPassword, newPassword, playerRef.current?.userName)) {
        signIn(null);
        setNotice("Your password was changed, but we could not sign you in again. Please sign in with your new password.");
      }
    } finally {
      changingRef.current = false;
      setChangingPassword(false);
    }
  }, [signIn]);
  const deletePlayer = useCallback(async (currentPassword) => {
    const session = sessionRef.current;
    const names = new Set(playerRef.current && [identityOf(playerRef.current)]); // the account's, a rename answered meanwhile included
    deletingRef.current.add(names);
    try {
      await deleteMe(currentPassword);
    } finally {
      deletingRef.current.delete(names);
    }
    const same = sessionRef.current === session;
    // Also when a 401 signed it out while this was out and it has signed in again since (#260).
    if (same || (playerRef.current && names.has(identityOf(playerRef.current)))) {
      logoutPlayer();
      signIn(null);
    }
    names.forEach((who) => owedRef.current.delete(who)); // a deleted account is owed nothing (#256)
    countUnpaid(unpaidRef.current);
    if (!same) return false;
  }, [signIn, countUnpaid]);
  const logout = useCallback(() => {
    signIn(null); // first: a decided round is sent with the token still there (#256)
    logoutPlayer();
  }, [signIn]);

  {/* CREDITS */} /////////////////////////////////////////////////////////////////////////////////

  const getCredits = useCallback(() => playerRef.current?.credits ?? 0, []);

  // The badge says what the balance just did; a change of nothing (a settled loss) takes an older badge away: nothing shows after a loss.
  // `settle`: the credit event's seq when a payout set it, so a refusal can take that badge back, never a newer one (#207).
  const showChange = useCallback((delta, settle) => {
    setCreditChange((prev) => (delta !== 0 ? { delta, seq: (prev?.seq ?? 0) + 1, settle } : null));
  }, []);
  // Applies one credit event from the game reducer: local chip moves, ledger bets, and the round's settlement. //
  const applyCreditEvent = useCallback((event, report) => {
    if (!playerRef.current) return report(event.seq, "confirmed"); // signed out: nothing to wait for
    if (event.kind === "local") {
      unsentRef.current += event.amount;
      setCredits(playerRef.current.credits + event.amount);
      showChange(event.amount);
    } else if (event.kind === "bet") {
      if (event.newRound) roundIdRef.current = newRequestId();
      // One requestId per event; every retry reuses it.
      const job = { kind: "bet", amount: event.amount, newRound: event.newRound, requestId: newRequestId(), roundId: roundIdRef.current, at: Date.now() };
      if (event.alreadyDeducted) {
        // The chips already left the shown balance as local moves; they are now held as pending until the server answers. A deal can queue
        // several (#59): each stays held until its own answer, so an earlier answer or a reload never shows a later one as unspent.
        unsentRef.current += event.amount;
      } else {
        setCredits(playerRef.current.credits - event.amount);
        showChange(-event.amount);
      }
      enqueue({ seq: event.seq, job, optimistic: -event.amount }, report);
    } else {
      setCredits(playerRef.current.credits + event.amount);
      showChange(event.amount, event.seq);
      enqueue({ seq: event.seq, optimistic: event.amount, job: settleJob(event) }, report);
    }
  }, [enqueue, setCredits, showChange, settleJob]);

  // The hidden top-up (#90). Joins the ledger queue so it is ordered with bets and settles and retries an unknown
  // outcome with one requestId. Resolves { ok } or { ok: false, locked, retryAfter }; the code is never logged or kept.
  const topUp = useCallback((code) => new Promise((resolve) => {
    const requestId = newRequestId();
    const session = sessionRef.current;
    let applied = false;
    let locked = null;
    let before = 0;
    // The server's balance as last heard: chips placed while the call is out (its prompt can be closed, #256) are not part of what it added.
    const confirmed = () => getCredits() - unsentRef.current - pendingRef.current;
    const call = () => {
      before = confirmed(); // to show how far the top-up moved it
      return topUpApi(code, requestId).then((res) => { applied = true; return res; }, (err) => {
        if (err.status !== 429) throw err;
        locked = { retryAfter: err.retryAfter };
        throw Object.assign(new Error("locked"), { status: 400 }); // a definite refusal: sendLedgerCall must not retry it
      });
    };
    topUpsRef.current += 1;
    ownTopUpsRef.current += 1;
    countUnpaid(unpaidRef.current); // warns before a reload while it is unanswered
    enqueue({ optimistic: 0, call }, (_, outcome) => {
      topUpsRef.current -= 1;
      if (sessionRef.current === session) {
        ownTopUpsRef.current -= 1;
        countUnpaid(unpaidRef.current);
      }
      // enqueue reports a dropped call (sign-out, other player) as "confirmed" too, so check for that here: no badge then.
      const ok = outcome === "confirmed" && applied && !!playerRef.current && sessionRef.current === session;
      if (ok) showChange(confirmed() - before); // enqueue has already set the new balance
      resolve(ok ? { ok: true } : { ok: false, locked: locked !== null, retryAfter: locked?.retryAfter });
    });
  }), [enqueue, getCredits, showChange, countUnpaid]);

  // The server's balance for the hidden top-up (#90, #260), and the shown one corrected by it. null = not to be trusted: the read failed, or a
  // ledger call was queued or the player signed out since it started (the queue is then another promise).
  const readBalance = useCallback(async () => {
    const queue = queueRef.current;
    try {
      const { credits } = await getMe();
      if (queueRef.current !== queue) return null;
      setCredits(credits + unsentRef.current + pendingRef.current);
      return credits;
    } catch {
      return null;
    }
  }, [setCredits]);

  // The +/- badge next to the balance fades after a moment. //
  useEffect(() => {
    if (!creditChange) return;
    const timer = setTimeout(() => setCreditChange(null), 3000);
    return () => clearTimeout(timer);
  }, [creditChange]);

  const value = useMemo(
    () => ({ player, getShoeKey, creditChange, refusedResend, reconnecting, notice, restoring, restoreFailed, retryRestore: restore, skipRestore, login, addPlayer, updatePlayer, changePassword, changingPassword, deletePlayer, logout, getCredits, applyCreditEvent, topUp, readBalance, hasUnpaidPayout, hasUnpaidTopUp, holdUnsettled, giveUpRound }),
    [player, getShoeKey, creditChange, refusedResend, reconnecting, notice, restoring, restoreFailed, restore, skipRestore, login, addPlayer, updatePlayer, changePassword, changingPassword, deletePlayer, logout, getCredits, applyCreditEvent, topUp, readBalance, hasUnpaidPayout, hasUnpaidTopUp, holdUnsettled, giveUpRound]
  );

  return <PlayerContext.Provider value={value}>{children}</PlayerContext.Provider>;
}
