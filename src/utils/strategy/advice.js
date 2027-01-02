// What the tip line says and which dock keys Coach marks (#3), worked out once per render. Pure, and fed only what the player can see: their
// cards, the dealer's up card, the odds answer made from those (state.answers) and the shown true count (never the shoe's order, the hole card or a hidden card).
import { handActions, insuranceStake, spotHands } from "../blackjackLogic";
import { cardsRemaining, shownTrueCount } from "../cards";
import { mostOf, visibleChips } from "../chips";
import { DealerHoleOptions } from "../constants/dealerHoleOptions";
import { GamePhases } from "../constants/gamePhases";
import { HandStatus } from "../constants/handStatus";
import { SurrenderOptions } from "../constants/ruleOptions";
import { money, signed } from "../money";
import { percent } from "../stats";
import { bestMove, oddsRequest, percentOf, playOn, turnMoves } from "../odds/view";
import { countBand, planBet, planInForce, sized, UNLOADED_PLAN } from "./betting";
import { basicNote, blockedNote, closeNote, explain, INSURANCE_NOTE, LATE_NOTE, signedCount, winsMoreNote } from "./explain";
import { blockedChoice, recommend, recommendOffer, steady, STRATEGIES, strategyOf, UNLOADED } from "./recommend";
import { roundTip } from "./roundTips";

const MOVES = { hit: "Hit", stand: "Stand", double: "Double", split: "Split", surrender: "Surrender" };
const OFFERS = { insurance: ["Take insurance", "No insurance"], evenMoney: ["Take even money", "No even money"], surrender: ["Surrender", "No surrender"] };
const offerWords = (offer, action) => OFFERS[offer][action === "decline" ? 1 : 0];

// A chart cell in words: "hard 11 vs 6", "soft 18 vs 9", "pair of 8s vs 10". `hard` is the word before a hard total.
// Anything else ("insurance", or an odd cell in a stored round) is returned as it is.
export function describe(cell, hard) {
  const parts = /^([hsp])(\d+|A)v(\d+|A)$/.exec(cell);
  if (!parts) return cell;
  const [, type, row, up] = parts;
  const hand = type === "p" ? `pair of ${row === "A" ? "ace" : row}s` : `${type === "s" ? "soft " : hard}${row}`;
  return `${hand} vs ${up}`;
}

// The ramp "<unit>:<units at TC 1 or less>,<2>,<3>,<4>,<5 or more>".
export function suggestedBet(ramp, tc) {
  const [unit, units] = ramp.split(":");
  return Number(unit) * Number(units.split(",")[countBand(tc)]);
}

// The suggestion as shown: never more per spot than the balance covers over the spots in play, and an amount the chips the rack showed with the
// circles empty can make (#238), so it holds still while chips are placed. `balance` counts those chips. null = no chip fits; 0 = the ramp sits out.
const affordable = (bet, balance, { handSpots, chipValues }) => (bet && (mostOf(visibleChips(chipValues, balance), Math.min(bet, balance / handSpots)) || null));

// The chosen saved strategy's list could not be loaded (#256): the stand-in can tip nothing, so the line says why.
const NOT_LOADED = "Couldn't load your strategy. No tips yet, still trying.";

const CLOSE = 0.02; // of the bet: a smaller gap between the two best moves' average returns is "Nearly even odds"

// What an offer's two answers are worth, { [offer]: ev, decline: ev }, or null until the stored answer can price both.
function offerValues(offer, state, credits, answer) {
  if (offer === "insurance") return { insurance: answer.insurance, decline: 0 };
  if (offer === "evenMoney") return { evenMoney: answer.evenMoney, decline: answer.declineEvenMoney };
  const on = playOn(state, credits, answer);
  return on && { surrender: -0.5, decline: on.ev };
}

// The "i"'s sentences about the figures: with Show odds, another move winning more often than `pick` (the suggested move; "best" = the best
// average return) and what insurance's percentage is; always, what late surrender risks with no peek.
function figureNotes(state, credits, answer, pick) {
  const { phase, hands, dealer, offers, selectedHandIndex, settings } = state;
  const hand = hands[selectedHandIndex];
  const known = answer?.dealerBust !== undefined;
  const insured = phase === GamePhases.OFFERS && offers.insurance && credits >= insuranceStake(hand.bet);
  const notes = [];
  let options = [];
  let legal = [];
  if (phase === GamePhases.PLAYER_TURN) {
    legal = turnMoves(state, credits);
    // Surrender has no chance of winning to compare.
    if (known) options = legal.filter(([move]) => move !== "surrender" && answer[move] !== undefined)
      .map(([move, name]) => ({ move, name, ev: answer[move], win: answer.win[move], approx: move === "split" }));
  } else if (offers.evenMoney && known) {
    options = [{ move: "evenMoney", name: "Even money", ev: answer.evenMoney, win: answer.win.evenMoney },
      { move: "decline", name: "playing on", ev: answer.declineEvenMoney, win: answer.win.declineEvenMoney }];
    if (pick === "best") pick = answer.declineEvenMoney > answer.evenMoney ? "decline" : "evenMoney";
  }
  if (pick === "best") pick = known ? bestMove(legal, answer) : null;
  const mine = settings.showOdds && options.find((o) => o.move === pick);
  if (mine) {
    const other = options.filter((o) => o !== mine).sort((a, b) => percentOf(b.win) - percentOf(a.win) || b.ev - a.ev)[0]; // as shown: a gap nobody can see picks no move (#238)
    if (other && percentOf(other.win) > percentOf(mine.win)) notes.push(winsMoreNote(other, mine));
  }
  const { surrender, dealerHoleBehaviour } = settings;
  if (surrender === SurrenderOptions.LATE && dealerHoleBehaviour !== DealerHoleOptions.US_PEEK && dealer.cards[0].value >= 10
    && legal.some(([move]) => move === "surrender")) notes.push(LATE_NOTE);
  // Insurance's figure is not a chance of winning: say what it is.
  if (settings.showOdds && insured) notes.push(INSURANCE_NOTE);
  return notes;
}

