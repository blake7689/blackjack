// The effective move of every two-card hand against published basic strategy, per rule preset and deck count (#3, criterion 1).
// Typed from the Wizard of Odds chart images, never from charts.js (read 2026-12-18), under https://wizardofodds.com/blackjack/images/ :
//   bj_1d_s17 / bj_1d_h17 / bj_2d_s17 / bj_2d_h17 / bj_4d_s17 / bj_4d_h17 .gif (on /games/blackjack/strategy/1-deck/, 2-decks/, 4-decks/)
//   bj_euro.gif (/games/blackjack/strategy/european/: 6 decks, S17, double 9-11, DAS, no hole card, all bets lost)
// Cross-checked against the calculator, https://wizardofodds.com/games/blackjack/strategy/calculator/
// Early surrender (Singapore): https://wizardofodds.com/games/blackjack/surrender/
// NOT covered by a second source: Europe at 1 and 2 decks against a ten or an ace (there is no chart image; those cells are the
// calculator's no-hole-card columns only).
// Chart letters: H hit, S stand, D double else hit, d double else stand, P split, p split if double after split else hit,
// y same else double, z same else stand, R surrender else hit, r surrender else stand, q surrender else split,
// Q surrender only without double after split, else split.
import { describe, it, expect } from "vitest";
import { handActions } from "../blackjackLogic";
import { RULE_PRESETS } from "../rulePresets";
import { recommend, STRATEGIES } from "../strategy/recommend";
import { initialGameState } from "../gameReducer";

const HANDS = ["5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16", "17", "18", "19",
  "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9", "22", "33", "44", "55", "66", "77", "88", "99", "TT", "AA"];
const UPS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "ace"];

//            up: 23456789TA
const rows = (list) => Object.fromEntries(HANDS.map((h, i) => [h, list[i]]));

const S17 = {
  1: rows([
    "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "HHHDDHHHHH", "DDDDDHHHHH", "DDDDDDDDHH", "DDDDDDDDDD", // 5-11
    "HHSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHRR", "SSSSSSSSSS", "SSSSSSSSSS", "SSSSSSSSSS", // 12-19
    "HHDDDHHHHH", "HHDDDHHHHH", "HHDDDHHHHH", "HHDDDHHHHH", "DDDDDHHHHH", "SddddSSHHS", "SSSSdSSSSS", "SSSSSSSSSS", // soft
    "pPPPPPHHHH", "ppPPPPpHHH", "HHpyyHHHHH", "DDDDDDDDHH", "PPPPPpHHHH", "PPPPPPpHrH", "PPPPPPPPPP", "PPPPPSPPSS", "SSSSSSSSSS", "PPPPPPPPPP",
  ]),
  2: rows([
    "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "DDDDDHHHHH", "DDDDDDDDHH", "DDDDDDDDDD",
    "HHSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHRH", "SSSSSHHHRR", "SSSSSSSSSS", "SSSSSSSSSS", "SSSSSSSSSS",
    "HHHDDHHHHH", "HHHDDHHHHH", "HHDDDHHHHH", "HHDDDHHHHH", "HDDDDHHHHH", "SddddSSHHH", "SSSSSSSSSS", "SSSSSSSSSS",
    "ppPPPPHHHH", "ppPPPPHHHH", "HHHppHHHHH", "DDDDDDDDHH", "PPPPPpHHHH", "PPPPPPpHHH", "PPPPPPPPPP", "PPPPPSPPSS", "SSSSSSSSSS", "PPPPPPPPPP",
  ]),
  6: rows([
    "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "HDDDDHHHHH", "DDDDDDDDHH", "DDDDDDDDDH",
    "HHSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHRH", "SSSSSHHRRR", "SSSSSSSSSS", "SSSSSSSSSS", "SSSSSSSSSS",
    "HHHDDHHHHH", "HHHDDHHHHH", "HHDDDHHHHH", "HHDDDHHHHH", "HDDDDHHHHH", "SddddSSHHH", "SSSSSSSSSS", "SSSSSSSSSS",
    "ppPPPPHHHH", "ppPPPPHHHH", "HHHppHHHHH", "DDDDDDDDHH", "pPPPPHHHHH", "PPPPPPHHHH", "PPPPPPPPPP", "PPPPPSPPSS", "SSSSSSSSSS", "PPPPPPPPPP",
  ]),
};

const H17 = {
  1: rows([
    "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "HHHDDHHHHH", "DDDDDHHHHH", "DDDDDDDDHH", "DDDDDDDDDD",
    "HHSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHHR", "SSSSSHHHRR", "SSSSSSSSSr", "SSSSSSSSSS", "SSSSSSSSSS",
    "HHDDDHHHHH", "HHDDDHHHHH", "HHDDDHHHHH", "HHDDDHHHHH", "DDDDDHHHHH", "SddddSSHHH", "SSSSdSSSSS", "SSSSSSSSSS",
    "pPPPPPHHHH", "ppPPPPpHHH", "HHpyyHHHHH", "DDDDDDDDHH", "PPPPPpHHHH", "PPPPPPpHrR", "PPPPPPPPPP", "PPPPPSPPSz", "SSSSSSSSSS", "PPPPPPPPPP",
  ]),
  2: rows([
    "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "DDDDDHHHHH", "DDDDDDDDHH", "DDDDDDDDDD",
    "HHSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHRR", "SSSSSHHHRR", "SSSSSSSSSr", "SSSSSSSSSS", "SSSSSSSSSS",
    "HHHDDHHHHH", "HHDDDHHHHH", "HHDDDHHHHH", "HHDDDHHHHH", "HDDDDHHHHH", "dddddSSHHH", "SSSSdSSSSS", "SSSSSSSSSS",
    "ppPPPPHHHH", "ppPPPPHHHH", "HHHppHHHHH", "DDDDDDDDHH", "PPPPPpHHHH", "PPPPPPpHHH", "PPPPPPPPPQ", "PPPPPSPPSS", "SSSSSSSSSS", "PPPPPPPPPP",
  ]),
  6: rows([
    "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "HDDDDHHHHH", "DDDDDDDDHH", "DDDDDDDDDD",
    "HHSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHRR", "SSSSSHHRRR", "SSSSSSSSSr", "SSSSSSSSSS", "SSSSSSSSSS",
    "HHHDDHHHHH", "HHHDDHHHHH", "HHDDDHHHHH", "HHDDDHHHHH", "HDDDDHHHHH", "dddddSSHHH", "SSSSdSSSSS", "SSSSSSSSSS",
    "ppPPPPHHHH", "ppPPPPHHHH", "HHHppHHHHH", "DDDDDDDDHH", "pPPPPHHHHH", "PPPPPPHHHH", "PPPPPPPPPq", "PPPPPSPPSS", "SSSSSSSSSS", "PPPPPPPPPP",
  ]),
};

