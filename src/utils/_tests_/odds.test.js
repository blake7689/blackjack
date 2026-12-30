// Hand odds against published figures (#15, criterion 14). Every expected number below is typed from a published source, never from this
// code's output. Read 2026-12-18 from Michael Shackleford's Wizard of Odds:
//   6 decks S17, peek: https://wizardofodds.com/games/blackjack/appendix/9/6ds17r4/
//   1 deck H17, peek:  https://wizardofodds.com/games/blackjack/appendix/9/1dh17r4/
//   6 decks S17, ENHC (all bets lost to a dealer blackjack): https://wizardofodds.com/games/blackjack/appendix/9/euro-6ds17r4/
//   dealer odds after the peek: https://wizardofodds.com/games/blackjack/dealer-odds-blackjack-us-rules/
//   dealer odds before it:      https://wizardofodds.com/games/blackjack/dealer-odds-blackjack-european-rules/
// The tables are composition dependent, per $1 of the first bet, and their splits split again up to four hands (aces: once, one card).
// Covered: stand, hit, double for hard, soft and stiff hands, weak and strong up cards; split (aces directly; other pairs through an
// infinite-deck table, see below); dealer bust; insurance (from the published blackjack chance). Not published there: surrender and triple, tested
// below by their definition and against an independent brute force.
import { describe, it, expect } from "vitest";
import { composition, handOdds, offerOdds, card } from "../odds/odds";
import { RULE_PRESETS } from "../rulePresets";
import { initialGameState } from "../gameReducer";

const base = initialGameState.settings;
const S17_PEEK = { ...base, deckCount: 6, dealerHitsSoft17: false, dealerHoleBehaviour: "drawEarly_Check", maxSplitHands: 4, resplitAces: false, hitSplitAces: false, doubleOn: "any", doubleAfterSplit: true, surrender: "none" };
const H17_1D = { ...S17_PEEK, deckCount: 1, dealerHitsSoft17: true };
const ENHC = { ...S17_PEEK, dealerHoleBehaviour: "drawAfter", noHoleCardLoss: "all", blackJackOnSplit: false };
const TOLERANCE = 0.005;

const V = (t) => (t === "A" ? 11 : Number(t));
// "6,5" against "10" from a full shoe of the rules' decks less those three cards.
function oddsFor(pair, up, rules) {
  const values = pair.split(",").map(V);
  return handOdds({ cards: values.map(card) }, card(V(up)), composition(rules.deckCount, [...values, V(up)]), rules);
}

// up | hand | stand | hit | double ("." = the source prints a -1.000000 placeholder there)
const table = (text) => text.trim().split("\n").map((line) => line.trim().split(/\s+/));

const TWO_CARDS = {
  "6 decks S17 peek": [S17_PEEK, table(`
    10 10,6 -0.540954 -0.534676 -1.069351
    7  10,6 -0.476476 -0.408624 -0.817247
    4  10,2 -0.211115 -0.210364 -0.420729
    2  10,3 -0.295769 -0.307135 -0.614270
    10 9,7  -0.536809 -0.535392 -1.070784
    6  6,5  -0.150826  0.341332  0.682665
    10 6,4  -0.542043  0.026796 -0.005603
    3  7,2  -0.249155  0.105932  0.132529
    A  6,5  -0.661883  0.147596  0.129710
    9  7,A  -0.182640 -0.098469 -0.284825
    3  7,A   0.151119  0.090730  0.179330
    5  2,A  -0.159409  0.137333  0.139852
    6  6,A   0.012006  0.129254  0.258507
    10 10,7 -0.418457 -0.580066 -1.160132
    A  10,7 -0.476308 -0.557049 -1.114099
    6  10,8  0.281026 -0.604067 -1.208133
  `)],
  "1 deck H17 peek": [H17_1D, table(`
    10 10,6 -0.542952 -0.506929 -1.013859
    7  10,6 -0.483324 -0.376194 -0.752387
    4  10,2 -0.206776 -0.194247 -0.388494
    2  10,3 -0.304909 -0.305034 -0.610067
    10 9,7  -0.518034 -0.512009 -1.024017
    6  6,5  -0.104621  0.378908  0.757817
    10 6,4  -0.550442  0.035322  0.011219
    3  7,2  -0.228612  0.129548  0.193097
    A  6,5  -0.575374  0.143003  0.234296
    9  7,A  -0.178832 -0.086958 -0.254497
    3  7,A   0.160897  0.093377  0.186753
    5  2,A  -0.117634  0.158993  0.212994
    6  6,A  -0.001906  0.131582  0.263165
    10 10,7 -0.412341 -0.556704 -1.113407
    A  10,7 -0.503886 -0.576778 -1.153557
    6  10,8  0.203123 -0.592371 -1.184742
  `)],
  "6 decks S17 ENHC": [ENHC, table(`
    10 10,6 -0.576608 -0.570817 .
    A  10,6 -0.767872 -0.664664 .
    10 9,7  -0.572785 -0.571478 .
    10 6,5  -0.577507  0.031702  0.009251
    A  6,5  -0.766929 -0.208939 -0.531948
    10 6,4  -0.577613 -0.052955 -0.160508
    10 7,A  -0.240631 -0.206708 -0.466103
    A  7,A  -0.379803 -0.376403 -0.871104
    10 10,7 -0.463626 . .
    A  10,7 -0.637314 . .
    A  10,9 -0.111805 . .
    10 10,2 -0.576039 -0.424152 .
    6  6,5  -0.150826  0.341332  0.682665
    4  10,2 -0.211115 -0.210364 .
    9  7,A  -0.182640 -0.098469 -0.284825
  `)],
};

