// Published basic strategy as chart letters, per rule preset and deck count (1, 2, or 6 for more): what strategyChart.test.js and the judge hold the app to.
// Imports nothing: it must not lean on the code it checks.
// Typed from the Wizard of Odds chart images, never from charts.js (read 2026-12-18), under https://wizardofodds.com/blackjack/images/ :
//   bj_1d_s17 / bj_1d_h17 / bj_2d_s17 / bj_2d_h17 / bj_4d_s17 / bj_4d_h17 .gif (on /games/blackjack/strategy/1-deck/, 2-decks/, 4-decks/)
//   bj_euro.gif (/games/blackjack/strategy/european/: 6 decks, S17, double 9-11, DAS, no hole card, all bets lost)
// Cross-checked against the calculator, https://wizardofodds.com/games/blackjack/strategy/calculator/
// Early surrender (Singapore): https://wizardofodds.com/games/blackjack/surrender/
// Europe at 1 and 2 decks against a ten or an ace has no chart image: those cells are the calculator's no-hole-card columns, and a second
// source agrees, Ken Smith's BlackjackInfo engine ("No peek", S17, DAS; numdecks=1 and numdecks=2):
// https://www.blackjackinfo.com/blackjack-basic-strategy-engine/?numdecks=1&soft17=s17&dbl=9-11&das=yes&surr=ns&peek=no
// (its label reads "double any 2"; it doubles nothing against a ten or an ace, so that changes no cell).
// Chart letters: H hit, S stand, D double else hit, d double else stand, P split, p split if double after split else hit,
// y same else double, z same else stand, R surrender else hit, r surrender else stand, q surrender else split,
// Q surrender only without double after split, else split.
export const HANDS = ["5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16", "17", "18", "19",
  "A2", "A3", "A4", "A5", "A6", "A7", "A8", "A9", "22", "33", "44", "55", "66", "77", "88", "99", "TT", "AA"];
export const UPS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "ace"];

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

export const chartFor = {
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
export const LEGEND = {
  H: () => "H", S: () => "S", P: () => "P", p: () => "P", y: () => "P", z: () => "P", Q: () => "P",
  D: (can) => (can.double ? "D" : "H"),
  d: (can) => (can.double ? "D" : "S"),
  R: (can) => (can.surrender ? "R" : "H"),
  r: (can) => (can.surrender ? "R" : "S"),
  q: (can) => (can.surrender ? "R" : "P"),
};
