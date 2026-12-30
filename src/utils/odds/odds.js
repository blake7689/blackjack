// Hand odds (#15): each move's expected return per $1 of the hand's bet and, under `win`, its chance of winning (a push is not a win; #252).
// Pure, and fed only what the player can see: the hand, the dealer's up card and the composition (the shoe less the face-up cards seen). Never the shoe's order, the hole card or a hidden card.
// Exact and composition dependent, except where a comment says otherwise. A composition is 10 counts: values 2 to 10, then aces (11).
import { canDouble, canHit, canSplit, canSurrender } from "../blackjackLogic";
import { DealerHoleOptions } from "../constants/dealerHoleOptions";
import { BlackjackPayouts, NoHoleCardLoss, SurrenderOptions } from "../constants/ruleOptions";

const COPIES = 32; // more than one dealer hand can hold of a value
const KEYS = Array.from({ length: 10 }, (_, i) => COPIES ** i); // a multiset of cards as one number (32^10 < 2^53)
const BJ = 5; // a dealer distribution: [17, 18, 19, 20, 21, blackjack, bust]
const BUST = 6;

const fullShoe = (deckCount) => Array.from({ length: 10 }, (_, i) => deckCount * (i === 8 ? 16 : 4));

// The full shoe less the values seen this shoe.
export function composition(deckCount, seen) {
  const left = fullShoe(deckCount);
  for (const value of seen) left[value - 2] -= 1;
  return left.map((n) => Math.max(0, n)); // `seen` holds this shoe's cards alone (the reducer's countSeen); never below none, should it ever not
}

// Every way the dealer can finish from an up card, whatever the shoe: which cards, in how many orders, to what. Busts are the rest.
const plans = new Map();
function dealerPlan(up, hitsSoft17) {
  const id = `${up}${hitsSoft17}`;
  if (plans.has(id)) return plans.get(id);
  const ends = [];
  let level = [{ key: 0, counts: Array(10).fill(0), ways: 1, hard: up === 11 ? 1 : up, ace: up === 11 }];
  for (let size = 1; level.length; size++) {
    const next = new Map();
    for (const node of level) {
      for (let i = 0; i < 10; i++) {
        const hard = node.hard + (i === 9 ? 1 : i + 2);
        if (hard > 21) continue;
        const key = node.key + KEYS[i];
        const seen = next.get(key);
        if (seen) seen.ways += node.ways;
        else {
          const counts = [...node.counts];
          counts[i] += 1;
          next.set(key, { key, counts, ways: node.ways, hard, ace: node.ace || i === 9 });
        }
      }
    }
    level = [];
    for (const node of next.values()) {
      const soft = node.ace && node.hard <= 11;
      const total = soft ? node.hard + 10 : node.hard;
      if (total < 17 || (hitsSoft17 && soft && total === 17)) level.push(node);
      else {
        const cells = node.counts.flatMap((n, i) => (n ? [i * COPIES + n] : []));
        ends.push({ ways: node.ways, size, cells, out: size === 1 && total === 21 ? BJ : total - 17 });
      }
    }
  }
  plans.set(id, ends);
  return ends;
}

// The shoe as one decision sees it: the dealer's distribution and the next card's chances, both following the cards drawn so far.
// `peeked`: the dealer has looked and has no blackjack, which also shifts what the next card can be.
function table(up, counts, settings, peeked) {
  const left = [...counts];
  let n = left.reduce((sum, c) => sum + c, 0);
  // shortcut: a shoe about to run out is topped up with a fresh one (the engine refills it when empty), not dealt down exactly.
  if (n < 20) fullShoe(settings.deckCount).forEach((c, i) => { left[i] += c; n += c; });
  const natural = up === 11 ? 8 : up === 10 ? 9 : -1; // the card that would give the dealer a blackjack
  const barred = peeked ? natural : -1;
  const plan = dealerPlan(up, settings.dealerHitsSoft17);
  const cache = new Map();
  const falling = new Float64Array(10 * COPIES);
  const orders = new Float64Array(COPIES);
  let drawn = 0;

  const distribution = () => {
    for (let i = 0; i < 10; i++) for (let k = 1, p = 1; k < COPIES; k++) falling[i * COPIES + k] = p *= Math.max(0, left[i] - k + 1);
    for (let k = 1, p = 1; k < COPIES; k++) orders[k] = p *= Math.max(1, n - k + 1);
    const odds = [0, 0, 0, 0, 0, 0, 0];
    for (const { ways, size, cells, out } of plan) {
      let p = ways;
      for (const cell of cells) p *= falling[cell];
      odds[out] += p / orders[size];
    }
    odds[BUST] = 1 - odds[0] - odds[1] - odds[2] - odds[3] - odds[4] - odds[BJ];
    if (barred < 0) return odds;
    const rest = 1 - odds[BJ];
    return odds.map((p, out) => (out === BJ ? 0 : p / rest));
  };

  return {
    dealer() {
      let odds = cache.get(drawn);
      if (!odds) cache.set(drawn, odds = distribution());
      return odds;
    },
    // The chance the next card is value index i.
    chance: (i) => (barred < 0 ? left[i] / n : (left[i] * (n - 1 - left[barred] + (i === barred ? 1 : 0))) / ((n - 1) * (n - left[barred]))),
    // The chance the dealer's unseen card makes a blackjack.
    natural: () => (natural < 0 || barred >= 0 ? 0 : left[natural] / n),
    key: () => drawn,
    // The sum of fn(value) over every card that may come next, with that card out of the shoe while fn runs; `p` is the card's chance.
    next(fn) {
      let sum = 0;
      for (let i = 0; i < 10; i++) {
        if (!left[i]) continue;
        const p = this.chance(i);
        left[i] -= 1; n -= 1; drawn += KEYS[i];
        sum += p * fn(i + 2, p);
        left[i] += 1; n += 1; drawn -= KEYS[i];
      }
      return sum;
    },
  };
}

