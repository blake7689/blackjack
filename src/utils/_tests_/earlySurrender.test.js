// What "No thanks" / "Play on" is worth at an early surrender offer (#15, #238) and the chance of winning it shows (#252), checked against a second calculator written here: it shares
// nothing with utils/odds. It deals every hole card that is not a blackjack, draws without replacement, and lets the player hit, stand or
// double knowing only that there is no blackjack. Playing on then loses the bet to a blackjack, else gets that best move (the best by average
// return), whose chance of winning is what shows.
import { describe, it, expect } from "vitest";
import { composition, handOdds, card } from "../odds/odds";
import { oddsRequest, oddsView, percent } from "../odds/view";
import { recommendOffer, STRATEGIES } from "../strategy/recommend";
import { handActions } from "../blackjackLogic";
import { gameReducer, initialGameState } from "../gameReducer";
import { RULE_PRESETS } from "../rulePresets";
import { GamePhases } from "../constants/gamePhases";
import { stackedShoe, outOfCards, confirmBets } from "./stackedShoe";
import { answered } from "./askOdds";

const value = (code) => (code === "A" ? 11 : "KQJ".includes(code) ? 10 : Number(code));

// counts[v] = unseen cards of value v (2..11), the dealer's hole card among them.
function independent(up, mine, deckCount, hitsSoft17, seen) {
  const counts = [];
  for (let v = 2; v <= 11; v++) counts[v] = deckCount * (v === 10 ? 16 : 4);
  for (const v of seen) counts[v] -= 1;
  const values = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  const completes = up === 11 ? 10 : 11;
  const total = (hard, ace) => (ace && hard <= 11 ? hard + 10 : hard);
  const pips = (v) => (v === 11 ? 1 : v);
  const size = () => values.reduce((n, v) => n + counts[v], 0);
  const without = (v, fn) => { counts[v] -= 1; const out = fn(); counts[v] += 1; return out; };

  // Outcomes are { ev, win }: the average result (+1 the player wins, -1 loses) and the chance of winning (a push is not a win).
  const lost = { ev: -1, win: 0 };
  const mix = (list) => list.reduce((sum, [p, r]) => ({ ev: sum.ev + p * r.ev, win: sum.win + p * r.win }), { ev: 0, win: 0 });
  // The dealer against the player's `t`, drawing from what is left.
  const dealerMemo = new Map();
  function dealer(hard, ace, t) {
    const d = total(hard, ace);
    const soft = ace && hard <= 11;
    if (d > 21) return { ev: 1, win: 1 };
    if (d >= 17 && !(hitsSoft17 && soft && d === 17)) return { ev: Math.sign(t - d), win: t > d ? 1 : 0 };
    const key = `${hard}|${ace}|${t}|${counts.join()}`;
    let out = dealerMemo.get(key);
    if (out === undefined) {
      const n = size();
      out = mix(values.filter((v) => counts[v]).map((v) => [counts[v] / n, without(v, () => dealer(hard + pips(v), ace || v === 11, t))]));
      dealerMemo.set(key, out);
    }
    return out;
  }
  // Every hole card that is left and is no blackjack, each as likely as its share.
  const overHoles = (fn) => {
    const holes = values.filter((v) => v !== completes && counts[v]);
    const n = holes.reduce((sum, v) => sum + counts[v], 0);
    return holes.reduce((sum, h) => sum + (counts[h] / n) * without(h, () => fn(h)), 0);
  };
  const overHolesOutcome = (fn) => ({ ev: overHoles((h) => fn(h).ev), win: overHoles((h) => fn(h).win) });
  const stand = (t) => overHolesOutcome((h) => dealer(pips(up) + pips(h), up === 11 || h === 11, t));
  // The next card, knowing only that the hole is no blackjack: the hole is dealt first, then the card from the rest.
  const chance = (c) => overHoles(() => counts[c] / size());

  const memo = new Map();
  const next = (fn) => mix(values.filter((v) => counts[v]).map((v) => { const p = chance(v); return [p, without(v, () => fn(v))]; }));
  const top = (...list) => list.reduce((a, b) => (b.ev > a.ev ? b : a));
  const hit = (hard, ace) => next((v) => best(hard + pips(v), ace || v === 11));
  function best(hard, ace) {
    const t = total(hard, ace);
    if (t > 21) return lost;
    if (t === 21) return stand(21);
    const key = `${hard}|${ace}|${counts.join()}`;
    let out = memo.get(key);
    if (out === undefined) memo.set(key, out = top(stand(t), hit(hard, ace)));
    return out;
  }

  const hard = pips(mine[0]) + pips(mine[1]);
  const ace = mine.includes(11);
  const double = () => next((v) => {
    const t = total(hard + pips(v), ace || v === 11);
    const r = t > 21 ? lost : stand(t);
    return { ev: 2 * r.ev, win: r.win };
  });
  const blackjack = counts[completes] / size();
  const after = top(stand(total(hard, ace)), hit(hard, ace), double());
  return { on: (1 - blackjack) * after.ev - blackjack, win: (1 - blackjack) * after.win, blackjack };
}

