// What a strategy says about a hand (#3). Pure, and fed only what the player can see: their cards, the dealer's up card and the
// shown true count. A strategy is { id, name, chart, deviations, betRamp, countRules }; chart null = basic strategy for the table's rules,
// countRules null or missing = the standard count deviations.
import { earlyOffer, getHandTotals } from "../blackjackLogic";
import { BlackjackPayouts, SurrenderOptions } from "../constants/ruleOptions";
import { basicChart } from "./charts";
import { holds, inForce, INSURANCE, rulesFor } from "./deviations";

export const STRATEGIES = {
  basic: { id: "basic", name: "Basic strategy", chart: null, deviations: false, betRamp: null },
  // betRamp is in units (#260): the table and the simulator bet it as the Count spread preset (betting.js SAME_AS), sized to the money.
  "basic-dev": { id: "basic-dev", name: "Basic + deviations", chart: null, deviations: true, betRamp: "1:1,1,2,4,8" },
};

// Stands in for a saved strategy whose list has not arrived (#238): it is known to be another one, so nothing is suggested or graded by it.
export const UNLOADED = { id: "unloaded", name: "", chart: null, deviations: false, betRamp: null };

// The strategy an id stands for in a store of them ({ all, status }, usePlayerItems): basic for one that is not there.
export const strategyFor = ({ all, status }, id) => all.find((s) => s.id === id) ?? (status === "loaded" ? STRATEGIES.basic : UNLOADED);
// The one a table state is tipped and graded by: the round's, fixed at its deal (#256), else the chosen one.
export const strategyOf = (state) => state.roundStrategy ?? state.strategy;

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

// The count rule that decides this hand, as { action, rule }, or null when the chart does. `basic` is the chart's move.
function byCount({ cell, code, pair, soft, total, up }, can, basic, strategy, tc, settings) {
  // A pair that is not being split (fives, or "p" without double after split) is also its hard total.
  const cells = pair && !soft && basic !== "split" ? [cell, `h${total}v${up}`] : [cell];
  const { own, standard } = rulesFor(strategy.countRules, settings);
  // the player's own rules come before the standard ones and the chart, surrender included
  const mine = cells.flatMap((c) => own.filter((r) => r.cell === c)).find((r) => holds(r, tc) && can[r.action]);
  if (mine) return { action: mine.action, rule: mine };

  const rules = standard.filter((d) => cells.includes(d.cell) && inForce(d, strategy.chart, settings, cell));
  const chartSurrenders = can.surrender && "Rrq".includes(code);
  const surrenders = can.surrender ? rules.filter((d) => d.action === "surrender") : [];
  const held = surrenders.find((d) => tc >= d.index);
  if (held) return { action: "surrender", rule: held };
  const not = chartSurrenders && surrenders.find((d) => d.noneBelow);
  if (not) return { action: fallback("H", can, settings), rule: { ...not, action: "hit", below: true } };
  // A surrender the chart makes wins over the count's hit, stand or double.
  const play = !chartSurrenders && rules.find((d) => d.action !== "surrender" && holds(d, tc) && can[d.action]);
  return play ? { action: play.action, rule: play } : null;
}

// { action: hit | stand | double | split | surrender, cell, deviation? }. `deviation` is there only when the count changed the move.
export function recommend(hand, upCard, legal, strategy, tc, settings) {
  const spot = locate(hand, upCard, legal.split, strategy, settings);
  const { cell, code, pair } = spot;
  const can = { ...legal, stand: true, split: pair };
  const basic = fallback(code, can, settings);
  const counted = strategy.deviations ? byCount(spot, can, basic, strategy, tc, settings) : null;
  if (!counted) return { action: basic, cell };
  return counted.action === basic ? { action: basic, cell } : { action: counted.action, cell, deviation: { ...counted.rule, tc } };
}

// "From +3 up" is only true while no other rule takes over further along: whether a deviating `rec`'s move stands at every count from its
// index on (or under it). `at(count)` is the same question asked at another count; rules' indexes end at 20.
export function steady({ action, deviation: { index, below } }, at) {
  for (let count = below ? -21 : index; count <= (below ? index - 1 : 21); count++) if (at(count).action !== action) return false;
  return true;
}

// The chart's first choice for this hand that can't be made now ("double" | "split" | "surrender"), else null. A pair is read from its
// pair row even when it can't be split (`recommend` then plays it as its total). Surrender is never named where the rules have none, or on a
// hand whose early surrender was offered at the deal and declined. With `tc`, a count rule that would decide the hand if every move could
// be made is the first choice instead of the chart's.
export function blockedChoice(hand, upCard, legal, strategy, settings, tc) {
  const spot = locate(hand, upCard, true, strategy, settings);
  const { code } = spot;
  const offered = settings.surrender !== SurrenderOptions.NONE && (hand.isSplit || !earlyOffer(upCard, settings));
  const all = { hit: true, stand: true, double: true, split: spot.pair, surrender: offered };
  const counted = tc !== undefined && strategy.deviations ? byCount(spot, all, fallback(code, all, settings), strategy, tc, settings) : null;
  let want = null;
  if (counted) want = ["double", "split", "surrender"].includes(counted.action) ? counted.action : null;
  else if (code === "D" || code === "d") want = "double";
  else if (code === "P" || (code === "p" && settings.doubleAfterSplit)) want = "split";
  else if ("Rrq".includes(code)) want = offered ? "surrender" : code === "q" ? "split" : null;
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
  // the insurance rule, moved or not (the lowest, should there be two); none = never
  const [rule] = strategy.deviations ? rulesFor(strategy.countRules).standard.filter((d) => d.cell === INSURANCE.cell && tc >= d.index).sort((a, b) => a.index - b.index) : [];
  if (rule) return { offer, action: offer, cell: INSURANCE.cell, deviation: { ...rule, tc } };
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