// up | pair | stand | hit | double | split (aces only: the one split the source does not resplit, so the same with or without DAS)
const PAIRS = {
  "6 decks S17 peek": [S17_PEEK, table(`
    6  A,A   -0.145699  0.187973  0.190709  0.682366
    10 A,A   -0.538797 -0.066310 -0.506650  0.181988
    A  A,A   -0.666458 -0.022206 -0.620238  0.127144
    6  8,8   -0.157495 -0.425486 -0.850971
    10 8,8   -0.536853 -0.535361 -1.070722
    2  6,6   -0.288075 -0.253323 -0.506645
    7  9,9    0.399576 -0.587176 -1.174353
    6  5,5   -0.146921  0.299427  0.598853
    5  2,2   -0.157959 -0.004963 -0.315919
    6  10,10  0.702826 -0.852263 -1.704526
    10 5,5   -0.541033  0.027154 -0.004071
    A  5,5   -0.664378  0.082875 -0.002421
    10 10,10  0.559145 -0.847142 -1.694283
    A  10,10  0.654582 -0.857109 -1.714218
    10 9,9   -0.171080 -0.643985 -1.287970
    A  9,9   -0.093071 -0.626095 -1.252191
    10 4,4   -0.541266 -0.247994 -0.745112
    8  9,9    0.099261 -0.587148 -1.174296
    4  10,10  0.658450 -0.853371 -1.706741
    9  5,5   -0.542661  0.116653  0.149188
    10 7,7   -0.535586 -0.474064 -0.953611
    6  9,9    0.280805 -0.604091 -1.208183
  `)],
  "1 deck H17 peek": [H17_1D, table(`
    6  A,A   -0.084955  0.201887  0.258415  0.755927
    10 A,A   -0.530674 -0.046842 -0.468319  0.194251
    A  A,A   -0.591119 -0.071244 -0.558494  0.215092
    6  8,8   -0.145647 -0.409377 -0.818754
    10 8,8   -0.518291 -0.511755 -1.023510
    2  6,6   -0.254573 -0.252577 -0.505153
    7  9,9    0.401060 -0.566049 -1.132097
    6  5,5   -0.076807  0.354212  0.708425
    5  2,2   -0.104579  0.037203 -0.209157
    6  10,10  0.668303 -0.845644 -1.691287
    10 5,5   -0.545139  0.038319  0.018006
    A  5,5   -0.582567  0.045762  0.026604
    10 10,10  0.583154 -0.836969 -1.673938
    A  10,10  0.593596 -0.884336 -1.768673
    10 9,9   -0.133285 -0.624465 -1.248929
    A  9,9   -0.186131 -0.637010 -1.274020
    10 4,4   -0.547191 -0.241025 -0.738996
    8  9,9    0.064518 -0.566265 -1.132529
    4  10,10  0.640239 -0.846366 -1.692732
    9  5,5   -0.540668  0.120345  0.174553
    10 7,7   -0.509739 -0.514818 -1.034724
    6  9,9    0.201291 -0.592827 -1.185654
  `)],
  // Left out: 10,10 against a 4. The source prints 0.075632 here and 0.269971 on its peek page, but no dealer blackjack is possible with a 4
  // up, so the two must be equal (they are for 9,9 against a 6 and an 8): taken as an error in the source.
  "6 decks S17 ENHC": [ENHC, table(`
    10 A,A   -0.571633 -0.132786 -0.612973  0.026636
    A  A,A   -0.770083 -0.325986 -1.048902  -0.533716
    6  A,A   -0.145699  0.187974  0.190709  0.682366
    10 8,8   -0.572826 -0.571450 .
    A  8,8   -0.767877 -0.664681 .
    10 5,5   -0.576681 -0.052625 -0.159094
    A  5,5   -0.768649 -0.253552 -0.623028
    10 10,10  0.438046 . .
    A  10,10  0.151246 . .
    10 9,9   -0.235462 . .
    A  9,9   -0.374835 . .
    10 4,4   -0.576896 -0.306402 -0.842579
    9  5,5   -0.542661  0.116653  0.149188
    10 7,7   -0.571657 -0.514913 .
    6  8,8   -0.157495 -0.425486 .
    8  9,9    0.099261 . .
    6  9,9    0.280805 . .
  `)],
};