// A hand as the recursion carries it: its total with every ace as 1, and whether it holds one.
const add = ({ hard, ace }, value) => ({ hard: hard + (value === 11 ? 1 : value), ace: ace || value === 11 });
const totalOf = ({ hard, ace }) => (ace && hard <= 11 ? hard + 10 : hard);
export const card = (value) => ({ value, rank: value === 11 ? "ace" : String(value) });

const BUSTED = { ev: -1, win: 0 };

// { moves, split }: `moves()` gives every legal move's figures but Split's, which `split` (null when the hand can't) works out on its own,
// as it is the slow one (it answers { ev, win }, `win` being a hand's chance, the average of the two). `composition` excludes the cards on show; the dealer's hole card is still in it.
export function analyseHand(hand, upCard, counts, settings) {
  const up = upCard.value;
  const shoe = table(up, counts, settings, settings.dealerHoleBehaviour === DealerHoleOptions.US_PEEK && up >= 10);
  const onceOn21 = settings.dealerDrawsOnceOn21 && settings.dealerHoleBehaviour === DealerHoleOptions.EU;
  const pays = settings.blackjackPayout === BlackjackPayouts.SIX_FIVE ? 1.2 : 1.5;
  const base = hand.baseStake === 0 ? 0 : 1; // the first bet's share: a split-off hand has none
  const start = hand.cards.reduce((h, c) => add(h, c.value), { hard: 0, ace: false });

  // Standing on `total` with `stake` bets down. A dealer blackjack takes `lost`: the whole stake, or only the first bet ("original").
  const stand = (total, stake, share) => {
    const lost = settings.noHoleCardLoss === NoHoleCardLoss.ORIGINAL ? share : stake;
    if (total > 21) return -stake;
    // shortcut: with dealerDrawsOnceOn21 this hand's 21 is taken to be the only hand waiting (other spots are not looked at).
    if (total === 21 && onceOn21) return (1 - shoe.natural()) * stake - shoe.natural() * lost;
    const odds = shoe.dealer();
    let ev = odds[BUST] * stake - odds[BJ] * lost;
    for (let k = 0; k < 5; k++) ev += Math.sign(total - 17 - k) * odds[k] * stake;
    return ev;
  };

  // The chance standing on `total` wins: the dealer busts or finishes lower. A dealer blackjack beats it.
  const wins = (total) => {
    if (total > 21) return 0;
    if (total === 21 && onceOn21) return 1 - shoe.natural();
    const odds = shoe.dealer();
    let p = odds[BUST];
    for (let k = 0; k < total - 17; k++) p += odds[k];
    return p;
  };
  const standing = (total, share) => ({ ev: stand(total, 1, share), win: wins(total) });

  // { ev, win } over every next card: `then(value)` answers the same for one of them.
  const drawing = (then) => {
    let win = 0;
    const ev = shoe.next((value, p) => {
      const r = then(value);
      win += p * r.win;
      return r.ev;
    });
    return { ev, win };
  };

  // Standing or hitting on, whichever returns more (its chance of winning goes with it). The memo is keyed by the cards drawn, so it
  // serves one starting hand.
  const hitting = (share) => {
    const memo = new Map();
    const hit = (h) => drawing((value) => best(add(h, value)));
    const best = (h) => {
      const total = totalOf(h);
      if (total > 21) return BUSTED;
      if (total === 21) return standing(21, share); // the engine stands a 21 itself
      let found = memo.get(shoe.key());
      if (found === undefined) {
        const stay = standing(total, share);
        const more = hit(h);
        memo.set(shoe.key(), found = stay.ev >= more.ev ? stay : more);
      }
      return found;
    };
    return { hit, best };
  };

  // One more card for twice the bet, then stand.
  const double = (h, share) => drawing((value) => {
    const total = totalOf(add(h, value));
    return { ev: stand(total, 2, share), win: wins(total) };
  });

  const moves = () => {
    const out = { dealerBust: shoe.dealer()[BUST], stand: stand(totalOf(start), 1, base), win: { stand: wins(totalOf(start)) } };
    const put = (move, { ev, win }) => { out[move] = ev; out.win[move] = win; };
    if (canHit(hand, settings)) put("hit", hitting(base).hit(start));
    if (canDouble(hand, settings)) {
      put("double", double(start, base));
      // Two cards unless the first busts. tripleDrawsOnBust changes nothing here: a busted hand loses all three stakes either way.
      if (settings.tripleDown) put("triple", drawing((first) => {
        const h = add(start, first);
        return totalOf(h) > 21 ? { ev: -3, win: 0 } : drawing((second) => {
          const total = totalOf(add(h, second));
          return { ev: stand(total, 3, base), win: wins(total) };
        });
      }));
    }
    if (canSurrender(hand, { cards: [upCard] }, settings)) {
      // Late with no peek waits for the dealer: a blackjack takes the whole bet (playerSurrender).
      const waits = settings.surrender === SurrenderOptions.LATE && settings.dealerHoleBehaviour !== DealerHoleOptions.US_PEEK;
      out.surrender = -0.5 - (waits ? shoe.natural() / 2 : 0);
    }
    if (up === 11) put("insurance", { ev: insuranceEv(counts), win: tenShare(counts) });
    if (up === 11 && hand.cards.length === 2 && totalOf(start) === 21) put("evenMoney", { ev: 1, win: 1 });
    return out;
  };

  // shortcut: approximate. No resplits, and each of the two hands is worked out as if the other had taken no cards.
  const split = () => {
    const { value } = hand.cards[0];
    const one = add({ hard: 0, ace: false }, value);
    const half = (share) => {
      const play = hitting(share);
      return drawing((second) => {
        const h = add(one, second);
        const total = totalOf(h);
        if (total === 21) return settings.blackJackOnSplit ? { ev: (1 - shoe.natural()) * pays, win: 1 - shoe.natural() } : standing(21, share);
        const dealt = { cards: [card(value), card(second)], isSplit: true };
        if (value === 11 && !settings.hitSplitAces) return standing(total, share); // split aces get one card
        const played = play.best(h);
        const doubled = canDouble(dealt, settings) ? double(h, share) : null;
        return doubled && doubled.ev > played.ev ? doubled : played;
      });
    };
    const first = half(base);
    const second = base === 0 ? first : half(0);
    return { ev: first.ev + second.ev, win: (first.win + second.win) / 2 }; // the hand with less to lose may be played another way, so its chance can differ (#238)
  };

  return { moves, split: canSplit(hand, 1, settings.maxSplitHands, settings.resplitAces) ? split : null };
}

