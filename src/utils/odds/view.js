// The table's side of the odds (#15): what to ask the worker at this decision, and what the dock and tip line show of the answer. Pure, and
// fed only what the player can see: the hand, the up card and the values of the face-up cards seen this shoe.
import { handActions, insuranceStake, spotHands } from "../blackjackLogic";
import { GamePhases } from "../constants/gamePhases";
import { HandStatus } from "../constants/handStatus";
import { money } from "../money";
import { percent as wholePercent } from "../stats";
import { composition } from "./odds";

// The dock's keys, in the dock's order, with its labels.
const TURN = [["double", "Double"], ["split", "Split"], ["surrender", "Surrender"], ["triple", "Triple"], ["stand", "Stand"], ["hit", "Hit"]];

const onTurn = ({ phase, hands, selectedHandIndex }) => {
  const hand = hands[selectedHandIndex];
  return phase === GamePhases.PLAYER_TURN && hand?.status === HandStatus.PLAYING && !hand.awaitingCard;
};

// The worker's job for this decision as JSON, which is also its key: an answer is shown only for the very same question. null = none.
export function oddsRequest(state) {
  const turn = onTurn(state);
  if (!turn && state.phase !== GamePhases.OFFERS) return null;
  const { settings, seenValues, dealer } = state;
  const job = { up: { value: dealer.cards[0].value }, composition: composition(settings.deckCount, seenValues), settings };
  // the hand only matters at the offers when it may be surrendered: playing on is then priced from it
  if (!turn && !state.offers.surrender) return JSON.stringify({ type: "offers", ...job });
  const { cards, isSplit, baseStake } = state.hands[state.selectedHandIndex];
  return JSON.stringify({ type: turn ? "hand" : "offers", hand: { cards: cards.map(({ rank, value }) => ({ rank, value })), isSplit, baseStake }, ...job });
}

// Figures that read the same to the cent per $1 count as equal (#250).
const same = (a, b) => Math.round(a * 100) === Math.round(b * 100);
// A chance as its whole percent: 0 or 100 only for a sure thing (#238). The rounding drops what adding the chances up leaves in the last digits.
export const percentOf = (p) => wholePercent(Number(p.toFixed(9)), 1);
export const percent = (p) => `${percentOf(p)}%`;

// One figure: `text` is what shows, `after` what only a screen reader adds to it, `unit` a word that shows where there is room (Dock.css).
// `approx`: the Split figure ignores resplits, so it reads low; components/FigureText marks it.
const chance = (move, label, p, best, after = " to win") => ({ move, label, text: percent(p), after, best, ...(move === "split" && { approx: true }) });
// Surrender shows what it gives back, not a chance.
const kept = (bet, best) => ({ move: "surrender", label: "Surrender", text: money(insuranceStake(bet)), unit: " back", best });

// The legal moves on a hand, as [move, label] in the dock's order.
export function turnMoves({ hands, dealer, selectedHandIndex, settings }, credits) {
  const hand = hands[selectedHandIndex];
  const can = { ...handActions(hand, dealer, spotHands(hands, hand.spot), credits, settings), stand: true };
  return TURN.filter(([move]) => can[move] && (move !== "triple" || settings.tripleDown));
}

// The legal move with the best average return, null until every legal one has its answer (Split comes last).
export const bestMove = (moves, answer) => (moves.every(([move]) => answer[move] !== undefined)
  ? moves.reduce((top, [move]) => (top === null || answer[move] > answer[top] ? move : top), null) : null);

// Playing on instead of surrendering early: a dealer blackjack takes the bet, else the best move after the peek. null until that is known.
export function playOn(state, credits, answer) {
  const move = bestMove(turnMoves(state, credits), answer);
  if (move === null) return null;
  return { move, ev: (1 - answer.natural) * answer[move] - answer.natural, win: (1 - answer.natural) * answer.win[move] };
}

// { bust, list: [{ move, label, text, after, unit?, best, approx? }] } for the legal moves that have an answer, or null while the player
// can't act. `best` marks the best average return, and only with Coach off: Coach marks its own suggestion (#252).
export function oddsView(state, { credits, busy }, answer) {
  const { phase, hands, offers, selectedHandIndex, settings } = state;
  if (busy || (!onTurn(state) && phase !== GamePhases.OFFERS)) return null;
  if (answer?.dealerBust === undefined) return { bust: "", list: [] };
  const bust = `Dealer busts ${percent(answer.dealerBust)}`;
  const hand = hands[selectedHandIndex];
  const mark = (best) => settings.strategyHelp !== "coach" && best;
  if (phase === GamePhases.OFFERS) {
    const list = [];
    // Against what the offer is compared with, the better of the two is marked, both if they read the same. Insurance is a side bet: worth
    // taking above 0. Even money: above what the blackjack is worth played on.
    const insured = offers.insurance && credits >= insuranceStake(hand.bet);
    if (insured) {
      const worth = offers.surrender ? answer.insurance > 0 : answer.insurance > 0 || same(answer.insurance, 0);
      list.push(chance("insurance", "Insurance", answer.win.insurance, mark(worth), " chance of dealer blackjack"));
    }
    if (offers.evenMoney) {
      const { evenMoney, declineEvenMoney, win } = answer;
      list.push(chance("evenMoney", "Even money", win.evenMoney, mark(evenMoney > declineEvenMoney || same(evenMoney, declineEvenMoney))),
        chance("decline", "No thanks", win.declineEvenMoney, mark(declineEvenMoney > evenMoney || same(declineEvenMoney, evenMoney))));
    } else if (offers.surrender) {
      // Surrender gives back half for certain.
      const on = playOn(state, credits, answer);
      list.push(kept(hand.bet, mark(on !== null && (-0.5 > on.ev || same(-0.5, on.ev)))));
      // beside insurance, No thanks alone would read as what refusing insurance is worth
      // built from the approximate Split value when that is the best move, so it reads as approximate too
      if (on !== null) list.push({ ...chance("decline", offers.insurance ? "Play on" : "No thanks", on.win, mark(on.ev > -0.5 || same(on.ev, -0.5))), ...(on.move === "split" && { approx: true }) });
    }
    return { bust, list };
  }
  const legal = turnMoves(state, credits);
  const top = bestMove(legal, answer);
  const list = legal.filter(([move]) => answer[move] !== undefined).map(([move, label]) => {
    const best = mark(top !== null && same(answer[move], answer[top]));
    return move === "surrender" ? kept(hand.bet, best) : chance(move, label, answer.win[move], best);
  });
  return { bust, list };
}
