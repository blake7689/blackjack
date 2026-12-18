// The built-in basic strategy chart (#3): published tables as strings, plus the rule transforms on top.
// A chart is 340 letters: rows hard 5-20, soft 13-20, pairs 2-10 then A; in each row the dealer's up card 2-10 then A.
// H hit, S stand, D double else hit, d double else stand, P split, p split if double after split else hit, R surrender else hit,
// r surrender else stand, q surrender else split. Hard and soft 21 always stand.
import { DealerHoleOptions } from "../constants/dealerHoleOptions";
import { NoHoleCardLoss, SurrenderOptions } from "../constants/ruleOptions";

// Source: the Wizard of Odds blackjack strategy calculator, https://wizardofodds.com/games/blackjack/strategy/calculator/
// One line per row, six blocks per line in the calculator's tables' order: H17_0 S17_0 H17_1 S17_1 H17_2 S17_2
// (dealer hits / stands on soft 17; 0 = 1 deck, 1 = 2 decks, 2 = 4 or more, used here from 3 decks).
// 12 letters per block: dealer 2-9, ten, ace with a peek, then ten, ace with no hole card (its ET and EA columns).
// Letters are its codes: H=H S=S P=P D=DH d=DS R=RH r=RS q=RP p=QH j=QD k=QS.
const ROWS = [
  "HHHHHHHHHHHR HHHHHHHHHHHR HHHHHHHHHHHR HHHHHHHHHHHR HHHHHHHHHHHR HHHHHHHHHHHR", // hard 5
  "HHHHHHHHHHHR HHHHHHHHHHHR HHHHHHHHHHHR HHHHHHHHHHHR HHHHHHHHHHHR HHHHHHHHHHHR", // hard 6
  "HHHHHHHHHHHR HHHHHHHHHHHR HHHHHHHHHHHR HHHHHHHHHHHR HHHHHHHHHHHR HHHHHHHHHHHR", // hard 7
  "HHHDDHHHHHHH HHHDDHHHHHHH HHHHHHHHHHHH HHHHHHHHHHHH HHHHHHHHHHHH HHHHHHHHHHHH", // hard 8
  "DDDDDHHHHHHH DDDDDHHHHHHH DDDDDHHHHHHH DDDDDHHHHHHH HDDDDHHHHHHH HDDDDHHHHHHH", // hard 9
  "DDDDDDDDHHHH DDDDDDDDHHHH DDDDDDDDHHHH DDDDDDDDHHHH DDDDDDDDHHHH DDDDDDDDHHHH", // hard 10
  "DDDDDDDDDDHH DDDDDDDDDDHH DDDDDDDDDDHH DDDDDDDDDDHH DDDDDDDDDDHH DDDDDDDDDHHH", // hard 11
  "HHSSSHHHHHHR HHSSSHHHHHHR HHSSSHHHHHHR HHSSSHHHHHHR HHSSSHHHHHHR HHSSSHHHHHHR", // hard 12
  "SSSSSHHHHHHR SSSSSHHHHHHR SSSSSHHHHHHR SSSSSHHHHHHR SSSSSHHHHHHR SSSSSHHHHHHR", // hard 13
  "SSSSSHHHHHRR SSSSSHHHHHRR SSSSSHHHHHRR SSSSSHHHHHRR SSSSSHHHHHRR SSSSSHHHHHRR", // hard 14
  "SSSSSHHHHRRR SSSSSHHHHHRR SSSSSHHHRRRR SSSSSHHHRHRR SSSSSHHHRRRR SSSSSHHHRHRR", // hard 15
  "SSSSSHHHRRRR SSSSSHHHRRRR SSSSSHHHRRRR SSSSSHHHRRRR SSSSSHHRRRRR SSSSSHHRRRRR", // hard 16
  "SSSSSSSSSrSr SSSSSSSSSSSr SSSSSSSSSrSr SSSSSSSSSSSr SSSSSSSSSrSr SSSSSSSSSSSr", // hard 17
  "SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS", // hard 18
  "SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS", // hard 19
  "SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS", // hard 20
  "HHDDDHHHHHHH HHDDDHHHHHHH HHHDDHHHHHHH HHHDDHHHHHHH HHHDDHHHHHHH HHHDDHHHHHHH", // soft 13
  "HHDDDHHHHHHH HHDDDHHHHHHH HHDDDHHHHHHH HHHDDHHHHHHH HHHDDHHHHHHH HHHDDHHHHHHH", // soft 14
  "HHDDDHHHHHHH HHDDDHHHHHHH HHDDDHHHHHHH HHDDDHHHHHHH HHDDDHHHHHHH HHDDDHHHHHHH", // soft 15
  "HHDDDHHHHHHH HHDDDHHHHHHH HHDDDHHHHHHH HHDDDHHHHHHH HHDDDHHHHHHH HHDDDHHHHHHH", // soft 16
  "DDDDDHHHHHHH DDDDDHHHHHHH HDDDDHHHHHHH HDDDDHHHHHHH HDDDDHHHHHHH HDDDDHHHHHHH", // soft 17
  "SddddSSHHHHH SddddSSHHSHS dddddSSHHHHH SddddSSHHHHH dddddSSHHHHH SddddSSHHHHH", // soft 18
  "SSSSdSSSSSSS SSSSdSSSSSSS SSSSdSSSSSSS SSSSSSSSSSSS SSSSdSSSSSSS SSSSSSSSSSSS", // soft 19
  "SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS", // soft 20
  "pPPPPPHHHHHR pPPPPPHHHHHH ppPPPPHHHHHR ppPPPPHHHHHH ppPPPPHHHHHR ppPPPPHHHHHH", // 2,2
  "ppPPPPpHHHHR ppPPPPpHHHHR ppPPPPHHHHHR ppPPPPHHHHHR ppPPPPHHHHHR ppPPPPHHHHHR", // 3,3
  "HHpjjHHHHHHH HHpjjHHHHHHH HHHppHHHHHHH HHHppHHHHHHH HHHppHHHHHHH HHHppHHHHHHH", // 4,4
  "DDDDDDDDHHHH DDDDDDDDHHHH DDDDDDDDHHHH DDDDDDDDHHHH DDDDDDDDHHHH DDDDDDDDHHHH", // 5,5
  "PPPPPpHHHHHR PPPPPpHHHHHR PPPPPpHHHHHR PPPPPpHHHHHR pPPPPHHHHHHR pPPPPHHHHHHR", // 6,6
  "PPPPPPpHrRrR PPPPPPpHrHrR PPPPPPpHHHRR PPPPPPpHHHRR PPPPPPHHHHRR PPPPPPHHHHRR", // 7,7
  "PPPPPPPPPPRR PPPPPPPPPPRR PPPPPPPPPqRR PPPPPPPPPPRR PPPPPPPPPqRR PPPPPPPPPPRR", // 8,8
  "PPPPPSPPSkSS PPPPPSPPSSSS PPPPPSPPSSSS PPPPPSPPSSSS PPPPPSPPSSSS PPPPPSPPSSSS", // 9,9
  "SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS SSSSSSSSSSSS", // 10,10
  "PPPPPPPPPPPH PPPPPPPPPPPH PPPPPPPPPPPH PPPPPPPPPPPH PPPPPPPPPPPH PPPPPPPPPPPH", // A,A
];

