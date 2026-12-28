// Each move's chance of WINNING (#252), checked against a second calculator written here: it shares nothing with utils/odds. Its shoe is
// indexed 1 (ace) to 10 by pip, its dealer draws card by card without replacement, the hole card is drawn first from what the peek leaves,
// and the player plays on by the best AVERAGE return (hit while it returns more than standing). A push is not a win. Both are exact over
// the same model, so they must agree to float noise (9 decimals), not merely to the shown percent.
// Split: the model (like the app's) is one hand of the pair with the other pair card gone, no resplit; the chance is for each hand.
import { describe, it, expect } from "vitest";
import { composition, handOdds, card } from "../odds/odds";
import { oddsView } from "../odds/view";
import { gameReducer, initialGameState } from "../gameReducer";
import { RULE_PRESETS } from "../rulePresets";
import { stackedShoe, outOfCards, confirmBets } from "./stackedShoe";

const PIPS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

function calculator({ up, mine, decks, hitsSoft17, peek, onceOn21 = false }) {
  const c = [0, ...PIPS.map((v) => decks * (v === 10 ? 16 : 4))];
  for (const v of [...mine, up]) c[v] -= 1;
  const natural = up === 1 ? 10 : up === 10 ? 1 : 0; // the hole card that gives the dealer a blackjack
  const size = () => PIPS.reduce((n, v) => n + c[v], 0);
  const total = (hard, ace) => (ace && hard <= 11 ? hard + 10 : hard);
  const take = (v, fn) => { c[v] -= 1; const out = fn(); c[v] += 1; return out; };

  // Where the dealer finishes from two or more cards: chances of [17, 18, 19, 20, 21, bust].
  const memo = new Map();
  function finish(hard, ace) {
    const t = total(hard, ace);
    if (t > 21) return [0, 0, 0, 0, 0, 1];
    if (t >= 17 && !(hitsSoft17 && t === 17 && t !== hard)) return [17, 18, 19, 20, 21, 22].map((end) => (end === t ? 1 : 0));
    const key = `${hard}${ace}|${c}`;
    let out = memo.get(key);
    if (!out) {
      const n = size();
      out = [0, 0, 0, 0, 0, 0];
      for (const v of PIPS) if (c[v]) { const p = c[v] / n; const sub = take(v, () => finish(hard + v, ace || v === 1)); for (let i = 0; i < 6; i++) out[i] += p * sub[i]; }
      memo.set(key, out);
    }
    return out;
  }

  // Sum over the hole cards still possible, each by its share; the hole is out of the shoe while `fn` runs.
  const overHoles = (fn) => {
    const holes = PIPS.filter((v) => c[v] && !(peek && v === natural));
    const n = holes.reduce((sum, v) => sum + c[v], 0);
    return holes.reduce((sum, h) => sum + (c[h] / n) * take(h, () => fn(h)), 0);
  };
  const dealerNatural = () => (peek || !natural ? 0 : c[natural] / size());
  // { w, l } of standing on t (a push is what is left).
  const standMemo = new Map();
  function stand(t) {
    if (t > 21) return { w: 0, l: 1 };
    const key = `${t}|${c}`;
    let out = standMemo.get(key);
    if (!out) {
      if (t === 21 && onceOn21) out = { w: 1 - dealerNatural(), l: dealerNatural() };
      else {
        let w = 0, l = 0;
        const holes = PIPS.filter((v) => c[v] && !(peek && v === natural));
        const n = holes.reduce((sum, v) => sum + c[v], 0);
        for (const h of holes) {
          const p = c[h] / n;
          if (h === natural) { l += p; continue; } // no peek: a blackjack beats any hand made by drawing
          const d = take(h, () => finish(up + h, up === 1 || h === 1));
          d.forEach((q, i) => { if (i === 5 || i + 17 < t) w += p * q; else if (i + 17 > t) l += p * q; });
        }
        out = { w, l };
      }
      standMemo.set(key, out);
    }
    return out;
  }
  // The next card to the player, knowing only what the peek says about the hole.
  const nextCard = (fn) => PIPS.reduce((sum, v) => {
    if (!c[v]) return sum;
    const p = overHoles(() => c[v] / size());
    if (p === 0) return sum;
    return sum + p * take(v, () => fn(v));
  }, 0);

  const outcome = ({ w, l }, stake = 1) => ({ w, push: 1 - w - l, ev: stake * (w - l) });
  const mix = (fn) => {
    const out = { w: 0, push: 0, ev: 0 };
    for (const v of PIPS) {
      if (!c[v]) continue;
      const p = overHoles(() => c[v] / size());
      const r = take(v, () => fn(v));
      out.w += p * r.w; out.push += p * r.push; out.ev += p * r.ev;
    }
    return out;
  };
  const bestMemo = new Map();
  function best(hard, ace) {
    const t = total(hard, ace);
    if (t > 21) return { w: 0, push: 0, ev: -1 };
    if (t === 21) return outcome(stand(21));
    const key = `${hard}${ace}|${c}`;
    let out = bestMemo.get(key);
    if (!out) {
      const stay = outcome(stand(t));
      const more = hit(hard, ace);
      bestMemo.set(key, out = stay.ev >= more.ev ? stay : more);
    }
    return out;
  }
  const hit = (hard, ace) => mix((v) => best(hard + v, ace || v === 1));
  const double = (hard, ace) => mix((v) => outcome(stand(total(hard + v, ace || v === 1)), 2));
  const triple = (hard, ace) => mix((a) => {
    if (total(hard + a, ace || a === 1) > 21) return { w: 0, push: 0, ev: -3 };
    return mix((b) => outcome(stand(total(hard + a + b, ace || a === 1 || b === 1)), 3));
  });

  const hard = mine[0] + mine[1];
  const ace = mine.includes(1);
  return {
    stand: () => outcome(stand(total(hard, ace))),
    hit: () => hit(hard, ace),
    double: () => double(hard, ace),
    triple: () => triple(hard, ace),
    // one hand of the split: the pair card, a second card, then stand, hit or (where `das`) double
    split: ({ das = true, hitAces = false, blackjackOnSplit = false, pays = 1.5 } = {}) => mix((v) => {
      const s = mine[0];
      const h = s + v;
      const a = s === 1 || v === 1;
      if (total(h, a) === 21) return blackjackOnSplit ? { w: 1 - dealerNatural(), push: 0, ev: (1 - dealerNatural()) * pays } : outcome(stand(21));
      if (s === 1 && !hitAces) return outcome(stand(total(h, a)));
      const played = best(h, a);
      const doubled = das && !(s === 1) ? double(h, a) : null;
      return doubled && doubled.ev > played.ev ? doubled : played;
    }),
    nextCard,
  };
}