// The published figures the code is off from by more than the tolerance: ["10,6 v 10 hit: -0.53 (published -0.54)", ...].
function off(rows, rules, columns = ["stand", "hit", "double"]) {
  const bad = [];
  for (const [up, hand, ...published] of rows) {
    const odds = oddsFor(hand, up, rules);
    columns.forEach((move, i) => {
      if (published[i] === ".") return;
      const want = Number(published[i]);
      if (!(Math.abs(odds[move] - want) <= TOLERANCE)) bad.push(`${hand} v ${up} ${move}: ${odds[move]?.toFixed(6)} (published ${want})`);
    });
  }
  return bad;
}

describe("stand, hit and double against the published tables", () => {
  it.each(Object.entries(TWO_CARDS))("%s, two different cards", (_, [rules, rows]) => {
    expect(off(rows, rules)).toEqual([]);
  });

  it.each(Object.entries(PAIRS))("%s, pairs", (_, [rules, rows]) => {
    expect(off(rows, rules)).toEqual([]);
  });
});

// The source splits again whenever it can (up to four hands); this code never does (spec). Only aces are split once in both, so only they
// compare directly on these pages.
describe("split aces against the published tables", () => {
  it.each(Object.entries(PAIRS))("%s", (_, [rules, rows]) => {
    const aces = rows.filter((row) => row[1] === "A,A").map(([up, hand, , , , split]) => [up, hand, split]);
    expect(aces).toHaveLength(3);
    for (const doubleAfterSplit of [true, false]) expect(off(aces, { ...rules, doubleAfterSplit }, ["split"])).toEqual([]);
  });
});