// The phases a settled round's line stays over, until the next bet is started, by the player or by a rebet (both clear `lastRound`).
const AFTER = new Set([GamePhases.POST_ROUND, GamePhases.END_ROUND, GamePhases.PRE_DEAL]);

// null when the tip line has nothing of Strategy help's or the "i"'s to show (help off and no decision, or Show odds off). Else
// { text, rec } (rec: "hit" | "stand" | "double" | "split" | "surrender" | "insurance" | "evenMoney" | "decline", the keys Coach marks),
// with an "i" also { why, key, whyName }, Coach also { b: "same" | "differs" | undefined (basic strategy alone), label: { kind, text } |
// null }; before play also { lines: [[part] | sentence] } (the same words, one row each), after a round { announce, announceKey } for the
// board's live region. Check ("Post Round Tips") says nothing while a hand is played. `failed`: the strategies' list failed to load and is being retried.
export function tipFor(state, { credits, busy, failed }) {
  const { phase, hands, dealer, offers, selectedHandIndex, settings, session, shoe, runningCount, lastRound } = state;
  const strategy = strategyOf(state);
  const hand = hands[selectedHandIndex];
  const turn = phase === GamePhases.PLAYER_TURN && hand?.status === HandStatus.PLAYING && !hand.awaitingCard;
  const acting = !busy && (turn || phase === GamePhases.OFFERS); // only when the player can act
  const answer = acting && (settings.strategyHelp === "coach" || settings.showOdds) ? state.answers?.[oddsRequest(state)] : undefined;
  const help = settings.strategyHelp;
  const coach = help === "coach";
  if (help === "off" && !settings.showOdds) return null;

  // With Coach off the "i" is there for the figures' notes alone: none, no "i".
  const notes = !coach && settings.showOdds && acting ? figureNotes(state, credits, answer, "best").join(" ") : "";
  const about = notes ? { why: notes, whyName: "About these figures", key: `${hand.tag}:${hand.cards.length}:${phase}` } : undefined;
  if (help === "off") return about ? { text: "", rec: [], ...about } : null;

  const quiet = { text: "", rec: [], ...(!coach && about) };
  // both: the one in force (no tips) and the chosen one (a switch to a built-in mid-round has nothing to wait for)
  if (failed && strategy === UNLOADED && state.strategy === UNLOADED) return { ...quiet, text: NOT_LOADED };
  const tc = () => shownTrueCount(runningCount, cardsRemaining(shoe));

  const line = lastRound && AFTER.has(phase) ? roundTip(lastRound, state.answers) : null;
  // worded apart from the line on show, so it is not found twice
  const said = line ? { announce: `Round tip: ${line}`, announceKey: lastRound.n } : undefined;

  if (phase === GamePhases.PRE_DEAL || phase === GamePhases.END_ROUND) {
    // the first row is what happened (the round's tip, else the session so far), the second what to do next
    const sofar = [];
    if (session.rounds > 0) {
      sofar.push(`Session ${signed(session.net)}`, `${session.wins} won, ${session.losses} lost`);
      if (session.decisions > 0) sofar.push(`${percent(session.decisions - session.misses, session.decisions)}% correct moves`);
    }
    const next = [];
    // the suggested bet: the chosen betting plan's (#252), else the playing strategy's own ramp; a preset's sized to the balance (#260)
    const { betStep, betUnit } = state;
    const plan = planInForce(state.betting, strategy);
    if (coach && settings.suggestBets && phase === GamePhases.PRE_DEAL && plan !== UNLOADED_PLAN && (plan || strategy.betRamp)) {
      const count = tc();
      // chips already in the circles have left `credits` but can still be bet
      const bet = affordable(plan ? planBet(sized(plan, betUnit), betStep, count) : suggestedBet(strategy.betRamp, count), credits + state.betCircle, settings);
      if (bet !== null) next.push(bet ? `Suggested bet ${money(bet)}${settings.handSpots > 1 ? " per spot" : ""}` : "Suggested: sit out");
    }
    const lines = [line ?? sofar, next].filter((row) => row.length);
    return { ...quiet, ...said, text: lines.flat().join(" · "), ...(lines.length && { lines }) };
  }
  if (line) return { ...quiet, ...said, text: line };

  if (!coach) return quiet;

  if (!acting || strategy === UNLOADED) return quiet;
  const legal = handActions(hand, dealer, spotHands(hands, hand.spot), credits, settings);
  const up = dealer.cards[0];
  const custom = !!strategy.chart;
  const known = answer?.dealerBust !== undefined;
  // `b` (the tip line's "b") is shown only where the strategy is not basic strategy alone.
  const compare = strategy.id !== STRATEGIES.basic.id;
  // `why`: the strategy's sentences; `basics`: basic strategy's other answers (the grey "b"); `close`: the "Nearly even" sentence, else null.
  const say = (text, { rec, pick, why, basics, deviation, differs, blocked, close }) => {
    // At most one label, the first that applies; a grey "b" always has one of the first two.
    const label = deviation ? { kind: "count", text: `Count ${signedCount(tc())}` }
      : differs ? { kind: "rule", text: "Your rule" }
        : blocked ? { kind: "blocked", text: `Can't ${blocked}` }
          : close ? { kind: "close", text: "Nearly even odds" } : null;
    return {
      text,
      rec,
      b: compare ? (differs ? "differs" : "same") : undefined,
      label,
      why: [...why, label?.kind === "blocked" && blockedNote(blocked), label?.kind === "close" && close, ...basics, ...figureNotes(state, credits, answer, pick)].filter(Boolean).join(" "),
      whyName: "Why this move",
      key: `${hand.tag}:${hand.cards.length}:${text}`,
    };
  };

  if (turn) {
    const rec = recommend(hand, up, legal, strategy, tc(), settings);
    const basic = compare ? recommend(hand, up, legal, STRATEGIES.basic, tc(), settings).action : rec.action;
    const differs = basic !== rec.action;
    let close = null;
    const moves = turnMoves(state, credits);
    if (known && moves.every(([move]) => answer[move] !== undefined)) {
      const next = bestMove(moves.filter(([move]) => move !== rec.action), answer);
      if (next && Math.abs(answer[rec.action] - answer[next]) < CLOSE) close = closeNote(next, rec.action);
    }
    const holding = !rec.deviation || steady(rec, (count) => recommend(hand, up, legal, strategy, count, settings));
    const reason = holding ? rec : { ...rec, deviation: { ...rec.deviation, only: true } };
    return say(MOVES[rec.action], {
      rec: [rec.action], pick: rec.action, why: [explain(reason, custom ? basic : undefined)], basics: differs ? [basicNote(basic)] : [],
      deviation: rec.deviation, differs, blocked: blockedChoice(hand, up, legal, strategy, settings, tc()), close,
    });
  }

  const answers = Object.keys(OFFERS).filter((offer) => offers[offer]).map((offer) => {
    const ask = (chosen) => {
      const rec = recommendOffer(offer, hand, up, legal, chosen, tc(), settings);
      // Insurance that cannot be paid is never recommended (an earlier spot's may have taken the credits).
      const short = offer === "insurance" && !(hand.bet > 0 && credits >= insuranceStake(hand.bet));
      return short ? { offer, action: "decline", cell: rec.cell } : rec;
    };
    const rec = ask(strategy);
    return { ...rec, basic: compare ? ask(STRATEGIES.basic).action : rec.action };
  });
  const take = answers.filter((a) => a.action !== "decline");
  const counted = answers.find((a) => a.deviation);
  const own = answers.find((a) => a.basic !== a.action);
  // The sentence is about the answer the label is about: the count's, else where the player's chart and basic strategy differ.
  const subject = counted ?? own ?? take[0] ?? answers[0];
  let close = null;
  if (known) {
    for (const { offer, action } of answers) {
      if (offer === "insurance" && credits < insuranceStake(hand.bet)) continue; // no choice to be close about
      const values = offerValues(offer, state, credits, answer);
      const other = action === "decline" ? offer : "decline";
      if (values && Math.abs(values[action] - values[other]) < CLOSE) { close = closeNote(other, action, offer); break; }
    }
  }
  return say(answers.map((a) => offerWords(a.offer, a.action)).join(" · "), {
    rec: take.length ? take.map((a) => a.offer) : ["decline"],
    pick: take.length ? take[0].offer : "decline",
    why: [subject, own !== subject && own].filter(Boolean).map((a) => explain(a, custom ? a.basic : undefined)),
    basics: answers.filter((a) => a.basic !== a.action).map((a) => basicNote(a.basic, a.offer)),
    deviation: counted?.deviation, differs: !!own, close,
  });
}
