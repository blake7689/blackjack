// The after-round tip line and the session figures (#252). Seeded random rounds go through the real reducer, and every line produced is
// held to what really happened: the money that moved, the cards on the table, the stored odds, and what the strategy says about that hand.
import { describe, it, expect } from "vitest";
import { gameReducer, initialGameState, nextAutoAction } from "../gameReducer";
import { RULE_PRESETS } from "../rulePresets";
import { canDouble, cents, earlyOffer, getHandTotals, handActions, insuranceStake, spotHands } from "../blackjackLogic";
import { basicChart } from "../strategy/charts";
import { chartBeats, DEVIATIONS, rulesFor, ruleText, validRules } from "../strategy/deviations";
import { cardsRemaining, mulberry32, shownTrueCount } from "../cards";
import { money } from "../money";
import { oddsRequest } from "../odds/view";
import { BlackjackPayouts, DoubleOn, NoHoleCardLoss, SurrenderOptions } from "../constants/ruleOptions";
import { DealerHoleOptions } from "../constants/dealerHoleOptions";
import { GamePhases } from "../constants/gamePhases";
import { HandResult } from "../constants/handResult";
import { recommend, recommendDecision, recommendOffer, isMatch, STRATEGIES } from "../strategy/recommend";
import { findMistakes, LINES, mistakeCost, roundCase, roundTip } from "../strategy/roundTips";
import { tipFor } from "../strategy/advice";
import { answered } from "./askOdds";
import { stackedShoe, outOfCards } from "./stackedShoe";

const run = (s, action) => gameReducer(s, { refill: outOfCards, credits: 1e9, ...action });
const SYMBOL = money(0).slice(0, -1);

// ---- the random driver ----

const CHARTS = "HSDdPpRrq";
function randomStrategy(rng) {
  const roll = rng();
  if (roll < 0.35) return STRATEGIES.basic;
  if (roll < 0.75) return STRATEGIES["basic-dev"];
  const chart = Array.from({ length: 340 }, () => CHARTS[Math.floor(rng() * CHARTS.length)]).join("");
  return { id: "11111111-2222-3333-4444-555555555555", name: "Mine", chart, deviations: rng() < 0.5, betRamp: null };
}

function randomRules(rng) {
  const pick = (list) => list[Math.floor(rng() * list.length)];
  const preset = { ...pick(Object.values(RULE_PRESETS)) };
  if (rng() < 0.5) {
    Object.assign(preset, {
      dealerHoleBehaviour: pick(Object.values(DealerHoleOptions)), surrender: pick(Object.values(SurrenderOptions)),
      blackjackPayout: pick(Object.values(BlackjackPayouts)), doubleOn: pick(Object.values(DoubleOn)), noHoleCardLoss: pick(Object.values(NoHoleCardLoss)),
      doubleAfterSplit: rng() < 0.6, dealerDrawsOnPlayerBust: rng() < 0.2, blackjackPaysImmediately: rng() < 0.4, hitSplitAces: rng() < 0.3,
      resplitAces: rng() < 0.3, blackJackOnSplit: rng() < 0.3, splitDeal: rng() < 0.5 ? "one" : "both",
    });
  }
  return { ...preset, tripleDown: rng() < 0.2, doubleFaceDown: rng() < 0.2 };
}

// Aces, tens and pairs come up more often than in a real shoe, so the rare cases are reached.
const CODES = ["2", "3", "4", "5", "6", "7", "8", "8", "9", "10", "10", "10", "K", "A", "A"];
const randomShoe = (rng, n = 40) => {
  const codes = Array.from({ length: n }, () => CODES[Math.floor(rng() * CODES.length)]);
  if (rng() < 0.3) codes[2] = codes[0]; // a pair for the first spot (one spot)
  return stackedShoe(codes);
};

const MOVES = ["stand", "hit", "double", "split", "surrender"];
const TYPES = { hit: "HIT", stand: "STAND", double: "DOUBLE", triple: "TRIPLE", split: "SPLIT", surrender: "SURRENDER" };

// The stored odds: the worker's own code where `real` (never with a pair: Split is the slow one), else made-up figures.
function answer(state, rng, real) {
  const request = oddsRequest(state);
  if (!request || state.answers[request]) return state;
  const hand = state.hands[state.selectedHandIndex];
  if (real && !(hand.cards.length === 2 && hand.cards[0].value === hand.cards[1].value)) return answered(state);
  const result = { win: {} };
  for (const key of [...MOVES, "insurance", "evenMoney", "declineEvenMoney"]) {
    result[key] = rng() * 2 - 1;
    result.win[key] = rng();
  }
  result.natural = rng() * 0.3;
  return run(run(state, { type: "ODDS_ASKED", request }), { type: "ODDS_ANSWER", request, result });
}

function offerChoice(s, rng, obey) {
  const hand = s.hands[s.selectedHandIndex];
  const up = s.dealer.cards[0];
  const tc = shownTrueCount(s.runningCount, cardsRemaining(s.shoe));
  const open = ["surrender", "evenMoney", "insurance"].filter((o) => s.offers[o]);
  const types = { surrender: "SURRENDER", evenMoney: "EVEN_MONEY", insurance: "TAKE_INSURANCE" };
  if (rng() < obey) {
    const wanted = open.find((o) => recommendOffer(o, hand, up, { split: false }, s.strategy, tc, s.settings).action === o);
    return wanted ? types[wanted] : "DECLINE_OFFERS";
  }
  return [...open.map((o) => types[o]), "DECLINE_OFFERS"][Math.floor(rng() * (open.length + 1))];
}

function turnChoice(s, rng, obey) {
  const hand = s.hands[s.selectedHandIndex];
  const legal = handActions(hand, s.dealer, spotHands(s.hands, hand.spot), 1e9, s.settings);
  const tc = shownTrueCount(s.runningCount, cardsRemaining(s.shoe));
  if (rng() < obey) return TYPES[recommend(hand, s.dealer.cards[0], legal, s.strategy, tc, s.settings).action];
  const can = ["stand", ...Object.keys(legal).filter((m) => legal[m] && (m !== "triple" || s.settings.tripleDown))];
  return TYPES[can[Math.floor(rng() * can.length)]];
}

