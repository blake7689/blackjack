import { GamePhases } from "./constants/gamePhases";
import { HandStatus } from "./constants/handStatus";
import { HandResult } from "./constants/handResult";
import { DealerHoleOptions } from "./constants/dealerHoleOptions";
import { BlackjackPayouts, DoubleOn, NoHoleCardLoss, SurrenderOptions } from "./constants/ruleOptions";
import { canHit, canSplit, canDouble, canSurrender, cents, handActions, insuranceStake, roundNet, spotHands } from "./blackjackLogic";
import { cardsRemaining, shownTrueCount } from "./cards";
import { RESET_SETTINGS, SETTING_RANGES } from "./constants/settingKeys";
import { gradeDecision, STRATEGIES, strategyOf, UNLOADED } from "./strategy/recommend";
import { nextStep, nextUnit, PRESETS, samePlan } from "./strategy/betting";
import { roundSummary } from "./strategy/roundSummary";
import { naturals, sessionMarks } from "./strategy/roundTips";
import { DEFAULT_CHIP_VALUES, parseChipValues } from "./chips";
import { money } from "./money";
import { oddsRequest } from "./odds/view";
import * as engine from "./gameEngine";

export { RESET_SETTINGS, SETTING_RANGES };

// All round state lives here. The reducer is pure apart from `refill`/`shoe` values passed in on actions,
// so React may call it twice (StrictMode) and get the same result. GameProvider owns the timers and credits.

export const initialGameState = {
  settings: {
    deckCount: 6, // the defaults are the Vegas preset (utils/rulePresets.js)
    includeCutCard: true,
    handSpots: 1, // betting spots per round, 1-3 (#59): not a table rule, so no new shoe
    playTimeout: 1000,
    dealerHoleBehaviour: DealerHoleOptions.US_PEEK,
    blackJackOnSplit: false,
    resetInitialBet: false,
    dealerDrawsOnceOn21: false,
    dealerDrawsOnPlayerBlackjack: true,
    dealerDrawsOnPlayerBust: false,
    blackjackPaysImmediately: true, // matches the US preset; makes no difference with a peek
    showCardCount: true,
    maxSplitHands: 4, // 0 = unlimited; 2 = one split per round
    dealerHitsSoft17: true,
    blackjackPayout: BlackjackPayouts.THREE_TWO,
    doubleOn: DoubleOn.ANY, // hard totals only
    doubleAfterSplit: true,
    resplitAces: false,
    hitSplitAces: false,
    noHoleCardLoss: NoHoleCardLoss.ORIGINAL, // a dealer blackjack found after the player added stakes: takes only the first bet
    surrender: SurrenderOptions.LATE,
    insurance: true, // offered against a dealer ace (and even money on a player blackjack)
    splitDeal: "one", // after a split the second hand's card is dealt when play reaches it ("both" = both hands at once)
    chipValues: DEFAULT_CHIP_VALUES,
    tripleDown: false,
    tripleDrawsOnBust: false, // a second triple card is drawn even if the first busted
    doubleFaceDown: false, // a double's card stays hidden until REVEAL_HIDDEN
    autoDeal: false, // rounds continue and deal by themselves (needs resetInitialBet)
    autoDealDelay: 3000, // ms between the rebet and the automatic deal
    feltTheme: "green", // display settings (#79): they drive <html data-felt / data-accent / data-mode / .no-totals>, see utils/theme.js
    accent: "emerald",
    mode: "dark", // "system" follows the device
    showTotals: true,
    soundOn: false, // table sounds and vibration (#86, utils/sound.js): display settings, not rules
    soundVolume: 50, // 0-100
    hapticsOn: false,
    tableMessages: "hints", // the message line (L2-1, CenterMessage): "all", "hints" (prompts after 5 s idle, results and notices) or "results" (results and notices only)
    currency: "auto", // the symbol on every amount (L2-2, utils/money.js): "auto" follows the device's time zone, then its language; play money, so only the symbol changes
    showKeyHints: false, // the keyboard shortcut hints on the dock keys and the rack (L2-3, 900 px and wider; the keys work either way)
    strategyHelp: "off", // the tip line (#3): "coach" says the move and marks it, "check" (Post Round Tips) is quiet during play and gives a line after the round
    strategyId: "basic", // "basic", "basic-dev" or a saved strategy's GUID (StrategyProvider falls back to basic for one it does not know)
    bettingId: "strategy", // the suggested bet (#252, strategy/betting.js): "strategy" = the playing strategy's ramp, a preset's id or a saved plan's GUID
    suggestBets: true, // Coach's suggested bet on the tip line before the deal
    showOdds: false, // each move's chance of winning under its key and the dealer's bust chance on the tip line (#15, utils/odds)
    moveHint: "underline", // how Coach marks its move (#252): "underline" on the key, or "tipbar" for the tip line's words only
  },
  phase: GamePhases.NONE,
  shoe: [],
  hands: [],
  dealer: { cards: [] },
  dealerHole: { cards: [] },
  dealerRevealed: false,
  dealerSkipDraw: false,
  offers: null, // what is still offered before the first move on the hand at selectedHandIndex: { insurance, evenMoney, surrender, peek }, or null
  selectedHandIndex: 0,
  betCircle: 0, // the total: of betSpots before the deal, of the hands' bets during a round
  betSpots: [0, 0, 0], // the chips on each spot before the deal (always 3 long; only the first settings.handSpots ever hold any)
  betHistory: [], // what was added since the spots were last all empty, one per-spot array each, oldest first; UNDO_BET takes the last (the ledger never sees it)
  initialBet: 0, // the last deal's total
  initialSpots: [0, 0, 0], // and per spot, for the rebet
  cutCardFound: false,
  seenIds: [],
  seenValues: [], // the same cards' values, for the odds' composition (#15)
  uncounted: [], // the cards on the table that came from the shoe before a mid-round refill: never in this shoe's count (countSeen)
  runningCount: 0,
  shoeSeq: 0, // +1 whenever a new shoe is made: the board plays its shuffle. shoeMid: it happened in a round (the shoe ran out)
  shoeMid: false,
  creditEvents: [],
  creditSeq: 0,
  pendingBets: [], // bets sent to the server and not yet answered: { seq, handTag, amount, newRound }
  nextHandTag: 1,
  notice: null, // a message about the round, such as a refused bet
  refusedSpots: [], // this round's refused further-spot bets ({ spot, amount }): the notice names them all
  payoutNotice: null, // a refused payout (#196): outlives CONTINUE, the sweep and Resume; only the next DEAL (or sign-out) clears it
  refusedPayout: 0, // its amount, for a line that must say it along with something else (#207); lives and goes with payoutNotice
  payoutNoticeOld: false, // it was already there at SETTLE, so it is an earlier round's: it must not hide this round's verdict
  autoDealPaused: false, // the player stopped auto deal, or a rebet was unaffordable; Resume clears it
  autoDealBroke: false, // `notice` says the rebet was unaffordable, so a later refused payout must keep saying it (#207)
  brokeRebet: 0, // the amount it named (handSpots may change before that refusal arrives); read only while autoDealBroke
  autoDealPending: false, // a rebet is on the table and the automatic DEAL step is armed
  decisions: [], // this round's choices, one entry each (logDecisions); automatic steps add none
  // The odds worker's answers this round (#252), by the question asked (odds/view.js oddsRequest): {} until answered. Kept past the round's
  // end; the next DEAL, a table reset and sign-out clear them.
  answers: {},
  strategy: STRATEGIES.basic, // the chosen strategy's record (SET_STRATEGY), in force from the next deal; SIGN_OUT puts basic back
  ungraded: false, // the round was dealt before the saved strategy had loaded (#238), so its decisions are not graded
  // The chosen betting plan (SET_BETTING; null = none), the step it is on and the rounds won (above 0) or lost (below 0) in a row (#252): FINISH_RESULTS
  // moves both by the round's net. Session only.
  betting: null,
  betStep: 0,
  stepBefore: null, // the step the latest settle moved from, in case its payout is refused; null once the plan changes
  betUnit: 0, // the presets' unit in money (#260, SIZE_BETS); 0 = not worked out yet. Session only.
  unitBefore: 0, // its value at that settle, put back with the step
  betTc: 0, // the shown true count the round was bet at
  betShoe: 0, // the shoe it was bet in: it may run out mid-round, and the round is still filed under this one (#238)
  // Since sign-in (FINISH_RESULTS adds the round's; SIGN_OUT clears it): graded choices, and settled rounds with their net money,
  // won and lost by that net (0 is neither). `last` ({ seq, staked }) is the latest settle's, in case the server refuses its payout.
  session: { decisions: 0, misses: 0, rounds: 0, net: 0, wins: 0, losses: 0, blackjacks: 0, dealerBlackjacks: 0, beats: 0, streak: 0 },
  // The settled round the tip line comments on (#252, strategy/roundTips.js): { n, decisions, hands, dealer, strategy, settings }.
  // Cleared when the player starts the next bet (or the table is reset).
  lastRound: null,
};