const HARD_14 = 9; // row numbers: hard total - 5, soft total + 3, pair card + 22
const HARD_16 = 11;
const PAIR_2 = 24;
const PAIR_8 = 30;

// Early surrender against a ten or an ace (https://wizardofodds.com/games/blackjack/surrender/), as row numbers. Its composition-dependent
// exceptions don't fit a chart by totals and are left out.
const EARLY_TEN = [9, 10, 11, 29, PAIR_8]; // hard 14-16, pairs of 7 and 8
const EARLY_ACE = [0, 1, 2, 7, 8, 9, 10, 11, 12, 25, 28, 29, PAIR_8]; // hard 5-7 and 12-17, pairs of 3, 6, 7, 8 (and 2 with H17)

const NO_SURRENDER = { R: "H", r: "S", q: "P" };
const OR_SURRENDER = { H: "R", S: "r", P: "q" };

// A dealer blackjack takes added stakes only with no peek and noHoleCardLoss "all"; only then does a missing peek change the play.
export const blackjackTakesAll = ({ dealerHoleBehaviour, noHoleCardLoss }) => dealerHoleBehaviour !== DealerHoleOptions.US_PEEK && noHoleCardLoss === NoHoleCardLoss.ALL;

export function basicChart(settings) {
  const { deckCount, dealerHitsSoft17, doubleAfterSplit, surrender } = settings;
  const table = 2 * Math.min(deckCount, 3) - 2 + (dealerHitsSoft17 ? 0 : 1);
  const rows = ROWS.map((line) => line.split(" ")[table]);
  const european = blackjackTakesAll(settings);
  const early = surrender === SurrenderOptions.EARLY || surrender === SurrenderOptions.EARLY_NO_ACE;

  const surrenders = (r, c, move) => {
    if (early && c >= 8) {
      // One deck with double after split: a peek game splits eights against a ten instead.
      if (c === 8 && r === PAIR_8 && deckCount === 1 && doubleAfterSplit && !european) return false;
      // One deck: hit hard 14 against a ten. The surrender page excepts 10+4 and 9+5, two thirds of the two-card 14s, so by total it is
      // no surrender (hit -0.495 against -0.5). The pair of sevens keeps its own row.
      if (c === 8 && r === HARD_14 && deckCount === 1) return false;
      if (c === 8) return EARLY_TEN.includes(r);
      return EARLY_ACE.includes(r) || (r === PAIR_2 && dealerHitsSoft17);
    }
    // Two decks, H17, double after split, peek columns: split eights against an ace. The calculator's table says surrender else split
    // whatever the DAS setting; its 2-deck H17 chart and https://wizardofodds.com/games/blackjack/surrender/ surrender only without DAS.
    if (c === 9 && r === PAIR_8 && deckCount === 2 && dealerHitsSoft17 && doubleAfterSplit && !european) return false;
    // Late (surrender "none" keeps these cells: recommend falls back). Where no hole card means hitting eights, they are a hard 16.
    const from = european && r === PAIR_8 && move === "H" ? HARD_16 : r;
    return rows[from][c] in NO_SURRENDER;
  };

  return rows.map((row, r) => Array.from({ length: 10 }, (_, c) => {
    const cell = row[european && c >= 8 ? c + 2 : c];
    let move = NO_SURRENDER[cell] ?? cell;
    if (move === "j") move = doubleAfterSplit ? "P" : "D";
    if (move === "k") move = doubleAfterSplit ? "P" : "S";
    return surrenders(r, c, move) ? OR_SURRENDER[move] : move;
  }).join("")).join("");
}