// One whole round as GameProvider plays it. `bank` follows what the server really took and paid. Returns the state at POST_ROUND, or null
// when the opening bet was refused (the round never happened).
function playRound(s, rng, { real, obey, choose }, bank) {
  const bets = new Map(); // creditSeq -> amount, the server ledger's side
  let logged = s.creditSeq;
  let settle = null;
  const step = (action) => {
    s = run(s, { refill: () => randomShoe(rng), ...action });
    for (const e of s.creditEvents) {
      if (e.seq <= logged) continue;
      logged = e.seq;
      if (e.kind === "bet") bets.set(e.seq, e.amount);
      if (e.kind === "settle") settle = e;
    }
  };
  const answerBets = () => {
    for (const { seq, newRound } of s.pendingBets) {
      if (!s.pendingBets.some((b) => b.seq === seq)) continue;
      const refused = rng() < (newRound ? 0.01 : 0.08);
      if (refused) bets.delete(seq);
      step({ type: refused ? "BET_REJECTED" : "BET_CONFIRMED", seq });
    }
  };

  s = { ...s, shoe: randomShoe(rng), runningCount: Math.floor(rng() * 17) - 8 };
  const spots = rng() < 0.3 ? 2 + Math.floor(rng() * 2) : 1;
  s = run(s, { type: "SET_SETTING", values: { handSpots: spots } });
  if (s.betCircle) s = run(s, { type: "CLEAR_BET" });
  for (let spot = 0; spot < spots; spot++) step({ type: "ADD_BET", spot, amount: [5, 7, 10, 25, 2.5][Math.floor(rng() * 5)] });
  step({ type: "DEAL" });
  if (s.pendingBets.some((b) => b.side === "spot")) answerBets();
  if (s.phase === GamePhases.PRE_DEAL) return { state: s, played: false };
  step({ type: "DEAL_DONE" });
  for (let guard = 0; s.phase !== GamePhases.POST_ROUND; guard++) {
    if (guard > 200) throw new Error(`stuck in ${s.phase}`);
    if (s.phase === GamePhases.PRE_DEAL) return { state: s, played: false };
    const auto = nextAutoAction(s);
    if (auto) step({ type: auto });
    else if (s.phase === GamePhases.OFFERS) {
      s = answer(s, rng, real);
      step(choose ? choose(s) : { type: offerChoice(s, rng, obey), handIdx: s.selectedHandIndex });
    } else if (s.phase === GamePhases.PLAYER_TURN) {
      s = answer(s, rng, real);
      step(choose ? choose(s) : { type: turnChoice(s, rng, obey), handIdx: s.selectedHandIndex });
    } else answerBets(); // settling waits for them
  }
  const staked = cents([...bets.values()].reduce((a, b) => a + b, 0));
  const refusedPayout = settle.amount > 0 && rng() < 0.04;
  if (refusedPayout) step({ type: "BET_REJECTED", seq: settle.seq, payout: settle.amount });
  bank.moved = cents((refusedPayout ? 0 : settle.amount) - staked);
  return { state: s, played: true, staked, paid: settle.amount, refusedPayout };
}

// ---- what a line claims ----

const fresh = (value) => ({ value, rank: value === 11 ? "ace" : String(value) });
const VERB = { hit: "hit", "stand on": "stand", double: "double", split: "split", surrender: "surrender" };