// Saved settings carry a version (`v`). Version 2 (#91) added the table rules above, version 3 added surrender, version 4
// insurance, version 5 splitDeal; every save before that is `v: 1`. A missing rule key in an older object gets today's behaviour from
// LEGACY_RULES, so an existing table never changes payout (`v: 1` gets all of them; `v: 1` and `v: 2` get surrender "none"; `v: 1` to
// `v: 3` get insurance off; `v: 1` to `v: 4` get splitDeal "both"). `{}`, a missing `v` and the current version get the Vegas
// defaults. The next save writes `v: 5` with every key.
// Whoever adds a rule key later must bump SETTINGS_VERSION, add its RULE_SINCE entry and its LEGACY_RULES value.
export const SETTINGS_VERSION = 5;
export const LEGACY_RULES = {
  deckCount: 2, maxSplitHands: 0, dealerHitsSoft17: false, blackjackPayout: BlackjackPayouts.THREE_TWO, doubleOn: DoubleOn.ANY,
  doubleAfterSplit: true, resplitAces: false, hitSplitAces: false, noHoleCardLoss: NoHoleCardLoss.ALL,
  surrender: SurrenderOptions.NONE, insurance: false, splitDeal: "both",
};
// The saved version that introduced a rule key (a key not listed came with version 2). An older saved object has no such key.
const RULE_SINCE = { surrender: 3, insurance: 4, splitDeal: 5 };

// Settings that hold one of a fixed list of strings.
const ENUM_SETTINGS = {
  dealerHoleBehaviour: Object.values(DealerHoleOptions),
  blackjackPayout: Object.values(BlackjackPayouts),
  doubleOn: Object.values(DoubleOn),
  noHoleCardLoss: Object.values(NoHoleCardLoss),
  surrender: Object.values(SurrenderOptions),
  splitDeal: ["one", "both"],
  feltTheme: ["green", "blue", "red"],
  accent: ["emerald", "sapphire", "ember", "orchid"],
  mode: ["dark", "light", "system"],
  tableMessages: ["all", "hints", "results"],
  currency: ["auto", "USD", "GBP", "EUR"],
  strategyHelp: ["off", "coach", "check"],
  moveHint: ["underline", "tipbar"],
};

