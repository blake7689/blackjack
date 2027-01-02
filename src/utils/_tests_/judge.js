// A second opinion on the table's rules (#238): what a hand pays, when the dealer draws, the count, the betting step, the legal moves and basic
// strategy's move, written from the rules' own words. It must never import game code (nothing from src/utils outside this folder), or it would
// share the mistakes it looks for. mockRounds.test.js proves it on hand-worked rounds, then holds the game to it.
//
// A hand here is plain data: { cards, bet, first, insurance, split, surrendered, evenMoney }. `cards` are rank names, a face-down card included;
// `first` is the part of `bet` that was the opening bet (0 for a hand made by a split). `rules` is a settings object, read and nothing more.
import { LEGEND } from "./publishedCharts";

const FACES = { jack: 10, queen: 10, king: 10, ace: 11 };
export const valueOf = (rank) => FACES[rank] ?? Number(rank);
export const money = (x) => Math.round(x * 100) / 100;

// The best total, and whether an ace still counts as 11 in it.
export function add(cards) {
  let total = 0;
  for (const rank of cards) total += rank === "ace" ? 1 : valueOf(rank);
  const soft = cards.includes("ace") && total <= 11;
  return { total: soft ? total + 10 : total, soft };
}

const is21in2 = (cards) => cards.length === 2 && add(cards).total === 21;
// An ace and a ten after a split are a plain 21 unless the table says otherwise.
export const isNatural = (hand, rules) => is21in2(hand.cards) && (!hand.split || rules.blackJackOnSplit);

const peeks = (rules) => rules.dealerHoleBehaviour === "drawEarly_Check";
const noHoleCard = (rules) => rules.dealerHoleBehaviour === "drawAfter";
// A dealt blackjack that is paid before the dealer has a second card to show: a dealer blackjack later does not take it back.
// One made by a split always waits for the dealer.
const paidAtOnce = (hand, rules) => isNatural(hand, rules) && !hand.split && !peeks(rules)
  && (rules.blackjackPaysImmediately || (noHoleCard(rules) && !rules.dealerDrawsOnPlayerBlackjack));
// Late surrender where nobody has looked for a dealer blackjack: it still takes the whole bet.
const surrenderWaits = (up, rules) => rules.surrender === "late" && !peeks(rules) && valueOf(up) >= 10;

// Everything that comes back for a hand: its stake if it did not lose, its winnings and any insurance.
export function payout(hand, dealer, rules) {
  const { bet, first, insurance = 0 } = hand;
  const mine = add(hand.cards).total;
  const theirs = add(dealer).total;
  const dealerNatural = is21in2(dealer);
  let back;
  if (hand.surrendered) back = dealerNatural && surrenderWaits(dealer[0], rules) ? 0 : bet / 2;
  else if (hand.evenMoney) back = 2 * bet;
  else if (mine > 21) back = 0;
  else if (isNatural(hand, rules)) back = dealerNatural && !paidAtOnce(hand, rules) ? bet : bet * (rules.blackjackPayout === "6:5" ? 2.2 : 2.5);
  else if (dealerNatural) back = rules.noHoleCardLoss === "original" ? bet - first : 0;
  else if (theirs > 21 || mine > theirs) back = 2 * bet;
  else back = mine === theirs ? bet : 0;
  return money(back + (dealerNatural ? 3 * insurance : 0));
}

// Whether the dealer, holding `cards`, must take another one: only for a hand it can still beat or lose to.
export function dealerMustDraw(cards, hands, rules) {
  const live = hands.filter((h) => !h.surrendered && !h.evenMoney && add(h.cards).total <= 21);
  const beatable = live.filter((h) => !isNatural(h, rules));
  if (cards.length < 2) {
    return beatable.length > 0 || live.some((h) => !paidAtOnce(h, rules)) || hands.some((h) => h.insurance > 0 || (h.surrendered && surrenderWaits(cards[0], rules)));
  }
  if (!beatable.length || (noHoleCard(rules) && rules.dealerDrawsOnceOn21 && beatable.every((h) => add(h.cards).total === 21))) return false;
  const { total, soft } = add(cards);
  return total < 17 || (total === 17 && soft && rules.dealerHitsSoft17);
}

