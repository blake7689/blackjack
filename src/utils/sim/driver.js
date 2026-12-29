// Plays a simulator run (#3) through the real gameReducer, as GameProvider and stackedShoe.js's playRound do: one source of rules.
// The run has a state of its own, and its credit events are ignored, so it never touches the ledger, the balance or the live table.
// The only Math.random-free shoes in the app: shoe k of a run comes from (seed, k), so two strategies can replay the same shoes.
import { handActions, insuranceStake, cents, roundNet, spotHands } from "../blackjackLogic";
import { cardsRemaining, createShoe, mulberry32, shownTrueCount } from "../cards";
import { GamePhases } from "../constants/gamePhases";
import { HandResult } from "../constants/handResult";
import { gameReducer, initialGameState, nextAutoAction } from "../gameReducer";
import { suggestedBet } from "../strategy/advice";
import { nextStep, planBet, smallestBet } from "../strategy/betting";
import { recommend, recommendOffer } from "../strategy/recommend";
import { MAX_BET } from "./params";

export const SERIES_POINTS = 200;

const MOVES = { hit: "HIT", stand: "STAND", double: "DOUBLE", split: "SPLIT", surrender: "SURRENDER" };
const OFFERS = { insurance: "TAKE_INSURANCE", evenMoney: "EVEN_MONEY", surrender: "SURRENDER" };