const STRATEGY_ID = /^(basic(-dev)?|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$/; // built-ins exact, a GUID in either case
const BETTING_ID = new RegExp(`^(strategy|${PRESETS.map((p) => p.id).join("|")}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})$`);

// Settings saved on the server (#36) are untrusted: keep known keys of the right type, clamp numbers into range,
// fall back to the default (or, for an older object, the legacy rule) for anything else, and fill what's missing.
export function sanitizeSettings(saved) {
  const v = saved?.v;
  const legacy = (key) => key in LEGACY_RULES && Number.isInteger(v) && v >= 1 && v < (RULE_SINCE[key] ?? 2);
  const settings = Object.fromEntries(Object.entries(initialGameState.settings).map(([key, standard]) => {
    const fallback = legacy(key) ? LEGACY_RULES[key] : standard;
    const value = saved?.[key];
    if (typeof value !== typeof fallback) return [key, fallback];
    if (key in ENUM_SETTINGS) return [key, ENUM_SETTINGS[key].includes(value) ? value : fallback];
    if (key === "strategyId") return [key, STRATEGY_ID.test(value) ? value : fallback];
    if (key === "bettingId") return [key, BETTING_ID.test(value) ? value : fallback];
    if (key === "chipValues") return [key, parseChipValues(value).join(",") || fallback];
    const range = SETTING_RANGES[key];
    if (!range || (key === "maxSplitHands" && value === 0)) return [key, value];
    return [key, Math.min(range[1], Math.max(range[0], Math.round(value)))];
  }));
  // Sound is "coming soon" (#252): off for everyone, a saved true included. Auto deal needs the rebet.
  return { ...settings, soundOn: false, ...(!settings.resetInitialBet && { autoDeal: false }) };
}

// Auto deal runs only with Reset bet on and while the player has not stopped it.
export function autoDealOn(state) {
  return state.settings.autoDeal && state.settings.resetInitialBet && !state.autoDealPaused;
}

const emptyRound = {
  hands: [],
  dealer: { cards: [] },
  dealerHole: { cards: [] },
  dealerRevealed: false,
  dealerSkipDraw: false,
  offers: null,
  selectedHandIndex: 0,
  betSpots: [0, 0, 0],
  notice: null,
  refusedSpots: [],
  autoDealBroke: false,
  decisions: [],
  roundStrategy: null, // the strategy the round was dealt with (#256): the whole round is tipped and graded by it (strategyOf)
};

const total = (amounts) => cents(amounts.reduce((sum, a) => sum + a, 0));
// Per-spot amounts with nothing on a spot the setting does not offer: only the first handSpots ever carry chips (#59).
const offeredSpots = (amounts, { handSpots }) => emptyRound.betSpots.map((_, i) => (i < handSpots ? amounts[i] ?? 0 : 0));
// What a rebet puts back, and what the "can't rebet" notice names. An initialBet with no per-spot record (DEAL always sets both; a
// state built by hand, as e2e/smoke.spec.js does for the notices, may not) is one spot's. The dock's Rebet uses it too.
export const rebetSpots = (state) => offeredSpots(state.initialSpots.some((v) => v > 0) ? state.initialSpots : [state.initialBet], state.settings);

// One line for every further spot whose bet the server refused this round.
function refusedSpotsLine(refused) {
  const amount = money(total(refused.map((r) => r.amount)));
  return refused.length === 1
    ? `The server refused your ${amount} bet on spot ${refused[0].spot + 1}; it plays for nothing.`
    : `The server refused your ${amount} bets on spots ${refused.map((r) => r.spot + 1).join(" and ")}; they play for nothing.`;
}

// One line for a refused payout and an unaffordable rebet, whichever came first (#207).
const refusedAndBroke = (payout, rebet) => `${money(payout)} payout refused, not paid. Can't rebet ${money(rebet)}: auto deal paused.`;

// Queues a balance change; GameProvider hands each event to PlayerProvider exactly once. Kinds:
//   local:  chips moved on the table only ({ amount } is the change to the shown balance)
//   bet:    a stake for the server ledger ({ amount, newRound, alreadyDeducted, handTag, side }); handTag finds the hand
//           again when the answer comes (null for the opening bet). Until the server answers it sits in pendingBets.
//           side: "insurance" tells a refused insurance bet from a refused double or split, and side: "spot" a refused bet of a further
//           spot at the deal (the API has no such field).
//   settle: the round's payout for the server ledger ({ amount }, sent even when 0 to close the round; { round } is its summary for
//           the history, optional: the settle goes without it)
function credit(state, event) {
  const creditSeq = state.creditSeq + 1;
  const pending = event.kind === "bet" ? [{ seq: creditSeq, handTag: event.handTag, amount: event.amount, newRound: event.newRound, ...(event.side && { side: event.side }) }] : [];
  return {
    ...state,
    creditSeq,
    creditEvents: [...state.creditEvents, { seq: creditSeq, ...event }].slice(-20),
    pendingBets: [...state.pendingBets, ...pending],
  };
}

const local = (amount) => ({ kind: "local", amount });

// A further spot's bet not yet answered. Until it is, the round stays in DEALING: no stake may ever be added on a spot whose own bet
// can still be refused (the server caps a settle at 2.5x the stakes it accepted).
const awaitingSpotBet = (state) => state.pendingBets.some((b) => b.side === "spot");

// Before the deal, chips on a spot that handSpots no longer offers go back to the balance. A dealt round plays on.
function dropSpots(state) {
  if (state.phase !== GamePhases.PRE_DEAL) return state;
  const betSpots = offeredSpots(state.betSpots, state.settings);
  const removed = cents(total(state.betSpots) - total(betSpots));
  if (removed <= 0) return state;
  return credit({ ...state, betSpots, betCircle: total(betSpots), betHistory: [], autoDealPending: false }, local(removed));
}

// Runs an engine draw on a copy of the shoe, so the state's shoe is never mutated. //
function draw(state, refill, fn) {
  const shoe = [...state.shoe];
  let cutCardFound = state.cutCardFound;
  let refilled = null; // the ids of the new shoe's cards, had it to be refilled
  const result = fn(shoe, () => { cutCardFound = true; }, () => {
    const cards = refill();
    refilled = cards.map((c) => c.id);
    return cards;
  });
  return { result, next: { ...state, shoe, cutCardFound }, refilled };
}

// Adds newly visible cards to the running count. `newShoe` (its cards' ids) = a fresh shoe, whose count starts again: the board plays its shuffle, a
// short one when it happened in a round. The cards then on the table from the shoe before are never counted in it, those face down included (#238).
function countSeen(state, newShoe = null) {
  const reset = newShoe !== null;
  const seenIds = reset ? [] : state.seenIds;
  const visible = [...state.hands.flatMap((h) => h.cards), ...state.dealer.cards];
  const uncounted = reset ? [...visible, ...state.hands.flatMap((h) => h.hiddenCards), ...state.dealerHole.cards].map((c) => c.id).filter((id) => !newShoe.includes(id)) : state.uncounted;
  const fresh = visible.filter((c) => !seenIds.includes(c.id) && !uncounted.includes(c.id));
  return {
    ...state,
    uncounted,
    seenIds: [...seenIds, ...fresh.map((c) => c.id)],
    seenValues: [...(reset ? [] : state.seenValues), ...fresh.map((c) => c.value)],
    runningCount: (reset ? 0 : state.runningCount) + fresh.reduce((sum, c) => sum + c.count, 0),
    ...(reset && { shoeSeq: state.shoeSeq + 1, shoeMid: state.phase !== GamePhases.PRE_DEAL && state.phase !== GamePhases.NONE }),
  };
}

// A round's net into (sign 1) or back out of (-1) the session's money and its won / lost rounds.
const tallied = (session, net, sign = 1) => ({ ...session, net: cents(session.net + sign * net), wins: session.wins + (net > 0 ? sign : 0), losses: session.losses + (net < 0 ? sign : 0) });
// What the ledger took for these hands. A hand whose stake was refused has bet 0 and no insurance.
const stakedOn = (hands) => cents(hands.reduce((sum, h) => sum + h.bet + (h.insurance ?? 0), 0));

// A dealt round thrown away unsettled (leaving the game, a new shoe mid-round): the server keeps its stakes, so the session counts a lost round.
// shortcut: a bet still unanswered here counts as taken and a later refusal is not given back; keep pendingBets if that is ever seen.
function forfeit({ phase, hands, dealer, session }) {
  const staked = stakedOn(hands);
  if (!staked || phase === GamePhases.POST_ROUND || phase === GamePhases.END_ROUND) return session;
  return { ...tallied(session, -staked), ...naturals(session, hands, dealer), streak: 0, rounds: session.rounds + 1 }; // a run never spans a thrown-away round
}

function resetTable(state, shoe, phase) {
  const refunded = state.phase === GamePhases.PRE_DEAL && state.betCircle > 0 ? credit(state, local(state.betCircle)) : state;
  const session = forfeit(state);
  return countSeen({ ...refunded, ...emptyRound, shoe, phase, betCircle: 0, betHistory: [], cutCardFound: false, pendingBets: [], autoDealPending: false, answers: {}, lastRound: null, session }, []);
}

// The player may act on a hand only on their turn, on the selected hand, while it is still in play. //
function canAct(state, handIdx) {
  return state.phase === GamePhases.PLAYER_TURN && handIdx === state.selectedHandIndex
    && state.hands[handIdx]?.status === HandStatus.PLAYING && !state.hands[handIdx].awaitingCard; // a hand waiting for its split card can't act
}

// A split ace left waiting to be split again that no longer can be (its spot's hand limit) has nothing to do: finish it before advance(),
// or the turn could stay on a finished hand. Every ace-split hand of the round is checked; one still waiting for its card is not (it has one card).
const finishDeadAces = (hands, { maxSplitHands, resplitAces, hitSplitAces }) => hands.map((h) =>
  !h.awaitingCard && !canHit(h, { hitSplitAces }) && h.status === HandStatus.PLAYING && !canSplit(h, spotHands(hands, h.spot), maxSplitHands, resplitAces)
    ? { ...h, status: HandStatus.DONE } : h);

// After an action: keep playing this hand, move to the next unfinished hand, or hand over to the dealer. //
function advance(state, hands, handIdx) {
  const betCircle = hands.reduce((sum, h) => sum + h.bet, 0);
  if (hands[handIdx].status !== HandStatus.DONE) return { ...state, hands, betCircle };
  const nextIdx = hands.findIndex((h, i) => i > handIdx && h.status !== HandStatus.DONE);
  if (nextIdx !== -1) return { ...state, hands, betCircle, selectedHandIndex: nextIdx };
  return { ...state, hands, betCircle, selectedHandIndex: 0, phase: GamePhases.DEALER_TURN };
}

// Once the cards (and any offers) are done: the first unfinished hand plays, or the dealer when every hand is finished. //
function firstMove(hands) {
  const idx = hands.findIndex((h) => h.status !== HandStatus.DONE);
  return idx === -1 ? { selectedHandIndex: 0, phase: GamePhases.DEALER_TURN } : { selectedHandIndex: idx, phase: GamePhases.PLAYER_TURN };
}

const anyOpen = (offers) => offers.insurance || offers.evenMoney || offers.surrender;

// Each offer closes by itself. When the hand being asked has none left open, the next hand with an `offer` is asked; after the last, the
// peek (if it was deferred), else the first move. While the peek is pending `offers` is kept so PEEK knows; PEEK clears it. //
function closeOffer(state, keys, hands = state.hands) {
  const offers = { ...state.offers, ...Object.fromEntries(keys.map((key) => [key, false])) };
  if (anyOpen(offers)) return { ...state, hands, offers };
  const nextIdx = hands.findIndex((h, i) => i > state.selectedHandIndex && h.offer);
  if (nextIdx !== -1) return { ...state, hands, offers: { ...hands[nextIdx].offer, peek: offers.peek }, selectedHandIndex: nextIdx };
  if (offers.peek) return { ...state, hands, offers, phase: GamePhases.PEEK };
  return { ...state, hands, offers: null, ...firstMove(hands) };
}

// The offers act on the hand being asked (selectedHandIndex). //
function offerAction(state, action) {
  if (state.phase !== GamePhases.OFFERS) return state;
  const idx = state.selectedHandIndex;
  const hand = state.hands[idx];
  switch (action.type) {
    case "TAKE_INSURANCE": {
      const stake = insuranceStake(hand.bet);
      if (!state.offers.insurance || hand.bet <= 0 || action.credits < stake) return state;
      const insured = credit(state, { kind: "bet", amount: stake, newRound: false, alreadyDeducted: false, handTag: hand.tag, side: "insurance" });
      return closeOffer(insured, ["insurance"], replaceHand(state.hands, idx, { ...hand, insurance: stake }));
    }
    case "EVEN_MONEY":
      return state.offers.evenMoney ? closeOffer(state, ["evenMoney", "insurance"], replaceHand(state.hands, idx, { ...hand, result: HandResult.WIN, evenMoney: true })) : state;
    case "SURRENDER":
      return state.offers.surrender ? closeOffer(state, ["surrender"], replaceHand(state.hands, idx, engine.playerSurrender(hand, state.dealer.cards[0], state.settings))) : state;
    default: // DECLINE_OFFERS: this hand's only
      return closeOffer(state, ["insurance", "evenMoney", "surrender"]);
  }
}

function replaceHand(hands, handIdx, ...replacement) {
  return [...hands.slice(0, handIdx), ...replacement, ...hands.slice(handIdx + 1)];
}

function playerAction(state, action) {
  const { handIdx } = action;
  if (!canAct(state, handIdx)) return state;
  const hand = state.hands[handIdx];

  if (action.type === "STAND") {
    return advance(state, replaceHand(state.hands, handIdx, { ...hand, status: HandStatus.DONE }), handIdx);
  }

  if (action.type === "SURRENDER") {
    if (!canSurrender(hand, state.dealer, state.settings)) return state; // adds no stake, so it comes before the credits guard
    return advance(state, replaceHand(state.hands, handIdx, engine.playerSurrender(hand, state.dealer.cards[0], state.settings)), handIdx);
  }

  if (action.type === "HIT") {
    if (!canHit(hand, state.settings)) return state;
    const { result, next, refilled } = draw(state, action.refill, (shoe, cut, refill) => engine.playerHit(hand, shoe, cut, refill));
    return countSeen(advance(next, replaceHand(state.hands, handIdx, result.hand), handIdx), refilled);
  }

  if (hand.bet <= 0 || action.credits < hand.bet) return state; // a hand whose stake was refused can't add to it

  if (action.type === "DOUBLE") {
    if (!canDouble(hand, state.settings)) return state;
    const { result, next, refilled } = draw(state, action.refill, (shoe, cut, refill) => engine.playerDouble(hand, shoe, cut, refill, state.settings.doubleFaceDown));
    return countSeen(advance(credit(next, { kind: "bet", amount: hand.bet, newRound: false, alreadyDeducted: false, handTag: hand.tag }), replaceHand(state.hands, handIdx, result.hand), handIdx), refilled);
  }

  if (action.type === "TRIPLE") {
    // Must return here: anything else falls through to the split code. Needs two more stakes. Allowed where a double is.
    if (!state.settings.tripleDown || !canDouble(hand, state.settings) || action.credits < hand.bet * 2) return state;
    const { result, next, refilled } = draw(state, action.refill,
      (shoe, cut, refill) => engine.playerTripleDown(hand, shoe, cut, refill, state.settings.tripleDrawsOnBust));
    return countSeen(advance(credit(next, { kind: "bet", amount: hand.bet * 2, newRound: false, alreadyDeducted: false, handTag: hand.tag }), replaceHand(state.hands, handIdx, result.hand), handIdx), refilled);
  }

  // SPLIT
  const { maxSplitHands, resplitAces, hitSplitAces, splitDeal } = state.settings;
  if (!canSplit(hand, spotHands(state.hands, hand.spot), maxSplitHands, resplitAces)) return state;
  const { result, next, refilled } = draw(state, action.refill,
    (shoe, cut, refill) => engine.playerSplit(hand, shoe, cut, refill, { blackJackOnSplit: state.settings.blackJackOnSplit, resplitAces, hitSplitAces, splitDeal }));
  // Both new hands start as copies of the parent; the second one is a new hand and gets its own tag (it takes the new stake).
  const [first, second] = result.newHandsArray;
  const splitOff = { ...second, tag: next.nextHandTag };
  const split = credit({ ...next, nextHandTag: next.nextHandTag + 1 }, { kind: "bet", amount: hand.bet, newRound: false, alreadyDeducted: false, handTag: splitOff.tag });
  const hands = finishDeadAces(replaceHand(state.hands, handIdx, first, splitOff), state.settings);
  return countSeen(advance(split, hands, handIdx), refilled);
}

const DECISIONS = { HIT: "hit", STAND: "stand", DOUBLE: "double", TRIPLE: "triple", SPLIT: "split", SURRENDER: "surrender", TAKE_INSURANCE: "insurance", EVEN_MONEY: "evenMoney" };

// One entry per choice the player made (`after` is a new state only when the guards passed; "No thanks" is one per offer it closes).
// All of it is read from `before`, as the player saw it: the count before the action's draw, and no hidden card.
function logDecisions(before, after, action) {
  if (after === before) return after;
  const hand = before.hands[before.selectedHandIndex];
  const offering = before.phase === GamePhases.OFFERS;
  const name = DECISIONS[action.type];
  const entry = {
    tag: hand.tag,
    spot: hand.spot,
    phase: offering ? "offer" : "play",
    ranks: hand.cards.map((c) => c.rank),
    up: before.dealer.cards[0].rank,
    tc: shownTrueCount(before.runningCount, cardsRemaining(before.shoe)),
    // credits unknown = affordable, like offersAtDeal
    legal: handActions(hand, before.dealer, spotHands(before.hands, hand.spot), action.credits ?? Infinity, before.settings),
    request: action.simulated ? undefined : oddsRequest(before), // the key of this decision's odds in `answers`; the simulator has none
    stake: hand.bet,
  };
  // "No thanks" to insurance that could not be paid was no choice, so it is not graded.
  const offers = name ? [name] : ["insurance", "evenMoney", "surrender"].filter((offer) => before.offers[offer] && !(offer === "insurance" && action.credits < insuranceStake(hand.bet)));
  const made = offering ? offers.map((offer) => ({ ...entry, offer, action: name ?? "decline" })) : [{ ...entry, action: name }];
  return { ...after, decisions: [...after.decisions, ...made] };
}

const ROUND_LIMIT = 8000; // characters: more than the history API stores

// The summary rides on the settle event and must never change or block the payout: too big or failing, the event goes without it.
function roundFor(state) {
  try {
    const round = roundSummary(state);
    return JSON.stringify(round).length > ROUND_LIMIT ? undefined : round;
  } catch {
    return undefined;
  }
}

// The session's running total (#3): apart from the summary, so a summary left off still counts. Like it, grading must never block the payout.
function addToSession(session, { decisions, strategy, settings }) {
  try {
    const misses = decisions.filter((d) => !gradeDecision(d, strategy, settings).match).length;
    return { ...session, decisions: session.decisions + decisions.length, misses: session.misses + misses };
  } catch {
    return session;
  }
}

// The same guard for the session's marks (a run it can't work out is over) and the betting step (it stays): tips' figures, never worth a payout.
function marksOf(state, net) {
  try {
    return sessionMarks(state.session, state, state.answers, net);
  } catch {
    return { streak: 0 };
  }
}
function stepAfter(plan, step, net) {
  try {
    return nextStep(plan, step, net);
  } catch {
    return step;
  }
}

// Pays the round the results show, once: outside that step (its timer fired late, or the table was cleared) it does nothing.
function finishResults(state) {
  if (state.phase !== GamePhases.RESULTS) return state;
  // Always settle, even a total loss, so the server closes the round.
  const payout = cents(state.hands.reduce((sum, h) => sum + h.payout, 0));
  const played = { ...state, strategy: strategyOf(state) }; // a switch during the round is for the next one (#256)
  const round = roundFor(played);
  const { decisions, hands, dealer, strategy, settings } = played;
  const n = state.session.rounds + 1;
  const staked = stakedOn(hands);
  const net = roundNet(hands);
  const { beat, ...marks } = marksOf(state, net);
  const session = { ...tallied(state.ungraded ? state.session : addToSession(state.session, played), net), ...marks, rounds: n, last: { seq: state.creditSeq + 1, staked } };
  return credit({ ...state, phase: GamePhases.POST_ROUND, session, betStep: stepAfter(state.betting, state.betStep, net), stepBefore: state.betStep, unitBefore: state.betUnit,
    lastRound: state.ungraded ? null : { n, decisions, hands, dealer, strategy, settings, marks: { beat, ...marks } } },
    { kind: "settle", amount: payout, ...(round && { round }) });
}

// The automatic step for a split-off hand that waits for its second card (splitDeal "one"): deal it, then carry on as after any action. //
function dealSplitCard(state, action) {
  const idx = state.selectedHandIndex;
  const hand = state.hands[idx];
  if (state.phase !== GamePhases.PLAYER_TURN || !hand?.awaitingCard) return state;
  const { blackJackOnSplit, resplitAces, hitSplitAces } = state.settings;
  const { result, next, refilled } = draw(state, action.refill,
    (shoe, cut, refill) => engine.dealSplitSecondCard(hand, shoe, cut, refill, { blackJackOnSplit, resplitAces, hitSplitAces }));
  return countSeen(advance(next, finishDeadAces(replaceHand(state.hands, idx, result.hand), state.settings), idx), refilled);
}

export function gameReducer(state, action) {
  switch (action.type) {
    case "START_GAME": // only starts a table: Home's Play also reaches here with a round live, and must not throw it away (#196)
      if (state.phase !== GamePhases.NONE) return state;
      return { ...resetTable(state, action.shoe, GamePhases.PRE_DEAL), autoDealPaused: false };

    case "RESET_GAME":
      return { ...resetTable(finishResults(state), action.shoe, action.phase), autoDealPaused: false };

    case "SET_STRATEGY":
      return { ...state, strategy: action.strategy };

    case "SET_BETTING": // the step belongs to the way of betting: another one starts at its first
      return { ...state, betting: action.plan, ...(!samePlan(state.betting, action.plan) && { betStep: 0, stepBefore: null }) };

    case "SIZE_BETS": { // `balance` (credits and circles) from GameProvider: the unit moves only between runs and before a deal, never under one
      if (state.betStep !== 0 || (state.phase !== GamePhases.NONE && state.phase !== GamePhases.PRE_DEAL)) return state;
      const betUnit = nextUnit(state.betUnit, cents(action.balance)); // not state.betCircle: it may be newer than the sender's credits
      return betUnit === state.betUnit ? state : { ...state, betUnit };
    }

    case "SIGN_OUT": // no credit event: the chips on the table leave with the player (#195); both counters are remembered outside this state, so they never restart
      return { ...initialGameState, settings: state.settings, creditSeq: state.creditSeq, shoeSeq: state.shoeSeq };

    case "SET_SETTING": {
      // { key, value } for one setting, or { values } for several at once (a rules preset).
      const values = action.values ?? { [action.key]: action.value };
      const before = action.shoe ? finishResults(state) : state; // a new shoe clears the table: a decided round is paid first, filed under the rules it was played by (#238)
      const settings = { ...state.settings, ...values };
      // Enabling auto deal starts it running; a pending deal does not outlive turning it off.
      const next = { ...before, settings, ...("autoDeal" in values && { autoDealPaused: false, autoDealBroke: false }) };
      next.autoDealPending = state.autoDealPending && autoDealOn(next);
      const kept = dropSpots(next); // before any reset, so nothing is refunded twice
      return action.shoe ? resetTable(kept, action.shoe, GamePhases.PRE_DEAL) : kept;
    }

    case "LOAD_SETTINGS": {
      // Saved settings arrive after sign-in. Between rounds a changed table setting deals the new shoe;
      // a round in progress is never reset.
      const next = { ...state, settings: sanitizeSettings(action.saved) };
      next.autoDealPending = state.autoDealPending && autoDealOn(next);
      const tableChanged = RESET_SETTINGS.some((key) => next.settings[key] !== state.settings[key]);
      const kept = dropSpots(next);
      return tableChanged && state.phase === GamePhases.PRE_DEAL ? resetTable(kept, action.shoe, GamePhases.PRE_DEAL) : kept;
    }

    case "ADD_BET": { // a chip: { amount, spot }; several spots at once (Rebet, 2x): { spots }, an amount per spot
      if (state.phase !== GamePhases.PRE_DEAL) return state;
      const { amount, spot = 0 } = action;
      const added = offeredSpots(action.spots ?? emptyRound.betSpots.map((_, i) => (i === spot ? amount : 0)), state.settings);
      const sum = total(added);
      if (!(sum > 0) || sum > action.credits) return state;
      const betSpots = state.betSpots.map((v, i) => cents(v + added[i]));
      return credit({ ...state, betSpots, betCircle: total(betSpots), betHistory: [...state.betHistory, added], autoDealPending: false, lastRound: null }, local(-sum));
    }

    case "UNDO_BET": {
      if (state.phase !== GamePhases.PRE_DEAL || state.betHistory.length === 0) return state;
      const added = state.betHistory.at(-1);
      const betSpots = state.betSpots.map((v, i) => cents(v - added[i]));
      return credit({ ...state, betSpots, betCircle: total(betSpots), betHistory: state.betHistory.slice(0, -1), autoDealPending: false, lastRound: null }, local(total(added)));
    }

    case "CLEAR_BET":
      if (state.phase !== GamePhases.PRE_DEAL || state.betCircle === 0) return state;
      return credit({ ...state, betCircle: 0, betSpots: emptyRound.betSpots, betHistory: [], autoDealPending: false, lastRound: null }, local(state.betCircle));

    case "DEAL": {
      if (state.phase !== GamePhases.PRE_DEAL || state.betCircle === 0) return state;
      if (action.auto && !state.autoDealPending) return state; // a timer step that was cancelled
      const { result, next, refilled } = draw(state, action.refill,
        (shoe, cut, refill) => engine.dealRound(shoe, state.betSpots, cut, refill, state.settings, action.credits));
      const dealt = {
        ...next,
        ...emptyRound,
        hands: result.hands.map((h, i) => ({ ...h, tag: state.nextHandTag + i })),
        nextHandTag: state.nextHandTag + result.hands.length,
        dealer: result.dealer,
        dealerHole: result.dealerHoleCards,
        offers: result.offers,
        initialBet: state.betCircle,
        initialSpots: state.betSpots,
        betHistory: [],
        payoutNotice: null,
        refusedPayout: 0,
        payoutNoticeOld: false,
        autoDealPending: false,
        answers: {},
        lastRound: null,
        roundStrategy: state.strategy,
        ungraded: state.strategy === UNLOADED,
        betTc: shownTrueCount(state.runningCount, cardsRemaining(state.shoe)),
        betShoe: state.shoeSeq,
        phase: GamePhases.DEALING, // DEAL_DONE picks the next phase once the cards have been on the table for a step
      };
      // The chips already left the shown balance; this stakes them on the server, one bet per spot in table order: the first opens the round.
      return countSeen(dealt.hands.reduce((s, h, i) => credit(s, {
        kind: "bet", amount: h.bet, newRound: i === 0, alreadyDeducted: true, handTag: i === 0 ? null : h.tag, ...(i > 0 && { side: "spot" }),
      }), dealt), refilled);
    }

    case "ODDS_ASKED":
      return state.answers[action.request] ? state : { ...state, answers: { ...state.answers, [action.request]: {} } };

    case "ODDS_ANSWER": { // parts arrive one by one (Split last); an answer to a question this round never asked is dropped
      const had = state.answers[action.request];
      if (!had) return state;
      const { win, ...result } = action.result;
      return { ...state, answers: { ...state.answers, [action.request]: { ...had, ...result, win: { ...had.win, ...win } } } };
    }

    case "DEAL_DONE":
      if (state.phase !== GamePhases.DEALING || awaitingSpotBet(state)) return state;
      if (!state.offers) return { ...state, ...firstMove(state.hands) };
      // Nothing open: the only offered spot was refused, so there is nothing to ask (the peek may still be due).
      if (!anyOpen(state.offers)) return closeOffer(state, []);
      return { ...state, phase: GamePhases.OFFERS, selectedHandIndex: Math.max(0, state.hands.findIndex((h) => h.offer)) };

    case "TAKE_INSURANCE":
    case "EVEN_MONEY":
    case "DECLINE_OFFERS":
      return logDecisions(state, offerAction(state, action), action);

    case "PEEK": {
      if (state.phase !== GamePhases.PEEK) return state;
      const { hands, dealer, hole } = engine.peekDealer(state.hands, state.dealer, state.dealerHole);
      return countSeen({ ...state, hands, dealer, dealerHole: hole, offers: null, ...firstMove(hands) }); // the same turn order as DEAL_DONE
    }

    case "HIT":
    case "STAND":
    case "DOUBLE":
    case "TRIPLE":
    case "SPLIT":
      return logDecisions(state, playerAction(state, action), action);

    case "DEAL_SPLIT_CARD":
      return dealSplitCard(state, action);

    case "SURRENDER":
      return logDecisions(state, state.phase === GamePhases.OFFERS ? offerAction(state, action) : playerAction(state, action), action);

    case "DEALER_REVEAL": {
      const dealer = engine.revealDealerHole(state.dealer, state.dealerHole);
      const revealed = { ...state, dealerHole: { cards: [] }, dealerRevealed: true };
      if (dealer.status === HandStatus.DONE) {
        return countSeen({ ...revealed, dealer, phase: GamePhases.SETTLING_HANDS });
      }
      return countSeen({
        ...revealed,
        dealer: {
          ...dealer,
          status: dealer.status === HandStatus.DRAW_HOLE ? HandStatus.DRAW_HOLE : HandStatus.PLAYING,
          checkBlackjackOnly: engine.dealerOnlyChecksBlackjack(state.hands, state.settings),
        },
        dealerSkipDraw: !engine.dealerNeedsToPlay(state.hands) && !engine.dealerShowsSecondCard(state.hands, state.settings),
      });
    }

    case "DEALER_STEP": {
      const { result, next, refilled } = draw(state, action.refill,
        (shoe, cut, refill) => engine.dealerPlay(state.dealer, { cards: [] }, shoe, state.dealerSkipDraw, cut, refill, state.settings.dealerHitsSoft17));
      const stillPlaying = result.dealer.status === HandStatus.PLAYING || result.dealer.status === HandStatus.DRAW_HOLE;
      return countSeen({ ...next, dealer: result.dealer, phase: stillPlaying ? GamePhases.DEALER_TURN : GamePhases.SETTLING_HANDS }, refilled);
    }

    case "REVEAL_HIDDEN":
      // Every hand at once, so the next step is SETTLE (one step per hand would repeat GameProvider's autoKey).
      return countSeen({ ...state, hands: state.hands.map(engine.revealHiddenCards) });

    case "BET_CONFIRMED":
      return state.pendingBets.some((b) => b.seq === action.seq)
        ? { ...state, pendingBets: state.pendingBets.filter((b) => b.seq !== action.seq) }
        : state;

    case "BET_REJECTED": {
      // A settle is never in pendingBets, so GameProvider sends its amount (`payout`). A refused 0 costs nothing: no notice.
      // `earlier`: a re-sent payout (#256), no round of this table, so no seq and it must not hide a verdict.
      if (action.payout > 0) {
        // The session and the round's tip counted it as paid: the money comes back out, and the tip (which may name it) goes.
        const { last } = state.session;
        const unpaid = !!last && last.seq === action.seq; // before any round both sides can be undefined
        return { ...state, payoutNotice: `The server refused your ${money(action.payout)} payout; it was not paid.`, refusedPayout: action.payout, payoutNoticeOld: !!action.earlier,
          notice: state.autoDealBroke ? refusedAndBroke(action.payout, state.brokeRebet) : null, // the newest message wins the line, but never loses why auto deal paused
          ...(unpaid && { session: { ...tallied(tallied(state.session, cents(action.payout - last.staked), -1), -last.staked), streak: 0 }, lastRound: null }), // no run spans a refused payout
          // The round netted -staked, so the plan's step moves as for that.
          // The unit goes back with it: it may have moved after the round looked like it ended the run.
          ...(unpaid && state.stepBefore !== null && { betStep: stepAfter(state.betting, state.stepBefore, -last.staked), betUnit: state.unitBefore }) };
      }
      const bet = state.pendingBets.find((b) => b.seq === action.seq);
      if (!bet) return state; // answered already, or the table was reset
      if (bet.newRound) {
        // The server never took the stake, so the round never happened: back to betting, nothing to refund. Its cards were seen face up, so they stay
        // out of the shoe and go to the discard pile, like a misdeal (L1-27: by design; putting them back would deal them again).
        return { ...state, ...emptyRound, phase: GamePhases.PRE_DEAL, betCircle: 0, betHistory: [], pendingBets: [],
          notice: state.payoutNotice ? `${money(state.refusedPayout)} payout refused, not paid. New bet refused: round cancelled.`
            : "The server refused your bet, so the round was cancelled." };
      }
      // A further spot's bet (always still in DEALING): the server never took it, so its hand stays on the table but plays for nothing.
      // baseStake goes too (else "original" would give back bet - baseStake < 0), and so does its offer; the first spot still offered is asked.
      if (bet.side === "spot") {
        const refused = state.hands.find((h) => h.tag === bet.handTag);
        const hands = state.hands.map((h) => (h === refused ? { ...h, bet: 0, baseStake: 0, offer: null } : h));
        const asked = hands.findIndex((h) => h.offer);
        const refusedSpots = [...state.refusedSpots, { spot: refused.spot, amount: bet.amount }];
        return { ...state, hands, refusedSpots, betCircle: total(hands.map((h) => h.bet)), pendingBets: state.pendingBets.filter((b) => b !== bet),
          selectedHandIndex: Math.max(0, asked),
          offers: state.offers && { insurance: false, evenMoney: false, surrender: false, ...hands[asked]?.offer, peek: state.offers.peek },
          notice: refusedSpotsLine(refusedSpots) };
      }
      // Find the hand by its tag: its index may have moved since the bet was made.
      if (bet.side === "insurance") {
        // Only the insurance is void: the hand's own stake is untouched.
        const hands = state.hands.map((h) => (h.tag === bet.handTag ? { ...h, insurance: 0 } : h));
        return { ...state, hands, pendingBets: state.pendingBets.filter((b) => b !== bet), notice: `The server refused your ${money(bet.amount)} insurance bet; the hand is not insured.` };
      }
      const hands = state.hands.map((h) => (h.tag === bet.handTag ? { ...h, bet: h.bet - bet.amount } : h));
      return { ...state, hands, betCircle: hands.reduce((sum, h) => sum + h.bet, 0),
        pendingBets: state.pendingBets.filter((b) => b !== bet), notice: `The server refused ${money(bet.amount)} of your stake; that hand plays for less.` };
    }

    case "SETTLE": // the ledger queue is serial and this waited for the round's own bets, so a payoutNotice here is an earlier round's
      return { ...state, hands: engine.settleHands(state.hands, state.dealer, state.settings), phase: GamePhases.RESULTS, payoutNoticeOld: state.payoutNotice !== null };

    case "FINISH_RESULTS":
      return finishResults(state);

    case "CONTINUE":
      return state.phase === GamePhases.POST_ROUND ? { ...state, phase: GamePhases.END_ROUND } : state;

    case "END_ROUND": {
      const spots = rebetSpots(state);
      const stake = total(spots); // every spot comes back, or none
      const on = autoDealOn(state);
      const rebet = state.settings.resetInitialBet && stake > 0 && action.credits >= stake;
      const broke = on && stake > 0 && !rebet; // auto deal cannot rebet: nothing is dealt and it pauses
      let next = { ...state, ...emptyRound, phase: GamePhases.PRE_DEAL, ...(rebet && { betSpots: spots }), betCircle: rebet ? stake : 0, betHistory: rebet ? [spots] : [],
        autoDealPending: rebet && on, autoDealPaused: state.autoDealPaused || broke, autoDealBroke: broke, brokeRebet: stake,
        notice: !broke ? null : state.payoutNotice ? refusedAndBroke(state.refusedPayout, stake) : `Not enough credits to rebet ${money(stake)}: auto deal paused`,
        ...(rebet && !on && { lastRound: null }) }; // a rebet is the next bet (#252); auto deal keeps the round's line up until it deals
      if (rebet) next = credit(next, local(-stake));
      if (state.cutCardFound) next = countSeen({ ...next, shoe: action.shoe, cutCardFound: false }, []);
      return next;
    }

    case "PAUSE_AUTO_DEAL":
      return state.autoDealPaused && !state.autoDealPending ? state : { ...state, autoDealPaused: true, autoDealPending: false };

    case "CANCEL_AUTO_DEAL": // the player left the game page: drop a pending deal but do not pause
      return state.autoDealPending ? { ...state, autoDealPending: false } : state;

    case "RESUME_AUTO_DEAL": {
      const next = { ...state, autoDealPaused: false, autoDealBroke: false, notice: null };
      return { ...next, autoDealPending: autoDealOn(next) && state.phase === GamePhases.PRE_DEAL && state.betCircle > 0 };
    }

    default:
      throw new Error(`Unknown game action ${action.type}`);
  }
}

// Which automatic step comes next, if any; GameProvider schedules it after the play timeout. //
export function nextAutoAction(state) {
  switch (state.phase) {
    case GamePhases.DEALING: return awaitingSpotBet(state) ? null : "DEAL_DONE"; // waits for every spot's bet
    case GamePhases.OFFERS: return null; // the player decides; no timer, and auto deal never declines for them
    case GamePhases.PEEK: return "PEEK";
    case GamePhases.PLAYER_TURN: return state.hands[state.selectedHandIndex]?.awaitingCard ? "DEAL_SPLIT_CARD" : null; // else the player acts
    case GamePhases.DEALER_TURN: return state.dealerRevealed ? "DEALER_STEP" : "DEALER_REVEAL";
    // Checks the hands, not the setting: the option may be turned off mid-round.
    // Waits until the server has answered every bet: a refused bet changes what the hands are worth.
    case GamePhases.SETTLING_HANDS:
      if (state.pendingBets.length > 0) return null;
      return state.hands.some((h) => h.hiddenCards.length > 0) ? "REVEAL_HIDDEN" : "SETTLE";
    case GamePhases.RESULTS: return "FINISH_RESULTS";
    case GamePhases.POST_ROUND: return autoDealOn(state) ? "CONTINUE" : null;
    case GamePhases.PRE_DEAL: return state.autoDealPending ? "DEAL" : null;
    case GamePhases.END_ROUND: return "END_ROUND";
    default: return null;
  }
}