const RULES = { ...initialGameState.settings, ...RULE_PRESETS.Vegas, tripleDown: true, doubleAfterSplit: true, maxSplitHands: 4, hitSplitAces: false };
const val = (pip) => (pip === 1 ? 11 : pip);

// [player, player, up (pips: 1 = ace), rules patch]
const HANDS = [
  ["hard 16 against a ten, H17", 10, 6, 10, {}],
  ["hard 17 against an ace, S17 (pushes often)", 10, 7, 1, { dealerHitsSoft17: false }],
  ["hard 17 against an ace, H17", 10, 7, 1, {}],
  ["hard 11 against a 6", 5, 6, 6, {}],
  ["soft 17 against a 6, H17", 1, 6, 6, {}],
  ["soft 18 against a 9, S17", 1, 7, 9, { dealerHitsSoft17: false }],
  ["a pair of 8s against a ten", 8, 8, 10, {}],
  ["a pair of 9s against a 7", 9, 9, 7, {}],
  ["split aces against a 6 (one card each)", 1, 1, 6, {}],
  ["a pair of 3s against a 5, one deck", 3, 3, 5, { deckCount: 1 }],
  ["a pair of 8s against a ten, no peek (a dealer blackjack wins)", 8, 8, 10, { dealerHoleBehaviour: "drawAfter", noHoleCardLoss: "all" }],
  ["hard 19 against an ace, no peek", 10, 9, 1, { dealerHoleBehaviour: "drawAfter", noHoleCardLoss: "all" }],
];