// "next time, hit 16 against a 10" must be what the strategy really says about that hand, on a hand that has every choice (or all but the
// one the line says you can't make).
function checkAdvice(line, { strategy, settings }, tc) {
  const found = /(next time|from count ([+-]?\d+)|under count ([+-]?\d+)|at count ([+-]?\d+))[:,]? (.+)\.$/i.exec(line);
  expect(found, line).not.toBeNull();
  const [, , from, under, at, said] = found;
  let count = tc;
  if (from !== undefined) { expect(tc, line).toBeGreaterThanOrEqual(Number(from)); count = Number(from); }
  if (under !== undefined) expect(tc, line).toBeLessThan(Number(under));
  if (at !== undefined) expect(tc, line).toBe(Number(at));

  const offered = /^(say no to|take) (insurance|even money)$/.exec(said);
  if (offered) {
    const offer = offered[2] === "insurance" ? "insurance" : "evenMoney";
    const rec = recommendOffer(offer, { cards: [fresh(10), fresh(9)] }, fresh(11), {}, strategy, count, settings);
    expect(rec.action === offer, `${line} (strategy says ${rec.action} at ${count})`).toBe(offered[1] === "take");
    return;
  }

  const move = /^(don't surrender|hit|stand on|double|split|surrender) (soft (\d+)|(?:a pair of )?(aces|\d+s)|(\d+)) against an? (ace|\d+)( if no (\w+)( or surrender)?)?$/.exec(said);
  expect(move, line).not.toBeNull();
  const [, verb, , soft, pairWord, hard, upWord, , cant, orSurrender] = move;
  const up = fresh(upWord === "ace" ? 11 : Number(upWord));
  let cards;
  if (pairWord) {
    const value = pairWord === "aces" ? 11 : Number(pairWord.slice(0, -1));
    cards = [fresh(value), fresh(value)];
  } else if (soft) cards = [fresh(11), fresh(Number(soft) - 11 || 11)];
  else {
    const n = Number(hard);
    const first = n <= 11 ? 2 : n - 10;
    cards = n > 20 ? [fresh(10), fresh(9), fresh(n - 19)] : [fresh(first), fresh(n - first)];
  }
  const early = earlyOffer(up, settings) && recommendOffer("surrender", { cards }, up, { split: !!pairWord }, strategy, count, settings).action === "surrender";
  if (verb === "don't surrender") {
    expect(early, `${line}: the strategy does surrender it`).toBe(false);
    return;
  }
  const legal = {
    hit: true,
    double: cant !== "double" && canDouble({ cards }, settings),
    split: cant !== "split" && !!pairWord,
    surrender: cant !== "surrender" && !orSurrender && settings.surrender !== SurrenderOptions.NONE && !earlyOffer(up, settings)
      && !(settings.surrender === SurrenderOptions.EARLY_NO_ACE && up.value === 11),
  };
  // surrendered at the deal comes before anything on the turn
  const says = early && cant !== "surrender" && !orSurrender ? "surrender" : recommend({ cards }, up, legal, strategy, count, settings).action;
  expect(VERB[verb], `${line} (strategy says ${says} at count ${count}, rules surrender=${settings.surrender})`).toBe(says);
}

const mismatched = ({ decisions }, { strategy, settings }) => decisions.filter((d) => !isMatch(d.action, recommendDecision(d, strategy, settings).action));
const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const bjDealer = (dealer) => dealer.cards.length === 2 && getHandTotals(dealer.cards).total === 21;

// The session's figures, counted here from the cards, the money and the stored odds: `lastWin` is the chance a hand had at the move that finished it.
function lastWin(s, hand) {
  const last = s.decisions.filter((d) => d.tag === hand.tag && d.phase === "play").at(-1);
  return ["hit", "stand", "double", "triple"].includes(last?.action) ? s.answers[last.request]?.win?.[last.action] : undefined;
}
const beaten = (s) => s.hands.filter((h) => h.bet > 0 && h.result === HandResult.LOSE && lastWin(s, h) > 0.5).length;
const natural = (s, h) => h.cards.length === 2 && getHandTotals(h.cards).total === 21 && (!h.isSplit || s.settings.blackJackOnSplit);
const stated = (win) => String(Math.min(99, Math.max(1, Math.round(win * 100))));

function checkClaims(key, line, s, round, moved, mine) {
  const { hands, dealer, settings } = round;
  const played = hands.filter((h) => h.bet > 0);
  // a spot whose bet was refused played for nothing: its choices are no part of the round
  const unstaked = hands.filter((h) => !(h.bet > 0)).map((h) => h.tag);
  const decisions = round.decisions.filter((d) => !unstaked.includes(d.tag));
  const [hand] = played;
  const dealerTotal = getHandTotals(dealer.cards).total;
  const wrong = mismatched({ decisions }, round);
  const amounts = [...line.matchAll(/[$£€]\d+(,\d{3})*(\.\d\d)?/g)].map((m) => m[0]);
  const note = `${key}: "${line}" (moved ${moved}, hands ${JSON.stringify(hands.map((h) => [h.cards.map((c) => c.rank).join(" "), h.bet, h.payout, h.result]))}, dealer ${dealer.cards.map((c) => c.rank).join(" ")})`;
  const is = (value, what = true) => expect(value, note).toBe(what);

  // what a wording claims beyond its case
  if (/you broke even/i.test(line)) is(moved, 0);
  if (/2 to 1/.test(line)) is(hand.insurancePayout, cents(3 * hand.insurance));
  if (/only the insurance/i.test(line)) is(moved, -hand.insurance);
  if (/both bets lost/i.test(line)) is(moved, cents(-hand.bet - hand.insurance));
  if (/half (your|the)( hand)? (bet|hand)|saved half|half your bet/i.test(line)) is(cents(hand.payout), cents(hand.bet / 2));
  if (/nothing lost|stake (comes )?back/i.test(line)) is(moved, 0);
  if (/nice win|you won|a win!/i.test(line)) is(moved > 0);
  if (key.startsWith("split")) is(decisions.some((d) => d.action === "split"));
  if (/great (play|call)|nicely (done|played|taken)|you got it right|played (it )?(right|perfectly|well)|well played|right (move|call|play)|good (call|split|decision)/i.test(line)) is(decisions.length > 0);

  if (key.startsWith("mistake")) {
    is(wrong.length > 0);
    is(moved > 0, key === "mistakeWon");
    const answers = s.answers;
    const all = findMistakes(decisions, round.strategy, settings, answers);
    const gaveUp = all.filter((m) => m.decision.offer === "surrender" && m.rec.action === "surrender").map((m) => m.decision.spot);
    const listed = all.filter((m) => m.decision.phase !== "play" || !gaveUp.includes(m.decision.spot));
    const worst = listed.reduce((top, m) => ((m.cost ?? 0) > (top.cost ?? 0) ? m : top));
    checkAdvice(line, round, worst.decision.tc);
    return;
  }
  is(wrong.length, 0);
  const count = () => Number(/\d+/.exec(line)[0]);
  switch (key) {
    case "longShot": case "badBeat": {
      const lucky = key === "longShot";
      const hit = played.find((h) => h.result === (lucky ? HandResult.WIN : HandResult.LOSE) && (lucky ? lastWin(s, h) <= 0.25 : lastWin(s, h) >= 0.75));
      is(!!hit);
      is(/(\d+)%/.exec(line)[1], stated(lastWin(s, hit)));
      break;
    }
    case "blackjackAgain":
      is(played.some((h) => natural(s, h)));
      is(mine.blackjacks > 1);
      is(count(), mine.blackjacks);
      break;
    case "dealerBlackjackAgain":
      is(bjDealer(dealer));
      is(mine.dealerBlackjacks > 2);
      is(count(), mine.dealerBlackjacks);
      break;
    case "favouriteLost":
      is(beaten(s) > 0);
      is(mine.beats > 1);
      is(count(), mine.beats);
      break;
    case "winStreak":
      is(moved > 0);
      is(mine.streak > 2);
      is(count(), mine.streak);
      break;
    case "lossStreakRight": case "lossStreak":
      is(moved < 0);
      is(mine.streak < -2);
      is(count(), -mine.streak);
      is(decisions.length > 0, key === "lossStreakRight");
      break;
    case "spots": case "spotsNoMoves": {
      is(new Set(played.map((h) => h.spot)).size > 1 || (played.length > 1 && hand.insurance > 0)); // several spots, or an insured split
      is(decisions.length > 0, key === "spots");
      const count = (result) => played.filter((h) => h.result === result).length;
      for (const [result, word] of [[HandResult.WIN, "won"], [HandResult.LOSE, "lost"], [HandResult.SURRENDER, "surrendered"], [HandResult.PUSH, "pushed"]]) {
        const said = new RegExp(`(\\w+) (?:hands? )?${word}\\b`, "i").exec(line);
        const n = said ? (said[1].toLowerCase() === "hands" ? 2 : WORDS.indexOf(said[1].toLowerCase())) : 0;
        const both = new RegExp(`both hands ${word}`, "i").test(line);
        is(both ? 2 : n, count(result));
      }
      break;
    }
    case "splitUp": case "splitDown": case "splitEven": {
      is(played.some((h) => h.isSplit));
      is(played.some((h) => h.insurance > 0), false);
      is(Math.sign(moved), key === "splitUp" ? 1 : key === "splitDown" ? -1 : 0);
      if (key !== "splitEven") expect(amounts, note).toEqual([money(moved)]);
      break;
    }
    case "insuranceWon":
      is(bjDealer(dealer));
      is(hand.insurance > 0);
      if (amounts.length) expect(amounts, note).toEqual([money(cents(2 * hand.insurance))]);
      break;
    case "insuranceLostWon": case "insuranceLostPush": case "insuranceLostLost": case "insuranceLostSurrender":
      is(bjDealer(dealer), false);
      is(hand.insurance > 0);
      is(Math.sign(cents(hand.payout - hand.bet)), { insuranceLostWon: 1, insuranceLostPush: 0, insuranceLostLost: -1, insuranceLostSurrender: -1 }[key]);
      if (key === "insuranceLostSurrender") is(cents(hand.payout), hand.bet / 2);
      break;
    case "push":
      is(moved, 0);
      is(getHandTotals(hand.cards).total, dealerTotal);
      if (/each/.test(line)) is(line.startsWith(`${dealerTotal} each`));
      break;
    case "pushBlackjack":
      is(moved, 0);
      is(bjDealer(dealer) && bjDealer(hand));
      break;
    case "surrendered":
      is(cents(hand.payout), cents(hand.bet / 2));
      is(moved, cents(-hand.bet / 2));
      if (amounts.length) expect(amounts, note).toEqual([money(hand.bet / 2)]);
      break;
    case "surrenderLost":
      is(bjDealer(dealer));
      is(hand.surrendered);
      is(moved, -hand.bet);
      break;
    case "evenMoney":
      is(moved, hand.bet);
      expect(amounts, note).toEqual([money(moved)]);
      break;
    case "blackjack": {
      is(bjDealer(hand));
      const sixFive = settings.blackjackPayout === BlackjackPayouts.SIX_FIVE;
      is(moved, cents(hand.bet * (sixFive ? 1.2 : 1.5)));
      is(line.includes(sixFive ? "6 to 5" : "3 to 2"));
      expect(amounts, note).toEqual(/into/.test(line) ? [money(hand.bet), money(moved)] : [money(moved)]);
      break;
    }
    case "dealerBust":
      is(dealerTotal > 21);
      is(moved > 0);
      break;
    case "won":
      is(dealerTotal <= 21);
      is(moved > 0);
      break;
    case "dealerBlackjack":
      is(bjDealer(dealer));
      is(moved < 0);
      break;
    case "unlucky": {
      is(moved < 0);
      const last = decisions.filter((d) => d.tag === hand.tag && d.phase === "play").at(-1);
      const win = s.answers[last.request].win[last.action];
      is(win >= 0.6);
      is(/(\d+)%/.exec(line)[1], String(Math.round(win * 100)));
      break;
    }
    case "bust": case "bustNoDealer":
      is(moved < 0);
      is(getHandTotals(hand.cards).total > 21);
      is(dealer.cards.length < 2, key === "bustNoDealer");
      is(decisions.length > 0); // "Right play"
      break;
    case "outdrawn":
      is(moved < 0);
      is(dealerTotal <= 21 && dealerTotal > getHandTotals(hand.cards).total);
      is(decisions.length > 0); // "Right play"
      break;
    default:
      throw new Error(`no claim check for ${key}`);
  }
}

describe("every line is true, over random rounds through the real reducer (#252)", () => {
  it("claims match the round, the session matches the money, every case is reached and no line repeats back to back", () => {
    const rng = mulberry32(252);
    const reached = new Map(); // key -> rounds
    const failures = new Map(); // one example per kind of false claim
    let longest = "";
    let realAnswers = 0;
    for (let session = 0; session < 250; session++) {
      const strategy = randomStrategy(rng);
      const rules = randomRules(rng);
      let s = run(initialGameState, { type: "START_GAME", shoe: randomShoe(rng) });
      s = run(s, { type: "SET_SETTING", values: { ...rules, strategyHelp: rng() < 0.5 ? "coach" : "check", resetInitialBet: false } });
      s = run(s, { type: "SET_STRATEGY", strategy });
      const real = session % 10 === 0;
      const tally = { net: 0, wins: 0, losses: 0, rounds: 0 };
      const mine = { blackjacks: 0, dealerBlackjacks: 0, beats: 0, streak: 0 };
      let previous = null;
      for (let n = 0; n < 24; n++) {
        const obey = rng() < 0.6 ? 1 : 0.5;
        const bank = {};
        const result = playRound(s, rng, { real, obey }, bank);
        s = result.state;
        if (!result.played) {
          expect(s.lastRound).toBeNull();
          previous = null;
          continue;
        }
        if (real) realAnswers += Object.keys(s.answers).length;
        tally.rounds += 1;
        tally.net = cents(tally.net + bank.moved);
        if (bank.moved > 0) tally.wins += 1;
        if (bank.moved < 0) tally.losses += 1;
        expect({ net: s.session.net, wins: s.session.wins, losses: s.session.losses, rounds: s.session.rounds }, "the session is the money that moved").toEqual(tally);
        mine.blackjacks += s.hands.filter((h) => natural(s, h)).length;
        mine.dealerBlackjacks += bjDealer(s.dealer) ? 1 : 0;
        mine.beats += beaten(s);
        mine.streak = result.refusedPayout ? 0 : bank.moved > 0 ? Math.max(mine.streak, 0) + 1 : bank.moved < 0 ? Math.min(mine.streak, 0) - 1 : 0;
        expect({ blackjacks: s.session.blackjacks, dealerBlackjacks: s.session.dealerBlackjacks, beats: s.session.beats, streak: s.session.streak }, "the session's figures").toEqual(mine);

        if (result.refusedPayout) {
          expect(s.lastRound, "a refused payout takes the line away").toBeNull();
          previous = null;
        } else {
          const round = s.lastRound;
          const found = roundCase(round, s.answers);
          const line = roundTip(round, s.answers);
          if (!found) {
            expect(round.hands.every((h) => h.bet === 0)).toBe(true);
            expect(line).toBeNull();
          } else {
            reached.set(found.key, (reached.get(found.key) ?? 0) + 1);
            expect(line).not.toBe(previous);
            expect(line).not.toMatch(/undefined|NaN|null|\bmisses\b| {2}/);
            if (line.length > longest.length) longest = line;
            // all three wordings of the case are held to this round, not only the one its number picks
            const wordings = [0, 1, 2].map((n) => roundTip({ ...round, n }, s.answers));
            expect(wordings).toContain(line);
            for (const words of wordings) {
              try {
                checkClaims(found.key, words, s, round, bank.moved, mine);
              } catch (error) {
                const kind = `${found.key} ${error.message.split("\n")[0].replace(/\d+/g, "#").slice(0, 60)}`;
                if (!failures.has(kind)) failures.set(kind, `${error.message.slice(0, 900)} [deviations ${strategy.deviations}, ${strategy.name}]`);
              }
            }
          }
          previous = line;
        }
        s = run(run(s, { type: "CONTINUE" }), { type: "END_ROUND", shoe: randomShoe(rng) });
      }
    }
    expect([...failures.values()]).toEqual([]);
    expect([...reached.keys()].sort()).toEqual(Object.keys(LINES).sort());
    expect(realAnswers).toBeGreaterThan(100);
    // The brief is short lines, about 60: only advice and the multi-hand summary run longer. e2e/roundtips.spec.js checks that they fit the tip bar.
    expect(longest.length).toBeLessThanOrEqual(80);
  }, 120_000);
});

// ---- the live tip and the judgement after the round are one opinion ----

// Basic, the built-in deviations, or a player's own: a chart a quarter changed from basic, with moved standard figures and rules of their own.
function tipStrategy(rng, settings) {
  const roll = rng();
  if (roll < 0.15) return STRATEGIES.basic;
  if (roll < 0.35) return STRATEGIES["basic-dev"];
  const pick = (list) => list[Math.floor(rng() * list.length)];
  const chart = [...basicChart(settings)].map((code) => (rng() < 0.25 ? pick([...CHARTS]) : code)).join("");
  const index = () => Math.floor(rng() * 11) - 5;
  const moved = DEVIATIONS.filter(() => rng() < 0.8).map((rule) => (rng() < 0.3 ? { ...rule, index: index() } : rule));
  const own = Array.from({ length: 10 }, () => {
    const cell = pick(["h9", "h11", "h12", "h13", "h15", "h16", "s17", "s18", "p3", "p8", "p10"]) + "v" + pick(["2", "3", "6", "9", "10", "A"]);
    return { cell, index: index(), action: pick(cell[0] === "p" ? ["hit", "stand", "double", "surrender", "split"] : ["hit", "stand", "double", "surrender"]), below: rng() < 0.5 };
  });
  const countRules = rng() < 0.4 ? null : [...moved, ...own].map(ruleText).join(",");
  expect(countRules === null || validRules(countRules), countRules).toBe(true);
  return { id: "11111111-2222-3333-4444-555555555555", name: "Mine", chart, deviations: rng() < 0.85, betRamp: null, countRules };
}

const TIP_TYPES = { ...TYPES, insurance: "TAKE_INSURANCE", evenMoney: "EVEN_MONEY", decline: "DECLINE_OFFERS" };
const SAID = { hit: "Hit", stand: "Stand", double: "Double", split: "Split", surrender: "Surrender" };

describe("what the tip says during the round is what the round is judged by (#252)", () => {
  // `stray`: how often another move than the tip's is taken.
  it.each([["following every tip", 0, 7], ["straying from it at random", 0.4, 13]])("%s", (_, stray, seed) => {
    const rng = mulberry32(seed);
    const seen = { rounds: 0, decisions: 0, split: 0, spots: 0, offers: 0, surrender: 0, count: 0, rule: 0, beaten: 0, mistakes: 0, h17: 0, short: 0 };
    for (let session = 0; session < 300; session++) {
      const rules = { ...randomRules(rng), dealerHitsSoft17: rng() < 0.5 };
      let s = run(initialGameState, { type: "START_GAME", shoe: randomShoe(rng) });
      s = run(s, { type: "SET_SETTING", values: { ...rules, strategyHelp: "coach", resetInitialBet: false } });
      s = run(s, { type: "SET_STRATEGY", strategy: tipStrategy(rng, s.settings) });
      for (let n = 0; n < 20; n++) {
        const said = []; // per decision logged, the tip's moves at that moment
        const choose = (state) => {
          const credits = rng() < 0.1 ? 3 : 1e9; // too little for a double, a split or insurance now and then
          const tip = tipFor(state, { credits, busy: false });
          const hand = state.hands[state.selectedHandIndex];
          const offering = state.phase === GamePhases.OFFERS;
          const spots = new Set(state.hands.map((h) => h.spot)).size;
          if (!offering) {
            expect(tip.text.endsWith(SAID[tip.rec[0]]), `${tip.text} / ${tip.rec}`).toBe(true);
            // the move alone: no spot and no hand number (#252)
            expect(tip.text.startsWith(SAID[tip.rec[0]]), tip.text).toBe(true);
            expect(tip.text).not.toMatch(/(spot|hand) \d/i);
            if (spotHands(state.hands, hand.spot) > 1) seen.split += 1;
          }
          if (tip.label?.kind === "count") seen.count += 1;
          if (tip.label?.kind === "rule") seen.rule += 1;
          if (rulesFor(state.strategy.countRules).standard.some((r) => !r.own && state.strategy.deviations && chartBeats(r, state.strategy.chart, state.settings))) seen.beaten += 1;
          if (credits < 1e9) seen.short += 1;
          if (state.settings.dealerHitsSoft17) seen.h17 += 1;
          if (spots > 1) seen.spots += 1;
          if (offering) seen.offers += 1;
          if (tip.rec.includes("surrender")) seen.surrender += 1;
          let type = TIP_TYPES[tip.rec[0]];
          if (rng() < stray) {
            const legal = handActions(hand, state.dealer, spotHands(state.hands, hand.spot), credits, state.settings);
            const open = offering
              ? ["insurance", "evenMoney", "surrender"].filter((o) => state.offers[o] && !(o === "insurance" && credits < insuranceStake(hand.bet))).concat("decline")
              : ["stand", ...Object.keys(legal).filter((m) => legal[m] && (m !== "triple" || state.settings.tripleDown))];
            type = TIP_TYPES[open[Math.floor(rng() * open.length)]];
          }
          const action = { type, handIdx: state.selectedHandIndex, credits };
          const after = run(state, { refill: () => randomShoe(rng), ...action });
          for (let i = state.decisions.length; i < after.decisions.length; i++) said[i] = tip.rec;
          return action;
        };
        const result = playRound(s, rng, { real: false, choose }, {});
        s = result.state;
        if (!result.played) continue;
        const round = s.lastRound;
        if (round) {
          seen.rounds += 1;
          const wanted = (d, i) => (d.phase === "offer" ? (said[i].includes(d.offer) ? d.offer : "decline") : said[i][0]);
          round.decisions.forEach((d, i) => {
            seen.decisions += 1;
            const rec = recommendDecision(d, round.strategy, round.settings);
            expect(rec.action, `${JSON.stringify(d)} rules ${round.strategy.countRules}`).toBe(wanted(d, i));
          });
          const mistakes = findMistakes(round.decisions, round.strategy, round.settings, s.answers);
          seen.mistakes += mistakes.length;
          const found = roundCase(round, s.answers);
          if (!stray) {
            expect(mistakes).toEqual([]);
            expect(found?.key.startsWith("mistake") ?? false, roundTip(round, s.answers)).toBe(false);
          } else if (found?.key.startsWith("mistake")) {
            // the move the line names is one the tip gave at that moment
            const moves = mistakes.map((m) => wanted(m.decision, round.decisions.indexOf(m.decision)));
            const words = { hit: "hit", stand: "stand", double: "double", split: "split", surrender: "surrender", insurance: "take insurance", evenMoney: "take even money" };
            const declined = /^(don't surrender|say no to)/.test(found.params.move);
            expect(declined ? moves.includes("decline") : moves.some((m) => m !== "decline" && found.params.move.startsWith(words[m])), `${found.params.move} / ${moves}`).toBe(true);
          }
        }
        s = run(run(s, { type: "CONTINUE" }), { type: "END_ROUND", shoe: randomShoe(rng) });
      }
    }
    // the cases asked about were all reached
    for (const [what, n] of Object.entries(seen)) if (what !== "mistakes") expect(n, what).toBeGreaterThan(50);
    expect(seen.mistakes > 0).toBe(stray > 0);
  }, 120_000);
});

// ---- the lines themselves ----

// Cards: each spot's first, up, each spot's second, hole, then the draws.
function play(codes, actions, { rules = {}, strategy = STRATEGIES.basic, bets = [10], runningCount = 0 } = {}) {
  let s = run(initialGameState, { type: "START_GAME", shoe: stackedShoe(codes) });
  s = run(s, { type: "SET_SETTING", values: { ...RULE_PRESETS.Vegas, handSpots: bets.length, strategyHelp: "coach", ...rules } });
  s = run(s, { type: "SET_STRATEGY", strategy });
  s = { ...s, runningCount };
  bets.forEach((amount, spot) => { s = run(s, { type: "ADD_BET", amount, spot }); });
  s = run(s, { type: "DEAL" });
  for (const { seq } of s.pendingBets) s = run(s, { type: "BET_CONFIRMED", seq });
  s = run(s, { type: "DEAL_DONE" });
  const queue = [...actions];
  while (s.phase !== GamePhases.POST_ROUND) {
    const auto = nextAutoAction(s);
    if (auto) { s = run(s, { type: auto }); continue; }
    if (s.pendingBets.length && s.phase === GamePhases.SETTLING_HANDS) { s = run(s, { type: "BET_CONFIRMED", seq: s.pendingBets[0].seq }); continue; }
    const type = queue.shift();
    if (!type) throw new Error(`no action left in ${s.phase}`);
    s = run(s, { type, handIdx: s.selectedHandIndex });
  }
  return s;
}
const lineOf = (s, answers) => roundTip(s.lastRound, answers ?? s.answers);

describe("LINES", () => {
  const params = { lead: "next time", move: "hit 16 against a 10", summary: "Both hands won", amount: "$10", bet: "$10", odds: "3 to 2", total: 18, percent: "65%", count: 3 };

  it("every case has three different lines, none about misses, none longer than 75 with plain figures", () => {
    for (const [key, list] of Object.entries(LINES)) {
      const said = list.map((line) => line(params));
      expect(new Set(said).size, key).toBe(3);
      for (const words of said) {
        expect(words, key).toMatch(/^[A-Z0-9].*[.!]$/);
        expect(words.length, words).toBeLessThanOrEqual(75);
        expect(words).not.toMatch(/undefined|miss(es)?\b/i);
      }
    }
  });
});

describe("a round's line", () => {
  it("drops the opening words rather than run past 80 characters", () => {
    const p = { lead: "from count +10", move: "stand on soft 20 against an ace if no double or surrender" };
    for (const line of [...LINES.mistake, ...LINES.mistakeWon]) expect(line(p)).toBe("From count +10, stand on soft 20 against an ace if no double or surrender.");
  });

  it("names a move that differs and what to do next time", () => {
    const s = play(["10", "10", "6", "7"], ["STAND"], { rules: { surrender: "none" } });
    expect(lineOf(s)).toBe("Worth knowing. Next time: hit 16 against a 10."); // round 1 takes the second wording
  });

  it("names the costliest of several mistakes, and the first while nothing is priced", () => {
    // 6 + 5 against a ten: hit (should double), then stand on 13 (should hit)
    const s = play(["6", "10", "5", "7", "2"], ["HIT", "STAND"], { rules: { surrender: "none" } });
    const [first, second] = s.lastRound.decisions;
    expect(lineOf(s, {})).toContain("double 11 against a 10");
    const priced = { [first.request]: { double: 0.2, hit: 0.15 }, [second.request]: { stand: -0.9, hit: -0.3 } };
    expect(lineOf(s, priced)).toContain("hit 13 against a 10");
    expect(mistakeCost(findMistakes(s.lastRound.decisions, s.lastRound.strategy, s.lastRound.settings, priced))).toBe(6.5);
    expect(mistakeCost(findMistakes(s.lastRound.decisions, s.lastRound.strategy, s.lastRound.settings, {}))).toBe(0);
  });

  it("prices a declined early surrender from playing on, only once every move is known", () => {
    const s = play(["10", "10", "6", "7", "10"], ["DECLINE_OFFERS", "HIT"], { rules: { surrender: "early" } });
    const [decline] = s.lastRound.decisions;
    const cost = (answer) => findMistakes([decline], STRATEGIES.basic, s.lastRound.settings, { [decline.request]: answer })[0].cost;
    expect(cost({ natural: 0.1, stand: -0.6 })).toBeNull();
    expect(cost({ natural: 0.1, stand: -0.6, hit: -0.55, double: -1.1 })).toBeCloseTo((-0.5 - (0.9 * -0.55 - 0.1)) * 10, 5);
  });

  it("counts many hands across spots in words, then in figures", () => {
    const hands = (...results) => results.map((result, i) => ({ bet: 5, spot: i % 3, result }));
    const summary = (list) => roundCase({ decisions: [], hands: list }).params.summary;
    expect(summary(hands(...Array(2).fill("Win")))).toBe("Both hands won");
    expect(summary(hands(...Array(3).fill("Lose")))).toBe("All three hands lost");
    expect(summary(hands("Win", "Win", "Lose", "Surrendered", "Push"))).toBe("Two won, one lost, one surrendered, one pushed");
    expect(summary(hands(...Array(13).fill("Win")))).toBe("All 13 hands won");
  });

  it("says nothing at all when every stake was refused", () => {
    expect(roundTip({ n: 1, hands: [{ bet: 0 }], decisions: [] })).toBeNull();
  });

  it("does not name a mistake made on a spot whose bet was refused", () => {
    const s = play(["10", "10", "10", "9", "6", "7"], ["STAND", "STAND"], { bets: [10, 10], rules: { surrender: "none" } });
    expect(roundCase(s.lastRound, {}).key).toContain("mistake"); // spot 2 stood on 16
    const hands = s.lastRound.hands.map((h) => (h.spot === 1 ? { ...h, bet: 0 } : h));
    expect(roundCase({ ...s.lastRound, hands }, {}).key).not.toContain("mistake");
  });

  it("shows the winning chance only where the hand was likely to win", () => {
    const s = play(["10", "6", "9", "K", "5"], ["STAND"]); // 19 against 6 + K + 5 = 21
    const [stand] = s.lastRound.decisions;
    expect(lineOf(s, { [stand.request]: { win: { stand: 0.6 } } })).toBe("Great call. Bad luck: it wins 60% of the time.");
    expect(lineOf(s, { [stand.request]: { win: { stand: 0.599 } } })).toBe("Well played. This one was just luck.");
    expect(lineOf(s, {})).toBe("Well played. This one was just luck.");
  });

  it("is worded differently for the same case two rounds running", () => {
    const s = play(["10", "10", "9", "7"], ["STAND"]);
    const next = [1, 2, 3].map((n) => roundTip({ ...s.lastRound, n }, {}));
    expect(new Set(next).size).toBe(3);
  });
});

// The dock's net has the insurance in it, so an insured split's line gives no amount to contradict it: it counts the hands, as several spots' does (#238).
describe("a split with an insurance stake", () => {
  const split = (card) => play(["8", "A", "8", "7", card, "10"], ["TAKE_INSURANCE", "SPLIT", "STAND", "STAND"], { strategy: STRATEGIES["basic-dev"], runningCount: 30, rules: { surrender: "none" } });

  it.each([
    ["level hands, the insurance lost", "10", "Both hands pushed", -5],
    ["10 up on the hands, 5 up in all", "A", "One won, one pushed", 5],
  ])("%s", (_, card, summary, net) => {
    const s = split(card);
    expect(s.session.net).toBe(net);
    expect(roundCase(s.lastRound, {})).toEqual({ key: "spots", params: { summary } });
  });

  it("is an insured single hand when the split hand's stake was refused", () => {
    const { lastRound } = split("A");
    expect(roundCase({ ...lastRound, hands: [lastRound.hands[0], { ...lastRound.hands[1], bet: 0 }] }, {})).toEqual({ key: "insuranceLostWon" });
  });
});

// ---- how long the line stays, and the line before play ----

describe("the line's life (#252)", () => {
  const settled = (rules) => play(["10", "10", "9", "7"], ["STAND"], { rules: { resetInitialBet: true, ...rules } });
  const tip = (s) => tipFor(s, { credits: 1000, busy: false });
  const betting = (rules) => run(run(settled(rules), { type: "CONTINUE" }), { type: "END_ROUND", shoe: stackedShoe(["2"]) });
  const armed = () => betting({ autoDeal: true }); // auto deal has the rebet down and is about to deal it

  it("is up over the results and the sweep, and over the next betting while auto deal is about to deal", () => {
    const s = settled();
    const line = tip(s).text;
    expect(tip(s)).toMatchObject({ announce: `Round tip: ${line}`, announceKey: 1 });
    expect(tip(run(s, { type: "CONTINUE" })).text).toBe(line);
    const next = armed();
    expect([next.betCircle, next.autoDealPending]).toEqual([10, true]);
    expect(tip(next).text).toBe(line);
  });

  it("gives way to the before-play line once an automatic rebet is down with no auto deal", () => {
    const next = betting();
    expect([next.betCircle, next.lastRound]).toEqual([10, null]);
    expect(tip(next).lines[0]).toEqual([`Session +${SYMBOL}10`, "1 won, 0 lost", "100% correct moves"]);
  });

  it.each([
    ["a chip", { type: "ADD_BET", amount: 5 }],
    ["Clear", { type: "CLEAR_BET" }],
    ["Undo", { type: "UNDO_BET" }],
    ["Deal", { type: "DEAL" }],
    ["a table reset", { type: "RESET_GAME", phase: GamePhases.PRE_DEAL, shoe: stackedShoe(["2", "3", "4", "5"]) }],
    ["sign-out", { type: "SIGN_OUT" }],
  ])("goes on %s", (_, action) => {
    const next = run(armed(), { refill: () => stackedShoe(["2", "3", "4", "5"]), ...action });
    expect(next.lastRound).toBeNull();
  });

  it("is not there with Strategy help off", () => {
    const s = settled();
    expect(tip({ ...s, settings: { ...s.settings, strategyHelp: "off" } })).toBeNull();
  });

  it("then says the session: money, rounds won and lost, correct moves; a level session has no sign", () => {
    const cleared = run(betting(), { type: "CLEAR_BET" });
    expect(tip(cleared).lines[0]).toEqual([`Session +${SYMBOL}10`, "1 won, 0 lost", "100% correct moves"]);
    const level = { ...cleared, session: { ...cleared.session, net: 0, decisions: 0 } };
    expect(tip(level).lines[0]).toEqual([`Session ${SYMBOL}0`, "1 won, 0 lost"]);
    const down = { ...cleared, session: { ...cleared.session, net: -12.5, wins: 2, losses: 3, decisions: 9, misses: 1 } };
    expect(tip(down).text).toBe(`Session -${SYMBOL}12.50 · 2 won, 3 lost · 89% correct moves`);
  });

  it("is cleared with the session by sign-out, and kept by a table reset", () => {
    const s = settled();
    expect(run(s, { type: "SIGN_OUT" }).session).toEqual(initialGameState.session);
    expect(run(s, { type: "RESET_GAME", phase: GamePhases.PRE_DEAL, shoe: stackedShoe(["2"]) }).session).toBe(s.session);
  });

  it("counts a dealt round thrown away as lost, insurance and all, and an undealt bet as nothing", () => {
    let s = run(initialGameState, { type: "START_GAME", shoe: stackedShoe(["10", "A", "9", "7"]) });
    const reset = () => run(s, { type: "RESET_GAME", phase: GamePhases.NONE, shoe: stackedShoe(["2"]) }).session;
    s = run(s, { type: "ADD_BET", amount: 10 });
    expect(reset()).toBe(s.session);
    s = run(run(s, { type: "DEAL" }), { type: "DEAL_DONE" });
    s = run(s, { type: "TAKE_INSURANCE", handIdx: 0 });
    expect(reset()).toMatchObject({ net: -15, wins: 0, losses: 1, rounds: 1 });
  });

  it("takes a refused payout before any settle without a session to correct", () => {
    const s = run(initialGameState, { type: "BET_REJECTED", payout: 20 });
    expect(s.session).toBe(initialGameState.session);
  });

  it("an earlier round's refused payout comes out of the session and the next round's line stays", () => {
    const s = settled();
    const seq = s.creditEvents.at(-1).seq;
    const later = run(s, { type: "BET_REJECTED", seq: seq - 1, payout: 20 }); // not the latest settle's: nothing to take back
    expect(later.session).toBe(s.session);
    expect(later.lastRound).toBe(s.lastRound);
    const refused = run(s, { type: "BET_REJECTED", seq, payout: 20 });
    expect(refused.session).toMatchObject({ net: -10, wins: 0, losses: 1, rounds: 1 });
    expect(refused.lastRound).toBeNull();
  });
});

// ---- faults found in testing ----

describe("advice is what the strategy says (#252)", () => {
  // Early surrender offered before the peek, declined, then 14 against a ten played wrongly: the surrender comes at the offer, not the turn.
  it("after a declined early surrender, a turn mistake does not say to hit or stand the hand next time", () => {
    const s = play(["10", "10", "4", "7", "2"], ["DECLINE_OFFERS", "STAND"], { rules: { surrender: "early" } });
    const [decline, stand] = s.lastRound.decisions;
    const line = lineOf(s, { [decline.request]: { natural: 0, stand: -0.5, hit: -0.5, double: -1 }, [stand.request]: { stand: -0.9, hit: -0.4 } });
    checkAdvice(line, s.lastRound, stand.tc); // "hit 14 against a 10"; basic strategy surrenders it at the offer
  });

  // Basic + deviations doubles hard 10 against a ten from +4. On three cards there is no double, and the line drops "if you can't double".
  it("a count line that only holds because doubling is impossible says so", () => {
    const s = play(["2", "10", "3", "8", "5"], ["HIT", "STAND"], { strategy: STRATEGIES["basic-dev"], runningCount: 8, rules: { surrender: "none" } });
    const last = s.lastRound.decisions.at(-1);
    checkAdvice(lineOf(s), s.lastRound, last.tc); // "At count +8, hit 10 against a 10": on two cards the strategy doubles
  });

  // Early surrender and a blocked double: a fresh 12 is surrendered at the deal, so the line must rule out both.
  it("a blocked double still leaves the early surrender to be said", () => {
    const strategy = { id: "11111111-2222-3333-4444-555555555555", name: "Mine", chart: null, deviations: true, betRamp: null, countRules: "h12vAg3D" };
    const s = play(["5", "A", "3", "7", "4"], ["DECLINE_OFFERS", "HIT", "STAND"], { strategy, runningCount: 30, rules: { surrender: "early" } });
    expect(lineOf(s)).toContain("hit 12 against an ace if no double or surrender.");
    checkAdvice(lineOf(s), s.lastRound, s.lastRound.decisions.at(-1).tc);
    for (const n of [0, 1, 2]) expect(roundTip({ ...s.lastRound, n }, {}).length).toBeLessThanOrEqual(80);
  });

  // The editor allows the split letters on any cell. 3 + 9 with "Surrender, else split" and no surrender is then advised as a pair of 3s.
  it("a hand that is not a pair is never called one", () => {
    const strategy = { id: "11111111-2222-3333-4444-555555555555", name: "Mine", chart: "q".repeat(340), deviations: false, betRamp: null };
    const s = play(["3", "8", "9", "10", "10"], ["STAND"], { strategy, rules: { surrender: "none" } });
    expect(lineOf(s)).toContain("hit 12 against an 8."); // not "hit 3s against an 8 if no split"
  });

  // A pair the hand limit stops from splitting again: the advice is the pair's own, and says it holds only without the split.
  it.each([
    ["8", { maxSplitHands: 2 }, ["SPLIT", "HIT", "STAND", "STAND"], "stand on 8s"],
    ["A", { maxSplitHands: 2, resplitAces: true, hitSplitAces: true }, ["SPLIT", "STAND", "STAND"], "hit aces"],
  ])("a pair of %ss that can't be split again is named as the pair", (rank, rules, actions, said) => {
    const s = play([rank, "6", rank, "10", rank, "2", "10", "10"], actions, { rules });
    const wrong = s.lastRound.decisions[1];
    expect(wrong).toMatchObject({ ranks: rank === "A" ? ["ace", "ace"] : ["8", "8"], legal: { split: false } });
    expect(s.session.net).toBeGreaterThan(0);
    expect(lineOf(s)).toBe(`You won! But next time ${said} against a 6 if no split.`);
    checkAdvice(lineOf(s), s.lastRound, wrong.tc);
  });
});

// ---- what the lines say about the session and long shots ----

describe("session and long-shot lines (#252)", () => {
  const WIN = ["10", "10", "10", "7"], LOSE = ["10", "10", "7", "10"], PUSH = ["10", "10", "8", "8"]; // you, up, you, hole
  const NATURAL = ["A", "9", "K", "7"], DEALER_NATURAL = ["10", "K", "9", "A"];
  const table = () => run(run(initialGameState, { type: "START_GAME", shoe: stackedShoe(["2"]) }),
    { type: "SET_SETTING", values: { ...RULE_PRESETS.Vegas, strategyHelp: "coach", resetInitialBet: false } });

  // One $10 round on the running session; `win` is the odds answer's chance for every move made (null = the figures never came). Stands.
  function deal(from, cards, win = null) {
    let s = run({ ...from, shoe: stackedShoe(cards) }, { type: "ADD_BET", amount: 10 });
    s = run(s, { type: "DEAL" });
    for (const { seq } of s.pendingBets) s = run(s, { type: "BET_CONFIRMED", seq });
    s = run(s, { type: "DEAL_DONE" });
    while (s.phase !== GamePhases.POST_ROUND) {
      const type = nextAutoAction(s) ?? "STAND";
      if (type === "STAND" && win !== null) {
        const request = oddsRequest(s);
        s = run(run(s, { type: "ODDS_ASKED", request }), { type: "ODDS_ANSWER", request, result: { win: { stand: win } } });
      }
      s = run(s, { type, handIdx: s.selectedHandIndex });
    }
    return s;
  }
  const next = (s) => run(run(s, { type: "CONTINUE" }), { type: "END_ROUND", shoe: stackedShoe(["2"]) });
  const keyOf = (s) => roundCase(s.lastRound, s.answers).key;
  // the keys of a run of rounds, and the state after the last
  function session(rounds, from = table()) {
    let s = from;
    const keys = rounds.map(([cards, win], i) => {
      s = deal(i || from.lastRound ? next(s) : s, cards, win);
      return keyOf(s);
    });
    return { s, keys };
  }
  const all = (cards, n) => Array.from({ length: n }, () => [cards]);

  it("names a run from the third round, and a push starts it again", () => {
    const { s, keys } = session([...all(WIN, 3), [PUSH], ...all(WIN, 2)]);
    expect(keys).toEqual(["won", "won", "winStreak", "push", "won", "won"]);
    expect(s.session.streak).toBe(2);
    const losses = session(all(LOSE, 3));
    expect(losses.keys).toEqual(["outdrawn", "outdrawn", "lossStreakRight"]);
    expect(roundTip(losses.s.lastRound, {})).toContain("3");
  });

  it("counts blackjacks of each side: yours from the second, the dealer's from the third", () => {
    const mine = session(all(NATURAL, 2));
    expect([mine.keys, mine.s.session.blackjacks]).toEqual([["blackjack", "blackjackAgain"], 2]);
    const theirs = session(all(DEALER_NATURAL, 3));
    expect([theirs.keys, theirs.s.session.dealerBlackjacks]).toEqual([["dealerBlackjack", "dealerBlackjack", "dealerBlackjackAgain"], 3]);
  });

  it.each([[WIN, 0.25, "longShot"], [WIN, 0.26, "won"], [LOSE, 0.75, "badBeat"], [LOSE, 0.74, "unlucky"], [PUSH, 0.9, "push"]])("%j at a %s chance is %s", (cards, win, key) => {
    const s = deal(table(), cards, win);
    expect(keyOf(s)).toBe(key);
    if (key === "longShot" || key === "badBeat") expect(roundTip(s.lastRound, s.answers)).toContain(`${win * 100}%`);
  });

  it("counts a hand lost as favourite only above an even chance, and names the second", () => {
    const even = session([[LOSE, 0.5], [LOSE, 0.5]]);
    expect(even.s.session.beats).toBe(0);
    const { s, keys } = session([[LOSE, 0.6], [LOSE, 0.6]]);
    expect([keys[1], s.session.beats]).toEqual(["favouriteLost", 2]);
    expect(roundTip(s.lastRound, s.answers)).toContain("2");
  });

  it("claims no chance while the figures are missing", () => {
    const { s, keys } = session([[WIN], [LOSE]]);
    expect([keys, s.session.beats]).toEqual([["won", "outdrawn"], 0]);
  });

  it("starts from nothing for the next account", () => {
    const { s } = session([[NATURAL], [DEALER_NATURAL], [LOSE, 0.6]]);
    expect(s.session).toMatchObject({ blackjacks: 1, dealerBlackjacks: 1, beats: 1, streak: -2 });
    expect(run(s, { type: "SIGN_OUT" }).session).toEqual(initialGameState.session);
  });

  it("ends the run at a refused payout, keeping the cards it saw", () => {
    const { s } = session([[WIN], [WIN], [NATURAL]]);
    const refused = run(s, { type: "BET_REJECTED", seq: s.creditEvents.at(-1).seq, payout: 25 });
    expect(refused.session).toMatchObject({ streak: 0, blackjacks: 1 });
    expect(session([[WIN], [WIN]], next(refused)).keys).toEqual(["won", "won"]);
  });

  it("ends the run at a round thrown away unsettled", () => {
    const { s } = session([[WIN], [WIN]]);
    let cards = run({ ...next(s), shoe: stackedShoe(LOSE) }, { type: "ADD_BET", amount: 10 });
    cards = run(cards, { type: "DEAL" });
    expect(run(cards, { type: "RESET_GAME", phase: GamePhases.PRE_DEAL, shoe: stackedShoe(["2"]) }).session).toMatchObject({ streak: 0, rounds: 3 });
  });
});