const EUROPE_6 = rows([
  "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "HDDDDHHHHH", "DDDDDDDDHH", "DDDDDDDDHH",
  "HHSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHHH", "SSSSSHHHHH", "SSSSSSSSSS", "SSSSSSSSSS", "SSSSSSSSSS",
  "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "HHHHHHHHHH", "SSSSSSSHHH", "SSSSSSSSSS", "SSSSSSSSSS",
  "PPPPPPHHHH", "PPPPPPHHHH", "HHHPPHHHHH", "DDDDDDDDHH", "PPPPPHHHHH", "PPPPPPHHHH", "PPPPPPPPHH", "PPPPPSPPSS", "SSSSSSSSSS", "PPPPPPPPPH",
]);

// Europe at 1 and 2 decks: the S17 chart against 2-9; against a ten and an ace these hands differ with no hole card (calculator only).
const NO_HOLE = {
  1: { 11: "HH", 77: "SH", 88: "HH", AA: "PH" }, // the single-deck calculator stands 7,7 against a ten
  2: { 11: "HH", 77: "HH", 88: "HH", AA: "PH" },
};
const europe = (decks) => (decks === 6 ? EUROPE_6
  : Object.fromEntries(HANDS.map((h) => [h, NO_HOLE[decks][h] ? S17[decks][h].slice(0, 8) + NO_HOLE[decks][h] : S17[decks][h]])));

// Early surrender against a ten: hard 14-16 and pairs of 7s and 8s, except (with double after split) 8,8 in single deck. Single deck
// also excepts 10+4 and 9+5: together two thirds of the two-card 14s, so by total (the chart's kind) single-deck 14 is not a surrender.
const EARLY_TEN = { 1: ["15", "16", "77"], 2: ["14", "15", "16", "77", "88"], 6: ["14", "15", "16", "77", "88"] };

const chartFor = {
  Vegas: (decks) => H17[decks],
  "Atlantic City": (decks) => S17[decks],
  Europe: europe,
  Australia: (decks) => S17[decks],
  // No surrender against an ace; against a ten the early surrender list replaces the chart's late surrender cells.
  Singapore: (decks) => Object.fromEntries(HANDS.map((h) => {
    const row = S17[decks][h];
    return [h, EARLY_TEN[decks].includes(h) ? row.slice(0, 8) + "R" + row[9] : row];
  })),
};

// The chart legend applied to what the table allows. All five presets allow double after split.
const LEGEND = {
  H: () => "H", S: () => "S", P: () => "P", p: () => "P", y: () => "P", z: () => "P", Q: () => "P",
  D: (can) => (can.double ? "D" : "H"),
  d: (can) => (can.double ? "D" : "S"),
  R: (can) => (can.surrender ? "R" : "H"),
  r: (can) => (can.surrender ? "R" : "S"),
  q: (can) => (can.surrender ? "R" : "P"),
};
const LETTER = { hit: "H", stand: "S", double: "D", split: "P", surrender: "R" };

const card = (rank) => ({ rank, value: rank === "ace" ? 11 : Number(rank) || 10 });
const COMPOSITION = { 5: "2 3", 6: "2 4", 7: "3 4", 8: "3 5", 9: "4 5", 10: "4 6", 11: "5 6", 12: "10 2", 13: "10 3",
  14: "10 4", 15: "10 5", 16: "10 6", 17: "10 7", 18: "10 8", 19: "10 9" };
const ranksOf = (hand) => {
  if (COMPOSITION[hand]) return COMPOSITION[hand].split(" ");
  return [...hand].map((c) => ({ A: "ace", T: "10" })[c] ?? c);
};

describe("built-in chart equals published basic strategy", () => {
  const cases = Object.keys(RULE_PRESETS).flatMap((preset) => [1, 2, 6].map((decks) => [preset, decks]));

  it.each(cases)("%s, %i deck(s)", (preset, decks) => {
    const settings = { ...initialGameState.settings, ...RULE_PRESETS[preset], deckCount: decks };
    const chart = chartFor[preset](decks);
    const expected = {};
    const actual = {};
    for (const name of HANDS) {
      const hand = { cards: ranksOf(name).map(card), bet: 10 };
      expected[name] = "";
      actual[name] = "";
      UPS.forEach((up, i) => {
        const dealer = { cards: [card(up)] };
        const can = handActions(hand, dealer, 1, Infinity, settings);
        expected[name] += LEGEND[chart[name][i]](can);
        actual[name] += LETTER[recommend(hand, card(up), can, STRATEGIES.basic, 0, settings).action];
      });
    }
    expect(actual).toEqual(expected);
  });
});