// Every other pair, from a second published table: https://wizardofodds.com/games/blackjack/expected-return-infinite-deck/ (read
// 2026-12-18; infinite deck, S17, peek, double after split, split up to three times). In an infinite deck its figure is an exact sum of
// two values: g, one split hand whose second card is not the pair card, and v, one whose second card is (played as the pair's hard total,
// so v is the best of that total's published stand, hit and double). Solving the published split for g gives the no-resplit figure,
// 2 x (p x v + (1 - p) x g), without anything from this code.
const UPS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "A"];
// hard total: [stand, hit, double] per up card
const INFINITE_STAND = {
  low: "-0.292784 -0.252250 -0.211063 -0.167193 -0.153699 -0.475375 -0.510518 -0.543150 -0.540430 -0.666951", // 0-16
  18: "0.121742 0.148300 0.175854 0.199561 0.283444 0.399554 0.105951 -0.183163 -0.178301 -0.100199",
  20: "0.639987 0.650272 0.661050 0.670360 0.703959 0.773227 0.791815 0.758357 0.554538 0.655470",
};
const INFINITE_HIT = {
  4: "-0.114913 -0.082613 -0.049367 -0.012380 0.011130 -0.088279 -0.159334 -0.240666 -0.289198 -0.253077",
  6: "-0.140759 -0.107291 -0.072917 -0.034916 -0.013006 -0.151933 -0.217242 -0.292641 -0.337749 -0.304147",
  8: "-0.021798 0.008005 0.038784 0.070805 0.114960 0.082207 -0.059898 -0.210186 -0.249375 -0.197029",
  10: "0.182500 0.206088 0.230470 0.256259 0.287795 0.256909 0.197954 0.116530 0.025309 0.081450",
  12: "-0.253390 -0.233691 -0.213537 -0.193271 -0.170526 -0.212848 -0.271575 -0.340013 -0.381043 -0.350540",
  14: "-0.362192 -0.348729 -0.334911 -0.321395 -0.300726 -0.321282 -0.371919 -0.430930 -0.466307 -0.440007",
  16: "-0.470995 -0.463768 -0.456286 -0.449520 -0.430927 -0.414779 -0.458440 -0.509322 -0.539826 -0.517149",
  18: "-0.622439 -0.620005 -0.617462 -0.615260 -0.607479 -0.591144 -0.591056 -0.616528 -0.647671 -0.626515",
  20: "-0.855230 -0.854977 -0.854710 -0.854480 -0.853628 -0.851852 -0.851492 -0.850833 -0.849029 -0.852139",
};
const INFINITE_DOUBLE = {
  4: "-0.585567 -0.504500 -0.422126 -0.334385 -0.307398 -0.950750 -1.021035 -1.086299 -1.080861 -1.333902",
  6: "-0.564058 -0.483726 -0.402051 -0.315577 -0.281946 -0.894048 -1.001256 -1.067839 -1.062290 -1.304837",
  8: "-0.204491 -0.136216 -0.066372 0.003456 0.087015 -0.187730 -0.451987 -0.718501 -0.746588 -0.810746",
  10: "0.358939 0.409321 0.460940 0.512517 0.575590 0.392412 0.286636 0.144328 -0.008659 -0.014042",
  12: "-0.506780 -0.467382 -0.427073 -0.386542 -0.341052 -0.506712 -0.615661 -0.737506 -0.796841 -0.829344",
  14: "-0.724385 -0.697459 -0.669823 -0.642791 -0.601453 -0.668135 -0.766271 -0.878075 -0.938247 -0.931821",
  16: "-0.941990 -0.927536 -0.912573 -0.899039 -0.861853 -0.829558 -0.916881 -1.018644 -1.079653 -1.034297",
  18: "-1.244877 -1.240010 -1.234924 -1.230519 -1.214958 -1.182288 -1.182112 -1.233057 -1.295342 -1.253031",
  20: "-1.710461 -1.709954 -1.709420 -1.708961 -1.707256 -1.703704 -1.702984 -1.701665 -1.698058 -1.704278",
};
const INFINITE_SPLIT = {
  2: "-0.084336 -0.015650 0.059088 0.151665 0.226890 0.006743 -0.176693 -0.386883 -0.507175 -0.433570",
  3: "-0.137710 -0.056273 0.029932 0.126284 0.201318 -0.053043 -0.231843 -0.436607 -0.553507 -0.482405",
  4: "-0.192325 -0.108712 -0.020395 0.081913 0.151377 -0.166452 -0.326068 -0.511152 -0.625044 -0.560206",
  5: "-0.290154 -0.208718 -0.119335 -0.019231 0.045404 -0.293928 -0.454237 -0.634113 -0.729969 -0.668811",
  6: "-0.212560 -0.119715 -0.021320 0.080912 0.153668 -0.264427 -0.425122 -0.610576 -0.716103 -0.653362",
  7: "-0.131478 -0.043733 0.049255 0.146678 0.247385 -0.050148 -0.391981 -0.577584 -0.657268 -0.651641",
  8: "0.073852 0.146187 0.220849 0.297475 0.409329 0.321042 -0.022736 -0.387228 -0.480686 -0.372535",
  9: "0.195625 0.258548 0.323474 0.391987 0.471339 0.364837 0.234447 -0.078010 -0.317336 -0.136810",
  10: "0.134774 0.212836 0.293403 0.380367 0.468117 0.296633 0.064443 -0.206733 -0.371278 -0.249494",
  11: "0.470641 0.517795 0.566041 0.614699 0.667380 0.462889 0.350693 0.227783 0.179689 0.109061",
};
const at = (text, i) => Number(text.split(" ")[i]);

// The source's four-hand figure as it is built from g and v: a hand that draws the pair card splits again while there are fewer than four.
function fourHands(p, g, v, waiting = 2, hands = 2) {
  if (!waiting) return 0;
  const pair = hands < 4 ? fourHands(p, g, v, waiting + 1, hands + 1) : v + fourHands(p, g, v, waiting - 1, hands);
  return p * pair + (1 - p) * (g + fourHands(p, g, v, waiting - 1, hands));
}

