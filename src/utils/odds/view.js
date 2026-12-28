// The table's side of the odds (#15): what to ask the worker at this decision, and what the dock and tip line show of the answer. Pure, and
// fed only what the player can see: the hand, the up card and the values of the face-up cards seen this shoe.
import { handActions, insuranceStake, spotHands } from "../blackjackLogic";
import { GamePhases } from "../constants/gamePhases";
import { HandStatus } from "../constants/handStatus";
import { composition } from "./odds";

// The dock's keys, in the dock's order, with its labels.
const TURN = [["double", "Double"], ["split", "Split"], ["surrender", "Surrender"], ["triple", "Triple"], ["stand", "Stay"], ["hit", "Hit"]];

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

// +12¢, −16¢, 0¢: cents per $1.
export function centsText(ev) {
  const cents = Math.round(ev * 100);
  return `${cents > 0 ? "+" : cents < 0 ? "−" : ""}${Math.abs(cents)}¢`;
}

// `approx`: the Split figure ignores resplits, so it reads low; components/FigureText marks it.
const figure = (move, label, ev, best) => ({ move, label, text: centsText(ev), tone: ev >= 0.005 ? "up" : ev <= -0.005 ? "down" : "", best, ...(move === "split" && { approx: true }) });
// Best against the other choice: worth more, or the two figures read the same (#250).
const versus = (mine, other) => mine > other || centsText(mine) === centsText(other);

// { bust, list: [{ move, label, text, tone, best, approx? }] } for the legal moves that have an answer, or null while the player can't act.
export function oddsView(state, { credits, busy }, answer) {
  const { phase, hands, dealer, offers, selectedHandIndex, settings } = state;
  if (busy || (!onTurn(state) && phase !== GamePhases.OFFERS)) return null;
  const bust = answer ? `Dealer busts ${Math.round(answer.dealerBust * 100)}%` : "";
  if (!answer) return { bust, list: [] };
  const hand = hands[selectedHandIndex];
  const can = { ...handActions(hand, dealer, spotHands(hands, hand.spot), credits, settings), stand: true };
  const legal = TURN.filter(([move]) => can[move] && (move !== "triple" || settings.tripleDown));
  // The best move, known once every legal one is in (Split comes last).
  const top = legal.every(([move]) => move in answer) ? Math.max(...legal.map(([move]) => answer[move])) : null;
  if (phase === GamePhases.OFFERS) {
    const list = [];
    // "decline" is what No thanks is worth, against what the offer is compared with; the better of the two is marked, both if they read the same.
    // Insurance is a side bet: worth taking above 0, and declining it is worth 0. Even money: above what the blackjack is worth played on.
    const insured = offers.insurance && credits >= insuranceStake(hand.bet);
    if (insured) list.push(figure("insurance", "Insurance", answer.insurance, offers.surrender ? answer.insurance > 0 : versus(answer.insurance, 0)));
    if (offers.evenMoney) {
      const { evenMoney, declineEvenMoney } = answer;
      list.push(figure("evenMoney", "Even money", evenMoney, versus(evenMoney, declineEvenMoney)), figure("decline", "No thanks", declineEvenMoney, versus(declineEvenMoney, evenMoney)));
    } else if (offers.surrender) {
      // Surrender gives back half for certain. Playing on: a dealer blackjack takes the bet, else the best move after the peek.
      const on = top === null ? null : (1 - answer.natural) * top - answer.natural;
      list.push(figure("surrender", "Surrender", -0.5, on !== null && versus(-0.5, on)));
      // beside insurance, No thanks alone would read as what refusing insurance is worth
      // built from the approximate Split value when that is the best move, so it reads as approximate too
      const approx = legal.some(([move]) => move === "split" && answer.split === top);
      if (on !== null) list.push({ ...figure("decline", offers.insurance ? "Play on" : "No thanks", on, versus(on, -0.5)), ...(approx && { approx }) });
    } else if (insured) list.push(figure("decline", "No thanks", 0, versus(0, answer.insurance)));
    return { bust, list };
  }
  return { bust, list: legal.filter(([move]) => move in answer).map(([move, label]) => figure(move, label, answer[move], top !== null && centsText(answer[move]) === centsText(top))) };
}