const run = (state, ...actions) => actions.reduce((s, a) => gameReducer(s, { refill: outOfCards, credits: 1000, ...a }), state);
function offered(codes, rules = {}) {
  let s = run(initialGameState, { type: "START_GAME", shoe: stackedShoe(codes) });
  s = run(s, { type: "SET_SETTING", values: { ...RULE_PRESETS.Vegas, showOdds: true, surrender: "early", ...rules } });
  s = confirmBets(run(s, { type: "ADD_BET", amount: 10 }, { type: "DEAL" }));
  return run(s, { type: "DEAL_DONE" });
}
// The table's question answered by the worker's own code and stored by the reducer; `first` is what shows before Split arrives.
function ask(state, me = { credits: 1000, busy: false }) {
  const shown = (parts) => oddsView(state, me, answered(state, parts).answers[oddsRequest(state)]);
  return { first: shown(1), view: shown() };
}
const entry = (view, move) => view.list.find((f) => f.move === move);

// [player, player, up, rules]: stiff, weak, strong, soft and doubling hands, against a ten and an ace.
const HANDS = [
  ["10", "6", "10", {}], ["10", "6", "A", {}], ["10", "4", "10", {}], ["10", "7", "A", {}], ["10", "7", "A", { dealerHitsSoft17: false }],
  ["2", "3", "10", {}], ["5", "6", "10", {}], ["5", "6", "A", {}], ["A", "7", "A", {}], ["K", "Q", "10", {}], ["3", "2", "A", {}],
  ["10", "6", "10", { deckCount: 1 }], ["10", "2", "A", { deckCount: 1 }], ["9", "7", "10", { surrender: "earlyNoAce", deckCount: 2 }],
];