describe("win chances against an independent calculator (#252)", () => {
  it.each(HANDS)("%s", { timeout: 120_000 }, (_, a, b, up, patch) => {
    const settings = { ...RULES, ...patch };
    const own = calculator({
      up, mine: [a, b], decks: settings.deckCount, hitsSoft17: settings.dealerHitsSoft17,
      peek: settings.dealerHoleBehaviour === "drawEarly_Check" && (up === 1 || up === 10),
    });
    const counts = composition(settings.deckCount, [val(a), val(b), val(up)]);
    const app = handOdds({ cards: [card(val(a)), card(val(b))] }, card(val(up)), counts, settings);

    for (const move of ["stand", "hit", "double", "triple"]) {
      const mine = own[move]();
      expect(app.win[move], `${move} win`).toBeCloseTo(mine.w, 9);
      expect(app[move], `${move} return`).toBeCloseTo(mine.ev, 9);
    }
    if (a === b) {
      const mine = own.split({ das: settings.doubleAfterSplit, hitAces: settings.hitSplitAces });
      expect(app.win.split, "split win (each hand)").toBeCloseTo(mine.w, 9);
    } else expect(app.win.split).toBeUndefined();
  });

  it("a push is not a win: 17 against an ace (S17) wins far less often than it does not lose", () => {
    const own = calculator({ up: 1, mine: [10, 7], decks: 6, hitsSoft17: false, peek: true }).stand();
    const app = handOdds({ cards: [card(10), card(7)] }, card(11), composition(6, [10, 7, 11]), { ...RULES, dealerHitsSoft17: false });
    expect(own.push).toBeGreaterThan(0.1);
    expect(app.win.stand).toBeCloseTo(own.w, 9);
    expect(Math.abs(app.win.stand - (own.w + own.push))).toBeGreaterThan(0.1);
  });

  it("insurance is the chance of the dealer's blackjack, even money wins for certain, playing a blackjack on wins when there is none", () => {
    const counts = composition(6, [11, 10, 11]);
    const app = handOdds({ cards: [card(11), card(10)] }, card(11), counts, RULES);
    const tens = 6 * 16 - 1;
    const unseen = 312 - 3;
    expect(app.win.insurance).toBeCloseTo(tens / unseen, 12);
    expect(app.win.evenMoney).toBe(1);
  });

  it("the percent on the table is the chance of winning, not of not losing, rounded", () => {
    let state = [{ type: "START_GAME", shoe: stackedShoe(["10", "A", "7", "9"]) },
      { type: "SET_SETTING", values: { ...RULES, showOdds: true, dealerHitsSoft17: false, surrender: "none", insurance: false } },
      { type: "ADD_BET", amount: 10 }, { type: "DEAL" }].reduce((s, a) => gameReducer(s, { refill: outOfCards, credits: 1000, ...a }), initialGameState);
    state = gameReducer(confirmBets(state), { type: "DEAL_DONE" });
    const own = calculator({ up: 1, mine: [10, 7], decks: 6, hitsSoft17: false, peek: true }).stand();
    const answer = handOdds(state.hands[0], state.dealer.cards[0], composition(6, state.seenValues), state.settings);
    const shown = oddsView(state, { credits: 1000, busy: false }, answer).list.find((f) => f.move === "stand").text;
    expect(shown).toBe(`${Math.round(own.w * 100)}%`);
    expect(shown).not.toBe(`${Math.round((own.w + own.push) * 100)}%`);
    expect(shown).not.toContain("¢");
  });
});
