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
  if (!turn) return JSON.stringify({ type: "offers", ...job });
  const { cards, isSplit, baseStake } = state.hands[state.selectedHandIndex];
  return JSON.stringify({ type: "hand", hand: { cards: cards.map(({ rank, value }) => ({ rank, value })), isSplit, baseStake }, ...job });
}

// +12¢, −16¢, 0¢: cents per $1.
export function centsText(ev) {
  const cents = Math.round(ev * 100);
  return `${cents > 0 ? "+" : cents < 0 ? "−" : ""}${Math.abs(cents)}¢`;
}

const figure = (move, label, ev, best) => ({ move, label, text: centsText(ev), tone: ev >= 0.005 ? "up" : ev <= -0.005 ? "down" : "", best });

// { bust, list: [{ move, label, text, tone, best }] } for the legal moves that have an answer, or null while the player can't act.
export function oddsView(state, { credits, busy }, answer) {
  const { phase, hands, dealer, offers, selectedHandIndex, settings } = state;
  if (busy || (!onTurn(state) && phase !== GamePhases.OFFERS)) return null;
  const bust = answer ? `Dealer busts ${Math.round(answer.dealerBust * 100)}%` : "";
  if (!answer) return { bust, list: [] };
  const hand = hands[selectedHandIndex];
  if (phase === GamePhases.OFFERS) {
    const list = [];
    // Insurance is a side bet: worth taking above 0. Even money: above what the blackjack is worth played on.
    if (offers.insurance && credits >= insuranceStake(hand.bet)) list.push(figure("insurance", "Insurance", answer.insurance, answer.insurance > 0));
    if (offers.evenMoney) list.push(figure("evenMoney", "Even money", answer.evenMoney, answer.evenMoney > answer.declineEvenMoney));
    // Surrender gives back half for certain. Never marked best: playing on isn't priced at the offers.
    if (offers.surrender) list.push(figure("surrender", "Surrender", -0.5, false));
    return { bust, list };
  }
  const can = { ...handActions(hand, dealer, spotHands(hands, hand.spot), credits, settings), stand: true };
  const legal = TURN.filter(([move]) => can[move] && (move !== "triple" || settings.tripleDown));
  // The best is marked once every legal move is in (Split comes last).
  const top = legal.every(([move]) => move in answer) ? Math.max(...legal.map(([move]) => answer[move])) : null;
  return { bust, list: legal.filter(([move]) => move in answer).map(([move, label]) => figure(move, label, answer[move], answer[move] === top)) };
}