describe("declining early surrender is worth what playing on is worth (#238)", () => {
  it.each(HANDS)("%s,%s against %s %o", { timeout: 60_000 }, (a, b, up, rules) => {
    const state = offered([a, up, b, "7"], rules);
    expect(state.phase).toBe(GamePhases.OFFERS);
    expect(state.offers.surrender).toBe(true);
    const { deckCount, dealerHitsSoft17 } = state.settings;
    const own = independent(value(up), [value(a), value(b)], deckCount, dealerHitsSoft17, [value(a), value(b), value(up)]);
    const { view } = ask(state);
    const decline = entry(view, "decline");
    expect(decline.text).toBe(percent(own.win));
    expect(decline.label).toBe(state.offers.insurance ? "Play on" : "No thanks");
    expect([entry(view, "surrender").text, entry(view, "surrender").unit]).toEqual(["$5", " back"]);
    // the better average return is bold; both when they are the same to the cent per $1 (#250)
    const tie = Math.round(own.on * 100) === -50;
    expect([entry(view, "surrender").best, decline.best]).toEqual([tie || own.on < -0.5, tie || own.on >= -0.5]);
  });

  it("counts the blackjack risk: better than surrender after the peek, worse before it", () => {
    const state = offered(["10", "A", "4", "7"]); // 14 against an ace
    const own = independent(11, [10, 4], 6, true, [10, 4, 11]);
    expect((own.on + own.blackjack) / (1 - own.blackjack)).toBeGreaterThan(-0.5); // what the turn's figures alone would say
    expect(own.on).toBeLessThan(-0.5);
    expect(entry(ask(state).view, "surrender").best).toBe(true);
  });

  it("a pair waits for Split before it says anything about playing on", () => {
    const state = offered(["8", "10", "8", "7"]);
    const { first, view } = ask(state);
    expect(first.list.map((f) => [f.move, f.best])).toEqual([["surrender", false]]);
    const p = independent(10, [8, 8], 6, true, [8, 8, 10]).blackjack;
    const after = handOdds(state.hands[0], card(10), composition(6, [8, 8, 10]), state.settings);
    const top = Math.max(after.stand, after.hit, after.double, after.split);
    expect(top).toBe(after.split);
    expect(entry(view, "decline").text).toBe(percent((1 - p) * after.win.split));
    expect(entry(view, "decline").approx).toBe(true); // built from Split's approximate figure
  });

  it("asks a new question for another hand at the same offers, and the same one once insurance is taken", () => {
    const state = offered(["10", "A", "6", "7"]);
    const other = offered(["10", "A", "5", "7"]);
    expect(oddsRequest(other)).not.toBe(oddsRequest(state));
    const insured = confirmBets(run(state, { type: "TAKE_INSURANCE" }));
    expect(insured.phase).toBe(GamePhases.OFFERS);
    expect(oddsRequest(insured)).toBe(oddsRequest(state));
    expect(entry(ask(insured).view, "decline").label).toBe("No thanks"); // nothing left to confuse it with
    expect(entry(ask(state).view, "decline").label).toBe("Play on");
    // insurance the balance cannot cover (an earlier spot's took it): no figure for it, but its key is still there, so still "Play on"
    const short = ask(state, { credits: 4, busy: false }).view;
    expect(short.list.map((f) => f.label)).toEqual(["Surrender", "Play on"]);
  });
});

// Coach marks the chart's answer and Show odds (Coach off) bolds the better average return: at the offers too they must say the same, or differ by a hair.
describe("Coach's ring and the bold figure agree at the early surrender offer (#238)", () => {
  const VALUES = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  it.each([["early", [10, 11]], ["earlyNoAce", [10]]])("%s, every two-card hand", { timeout: 120_000 }, (surrender, ups) => {
    const settings = { ...RULE_PRESETS.Vegas, surrender };
    const apart = [];
    for (const up of ups) for (const a of VALUES) for (const b of VALUES) {
      if (b < a || a + b === 21) continue;
      const hand = { cards: [card(a), card(b)], bet: 10 };
      const counts = composition(settings.deckCount, [a, b, up]);
      const odds = handOdds(hand, card(up), counts, settings);
      const top = Math.max(...["stand", "hit", "double", "split"].map((m) => odds[m] ?? -Infinity));
      const p = (up === 11 ? counts[8] : counts[9]) / counts.reduce((sum, c) => sum + c, 0);
      const on = (1 - p) * top - p;
      const legal = handActions(hand, { cards: [card(up)] }, 1, 1000, settings);
      const ringed = recommendOffer("surrender", hand, card(up), legal, STRATEGIES.basic, 0, settings).action;
      const lost = ringed === "decline" ? Math.max(0, -0.5 - on) : Math.max(0, on - -0.5);
      if (lost > 0.005) apart.push(`${a},${b} v ${up}: ring ${ringed}, play on ${on.toFixed(4)}`);
    }
    expect(apart).toEqual([]);
  });
});