export function handOdds(hand, upCard, counts, settings) {
  const { moves, split } = analyseHand(hand, upCard, counts, settings);
  const out = moves();
  if (split) ({ ev: out.split, win: out.win.split } = split());
  return out;
}

// Insurance costs half the bet and pays 2:1 on that: +1 per $1 bet when the hole card is a ten, -0.5 when not.
const tenShare = (counts) => counts[8] / counts.reduce((sum, c) => sum + c, 0);
function insuranceEv(counts) {
  return (1.5 * counts[8]) / counts.reduce((sum, c) => sum + c, 0) - 0.5;
}

// The figures at the offers, before any peek: the dealer may still have a blackjack. `declineEvenMoney`: playing the blackjack on.
// With the `hand` offered early surrender, also `natural`, the chance of that blackjack: playing on loses the bet to it first.
// `win` on an ace: the chance of the dealer's blackjack (insurance), 1 for even money, and of the blackjack winning when played on.
export function offerOdds(upCard, counts, settings, hand) {
  const shoe = table(upCard.value, counts, settings, false);
  const pays = settings.blackjackPayout === BlackjackPayouts.SIX_FIVE ? 1.2 : 1.5;
  return {
    dealerBust: shoe.dealer()[BUST],
    ...(hand && { natural: shoe.natural() }),
    ...(upCard.value === 11 && {
      insurance: insuranceEv(counts), evenMoney: 1, declineEvenMoney: (1 - shoe.natural()) * pays,
      win: { insurance: tenShare(counts), evenMoney: 1, declineEvenMoney: 1 - shoe.natural() },
    }),
  };
}