// What is wrong with the cards the dealer ended with, or null. With no hand waiting, a second card is for show and either way is fine.
export function dealerFault(cards, hands, rules) {
  if (dealerMustDraw(cards, hands, rules)) return "the dealer stopped too early";
  if (cards.length > 2 && !dealerMustDraw(cards.slice(0, -1), hands, rules)) return "the dealer drew too many";
  return null;
}

// Hi-Lo: 2 to 6 are +1, 7 to 9 nothing, tens and aces -1; the true count is per deck left, at least one, as a whole number.
export const hiLo = (rank) => (valueOf(rank) <= 6 ? 1 : valueOf(rank) >= 10 ? -1 : 0);
export const trueCount = (running, cardsLeft) => Math.round(running / Math.max(1, cardsLeft / 52));

// The built-in ways of betting as the bet at each step, in units, and where a win and a loss lead ("next" past the last step is the first).
// `spread`: the bet at a true count of 1 or less, 2, 3, 4, 5 or more.
export const BETTING = {
  flat: { bets: [1] },
  count: { spread: [1, 1, 2, 4, 8] },
  martingale: { bets: [1, 2, 4, 8, 16, 32], win: "first", loss: "next" },
  paroli: { bets: [1, 2, 4], win: "next", loss: "first" },
  1326: { bets: [1, 3, 2, 6], win: "next", loss: "first" },
};
// One unit in money (#260): 1% of the balance, rounded down to one of these, at least 1. The one held stays while it is 0.5% to 2% of the balance.
const UNIT_SIZES = [25000, 20000, 10000, 5000, 2500, 2000, 1000, 500, 250, 200, 100, 50, 25, 20, 10, 5, 2, 1];
export const unitOf = (balance) => UNIT_SIZES.find((unit) => balance >= unit * 100) ?? 1;
export const heldUnit = (held, balance) => (held > 0 && balance >= held * 50 && balance <= held * 200 ? held : unitOf(balance));
export const nextBet = ({ bets, spread }, step, count) => (spread ? spread[Math.max(1, Math.min(5, count)) - 1] : bets[step]);
export function nextStep({ bets = [0], win, loss }, step, net) {
  const move = net > 0 ? win : net < 0 ? loss : undefined;
  if (move === undefined) return step;
  return move === "next" && step + 1 < bets.length ? step + 1 : 0;
}

// The moves the table allows on the hand being played, with `count` hands on its spot and `bank` to pay from.
export function legalMoves(hand, up, count, bank, rules) {
  const { cards, split, bet } = hand;
  const two = cards.length === 2;
  const splitAce = split && cards[0] === "ace";
  const { total } = add(cards);
  const from = { any: 0, "9-11": 9, "10-11": 10 }[rules.doubleOn];
  const double = two && !splitAce && (!split || rules.doubleAfterSplit) && (from === 0 || (total >= from && total <= 11)) && bank >= bet;
  const ace = up === "ace";
  // before a peek at an ace or a ten, early surrender is asked at the deal, never again
  const asked = peeks(rules) && rules.surrender.startsWith("early") && valueOf(up) >= 10;
  return {
    hit: !splitAce || rules.hitSplitAces,
    double,
    triple: double && rules.tripleDown && bank >= 2 * bet,
    split: two && valueOf(cards[0]) === valueOf(cards[1]) && (rules.maxSplitHands === 0 || count < rules.maxSplitHands)
      && (!splitAce || rules.resplitAces) && bank >= bet,
    surrender: two && !split && rules.surrender !== "none" && !(rules.surrender === "earlyNoAce" && ace) && !asked,
  };
}

// The published chart's move: a pair from its own row while it can be split, else the total's.
const UP = (rank) => valueOf(rank) - 2;
const MOVES = { H: "hit", S: "stand", D: "double", P: "split", R: "surrender" };
export function chartMove(chart, hand, up, can) {
  const { cards } = hand;
  const { total, soft } = add(cards);
  const value = valueOf(cards[0]);
  let row;
  if (can.split) row = value === 11 ? "AA" : value === 10 ? "TT" : `${value}${value}`;
  else if (soft) row = `A${total - 11}`;
  else row = String(total);
  const letter = chart[row]?.[UP(up)] ?? (total >= 20 ? "S" : "H"); // the charts leave out the obvious: 20 stands, 4 and two aces hit
  const move = MOVES[LEGEND[letter](can)];
  return move === "hit" && !can.hit ? "stand" : move;
}