describe("split without resplits against the published infinite-deck table", () => {
  const rules = { ...S17_PEEK, deckCount: 100000 }; // as good as infinite: removing a card moves a figure by under 0.000001

  it.each([2, 3, 4, 5, 6, 7, 8, 9, 10])("a pair of %ss against every up card", (value) => {
    const p = value === 10 ? 4 / 13 : 1 / 13;
    const bad = UPS.flatMap((up, i) => {
      const total = 2 * value;
      const stand = at(INFINITE_STAND[total >= 18 ? total : "low"], i);
      const v = Math.max(stand, at(INFINITE_HIT[total], i), at(INFINITE_DOUBLE[total], i));
      const g = (at(INFINITE_SPLIT[value], i) - fourHands(p, 0, v)) / fourHands(p, 1, 0);
      const want = 2 * (p * v + (1 - p) * g);
      const counts = composition(rules.deckCount, [value, value, V(up)]);
      const { split } = handOdds({ cards: [card(value), card(value)] }, card(V(up)), counts, rules);
      return Math.abs(split - want) <= TOLERANCE ? [] : [`${value},${value} v ${up}: ${split.toFixed(6)} (derived ${want.toFixed(6)})`];
    });
    expect(bad).toEqual([]);
  });

  it("split aces against every up card, directly", () => {
    const bad = UPS.flatMap((up, i) => {
      const { split } = handOdds({ cards: [card(11), card(11)] }, card(V(up)), composition(rules.deckCount, [11, 11, V(up)]), rules);
      const want = at(INFINITE_SPLIT[11], i);
      return Math.abs(split - want) <= TOLERANCE ? [] : [`A,A v ${up}: ${split} (published ${want})`];
    });
    expect(bad).toEqual([]);
  });
});

// With no hole card and no doubles, a split is the peek split when the dealer has no blackjack and two stakes lost when it has one.
describe("split with no hole card", () => {
  it.each([["10,10", "10", 24 / 309], ["8,8", "10", 24 / 309], ["8,8", "A", 96 / 309]])("%s v %s", (pair, up, blackjack) => {
    const noDouble = { doubleAfterSplit: false };
    const peek = oddsFor(pair, up, { ...S17_PEEK, ...noDouble }).split;
    expect(oddsFor(pair, up, { ...ENHC, ...noDouble }).split).toBeCloseTo((1 - blackjack) * peek - 2 * blackjack, 10);
  });
});

describe("dealer bust against the published dealer odds", () => {
  // [up, 6 decks S17, 1 deck H17]
  const AFTER_PEEK = [["A", 0.167033, 0.204574], ["2", 0.353504, 0.356345], ["3", 0.374194, 0.378075], ["4", 0.395805, 0.405796], ["5", 0.418406, 0.429961], ["6", 0.422842, 0.437756], ["7", 0.261936, 0.259854], ["8", 0.243693, 0.238627], ["9", 0.229242, 0.233442], ["10", 0.230239, 0.232499]];
  const BEFORE_PEEK = [["A", 0.115473, 0.140394], ["6", 0.422842, 0.437756], ["10", 0.212471, 0.214264]];
  const onlyUp = (rules, up) => composition(rules.deckCount, [V(up)]);

  it.each(AFTER_PEEK)("after the peek, %s up", (up, sixDeck, oneDeck) => {
    for (const [rules, want] of [[S17_PEEK, sixDeck], [H17_1D, oneDeck]]) {
      const { dealerBust } = handOdds({ cards: [card(10), card(7)] }, card(V(up)), onlyUp(rules, up), rules);
      expect(dealerBust).toBeCloseTo(want, 4);
    }
  });

  it.each(BEFORE_PEEK)("before the peek (offers, and ENHC), %s up", (up, sixDeck, oneDeck) => {
    for (const [rules, want] of [[S17_PEEK, sixDeck], [H17_1D, oneDeck]]) {
      expect(offerOdds(card(V(up)), onlyUp(rules, up), rules).dealerBust).toBeCloseTo(want, 4);
      const noHole = { ...rules, dealerHoleBehaviour: "drawAfter" };
      expect(handOdds({ cards: [card(10), card(7)] }, card(V(up)), onlyUp(rules, up), noHole).dealerBust).toBeCloseTo(want, 4);
    }
  });
});