// Mixed, so that neighbouring shoes and neighbouring seeds start far apart in the generator's cycle.
function shoeSeed(seed, k) {
  let h = Math.imul(seed ^ Math.imul(k + 1, 0x9e3779b9), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return h ^ (h >>> 16);
}

// The smallest bet the run ever makes: the betting plan's or the ramp's smallest that is not 0, else the flat bet.
export function minimumBet({ bet, betting, strategy: { betRamp } }) {
  if (betting) return smallestBet(betting) ?? bet;
  if (!betRamp) return bet;
  const [unit, units] = betRamp.split(":");
  const bets = units.split(",").map((n) => Number(n) * Number(unit)).filter((n) => n > 0);
  return bets.length ? Math.min(MAX_BET, ...bets) : bet;
}

// `params` as cleanParams returns it (sim:check also passes an endless bankroll and more rounds). `basic`: the basic chart, to count in
// `differences` the decisions where the strategy's chart would answer differently. `onRound(played)` after every round.
// Returns the raw tally; summary.js makes the figures. The tally is the session the bankroll paid for, and stops when it goes broke;
// `full` (and `differences`) is the same run on endless money for all `rounds`, which the expected value is made from. One table plays
// both until the bankroll first gets in the way of a bet or a move; from that round on the endless one is a table of its own.
export function playRun(params, { basic, onRound } = {}) {
  const { rules, spots, rounds, bankroll, seed, strategy, betting = null } = params;
  const counted = !!(strategy.deviations || strategy.betRamp || betting?.count); // only these read the true count
  const own = { chart: strategy.chart, deviations: false };
  const base = { chart: basic, deviations: false };
  const differences = new Map(); // "cell move basicMove" -> times
  const minBet = minimumBet(params);
  const step = Math.ceil(rounds / SERIES_POINTS);
  const tally = { rounds: 0, dealt: 0, hands: 0, net: 0, staked: 0, squares: 0, wins: 0, losses: 0, pushes: 0, blackjacks: 0, drawdown: 0, brokeAt: null, step, series: [], differences, full: { rounds: 0, net: 0, squares: 0 } };
  let peak = 0;
  let shoes = 0;
  let bound; // the round in play: the bankroll may have changed it
  let found; // the round in play: its differences
  const refill = () => createShoe(rules.deckCount, rules.includeCutCard, mulberry32(shoeSeed(seed, shoes++)));

  let s = gameReducer(initialGameState, { type: "SET_SETTING", values: { ...rules, handSpots: spots } });
  s = gameReducer(s, { type: "START_GAME", shoe: refill() });

  const act = (type, credits) => {
    const next = gameReducer(s, { type, refill, credits, handIdx: s.selectedHandIndex, simulated: true });
    if (next === s) throw new Error(`The simulator's ${type} did nothing in phase ${s.phase}`); // rather than loop for ever
    s = next;
    while (s.pendingBets.length) s = gameReducer(s, { type: "BET_CONFIRMED", seq: s.pendingBets[0].seq });
  };
  const trueCount = () => (counted ? shownTrueCount(s.runningCount, cardsRemaining(s.shoe)) : 0);
  const differ = (mine, theirs) => {
    if (mine.action === theirs.action) return;
    const key = `${mine.cell} ${mine.action} ${theirs.action}`;
    found.push(key);
  };
  // What may still be added to the table: the bankroll less every stake on it.
  const left = (balance) => cents(balance - s.hands.reduce((sum, h) => sum + h.bet + (h.insurance ?? 0), 0));

  // The first offer on the asked hand that the strategy takes; the rest are declined.
  function answerOffer(balance) {
    const hand = s.hands[s.selectedHandIndex];
    const up = s.dealer.cards[0];
    const credits = left(balance);
    if (credits < hand.bet) bound = true;
    const legal = handActions(hand, s.dealer, spotHands(s.hands, hand.spot), credits, s.settings);
    for (const offer of Object.keys(OFFERS)) {
      if (!s.offers[offer]) continue;
      if (basic && offer === "surrender") {
        differ(recommendOffer(offer, hand, up, legal, own, 0, s.settings), recommendOffer(offer, hand, up, legal, base, 0, s.settings));
      }
      if (offer === "insurance" && !(hand.bet > 0 && credits >= insuranceStake(hand.bet))) continue;
      if (recommendOffer(offer, hand, up, legal, strategy, trueCount(), s.settings).action !== "decline") return act(OFFERS[offer], credits);
    }
    act("DECLINE_OFFERS", credits);
  }

  function playHand(balance) {
    const hand = s.hands[s.selectedHandIndex];
    const up = s.dealer.cards[0];
    const credits = left(balance);
    if (credits < hand.bet) bound = true;
    const legal = handActions(hand, s.dealer, spotHands(s.hands, hand.spot), credits, s.settings);
    if (basic) differ(recommend(hand, up, legal, own, 0, s.settings), recommend(hand, up, legal, base, 0, s.settings));
    act(MOVES[recommend(hand, up, legal, strategy, trueCount(), s.settings).action], credits);
  }

  // One round with `balance` to stake, from the table as it stands to the table cleared.
  function playOne(balance) {
    const wanted = betting ? planBet(betting, s.betStep, trueCount()) : strategy.betRamp ? suggestedBet(strategy.betRamp, trueCount()) : params.bet;
    const satOut = wanted === 0; // dealt, so the count moves, but with no money and not counted
    const bet = satOut ? minBet : Math.min(wanted, MAX_BET, Math.floor(Math.round(balance * 100) / spots) / 100);
    const money = satOut ? Infinity : balance;
    // A capped bet, or less than a second stake behind each spot (so maybe no insurance at the deal): endless money might play it differently.
    bound = !satOut && (bet < Math.min(wanted, MAX_BET) || money < cents(2 * bet * spots));
    found = [];

    s = gameReducer(s, { type: "ADD_BET", spots: [bet, bet, bet], credits: money });
    act("DEAL", cents(money - cents(bet * spots)));
    while (s.phase !== GamePhases.RESULTS) {
      const auto = nextAutoAction(s);
      if (auto) act(auto);
      else if (s.phase === GamePhases.OFFERS) answerOffer(money);
      else playHand(money);
    }

    const round = { satOut, bet, hands: s.hands, net: satOut ? 0 : roundNet(s.hands), bound, found };
    // FINISH_RESULTS and CONTINUE are left out: they only add the settle's credit event, the round summary and the session accuracy
    // (a chart for each decision: most of a run's time). END_ROUND clears the table from RESULTS just the same.
    s = gameReducer(s, { type: "END_ROUND", shoe: s.cutCardFound ? refill() : undefined, credits: 0 });
    // The table is clear, so no seen card can be counted again (runningCount stays). The reducer searches these for every card:
    // kept for a whole shoe, that was half of a run.
    // The plan's step, which FINISH_RESULTS would move: kept in `s`, so it goes with its table (a round sat out nets 0, so it stays).
    s = { ...s, seenIds: [], seenValues: [], betStep: nextStep(betting, s.betStep, round.net) };
    return round;
  }

  // The session as played: the money, and the rounds it paid for.
  function record({ satOut, bet, hands, net }) {
    tally.dealt += 1;
    if (!satOut) {
      tally.rounds += 1;
      tally.net = cents(tally.net + net);
      tally.squares += net * net;
      tally.staked = cents(tally.staked + bet * spots);
      for (const h of hands) {
        tally.hands += 1;
        if (h.result === HandResult.WIN) tally.wins += 1;
        else if (h.result === HandResult.PUSH) tally.pushes += 1;
        else tally.losses += 1; // a surrender is a loss, as in the round history
        if (h.isBlackjack) tally.blackjacks += 1;
      }
      peak = Math.max(peak, tally.net);
      tally.drawdown = Math.max(tally.drawdown, cents(peak - tally.net));
    }
    if (tally.dealt % step === 0) tally.series.push(Math.round(tally.net));
  }

  // The strategy, whatever the bankroll: the expected value's samples.
  function sample({ satOut, net, found: keys }) {
    for (const key of keys) differences.set(key, (differences.get(key) ?? 0) + 1);
    if (satOut) return;
    tally.full.rounds += 1;
    tally.full.net = cents(tally.full.net + net);
    tally.full.squares += net * net;
  }

  let endless = null; // [state, shoes taken] of the endless table, once it is not the session's
  for (let i = 0; i < rounds; i++) {
    const balance = cents(bankroll + tally.net);
    if (tally.brokeAt === null && balance < cents(minBet * spots)) {
      tally.brokeAt = i;
      endless ??= [s, shoes];
    }
    if (tally.brokeAt === null) {
      const before = [s, shoes];
      const round = playOne(balance);
      record(round);
      if (round.bound) endless ??= before;
      if (!endless) sample(round);
    }
    if (endless) {
      const session = [s, shoes];
      [s, shoes] = endless;
      sample(playOne(Infinity));
      endless = [s, shoes];
      [s, shoes] = session;
    }
    onRound?.(i + 1);
  }
  if (tally.dealt % step !== 0) tally.series.push(Math.round(tally.net)); // the run stopped between two points
  return tally;
}
