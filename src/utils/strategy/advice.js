// What the tip line says and which dock keys Coach rings (#3), worked out once per render. Pure, and fed only what the player can see: their
// cards, the dealer's up card and the shown true count (never the shoe's order, the hole card or a hidden card).
import { handActions, insuranceStake, severalSpots, spotHands } from "../blackjackLogic";
import { cardsRemaining, shownTrueCount } from "../cards";
import { visibleChips } from "../chips";
import { GamePhases } from "../constants/gamePhases";
import { HandStatus } from "../constants/handStatus";
import { money } from "../money";
import { explain } from "./explain";
import { gradeDecision, recommend, recommendDecision, recommendOffer, STRATEGIES } from "./recommend";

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
  return Number(unit) * Number(units.split(",")[Math.min(4, Math.max(0, tc - 1))]);
}

// The suggestion as shown: never more per spot than the balance covers over the spots in play, then in a chip the rack showed with the
// circles empty, so it holds still while chips are placed. `balance` counts those chips. null = no chip fits; 0 = the ramp sits out.
function affordable(bet, balance, { handSpots, chipValues }) {
  const each = balance / handSpots;
  if (bet <= each) return bet;
  const [chip] = visibleChips(chipValues, balance);
  return chip <= each ? Math.floor(each / chip) * chip : null;
}

// The line is one row: a player's own strategy (the one with a chart) is named in at most 14 characters. Cut by code point, not mid-emoji.
function shortName({ name, chart }) {
  const chars = [...name];
  return chart && chars.length > 14 ? `${chars.slice(0, 13).join("").trimEnd()}…` : name;
}

// null with Strategy help off. Else { text, rec } (rec: "hit" | "stand" | "double" | "split" | "surrender" | "insurance" | "evenMoney" |
// "decline", the keys to ring), Coach also { why, key }, Check also { announce, announceKey } for the board's live region.
export function tipFor(state, { credits, busy }) {
  const { phase, hands, dealer, offers, selectedHandIndex, settings, strategy, decisions, session, shoe, runningCount } = state;
  if (settings.strategyHelp === "off") return null;
  const coach = settings.strategyHelp === "coach";
  const quiet = { text: "", rec: [], ...(!coach && { announce: "" }) };
  const tc = () => shownTrueCount(runningCount, cardsRemaining(shoe));
  const several = severalSpots(settings, hands);
  const prefix = (spot) => (several ? `Spot ${spot + 1}: ` : "");

  if (phase === GamePhases.PRE_DEAL || phase === GamePhases.END_ROUND) {
    const parts = [];
    if (session.decisions > 0) {
      const percent = Math.floor((100 * (session.decisions - session.misses)) / session.decisions);
      parts.push(`Session ${percent}%`, `${session.misses} miss${session.misses === 1 ? "" : "es"}`);
    }
    if (coach && phase === GamePhases.PRE_DEAL && strategy.betRamp) {
      const count = tc();
      // chips already in the circles have left `credits` but can still be bet
      const bet = affordable(suggestedBet(strategy.betRamp, count), credits + state.betCircle, settings);
      if (bet !== null) parts.push(`Suggested ${money(bet)}${settings.handSpots > 1 ? " per spot" : ""}`);
      parts.push(`TC ${count > 0 ? "+" : ""}${count}`);
    }
    return { ...quiet, text: parts.join(" · ") };
  }

  if (!coach) {
    const last = decisions.at(-1);
    if (!last) return quiet;
    // "No thanks" logs one entry for each offer it closes: a miss in any of them is shown.
    const batch = last.action === "decline" ? decisions.filter((d) => d.tag === last.tag && d.action === "decline") : [last];
    const miss = batch.find((d) => !gradeDecision(d, strategy, settings).match);
    if (!miss) return quiet;
    const rec = recommendDecision(miss, strategy, settings);
    const wanted = miss.phase === "offer" ? offerWords(miss.offer, rec.action) : MOVES[rec.action];
    const hand = rec.cell === "insurance" ? "" : describe(rec.cell, "");
    return {
      ...quiet,
      text: `${prefix(miss.spot)}${shortName(strategy)}: ${wanted}${hand && ` · ${hand}`}`,
      // Worded apart from the line on show, so it is not found twice.
      announce: `Strategy miss${several ? ` on spot ${miss.spot + 1}` : ""}. ${strategy.name} says ${wanted.toLowerCase()}${hand && ` for ${hand.replace(" vs ", " against ")}`}.`,
      announceKey: decisions.length,
    };
  }

  const hand = hands[selectedHandIndex];
  const turn = phase === GamePhases.PLAYER_TURN && hand?.status === HandStatus.PLAYING && !hand.awaitingCard;
  if (busy || (!turn && phase !== GamePhases.OFFERS)) return quiet; // only when the player can act
  const legal = handActions(hand, dealer, spotHands(hands, hand.spot), credits, settings);
  const say = (text, why, rec) => ({ text: `${prefix(hand.spot)}${text}`, why, rec, key: `${hand.tag}:${hand.cards.length}:${text}` });

  const custom = !!strategy.chart;
  if (turn) {
    const rec = recommend(hand, dealer.cards[0], legal, strategy, tc(), settings);
    const basic = custom ? recommend(hand, dealer.cards[0], legal, STRATEGIES.basic, tc(), settings).action : undefined;
    return say(`${MOVES[rec.action]} · ${describe(rec.cell, "hard ")}`, explain(rec, basic), [rec.action]);
  }
  const answers = Object.keys(OFFERS).filter((offer) => offers[offer]).map((offer) => {
    const rec = recommendOffer(offer, hand, dealer.cards[0], legal, strategy, tc(), settings);
    // Insurance that cannot be paid is never recommended (an earlier spot's may have taken the credits).
    const short = offer === "insurance" && !(hand.bet > 0 && credits >= insuranceStake(hand.bet));
    return short ? { offer, action: "decline", cell: rec.cell } : rec;
  });
  const take = answers.filter((a) => a.action !== "decline");
  // Where a player's own strategy and basic strategy answer differently, the sentence is about that answer. Only early surrender can: insurance is the count's.
  const basicOf = (a) => (custom && a.offer === "surrender" ? recommendOffer(a.offer, hand, dealer.cards[0], legal, STRATEGIES.basic, tc(), settings).action : a.action);
  const own = answers.find((a) => basicOf(a) !== a.action);
  const why = own ? explain(own, basicOf(own)) : explain(take[0] ?? answers[0]);
  return say(answers.map((a) => offerWords(a.offer, a.action)).join(" · "), why, take.length ? take.map((a) => a.offer) : ["decline"]);
}