describe("insurance, even money, surrender", () => {
  // The published chance of a dealer blackjack with an ace up (European page, BJ column). Insurance is half the bet paid 2:1.
  it.each([[6, 0.308682], [1, 0.313726]])("insurance with %i decks, only the ace gone", (deckCount, blackjack) => {
    const counts = composition(deckCount, [11]);
    const want = (3 * blackjack - 1) / 2;
    expect(offerOdds(card(11), counts, S17_PEEK).insurance).toBeCloseTo(want, 5);
    expect(handOdds({ cards: [card(10), card(7)] }, card(11), counts, S17_PEEK).insurance).toBeCloseTo(want, 5);
  });

  it("counts the cards on show: a ten-rich shoe makes insurance pay", () => {
    expect(offerOdds(card(11), [0, 0, 0, 0, 0, 0, 0, 0, 30, 20], S17_PEEK).insurance).toBeCloseTo(0.4, 10); // 3/5 tens: +0.4
    expect(offerOdds(card(11), [0, 0, 0, 0, 40, 0, 0, 0, 0, 10], S17_PEEK).insurance).toBeCloseTo(-0.5, 10); // none
  });

  it("is offered to the hand only with an ace up, and even money only to a blackjack", () => {
    const counts = composition(6, []);
    expect(handOdds({ cards: [card(10), card(7)] }, card(10), counts, S17_PEEK)).not.toHaveProperty("insurance");
    expect(handOdds({ cards: [card(10), card(7)] }, card(11), counts, S17_PEEK)).not.toHaveProperty("evenMoney");
    expect(handOdds({ cards: [card(10), card(11)] }, card(11), counts, S17_PEEK).evenMoney).toBe(1);
    expect(offerOdds(card(10), counts, S17_PEEK)).toEqual({ dealerBust: expect.any(Number) });
  });

  it.each([["3:2", 1.5], ["6:5", 1.2]])("declining even money is worth the %s blackjack when the dealer has none", (blackjackPayout, pays) => {
    const counts = composition(6, [11, 10, 11]); // the blackjack and the dealer's ace: 95 tens of 309
    const odds = offerOdds(card(11), counts, { ...S17_PEEK, blackjackPayout });
    expect(odds.declineEvenMoney).toBeCloseTo((1 - 95 / 309) * pays, 10);
    expect(odds.evenMoney).toBe(1);
  });

  it("surrender is half the bet; late with no peek also loses the rest to a dealer blackjack", () => {
    const late = { ...S17_PEEK, surrender: "late" };
    expect(oddsFor("10,6", "10", late).surrender).toBe(-0.5);
    expect(oddsFor("10,6", "A", late).surrender).toBe(-0.5);
    const noHole = { ...ENHC, surrender: "late" };
    expect(oddsFor("10,6", "10", noHole).surrender).toBeCloseTo(-0.5 - 24 / 309 / 2, 10); // 24 aces of 309
    expect(oddsFor("10,6", "A", noHole).surrender).toBeCloseTo(-0.5 - 95 / 309 / 2, 10); // 95 tens
    expect(oddsFor("10,6", "9", noHole).surrender).toBe(-0.5);
    expect(oddsFor("10,6", "10", { ...ENHC, surrender: "early" }).surrender).toBe(-0.5);
    expect(oddsFor("10,6", "10", { ...S17_PEEK, surrender: "early" })).not.toHaveProperty("surrender"); // offered before the peek, not a move
  });
});

// Original bets only: a dealer blackjack gives back what was added. A doubled 11 never busts, so it differs from "all" by exactly the chance.
describe("ENHC, original bets only", () => {
  const original = { ...ENHC, noHoleCardLoss: "original" };
  it("a double loses one stake, not two, to a blackjack", () => {
    const all = oddsFor("6,5", "10", ENHC);
    const only = oddsFor("6,5", "10", original);
    expect(only.double - all.double).toBeCloseTo(24 / 309, 10);
    expect(only.hit).toBeCloseTo(all.hit, 10);
    expect(only.stand).toBeCloseTo(all.stand, 10);
  });

  it("split aces lose one stake, not two", () => {
    expect(oddsFor("A,A", "10", original).split - oddsFor("A,A", "10", ENHC).split).toBeCloseTo(22 / 309, 10); // 22 aces left
  });

  it("no peek loses the same as ENHC", () => {
    expect(oddsFor("10,6", "10", { ...ENHC, dealerHoleBehaviour: "drawEarly_NoCheck" }).stand).toBeCloseTo(-0.576608, 5);
  });
});

