// The settled round in the shape the history API stores (#15): read by the reducer at FINISH_RESULTS, before the hands are wiped.
import { HandResult } from "../constants/handResult";
import { rulePresetOf } from "../rulePresets";
import { gradeDecision, recommendDecision } from "./recommend";
import { findMistakes, mistakeCost } from "./roundTips";

const RANKS = { ace: "A", king: "K", queen: "Q", jack: "J" };
const SUITS = { hearts: "♥", diamonds: "♦", clubs: "♣", spades: "♠" };
const short = (c) => `${RANKS[c.rank] ?? c.rank}${SUITS[c.suit]}`;

export function roundSummary({ hands, dealer, decisions: made, ungraded, strategy, settings, betShoe, betTc, answers }) {
  const decisions = ungraded ? [] : made;
  // Left out when any missed move has no odds answer yet: the settle never waits for one (#252). Nor is there one for an ungraded round.
  const mistakes = findMistakes(decisions, strategy, settings, answers);
  // Graded here, against the strategy active now.
  const graded = decisions.map((d) => ({
    tag: d.tag,
    ...gradeDecision(d, strategy, settings),
    a: d.action,
    offer: d.offer, // names what was declined; absent on a turn's decision, so not stored
    cell: recommendDecision(d, strategy, settings).cell,
  }));
  // A hand whose stake the server refused (a spot or a split, BET_REJECTED) never played for anything: not counted, its decisions still are.
  const played = hands.filter((h) => h.bet > 0);
  const count = (...results) => played.filter((h) => results.includes(h.result)).length;
  return {
    v: 1,
    shoeSeq: betShoe,
    preset: rulePresetOf(settings),
    spots: new Set(played.map((h) => h.spot)).size,
    hands: played.length,
    wins: count(HandResult.WIN),
    losses: count(HandResult.LOSE, HandResult.SURRENDER),
    pushes: count(HandResult.PUSH),
    blackjacks: played.filter((h) => h.isBlackjack).length,
    decisions: graded.length,
    misses: graded.filter((g) => !g.match).length,
    dealerUp: dealer.cards[0]?.value, // ace 11
    ...(!ungraded && mistakes.every((m) => m.cost !== null) && { mistakeCost: mistakeCost(mistakes) }),
    detail: {
      decks: settings.deckCount,
      dealer: { cards: dealer.cards.map(short), total: dealer.total },
      hands: hands.map((h) => ({
        spot: h.spot,
        cards: h.cards.map(short),
        stake: h.bet,
        insurance: h.insurance ?? 0,
        result: h.bet > 0 ? h.result : "refused",
        payout: h.bet > 0 ? h.payout : 0,
        d: graded.filter((g) => g.tag === h.tag).map(({ a, wanted, cell, offer }) => ({ a, want: wanted, cell, offer })),
      })),
      tc: betTc,
    },
  };
}
