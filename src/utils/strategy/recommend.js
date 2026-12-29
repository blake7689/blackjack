// What a strategy says about a hand (#3). Pure, and fed only what the player can see: their cards, the dealer's up card and the
// shown true count. A strategy is { id, name, chart, deviations, betRamp }; chart null = basic strategy for the table's rules.
import { earlyOffer, getHandTotals } from "../blackjackLogic";
import { BlackjackPayouts, SurrenderOptions } from "../constants/ruleOptions";
import { basicChart } from "./charts";
import { appliesTo, DEVIATIONS, INSURANCE } from "./deviations";

export const STRATEGIES = {
  basic: { id: "basic", name: "Basic strategy", chart: null, deviations: false, betRamp: null },
  "basic-dev": { id: "basic-dev", name: "Basic + deviations", chart: null, deviations: true, betRamp: "25:1,1,2,4,8" },
};

// The chart row a hand is played from: its pair row only while it may be split, else its total. `code` is the chart's letter.
function locate(hand, upCard, canSplit, strategy, settings) {
  const { cards } = hand;
  const { total } = getHandTotals(cards);
  const soft = total > cards.reduce((sum, c) => sum + (c.value === 11 ? 1 : c.value), 0);
  const pair = !!canSplit && cards.length === 2 && cards[0].value === cards[1].value;
  const value = cards[0].value;
  const up = upCard.value === 11 ? "A" : upCard.value;
  const cell = `${pair ? `p${value === 11 ? "A" : value}` : `${soft ? "s" : "h"}${total}`}v${up}`;
  let code;
  if (!pair && total >= 21) code = "S";
  else if (!pair && total < (soft ? 13 : 5)) code = "H";
  else {
    const row = pair ? value + 22 : soft ? total + 3 : total - 5;
    code = (strategy.chart ?? basicChart(settings))[row * 10 + upCard.value - 2];
  }
  return { cell, code, pair, soft, total, up };
}

// The chart's letter as a move the player may make now (`can` is handActions; standing is always legal).
function fallback(code, can, settings) {
  const hit = can.hit ? "hit" : "stand";
  switch (code) {
    case "S": return "stand";
    case "D": return can.double ? "double" : hit;
    case "d": return can.double ? "double" : "stand";
    case "P": return can.split ? "split" : hit;
    case "p": return can.split && settings.doubleAfterSplit ? "split" : hit;
    case "R": return can.surrender ? "surrender" : hit;
    case "r": return can.surrender ? "surrender" : "stand";
    case "q": return can.surrender ? "surrender" : can.split ? "split" : hit;
    default: return hit;
  }
}

// { action: hit | stand | double | split | surrender, cell, deviation? }. `deviation` is there only when the count changed the move.
export function recommend(hand, upCard, legal, strategy, tc, settings) {
  const { cell, code, pair, soft, total, up } = locate(hand, upCard, legal.split, strategy, settings);
  const can = { ...legal, stand: true, split: pair };
  const basic = fallback(code, can, settings);
  const answer = (action, deviation) => (action === basic ? { action, cell } : { action, cell, deviation: { ...deviation, tc } });
  if (!strategy.deviations) return { action: basic, cell };

  // A pair that is not being split (fives, or "p" without double after split) is also its hard total.
  const cells = pair && !soft && basic !== "split" ? [cell, `h${total}v${up}`] : [cell];
  const rules = DEVIATIONS.filter((d) => cells.includes(d.cell) && appliesTo(d, settings));
  const chartSurrenders = can.surrender && "Rrq".includes(code);
  const surrender = can.surrender && rules.find((d) => d.action === "surrender");
  if (surrender) {
    if (tc >= surrender.index) return answer("surrender", surrender);
    if (surrender.noneBelow && chartSurrenders) return answer(fallback("H", can, settings), { ...surrender, action: "hit", below: true });
  }
  // A surrender the chart makes wins over the count's hit, stand or double.
  const play = !chartSurrenders && rules.find((d) => d.action !== "surrender" && (d.below ? tc < d.index : tc >= d.index) && can[d.action]);
  return play ? answer(play.action, play) : { action: basic, cell };
}

// The chart's first choice for this hand that can't be made now ("double" | "split" | "surrender"), else null. A pair is read from its
// pair row even when it can't be split (`recommend` then plays it as its total). Surrender is never named where the rules have none, or on a
// hand whose early surrender was offered at the deal and declined.
export function blockedChoice(hand, upCard, legal, strategy, settings) {
  const { code } = locate(hand, upCard, true, strategy, settings);
  let want = null;
  if (code === "D" || code === "d") want = "double";
  else if (code === "P" || (code === "p" && settings.doubleAfterSplit)) want = "split";
  else if ("Rrq".includes(code)) want = settings.surrender !== SurrenderOptions.NONE && (hand.isSplit || !earlyOffer(upCard, settings)) ? "surrender" : code === "q" ? "split" : null;
  return want && !legal[want] ? want : null;
}

// An offer ("insurance", "evenMoney" or "surrender"): take it (action = its name) or "decline". `cell` for the two insurance bets is
// "insurance"; for early surrender it is the hand's, taken when the chart surrenders there (no count deviations). Even money on a
// blackjack that pays 6:5 is always taken: a sure 1 to 1 beats playing on for 6:5 (`sixToFive`, for explain).
export function recommendOffer(offer, hand, upCard, legal, strategy, tc, settings) {
  if (offer === "surrender") {
    const { cell, code } = locate(hand, upCard, legal.split, strategy, settings);
    return { offer, action: "Rrq".includes(code) ? offer : "decline", cell };
  }
  if (offer === "evenMoney" && settings.blackjackPayout === BlackjackPayouts.SIX_FIVE) return { offer, action: offer, cell: INSURANCE.cell, sixToFive: true };
  if (strategy.deviations && tc >= INSURANCE.index) return { offer, action: offer, cell: INSURANCE.cell, deviation: { ...INSURANCE, tc } };
  return { offer, action: "decline", cell: INSURANCE.cell };
}

export const card = (rank) => ({ rank, value: rank === "ace" ? 11 : Number(rank) || 10 });

// The same, for an entry of the reducer's decision log.
export function recommendDecision({ phase, offer, ranks, up, tc, legal }, strategy, settings) {
  const hand = { cards: ranks.map(card) };
  return phase === "offer"
    ? recommendOffer(offer, hand, card(up), legal, strategy, tc, settings)
    : recommend(hand, card(up), legal, strategy, tc, settings);
}

// A triple down is graded as a double.
export const isMatch = (action, wanted) => (action === "triple" ? "double" : action) === wanted;

export function gradeDecision(decision, strategy, settings) {
  const wanted = recommendDecision(decision, strategy, settings).action;
  return { match: isMatch(decision.action, wanted), wanted };
}