// No published table has triple down. An independent brute force: pick the dealer's unseen card first (a peek rules out the one that
// makes a blackjack), then deal the player's cards and the dealer's from what is left, card by card. It is held to the published stand and
// double first, so it is not this code's own method checking itself.
function bruteForce(hand, up, rules, draws) {
  const counts = composition(rules.deckCount, [...hand.map(V), V(up)]);
  const value = (i) => i + 2;
  const best = (hard, ace) => (ace && hard <= 11 ? hard + 10 : hard);
  const left = () => counts.reduce((sum, c) => sum + c, 0);
  const each = (fn) => {
    const n = left();
    let sum = 0;
    for (let i = 0; i < 10; i++) {
      if (!counts[i]) continue;
      const p = counts[i] / n;
      counts[i] -= 1;
      sum += p * fn(value(i));
      counts[i] += 1;
    }
    return sum;
  };
  const dealer = (hard, ace, cards, total, stake) => {
    const d = best(hard, ace);
    const soft = ace && hard <= 11;
    if (cards >= 2 && (d > 17 || (d === 17 && !(soft && rules.dealerHitsSoft17)))) {
      if (cards === 2 && d === 21) return -stake;
      return d > 21 || total > d ? stake : total === d ? 0 : -stake;
    }
    return each((v) => dealer(hard + (v === 11 ? 1 : v), ace || v === 11, cards + 1, total, stake));
  };
  let sum = 0;
  let weight = 0;
  const upValue = V(up);
  const n = left();
  for (let i = 0; i < 10; i++) {
    const hole = value(i);
    if (!counts[i] || upValue + hole === 21) continue; // peeked: no blackjack
    const w = counts[i] / n;
    counts[i] -= 1;
    const player = (hard, ace, more) => {
      if (hard > 21) return -(draws + 1); // bust: every stake is lost
      if (more === 0) return dealer((upValue === 11 ? 1 : upValue) + (hole === 11 ? 1 : hole), upValue === 11 || hole === 11, 2, best(hard, ace), draws + 1);
      return each((v) => player(hard + (v === 11 ? 1 : v), ace || v === 11, more - 1));
    };
    const start = hand.map(V).reduce((h, v) => h + (v === 11 ? 1 : v), 0);
    sum += w * (draws === 0
      ? dealer((upValue === 11 ? 1 : upValue) + (hole === 11 ? 1 : hole), upValue === 11 || hole === 11, 2, best(start, hand.includes("A")), 1)
      : player(start, hand.includes("A"), draws));
    weight += w;
    counts[i] += 1;
  }
  return sum / weight;
}

describe("triple down against a brute force", () => {
  it.each([["6,5", "6", S17_PEEK], ["6,4", "10", S17_PEEK], ["7,2", "3", H17_1D]])("%s v %s", (pair, up, rules) => {
    const hand = pair.split(",");
    const odds = oddsFor(pair, up, { ...rules, tripleDown: true });
    expect(odds.double).toBeCloseTo(bruteForce(hand, up, rules, 1), 8);
    expect(odds.triple).toBeCloseTo(bruteForce(hand, up, rules, 2), 8);
  });

  it("the brute force agrees with the published double", () => {
    expect(Math.abs(bruteForce(["6", "4"], "10", S17_PEEK, 1) - -0.005603)).toBeLessThan(TOLERANCE);
    expect(Math.abs(bruteForce(["6", "5"], "6", S17_PEEK, 0) - -0.150826)).toBeLessThan(TOLERANCE);
  });

  it("is only a move when the setting is on, and a bust on the first card loses all three", () => {
    expect(oddsFor("6,5", "6", S17_PEEK)).not.toHaveProperty("triple");
    const tens = [0, 0, 0, 0, 0, 0, 0, 0, 200, 0];
    const odds = handOdds({ cards: [card(2), card(10)] }, card(10), tens, { ...S17_PEEK, tripleDown: true }); // 12, only tens to come
    expect(odds.triple).toBe(-3);
    expect(odds.double).toBe(-2);
    expect(odds.stand).toBe(-1);
  });

  it("every preset gives a figure for each of its legal moves", () => {
    for (const preset of Object.values(RULE_PRESETS)) {
      const odds = oddsFor("5,5", "6", { ...base, ...preset });
      expect(odds).toEqual(expect.objectContaining({ stand: expect.any(Number), hit: expect.any(Number), double: expect.any(Number), split: expect.any(Number) }));
    }
  });
});

// Rules with no published figure here, each worked out by hand from a shoe made to measure.
describe("rules worked out by hand", () => {
  const only = (value, n = 200) => Array.from({ length: 10 }, (_, i) => (i === value - 2 ? n : 0));

  it("a split blackjack pays the table's blackjack only with blackJackOnSplit, else counts as 21", () => {
    const tens = only(10); // each split ace gets a ten; a 10 up makes 20
    const aces = { cards: [card(11), card(11)] };
    const split = (rules) => handOdds(aces, card(10), tens, { ...S17_PEEK, ...rules }).split;
    expect(split({ blackJackOnSplit: true })).toBeCloseTo(3, 10);
    expect(split({ blackJackOnSplit: true, blackjackPayout: "6:5" })).toBeCloseTo(2.4, 10);
    expect(split({ blackJackOnSplit: false })).toBeCloseTo(2, 10);
  });

  it("with dealerDrawsOnceOn21 a 21 loses only to a dealer blackjack (no hole card only)", () => {
    const hand = { cards: [card(5), card(6), card(10)] };
    const counts = composition(6, [5, 6, 10, 10]); // 24 aces of 308
    const stand = (rules) => handOdds(hand, card(10), counts, { ...ENHC, ...rules }).stand;
    expect(stand({ dealerDrawsOnceOn21: true })).toBeCloseTo(1 - 2 * (24 / 308), 10);
    expect(stand({ dealerDrawsOnceOn21: true, noHoleCardLoss: "original" })).toBeCloseTo(1 - 2 * (24 / 308), 10);
    expect(stand({ dealerDrawsOnceOn21: false })).toBeLessThan(1 - 2 * (24 / 308)); // a dealer 21 pushes
    expect(handOdds(hand, card(10), counts, { ...S17_PEEK, dealerDrawsOnceOn21: true }).stand).toBe(handOdds(hand, card(10), counts, S17_PEEK).stand);
  });

  it("split aces have no Hit unless hitSplitAces", () => {
    const hand = { cards: [card(11), card(11)], isSplit: true, baseStake: 0 };
    const rules = { ...S17_PEEK, resplitAces: true };
    expect(handOdds(hand, card(6), composition(6, [11, 11, 6]), rules)).not.toHaveProperty("hit");
    expect(handOdds(hand, card(6), composition(6, [11, 11, 6]), { ...rules, hitSplitAces: true })).toHaveProperty("hit");
  });

  it("splitting a split-off hand again stakes nothing of the first bet: original-only ENHC gives it all back", () => {
    const rules = { ...ENHC, noHoleCardLoss: "original", doubleAfterSplit: false };
    const counts = composition(6, [11, 11, 10]);
    const first = handOdds({ cards: [card(11), card(11)] }, card(10), counts, { ...rules, resplitAces: true }).split;
    const again = handOdds({ cards: [card(11), card(11)], isSplit: true, baseStake: 0 }, card(10), counts, { ...rules, resplitAces: true }).split;
    expect(again - first).toBeCloseTo(22 / 309, 10); // 22 aces left: the one stake a blackjack still took from the first split
  });

  // Only the first hand's stake is lost to a dealer blackjack, so the second is played more carefully (it stands where the first hits) and wins
  // less often. One stake each is what "all" plays for on a pair of tens, which is never doubled.
  it("a split's chance of winning is that of both its hands, not of the first alone (original-only ENHC, #238)", () => {
    const win = (rules, extra) => handOdds({ cards: [card(10), card(10)], ...extra }, card(11), composition(6, [10, 10, 11]), { ...ENHC, ...rules }).win.split;
    const first = win({ noHoleCardLoss: "all" });
    const second = win({ noHoleCardLoss: "original" }, { baseStake: 0 });
    expect(first - second).toBeGreaterThan(0.005);
    expect(win({ noHoleCardLoss: "original" })).toBeCloseTo((first + second) / 2, 10);
  });

  it("tops a shoe that is nearly out up with a fresh one", () => {
    const few = [0, 0, 0, 0, 0, 0, 0, 0, 5, 0];
    const topped = composition(1, []).map((n, i) => n + few[i]);
    const hand = { cards: [card(10), card(6)] };
    expect(handOdds(hand, card(9), few, H17_1D).stand).toBeCloseTo(handOdds(hand, card(9), topped, H17_1D).stand, 10);
  });
});
