// The player's own count rules (#252 group 5), tested from the data design section 2: the text, the precedence, the editor's working copy,
// and that tips, "why", the post-round line, grading and the simulator all follow them.
import { describe, it, expect } from "vitest";
import { gameReducer, initialGameState, nextAutoAction } from "../gameReducer";
import { RULE_PRESETS } from "../rulePresets";
import { SurrenderOptions, BlackjackPayouts } from "../constants/ruleOptions";
import { DealerHoleOptions } from "../constants/dealerHoleOptions";
import { GamePhases } from "../constants/gamePhases";
import { card, gradeDecision, recommend, recommendOffer, STRATEGIES } from "../strategy/recommend";
import { chartBeats, DEVIATIONS, differsAtH17, inForce, listRules, MAX_CELL_RULES, MAX_RULES, MAX_TEXT, parseRule, rulesFor, ruleText, STANDARD_RULES, surrendersFirst, validRules } from "../strategy/deviations";
import { afterSurrender, changeRules, countRulesAt, draftOf, isCovered, isDirty, noRoom, recordOf, removeRule, ruleProblem, saveRule, unusedRule } from "../strategy/draft";
import { keepDraft, takeDraft } from "../strategy/savedDraft";
import { basicChart } from "../strategy/charts";
import { tipFor } from "../strategy/advice";
import { findMistakes, roundTip } from "../strategy/roundTips";
import { explain } from "../strategy/explain";
import { cleanParams } from "../sim/params";
import { playRun } from "../sim/driver";
import { runSimulation } from "../sim/summary";
import { strategyNote } from "../ruleCatalog";
import { stackedShoe, outOfCards } from "./stackedShoe";
import { COUNT_RULES } from "../../../e2e/fixtures.js"; // the API's pattern as the e2e fake keeps it

const vegas = RULE_PRESETS.Vegas;
const table = (patch) => ({ ...initialGameState.settings, ...vegas, dealerHitsSoft17: false, surrender: SurrenderOptions.LATE, ...patch });
const ALL = { hit: true, stand: true, double: true, split: false, surrender: true };
const NO_SURRENDER = { ...ALL, surrender: false };
const FIRST = { ...ALL, surrender: false, double: false };
const own = (countRules, patch) => ({ id: "11111111-1111-4111-8111-111111111111", name: "Mine", chart: null, deviations: true, betRamp: null, countRules, ...patch });
const hand = (...ranks) => ({ cards: ranks.map(card) });
const up = (rank) => card(rank === "A" ? "ace" : rank);
const move = (ranks, dealer, strategy, tc, legal = NO_SURRENDER, settings = table()) => recommend(hand(...ranks), up(dealer), legal, strategy, tc, settings).action;

const UPS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "A"];
const TOTALS = Array.from({ length: 16 }, (_, i) => i + 5);
// Every chart row as a hand: hard 5-20, soft 13-20, pairs 2-A.
const ROWS = [
  ...TOTALS.map((n) => ({ ranks: [String(Math.min(10, n - 2)), String(n - Math.min(10, n - 2))], pair: false })),
  ...[13, 14, 15, 16, 17, 18, 19, 20].map((n) => ({ ranks: ["ace", String(n - 11)], pair: false })),
  ...["2", "3", "4", "5", "6", "7", "8", "9", "10", "ace"].map((r) => ({ ranks: [r, r], pair: true })),
];

describe("the rule text", () => {
  // The expression the API validates with (BlackJackAPI Dtos/StrategyDtos.cs), copied: both sides must agree on one rule.
  const API = /^(?:(?:h(?:[5-9]|1[0-9]|20)|s(?:1[3-9]|20)|p(?:[2-9]|10|A))v(?:[2-9]|10|A)[gb](?:0|-?(?:[1-9]|1[0-9]|20))[HSDPR][hs]?|insg(?:0|-?(?:[1-9]|1[0-9]|20))I)$/;

  it("reads and writes every move, both directions and insurance", () => {
    for (const [text, rule] of [
      ["h16v10g1S", { cell: "h16v10", index: 1, action: "stand" }],
      ["h13v2b-1H", { cell: "h13v2", index: -1, action: "hit", below: true }],
      ["s18vAg20D", { cell: "s18vA", index: 20, action: "double" }],
      ["p10v6g0P", { cell: "p10v6", index: 0, action: "split" }],
      ["h15v10b-20R", { cell: "h15v10", index: -20, action: "surrender", below: true }],
      ["insg3I", { cell: "insurance", index: 3, action: "insurance" }],
      ["h15vAg2Rh", { cell: "h15vA", index: 2, action: "surrender", table: "h" }],
      ["h11vAb-3Hs", { cell: "h11vA", index: -3, action: "hit", below: true, table: "s" }],
    ]) {
      expect(parseRule(text)).toEqual(rule);
      expect(ruleText(parseRule(text))).toBe(text);
      expect(validRules(text)).toBe(true);
    }
  });

  it("takes exactly what the API takes", () => {
    const good = ["h5v2g1H", "h20vAb-20S", "s13v10g19D", "s20v9b10S", "pAvAg0P", "p2v2g1P", "insg-20I", "insg0I", "h15vAg1Rh", "h16v10g1Ss"];
    const bad = ["h4v2g1S", "h21v2g1S", "s12v2g1S", "s21v2g1S", "p11v2g1P", "h16v1g1S", "h16v11g1S", "h16v10g+1S", "h16v10g-0S", "h16v10g01S",
      "h16v10g21S", "h16v10g-21S", "h16v10x1S", "h16v10g1I", "h16v10g1X", "insb1I", "insg1H", "insurance", "insg3Ih", "insg3Is", "h16v10g1Sx", "h16v10g1Shs", "h16v10g1SH", "h16v10hg1S", " h16v10g1S", "h16v10g1S ", "h16v10g1S,", "h١٦v10g1S"];
    for (const text of good) expect([text, validRules(text), API.test(text)]).toEqual([text, true, true]);
    for (const text of bad) expect([text, validRules(text), API.test(text)]).toEqual([text, false, false]);
  });

  it("holds up to 40 rules, 'none' as an empty string, and fits the API's 500 characters at its longest", () => {
    const longest = Array.from({ length: MAX_RULES }, () => "p10v10b-20P").join(",");
    expect(MAX_RULES).toBe(40);
    expect(validRules(longest)).toBe(true);
    expect(longest.length).toBeLessThanOrEqual(500);
    expect(validRules(`${longest},h16v10g1S`)).toBe(false);
    expect(validRules("")).toBe(true);
    expect(validRules(null)).toBe(false);
    expect(validRules(["h16v10g1S"])).toBe(false);
  });

  it("writes the standard list out as 22 valid rules, insurance included", () => {
    const list = STANDARD_RULES.split(",");
    expect(list).toHaveLength(22);
    expect(DEVIATIONS).toHaveLength(22);
    expect(list).toContain("insg3I");
    expect(validRules(STANDARD_RULES)).toBe(true);
    expect(listRules(null)).toEqual(listRules(STANDARD_RULES));
    expect(listRules("")).toEqual([]);
    expect(listRules("junk,h16v10g1S")).toEqual([{ cell: "h16v10", index: 1, action: "stand" }]);
    expect(rulesFor(null)).toBe(rulesFor(undefined));
    expect(rulesFor(STANDARD_RULES).own).toEqual([]);
  });
});

describe("the standard list written out plays exactly like null", () => {
  const LEGAL = [ALL, NO_SURRENDER, FIRST, { ...FIRST, hit: false }];
  const PRESETS = Object.entries(RULE_PRESETS);

  // everything a recommendation says, as one string (JSON.stringify is several times slower over this many answers)
  const said = ({ action, cell, deviation: d }) => (d ? `${action} ${cell} ${d.cell} ${d.index} ${d.action} ${d.below} ${d.noneBelow} ${d.own} ${d.tc}` : `${action} ${cell}`);

  it.each([
    ...PRESETS.map(([name, rules]) => [name, rules]),
    ["H17", table({ dealerHitsSoft17: true })],
    ["no peek", table({ dealerHoleBehaviour: DealerHoleOptions.US_NO_PEEK })],
    ["early surrender", table({ surrender: SurrenderOptions.EARLY })],
  ])("every cell, count -10 to 10, legal move and offer: %s", (_, rules) => {
    const settings = { ...initialGameState.settings, ...rules };
    const chart = basicChart(settings); // basic strategy's chart, built once
    const standard = own(null, { chart });
    // removing each standard rule and adding it back moves it to the end of the list: still the same play
    let shuffled = STANDARD_RULES;
    for (const rule of STANDARD_RULES.split(",")) shuffled = changeRules(changeRules(shuffled, rule, null), null, rule);
    const written = [own(STANDARD_RULES, { chart }), own(shuffled, { chart })];
    const differences = [];
    for (let tc = -10; tc <= 10; tc++) {
      for (const { ranks, pair } of ROWS) {
        for (const dealer of UPS) {
          for (const legal of LEGAL) {
            const can = { ...legal, split: pair && legal !== FIRST };
            const cards = hand(...ranks);
            const wanted = said(recommend(cards, up(dealer), can, standard, tc, settings));
            for (const strategy of written) {
              const got = said(recommend(cards, up(dealer), can, strategy, tc, settings));
              if (got !== wanted) differences.push({ ranks, dealer, tc, can, wanted, got });
            }
          }
        }
      }
      for (const offer of ["insurance", "evenMoney", "surrender"]) {
        const args = [hand("10", "6"), up("A"), ALL];
        for (const strategy of written) {
          expect(recommendOffer(offer, ...args, strategy, tc, settings)).toEqual(recommendOffer(offer, ...args, standard, tc, settings));
        }
      }
    }
    expect(differences.slice(0, 3)).toEqual([]);
  }, 30_000); // about 100,000 answers a case, slower under coverage
});

describe("precedence: the player's own rule, then a moved standard one, the standard ones, the chart", () => {
  // basic strategy, late surrender: 16 v 10 surrenders, else hits; the standard rule stands from +1.
  it("an own rule wins over the standard one and the chart, from its index on", () => {
    const strategy = own(`${STANDARD_RULES},h16v10g5H`);
    expect(move(["10", "6"], "10", strategy, 0)).toBe("hit");
    expect(move(["10", "6"], "10", strategy, 4)).toBe("stand");
    expect(move(["10", "6"], "10", strategy, 5)).toBe("hit");
  });

  it("an own rule also beats the chart's surrender; the standard ones do not", () => {
    expect(move(["10", "6"], "10", own(null), 9, ALL)).toBe("surrender");
    const strategy = own("h16v10g2H"); // not the standard rule's action, so the player's own
    expect(move(["10", "6"], "10", strategy, 1, ALL)).toBe("surrender");
    expect(move(["10", "6"], "10", strategy, 2, ALL)).toBe("hit");
  });

  it("a 'b' rule holds under its index", () => {
    const strategy = own("h17v7b-2H");
    expect(move(["10", "7"], "7", strategy, -2)).toBe("stand");
    expect(move(["10", "7"], "7", strategy, -3)).toBe("hit");
  });

  it("within a cell: 'g' rules from the highest index down, then 'b' rules from the lowest up; the first that holds and is legal", () => {
    const gs = own("h9v5g2H,h9v5g5S");
    expect([1, 2, 4, 5].map((tc) => move(["5", "4"], "5", gs, tc))).toEqual(["double", "hit", "hit", "stand"]);
    const bs = own("h9v5b0H,h9v5b-3S");
    expect([0, -1, -3, -4].map((tc) => move(["5", "4"], "5", bs, tc))).toEqual(["double", "hit", "hit", "stand"]);
    // both directions hold: the 'g' one first
    expect(move(["5", "4"], "5", own("h9v5b5S,h9v5g0H"), 2)).toBe("hit");
    // the first to hold is not legal: the next, then the chart
    const falls = own("h9v5g5D,h9v5g2S");
    expect(move(["5", "4"], "5", falls, 6, FIRST)).toBe("stand");
    expect(move(["5", "4"], "5", own("h9v5g2D"), 6, FIRST)).toBe("hit");
  });

  it("a moved standard rule stays behind the chart's surrender", () => {
    const strategy = own("h16v10g4S");
    expect(rulesFor("h16v10g4S").own).toEqual([]);
    expect(move(["10", "6"], "10", strategy, 3)).toBe("hit");
    expect(move(["10", "6"], "10", strategy, 4)).toBe("stand");
    expect(move(["10", "6"], "10", strategy, 9, ALL)).toBe("surrender");
  });

  it("a moved rule is no longer switched off by the table's rules; the identical one still is", () => {
    const enhc = table({ surrender: SurrenderOptions.NONE, dealerHoleBehaviour: DealerHoleOptions.EU, noHoleCardLoss: "all" });
    expect(recommend(hand("6", "4"), up("A"), NO_SURRENDER, own(STANDARD_RULES), 9, enhc).deviation).toBeUndefined();
    expect(recommend(hand("6", "4"), up("A"), NO_SURRENDER, own("h10vAg5S"), 9, enhc).action).toBe("stand");
  });

  it("a moved surrender keeps 'none below': under it the chart's late surrender is not made", () => {
    const strategy = own("h15v10g3R");
    expect(move(["10", "5"], "10", strategy, 2, ALL)).toBe("hit");
    expect(move(["10", "5"], "10", strategy, 3, ALL)).toBe("surrender");
    expect(move(["10", "5"], "10", own(""), 2, ALL)).toBe("surrender");
  });

  it("an own surrender rule surrenders where the chart does not", () => {
    const strategy = own("h12v4g2R");
    expect(move(["10", "2"], "4", strategy, 1, ALL)).toBe("stand");
    expect(move(["10", "2"], "4", strategy, 2, ALL)).toBe("surrender");
    expect(move(["10", "2"], "4", strategy, 2, NO_SURRENDER)).toBe("stand");
  });

  it("a pair that is not split also reads its hard total's rules, its own pair rules first", () => {
    // 5,5 v 6 doubles by the chart: not split, so hard 10 is read too
    expect(recommend(hand("5", "5"), up("6"), { ...NO_SURRENDER, split: true }, own("h10v6g3H"), 3, table()).action).toBe("hit");
    expect(recommend(hand("5", "5"), up("6"), { ...NO_SURRENDER, split: true }, own("h10v6g3H,p5v6g3S"), 3, table()).action).toBe("stand");
    // 8,8 is split: the hard 16 rules are not read
    expect(recommend(hand("8", "8"), up("10"), { ...NO_SURRENDER, split: true }, own("h16v10g3S"), 3, table()).action).toBe("split");
    // split not legal (no credits, hands cap): it is a 16
    expect(move(["8", "8"], "10", own("h16v10g3S"), 3)).toBe("stand");
    // an own split rule
    expect(recommend(hand("10", "10"), up("6"), { ...ALL, split: true }, own("p10v6g4P"), 4, table()).action).toBe("split");
    // soft pairs (aces) are not hard 12
    expect(recommend(hand("ace", "ace"), up("6"), { ...NO_SURRENDER, split: true }, own("h12v6g0S"), 3, table()).action).toBe("split");
  });

  it("'' means no count rules at all, and deviations off switches the player's rules off too", () => {
    expect(move(["10", "6"], "10", own(""), 9)).toBe("hit");
    expect(move(["10", "6"], "10", own("h16v10g1S", { deviations: false }), 9)).toBe("hit");
  });

  it("insurance and even money follow the insurance rule, moved or removed", () => {
    const take = (countRules, tc, offer = "insurance") => recommendOffer(offer, hand("ace", "king"), up("A"), ALL, own(countRules), tc, table()).action;
    expect([take(null, 2), take(null, 3)]).toEqual(["decline", "insurance"]);
    expect([take("insg5I", 4), take("insg5I", 5)]).toEqual(["decline", "insurance"]);
    expect([take("insg-2I", -3), take("insg-2I", -2)]).toEqual(["decline", "insurance"]);
    expect([take("insg5I", 4, "evenMoney"), take("insg5I", 5, "evenMoney")]).toEqual(["decline", "evenMoney"]);
    expect(take("", 20)).toBe("decline");
    expect(take("h16v10g1S", 20)).toBe("decline");
    expect(take("insg7I,insg4I", 5)).toBe("insurance"); // the lowest, should there be two
    expect(recommendOffer("insurance", hand("ace", "king"), up("A"), ALL, own("insg7I,insg4I"), 8, table()).deviation.index).toBe(4);
    // 6:5 pays: even money is taken whatever the rules say
    expect(recommendOffer("evenMoney", hand("ace", "king"), up("A"), ALL, own(""), -5, table({ blackjackPayout: BlackjackPayouts.SIX_FIVE })).action).toBe("evenMoney");
  });

  it("the early surrender offer reads only the chart", () => {
    const early = table({ surrender: SurrenderOptions.EARLY });
    expect(recommendOffer("surrender", hand("10", "2"), up("10"), ALL, own("h12v10g-20R"), 9, early).action).toBe("decline");
    expect(recommendOffer("surrender", hand("10", "6"), up("10"), ALL, own("h16v10g-20S"), 9, early).action).toBe("surrender");
  });
});

describe("the editor's working copy", () => {
  it("writes the standard list out on the first change, and keeps the rules' places", () => {
    const changed = changeRules(null, "h16v10g1S", "h16v10g4S");
    expect(changed).toBe(STANDARD_RULES.replace("h16v10g1S", "h16v10g4S"));
    expect(changeRules(null, null, "h9v3g1D")).toBe(`${STANDARD_RULES},h9v3g1D`);
    expect(changeRules("h9v3g1D,h9v4g1D", "h9v3g1D", null)).toBe("h9v4g1D");
    expect(changeRules("h9v3g1D", "h9v3g1D", null)).toBe("");
    expect(changeRules("", null, "h9v3g1D")).toBe("h9v3g1D");
  });

  it("allows three rules a cell and 40 in all", () => {
    expect(MAX_CELL_RULES).toBe(3);
    const three = "h9v3g1D,h9v3g2S,h9v3b0H";
    expect(noRoom("h9v3g1D,h9v3g2S", "h9v3")).toBeNull();
    expect(noRoom(three, "h9v3")).toBe("A cell takes up to 3 count rules.");
    expect(noRoom(three, "h9v4")).toBeNull();
    expect(ruleProblem(three, null, "h9v3g5H")).toBe("A cell takes up to 3 count rules.");
    expect(ruleProblem(three, "h9v3g1D", "h9v3g5H")).toBeNull(); // changing one is no fourth
    const forty = Array.from({ length: 40 }, (_, i) => `h${5 + (i % 16)}v${2 + Math.floor(i / 16)}g1H`).join(",");
    expect(validRules(forty)).toBe(true);
    expect(noRoom(forty, "s18v2")).toBe("A strategy holds up to 40 count rules. Remove one first.");
    expect(ruleProblem(forty, null, "s18v2g1D")).toBe("A strategy holds up to 40 count rules. Remove one first.");
  });

  it("refuses two rules with the same direction and count in one cell", () => {
    expect(ruleProblem("h9v3g1D", null, "h9v3g1S")).toBe("There is already a rule for that count.");
    expect(ruleProblem("h9v3g1D", null, "h9v3b1S")).toBeNull();
    expect(ruleProblem("h9v3g1D", null, "h9v4g1S")).toBeNull();
    expect(ruleProblem("h9v3g1D", "h9v3g1D", "h9v3g1S")).toBeNull();
    expect(ruleProblem("h9v3g1D,h9v3g2S", "h9v3g2S", "h9v3g1S")).toBe("There is already a rule for that count.");
    expect(ruleProblem(null, null, "insg3I")).toBe("There is already a rule for that count.");
  });

  it("says why a rule can't act under the table's rules", () => {
    const why = (text, settings, cell = parseRule(text).cell) => unusedRule(rulesFor(text).own[0] ?? rulesFor(text).standard[0], cell, settings);
    expect(why("insg5I", table({ insurance: false }))).toBe("your table offers no insurance");
    expect(why("insg5I", table())).toBeNull();
    expect(why("h16v10g1P", table())).toBe("only a pair can be split");
    expect(why("h17v6g1D", table({ doubleOn: "10-11" }))).toBe("your table doesn't allow doubling this hand");
    expect(why("h10v6g1H", table())).toBeNull();
    expect(why("h16v10g1R", table({ surrender: SurrenderOptions.NONE }))).toBe("your table has no surrender");
    expect(why("h16v10g1R", table({ surrender: SurrenderOptions.EARLY }))).toBe("against this card surrender is offered before you play, from the chart alone");
    expect(why("h16vAg1R", table({ surrender: SurrenderOptions.EARLY_NO_ACE }))).toBe("your table has no surrender against an ace");
    expect(why("h12v4g1R", table())).toBeNull();
    const enhc = table({ dealerHoleBehaviour: DealerHoleOptions.EU, noHoleCardLoss: "all" });
    expect(unusedRule(DEVIATIONS.find((d) => d.cell === "h11vA"), "h11vA", enhc)).toBe("this standard figure doesn't hold under your table's rules");
    expect(unusedRule(rulesFor("h11vAg3D").standard[0], "h11vA", enhc)).toBeNull(); // moved: it applies
    // soft hands and pairs make real two-card hands too
    expect(why("s18v3g1D", table())).toBeNull();
    expect(why("p5v3g1D", table())).toBeNull();
    expect(why("pAv3g1P", table())).toBeNull();
    expect(why("pAv6g1D", table({ doubleOn: "9-11" }))).toBe("your table doesn't allow doubling this hand");
  });

  it("H17: shows its own figure under the stored text, and takes any count", () => {
    const h17 = table({ dealerHitsSoft17: true });
    const shown = rulesFor(null, h17).standard.find((r) => r.cell === "h10vA");
    expect([ruleText(shown), shown.stored]).toEqual(["h10vAg3D", "h10vAg4D"]);
    expect(rulesFor("h10vAg5D", h17).standard[0]).toEqual({ cell: "h10vA", index: 5, action: "double", own: true });
    expect(rulesFor(null, table())).toBe(rulesFor(null));
    expect(ruleProblem(null, "h10vAg4D", "h10vAg5D", h17)).toBeNull();
    expect(ruleProblem(null, "h10vAg4D", "h10vAg4D", h17)).toBeNull(); // the S17 figure, for this table
    expect(ruleProblem(null, null, "h10vAg3H", h17)).toBe("There is already a rule for that count.");
  });

  // "Not used: a rule above already covers it." is a claim: taking a covered rule out must change no answer, at any count or choice of moves.
  it("calls a rule covered only where removing it changes nothing", () => {
    const cells = [["h16v10", ["10", "6"]], ["h15v10", ["10", "5"]], ["h15v9", ["10", "5"]], ["h9v3", ["5", "4"]], ["p10v6", ["10", "10"]], ["p8v10", ["8", "8"]], ["s18v9", ["ace", "7"]]];
    const pick = (list, i) => list[i % list.length];
    let covered = 0;
    const changed = []; // gathered and asserted once: thousands of expect() calls overran the time limit under coverage
    for (const [cell, ranks] of cells) {
      const actions = ["hit", "stand", "double", "surrender", ...(cell[0] === "p" ? ["split"] : [])];
      const [, way] = /v(\d+|A)$/.exec(cell);
      for (let seed = 0; seed < 120; seed++) {
        const extra = [0, 1].map((k) => ruleText({ cell, action: pick(actions, seed + k * 3 + (seed >> 2)), index: ((seed * 7 + k * 11) % 13) - 6, below: (seed >> (k + 1)) % 2 === 1 }));
        const texts = [...DEVIATIONS.filter((d) => d.cell === cell).map(ruleText), ...extra];
        if (new Set(texts.map((t) => t.slice(0, -1))).size < texts.length) continue; // one rule a count and way: the editor refuses a second
        const countRules = texts.join(",");
        const { own: mine, standard } = rulesFor(countRules);
        const listed = [...mine, ...surrendersFirst(standard)].filter((r) => r.cell === cell); // as the cell picker lists them
        for (const surrender of [SurrenderOptions.LATE, SurrenderOptions.NONE]) {
          const settings = table({ surrender });
          listed.forEach((rule, i) => {
            if (unusedRule(rule, cell, settings) || !isCovered(listed, i, cell, settings)) return;
            covered += 1;
            const without = countRules.split(",").filter((text) => text !== ruleText(rule)).join(",");
            const [all, rest] = [own(countRules), own(without)];
            for (let tc = -8; tc <= 8; tc++) for (const legal of [{ ...ALL, split: true }, NO_SURRENDER, FIRST]) {
              if (move(ranks, way, rest, tc, legal, settings) !== move(ranks, way, all, tc, legal, settings)) changed.push(`${countRules} without ${ruleText(rule)} at ${tc}`);
            }
          });
        }
      }
    }
    expect(changed).toEqual([]);
    expect(covered).toBeGreaterThan(50);
  }, 60_000); // thousands of recommend() calls: past 5 s under coverage

  it("adds \"when you can't surrender\" wherever surrender is tried first, by the chart or a standard figure", () => {
    const said = " when you can't surrender";
    expect(afterSurrender("h16v10", "R", table(), null)).toBe(said);
    expect(afterSurrender("h16v10", "R", table({ surrender: SurrenderOptions.NONE }), null)).toBe("");
    expect(afterSurrender("h15v9", "H", table(), null)).toBe(said); // the standard +2 surrender
    expect(afterSurrender("h15v9", "H", table(), "")).toBe("");
    expect(afterSurrender("p8v10", "H", table(), "h16v9g1R")).toBe("");
    expect(afterSurrender("h9v3", "H", table(), null)).toBe("");
  });

  it("marks own rules in their cells, in the order they are tried", () => {
    const at = (cell, code, countRules, settings = table()) => countRulesAt(cell, code, true, settings, countRules);
    expect(at("h9v5", "D", "h9v5b-12H,h9v5g3S")).toEqual([
      { mark: "+3", text: "at count +3 or more, stand" },
      { mark: "<-12", text: "under count -12, hit" },
    ]);
    expect(at("h16v10", "R", "h16v10g0H")).toEqual([{ mark: "+0", text: "at count 0 or more, hit" }]);
    // the standard rule moved stays behind the chart's surrender, and says so
    expect(at("h16v10", "R", "h16v10g0S")).toEqual([{ mark: "+0", text: "at count 0 or more, stand when you can't surrender" }]);
    // a pair not split shows its total's rule; a split pair doesn't
    expect(at("p8v10", "H", "h16v10g5S")).toEqual([{ mark: "+5", text: "at count +5 or more, stand" }]);
    expect(at("p8v10", "P", "h16v10g5S")).toEqual([]);
    // surrender-else-split: the total's own rule applies only when surrender can be made
    expect(at("p8vA", "q", "h16vAg5S")).toEqual([{ mark: "+5", text: "at count +5 or more, stand when you can surrender" }]);
    expect(at("h9v5", "D", "h9v5g2P")).toEqual([]); // never legal: no mark
    expect(at("h9v5", "D", "")).toEqual([]);
    expect(at("h9v5", "D", "h9v5g-2S")).toEqual([{ mark: "-2", text: "at count -2 or more, stand" }]);
    expect(countRulesAt("h9v5", "D", false, table(), "h9v5g3S")).toEqual([]);
    // a moved rule is marked even where it repeats the chart's move
    expect(at("h16v10", "S", "h16v10g6S")).toEqual([{ mark: "+6", text: "at count +6 or more, stand" }]);
  });

  it("a draft keeps countRules, sends them only when the player has a list, and is dirty on any change to them", () => {
    const record = { id: "id", name: "Mine", chart: "S".repeat(340), deviations: true, betRamp: null };
    for (const [stored, sent] of [[undefined, undefined], [null, undefined], ["", ""], ["h9v3g1D", "h9v3g1D"]]) {
      const draft = draftOf({ ...record, countRules: stored }, true);
      expect(recordOf(draft).countRules).toBe(sent);
      expect("countRules" in recordOf(draft)).toBe(sent !== undefined);
      expect(isDirty(draft)).toBe(false);
    }
    const draft = draftOf(record, true);
    expect(isDirty({ ...draft, countRules: "" })).toBe(true);
    expect(isDirty({ ...draft, countRules: STANDARD_RULES })).toBe(true);
  });

  it("a kept draft keeps its count rules; one without them reads as null; a damaged list is dropped", () => {
    const draft = { ...draftOf({ id: "id", name: "Mine", chart: "S".repeat(340), deviations: true, betRamp: null }, true), countRules: "h9v3g1D" };
    keepDraft("alice", draft);
    expect(takeDraft("alice").countRules).toBe("h9v3g1D");
    const older = { ...draft };
    delete older.countRules;
    keepDraft("alice", older);
    expect(takeDraft("alice")).not.toBeNull();
    keepDraft("alice", { ...draft, countRules: "h9v3g99D" });
    expect(takeDraft("alice")).toBeNull();
    expect(sessionStorage.getItem("bj.strategyDraft")).toBeNull();
    sessionStorage.clear();
  });

  it("says in the strategy's note whether count rules are followed", () => {
    expect(strategyNote(own(null))).toBe("Your own chart. It also makes the count plays, but squares you changed keep your move.");
    expect(strategyNote(own("h9v3g1D"))).toBe("Your own chart. It also follows your count rules, but the standard ones skip squares you changed.");
    expect(strategyNote(own(""))).toBe("Your own chart.");
    expect(strategyNote(own("h9v3g1D", { deviations: false }))).toBe("Your own chart.");
    expect(strategyNote(STRATEGIES["basic-dev"])).toContain("bigger bets");
    expect(strategyNote(STRATEGIES["basic-dev"], false)).not.toContain("bigger bets");
    expect(strategyNote(STRATEGIES["basic-dev"], true, false)).not.toContain("bigger bets"); // Bet suggestions off
  });
});

// ---- tips, "why", post-round, grading, simulator ----

const run = (s, ...actions) => actions.reduce((state, a) => gameReducer(state, { refill: outOfCards, credits: 1000, ...a }), s);
// One spot, dealt, past the deal step: the player's two cards, the dealer's up and hole.
function dealt(codes, strategy, rules = {}) {
  let s = run(initialGameState, { type: "START_GAME", shoe: stackedShoe(codes) });
  s = run(s, { type: "SET_SETTING", values: { ...table(), strategyHelp: "coach", strategyId: strategy.id, ...rules } });
  s = run(s, { type: "SET_STRATEGY", strategy }, { type: "ADD_BET", amount: 10 }, { type: "DEAL" });
  s = s.pendingBets.reduce((acc, { seq }) => run(acc, { type: "BET_CONFIRMED", seq }), s);
  return run(s, { type: "DEAL_DONE" });
}
const act = (s, type) => run(s, { type, handIdx: s.selectedHandIndex });
// The automatic steps up to the results (the settle itself is FINISH_RESULTS).
function finish(state) {
  let s = state;
  while (s.phase !== GamePhases.RESULTS) s = run(s, { type: nextAutoAction(s) });
  return s;
}
const tip = (s) => tipFor(s, { credits: 1000, busy: false });
// 10,7 v 7: basic stands. The cards seen are 10, 7, 7: a count shown as -1.
const SEVENTEEN = ["10", "7", "7", "10"];

describe("tips, the why, grading and the post-round line follow the player's rules", () => {
  const strategy = own("h17v7g-5H");

  it("Coach says the rule's move, labels it as a count play and says it is the player's own rule", () => {
    const line = tip(dealt(SEVENTEEN, strategy));
    expect(line.text).toBe("Hit");
    expect(line.rec).toEqual(["hit"]);
    expect(line.b).toBe("differs");
    expect(line.label).toEqual({ kind: "count", text: "Count -1" });
    expect(line.why).toContain("Your rule: at -5 or more, hit.");
    expect(line.why).toContain("Basic strategy says stand.");
  });

  it("words an 'under' rule and names no index where another rule takes over further on", () => {
    expect(tip(dealt(SEVENTEEN, own("h17v7b5H"))).why).toContain("Your rule: under +5, hit.");
    const overtaken = tip(dealt(SEVENTEEN, own("h17v7g-5H,h17v7g5S"))).why;
    expect(overtaken).toContain("Your count rules say hit at this count.");
    expect(overtaken).not.toContain("-5"); // no index is named
  });

  it("explains a moved standard rule and a moved insurance rule as the player's", () => {
    const moved = rulesFor("insg5I").standard[0];
    for (const [offer, words] of [["insurance", "take insurance"], ["evenMoney", "take even money"]]) {
      expect(explain({ action: offer, offer, cell: "insurance", deviation: { ...moved, tc: 6 } })).toBe(`Your rule: at +5 or more, ${words}.`);
    }
  });

  it("grades a move by the rule, and the round summary counts it", () => {
    const stood = act(dealt(SEVENTEEN, strategy), "STAND");
    expect(gradeDecision(stood.decisions[0], strategy, stood.settings)).toEqual({ match: false, wanted: "hit" });
    expect(gradeDecision(stood.decisions[0], STRATEGIES.basic, stood.settings)).toEqual({ match: true, wanted: "stand" });
    const over = finish(stood);
    const done = run(over, { type: "FINISH_RESULTS" });
    expect(done.session.misses).toBe(1);
    expect(done.creditEvents.at(-1).round.misses).toBe(1);
    const [mistake] = findMistakes(done.lastRound.decisions, strategy, done.settings, done.answers);
    expect(mistake.rec.action).toBe("hit");
  });

  it("the post-round line names the rule's move with the count it holds from", () => {
    // stand on 17 against 7 with the dealer on 17: a push after a wrong move
    const s = run(finish(act(dealt(SEVENTEEN, strategy), "STAND")), { type: "FINISH_RESULTS" });
    const line = roundTip(s.lastRound, s.answers);
    expect(line.toLowerCase()).toContain("from count -5");
    expect(line.toLowerCase()).toContain("hit");
  });

  it.each([
    ["surrenders", "h13v10g2S,h13v10g6R", ["5", "4", "4"], "13 against a 10"],
    ["doubles", "h8v10g2S,h8v10g6D", ["2", "3", "3"], "8 against a 10"],
  ])("names only this count when a rule of the player's %s further up, on a hand that could not", (_, rule, ranks, words) => {
    const mine = own(rule);
    const legal = { hit: true, stand: true, double: false, split: false, surrender: false }; // three cards
    const round = {
      n: 0, strategy: mine, settings: table(), hands: [{ tag: 1, spot: 0, cards: ranks.map(card), bet: 10, payout: 0, result: "Lose" }],
      dealer: { cards: ["10", "9"].map(card), total: 19 }, decisions: [{ tag: 1, spot: 0, phase: "play", action: "hit", ranks, up: "10", tc: 3, legal, stake: 10 }],
    };
    expect(roundTip(round, {})).toBe(`At count +3, stand on ${words}.`);
  });

  it.each([
    ["double", "h10v10g2S", ["2", "3", "5"], "stand", "hit", /no double|can't double/],
    ["surrender", "h15v10g-20H", ["2", "3", "10"], "hit", "stand", /surrender/],
  ])("adds no 'if you can't %s' to advice that comes from the player's own rule", (_, rule, ranks, wanted, made, qualifier) => {
    const mine = own(`${STANDARD_RULES},${rule}`);
    const legal = { hit: true, stand: true, double: false, split: false, surrender: false };
    // the rule is played whether or not the hand can double or surrender
    expect(move(ranks, "10", mine, 5, { ...legal, double: true, surrender: true })).toBe(wanted);
    const round = {
      n: 1, strategy: mine, settings: table(), hands: [{ tag: 1, spot: 0, cards: ranks.map(card), bet: 10, payout: 0, result: "Lose" }],
      dealer: { cards: ["10", "9"].map(card), total: 19 }, decisions: [{ tag: 1, spot: 0, phase: "play", action: made, ranks, up: "10", tc: 5, legal, stake: 10 }],
    };
    expect(roundTip(round, {})).not.toMatch(qualifier);
  });

  it("a right move by the rule is not a mistake", () => {
    const s = act(dealt(["10", "7", "7", "10", "2"], strategy), "HIT");
    expect(findMistakes(s.decisions, strategy, s.settings, {})).toEqual([]);
  });

  it("Coach's insurance offer follows the rule", () => {
    const codes = ["10", "ace", "6", "7"];
    const offered = dealt(codes, own("insg-5I"), { insurance: true, surrender: SurrenderOptions.NONE });
    expect(offered.phase).toBe(GamePhases.OFFERS);
    expect(tip(offered).rec).toEqual(["insurance"]);
    expect(tip(offered).why).toContain("Your rule: at -5 or more, take insurance.");
    expect(tip(dealt(codes, own(""), { insurance: true, surrender: SurrenderOptions.NONE })).rec).toEqual(["decline"]);
  });
});

describe("the simulator follows the player's rules", () => {
  const raw = (strategy, patch) => ({ v: 1, rules: vegas, spots: 1, rounds: 800, bankroll: 100000, bet: 10, seed: 7, strategy, ...patch });
  const base = { name: "Mine", chart: null, deviations: true, betRamp: null };

  it("keeps a run's countRules, leaves them out of one without, and refuses bad ones", () => {
    expect(cleanParams(raw({ ...base, countRules: "h16v10g1S" })).strategy.countRules).toBe("h16v10g1S");
    expect(cleanParams(raw({ ...base, countRules: "" })).strategy.countRules).toBe("");
    for (const strategy of [base, { ...base, countRules: null }]) expect("countRules" in cleanParams(raw(strategy)).strategy).toBe(false);
    expect(cleanParams(raw({ ...base, countRules: "h16v10g99S" }))).toBeNull();
    expect(cleanParams(raw({ ...base, countRules: 7 }))).toBeNull();
    expect("betting" in cleanParams(raw(base))).toBe(false);
  });

  it("plays the written-out standard list to the same figures as null, and a rule changes them", () => {
    const figures = (countRules) => playRun(cleanParams(raw({ ...base, countRules })));
    const standard = figures(null);
    expect(figures(STANDARD_RULES)).toEqual(standard);
    // always stand on 12 to 16: not the same game
    const stubborn = ["12", "13", "14", "15", "16"].map((n) => `h${n}v10g-20S`).join(",");
    expect(figures(stubborn).net).not.toBe(standard.net);
    expect(figures("").net).not.toBe(figures(stubborn).net);
  });

  it("compares a run with rules against plain basic strategy", () => {
    const summary = runSimulation(cleanParams(raw({ ...base, countRules: "h16v10g-20S" })));
    expect(summary.basic).not.toBeNull();
  });

  it("keeps the longest params within the API's 2000 characters", () => {
    const params = cleanParams(raw(
      { name: '"'.repeat(40), chart: basicChart(vegas), deviations: true, betRamp: null, countRules: Array(40).fill("p10v10b-20P").join(",") },
      {
        spots: 3, rounds: 100000, bankroll: 99999999.99, bet: 999999.99, seed: 0xffffffff,
        betting: { name: '"'.repeat(40), unit: 99999, maxBet: 1000000, steps: Array(10).fill(999).join(","), onWin: "first", onLoss: "first", atEnd: "first", count: "999,999,999,999,999" },
      },
    ));
    expect(params).not.toBeNull();
    expect(JSON.stringify(params).length).toBeLessThanOrEqual(2000);
  });
});

// The owner's rule: what you changed on your chart is what is said, marked, graded and simulated, whatever the count. Only the standard figures
// give way; rules you wrote or moved yourself, and insurance, still act.
describe("a changed square beats the standard count figures (#252)", () => {
  const basic = basicChart(table());
  const at = (cell) => {
    const [, type, row, against] = /^([hsp])(\d+|A)v(\d+|A)$/.exec(cell);
    const value = (rank) => (rank === "A" ? 11 : Number(rank));
    return (type === "h" ? value(row) - 5 : type === "s" ? value(row) + 3 : value(row) + 22) * 10 + value(against) - 2;
  };
  const changed = (changes) => Object.entries(changes).reduce((chart, [cell, code]) => chart.slice(0, at(cell)) + code + chart.slice(at(cell) + 1), basic);
  // 12 against a 3: basic hits, the standard figure stands from +2, this chart doubles.
  const mine = own(null, { chart: changed({ h12v3: "D" }) });
  const TWELVE = ["10", "3", "2", "7", "9", "10"];
  const counted = (strategy, codes = TWELVE) => ({ ...dealt(codes, strategy), runningCount: 10 });
  const figure = DEVIATIONS.find((d) => d.cell === "h12v3");

  it("the tip and Coach's mark give the chart's move, with no count label; an unchanged chart still follows the figure", () => {
    expect(tip(counted(mine))).toMatchObject({ text: "Double", rec: ["double"], b: "differs", label: { kind: "rule", text: "Your rule" } });
    expect(tip(counted(own(null, { chart: basic })))).toMatchObject({ text: "Stand", rec: ["stand"], label: { kind: "count" } });
    expect(tip(counted(mine)).why).not.toContain("Count");
  });

  it("grades the chart's move as right, and the count's as a mistake, after the round too", () => {
    const doubled = act(counted(mine), "DOUBLE");
    expect(findMistakes(doubled.decisions, mine, doubled.settings, {})).toEqual([]);
    const stood = act(counted(mine), "STAND");
    expect(gradeDecision(stood.decisions[0], mine, stood.settings)).toEqual({ match: false, wanted: "double" });
    const over = run(finish(stood), { type: "FINISH_RESULTS" });
    expect(over.session.misses).toBe(1);
    const line = roundTip(over.lastRound, over.answers);
    expect(line).toContain("double 12 against a 3");
    expect(line).not.toMatch(/count/i);
  });

  it("covers a figure that acts under a count", () => {
    const chart = changed({ h13v2: "D" }); // the standard figure hits it under -1
    expect(move(["10", "3"], "2", own(null, { chart }), -5, FIRST)).toBe("hit"); // the chart's double, not possible: hit
    expect(move(["10", "3"], "2", own(null, { chart }), -5, { ...ALL, surrender: false })).toBe("double");
    expect(move(["10", "3"], "2", own(null, { chart: basic }), -5, { ...ALL, surrender: false })).toBe("hit");
  });

  it("covers the hand it is played from: a changed pair row beats the figure on its total", () => {
    const pair = { ...ALL, split: true, surrender: false };
    // 8s against a 10, changed from split to hit, are then 16: the figure on hard 16 would stand
    expect(move(["8", "8"], "10", own(null, { chart: changed({ p8v10: "H" }) }), 9, pair)).toBe("hit");
    expect(move(["10", "6"], "10", own(null, { chart: changed({ p8v10: "H" }) }), 9, NO_SURRENDER)).toBe("stand"); // a plain 16 keeps the figure
    expect(chartBeats({ cell: "h16v10" }, changed({ p8v10: "H" }), table(), "p8v10")).toBe(true);
    expect(chartBeats({ cell: "h16v10" }, changed({ p8v10: "H" }), table())).toBe(false);
  });

  it("leaves your own rules, moved figures and insurance in force", () => {
    for (const [countRules, wanted] of [["h12v3g3S", "stand"], ["h12v3g2H", "hit"]]) {
      expect(tip(counted({ ...mine, countRules }))).toMatchObject({ rec: [wanted], label: { kind: "count" } });
    }
    const moved = rulesFor("h12v3g3S").standard[0];
    expect([inForce(figure, mine.chart, table(), "h12v3"), inForce(moved, mine.chart, table(), "h12v3")]).toEqual([false, true]);
    const all = own(null, { chart: "S".repeat(340) });
    expect(recommendOffer("insurance", hand("10", "6"), up("A"), ALL, all, 3, table()).action).toBe("insurance");
    expect(chartBeats(DEVIATIONS[0], all.chart, table())).toBe(false);
  });

  it("marks no count play in the editor's square, and says why the standard one is not used", () => {
    expect(countRulesAt("h12v3", "D", true, table(), null, mine.chart)).toEqual([]);
    expect(countRulesAt("h12v3", "H", true, table(), null, basic)).toEqual([{ mark: "+2", text: "at count +2 or more, stand" }]);
    expect(unusedRule(figure, "h12v3", table(), mine.chart)).toBe("you changed this hand on your chart, which beats the standard figure");
    expect(unusedRule(figure, "h12v3", table(), basic)).toBeNull();
    expect(countRulesAt("h12v3", "D", true, table(), "h12v3g3S", mine.chart).map((r) => r.mark)).toEqual(["+3"]);
  });

  it("marks a moved figure on a changed square, and no figure that only repeats the chart", () => {
    // 15 against a 10 changed to "surrender, else stand": the player's moved figure still says to hit it under +2
    const chart = changed({ h15v10: "r" });
    expect(countRulesAt("h15v10", "r", true, table(), "h15v10g2R", chart)).toEqual([{ mark: "<2", text: "under count +2, hit when you can surrender" }]);
    expect(move(["10", "5"], "10", own("h15v10g2R", { chart }), 1, ALL)).toBe("hit");
    // with two decks basic strategy already doubles 9 against a 2, which is what the figure says
    const two = table({ deckCount: 2 });
    expect(basicChart(two)[at("h9v2")]).toBe("D");
    expect(countRulesAt("h9v2", "D", true, two, null, basicChart(two))).toEqual([]);
  });

  it("is what the simulator plays", () => {
    // every figure's square changed: the run is the same as with the insurance rule alone
    const chart = changed(Object.fromEntries(DEVIATIONS.slice(1).map((d) => [d.cell, basic[at(d.cell)] === "H" ? "S" : "H"])));
    const raw = (over) => cleanParams({ v: 1, rules: vegas, spots: 1, rounds: 800, bankroll: 1_000_000, bet: 10, seed: 7, strategy: { name: "Mine", chart, deviations: true, betRamp: null, ...over } });
    const figures = (over) => playRun(raw(over)).net;
    expect(figures({})).toBe(figures({ countRules: "insg3I" }));
    expect(figures({ chart: basic })).not.toBe(figures({ chart: basic, countRules: "insg3I" })); // the control: unchanged, the figures are played
  });
});

// The four figures that differ when the dealer hits soft 17 (#256): what Coach says, the count label, the "why", grading and the round's tip.
describe("the H17 figures, followed everywhere", () => {
  const dev = STRATEGIES["basic-dev"];
  const h17 = table({ dealerHitsSoft17: true });
  // [hand, dealer's cards as dealt, H17 figure, S17 figure]; a figure is [index, move at it, move one below, the "why" of the one the count changes]
  const FIGURES = [
    ["10 v A", ["6", "A", "4", "7", "2"], [3, "double", "hit", "At count +3 or more, double."], [4, "double", "hit", "At count +4 or more, double."]],
    ["11 v A", ["6", "A", "5", "7", "2"], [-1, "double", "hit", "Under count -1, hit."], [1, "double", "hit", "At count +1 or more, double."]],
    ["15 v A", ["10", "A", "5", "7", "2"], [-1, "surrender", "hit", "Under count -1, hit."], [1, "surrender", "hit", "At count +1 or more, surrender."]],
    ["12 v 6", ["10", "6", "2", "7", "2"], [-3, "stand", "hit", "Under count -3, hit."], [-1, "stand", "hit", "Under count -1, hit."]],
  ];
  const TYPES = { hit: "HIT", stand: "STAND", double: "DOUBLE", surrender: "SURRENDER" };
  const word = (action) => action[0].toUpperCase() + action.slice(1);

  describe.each([["hits soft 17", true, 2], ["stands on soft 17", false, 3]])("a dealer who %s", (_, dealerHitsSoft17, column) => {
    const at = (codes, count) => ({ ...dealt(codes, dev, { dealerHitsSoft17, insurance: false }), runningCount: count });

    it.each(FIGURES)("%s: Coach, the count label, the why and grading turn at the figure", (...row) => {
      const codes = row[1];
      const [index, from, under, why] = row[column];
      const said = [];
      for (const [count, wanted] of [[index, from], [index - 1, under]]) {
        const state = at(codes, count);
        const line = tip(state);
        expect([line.text, line.rec], `count ${count}`).toEqual([word(wanted), [wanted]]);
        const [right] = act(state, TYPES[wanted]).decisions;
        expect(gradeDecision(right, dev, state.settings), `count ${count}`).toEqual({ match: true, wanted });
        const [wrong] = act(state, TYPES[wanted === from ? under : from]).decisions;
        expect(gradeDecision(wrong, dev, state.settings).match, `count ${count}`).toBe(false);
        if (line.label?.kind === "count") {
          expect(line.label.text).toBe(`Count ${count > 0 ? "+" : ""}${count}`);
          said.push(line.why);
        }
      }
      expect(said).toHaveLength(1); // the count changes the move on one side of the figure only
      expect(said[0]).toContain(why);
    });
  });

  it.each([
    ["10 v A", ["6", "4"], "ace", 3, "hit", "from count +3, double 10 against an ace"],
    ["11 v A", ["6", "5"], "ace", -2, "double", "under count -1, hit 11 against an ace"],
    ["15 v A", ["10", "5"], "ace", -2, "surrender", "under count -1, hit 15 against an ace"],
    ["12 v 6", ["10", "2"], "6", -4, "stand", "under count -3, hit 12 against a 6"],
  ])("the round's tip for %s names the H17 count", (_, ranks, against, tc, made, words) => {
    const legal = { hit: true, stand: true, double: true, split: false, surrender: true };
    const round = {
      n: 0, strategy: dev, settings: h17, hands: [{ tag: 1, spot: 0, cards: ranks.map(card), bet: 10, payout: 0, result: "Lose" }],
      dealer: { cards: [against, "10"].map(card), total: 19 }, decisions: [{ tag: 1, spot: 0, phase: "play", action: made, ranks, up: against, tc, legal, stake: 10 }],
    };
    expect(roundTip(round, {}).toLowerCase()).toContain(words);
  });

  it("moved and own rules act at the player's count, as written", () => {
    const moved = "h10vAg5D,h11vAg2S,h12v6b2H,h15vAg3R";
    const at = (ranks, against, tc) => move(ranks, against, own(moved), tc, ALL, h17);
    expect(rulesFor(moved, h17).standard.map((r) => [r.cell, r.index])).toEqual([["h10vA", 5], ["h12v6", 2], ["h15vA", 3]]);
    expect([at(["6", "4"], "A", 4), at(["6", "4"], "A", 5)]).toEqual(["hit", "double"]);
    expect([at(["6", "5"], "A", 1), at(["6", "5"], "A", 2)]).toEqual(["double", "stand"]); // the player's own stand; below it the chart doubles
    expect([at(["10", "2"], "6", 1), at(["10", "2"], "6", 2)]).toEqual(["hit", "stand"]);
    // a moved 15 v A surrender still means "not under it": the H17 chart would surrender
    expect([at(["10", "5"], "A", 2), at(["10", "5"], "A", 3)]).toEqual(["hit", "surrender"]);
  });

  it.each([
    ["10 v A", "h10vA", ["6", "4"], "A", "S"], ["11 v A", "h11vA", ["6", "5"], "A", "S"],
    ["15 v A", "h15vA", ["10", "5"], "A", "S"], ["12 v 6", "h12v6", ["10", "2"], "6", "D"],
  ])("a changed chart cell beats the H17 figure: %s", (_, id, ranks, against, code) => {
    const [, row, value] = /^h(\d+)v(\w+)$/.exec(id);
    const place = (Number(row) - 5) * 10 + (value === "A" ? 11 : Number(value)) - 2;
    const basic = basicChart(h17);
    const mine = own(null, { chart: basic.slice(0, place) + code + basic.slice(place + 1) });
    for (let tc = -6; tc <= 6; tc++) {
      expect(recommend(hand(...ranks), up(against), ALL, mine, tc, h17), `count ${tc}`).toEqual({ action: code === "S" ? "stand" : "double", cell: id });
    }
    expect(unusedRule(rulesFor(null, h17).standard.find((r) => r.cell === id), id, h17, mine.chart)).toMatch("you changed this hand on your chart");
  });

  it.each(["h10vA", "h11vA"])("with no hole card and every bet lost, the %s figure needs a double that is not safe: not used", (id) => {
    const enhc = table({ dealerHitsSoft17: true, dealerHoleBehaviour: DealerHoleOptions.EU, noHoleCardLoss: "all" });
    const rule = rulesFor(null, enhc).standard.find((r) => r.cell === id);
    expect(unusedRule(rule, id, enhc)).toBe("this standard figure doesn't hold under your table's rules");
    expect(countRulesAt(id, "H", true, enhc, null)).toEqual([]);
    for (let tc = -6; tc <= 6; tc++) expect(move(id === "h10vA" ? ["6", "4"] : ["6", "5"], "A", STRATEGIES["basic-dev"], tc, ALL, enhc), `count ${tc}`).toBe("hit");
  });

  it.each(["h10vAg4D", "h11vAg1D", "h15vAg1R", "h12v6b-1H"])("%s, the stands-on-17 figure, can be typed at either table", (text) => {
    for (const settings of [h17, table()]) expect(ruleProblem("", null, text, settings)).toBeNull();
  });
});

// #260 L12-L14: one stored list serves a table where the dealer stands on soft 17 and one where they hit it; a rule ending in h or s is for one.
describe("one count list for both soft 17 rules (#260)", () => {
  const h17 = table({ dealerHitsSoft17: true });
  const s17 = table();
  const ace = (countRules, tc, settings) => move(["6", "5"], "A", own(countRules), tc, ALL, settings);
  const at = (cell, countRules, settings) => {
    const { own: mine, standard } = rulesFor(countRules, settings);
    return [...mine, ...standard].filter((r) => r.cell === cell).map((r) => (r.own ? `${ruleText(r)}*` : ruleText(r))); // * = the player's own
  };
  const std = (text, ...put) => STANDARD_RULES.split(",").flatMap((r) => (r === text ? put : [r])).join(",");
  const remove = (countRules, cell, settings) => {
    const { own: mine, standard } = rulesFor(countRules, settings);
    return removeRule(countRules, [...mine, ...standard].find((r) => r.cell === cell), settings);
  };

  it("a lettered rule takes the place of the one for both at its table, and is not read at the other", () => {
    expect([at("h15vA", "h15vAg1R,h15vAg2Rh", h17), at("h15vA", "h15vAg1R,h15vAg2Rh", s17)]).toEqual([["h15vAg2R*"], ["h15vAg1R"]]);
    expect([at("h16v10", "h16v10g1S,h16v10g5Ss", h17), at("h16v10", "h16v10g1S,h16v10g5Ss", s17)]).toEqual([["h16v10g1S"], ["h16v10g5S*"]]);
    // a typed figure is never replaced by the H17 one; equal to the table's own, it is the standard rule
    expect(at("h15vA", "h15vAg1Rh", h17)).toEqual(["h15vAg1R*"]);
    expect([at("h15vA", "h15vAg-1Rh", h17), at("h11vA", "h11vAb-1Hh", h17), at("h15vA", "h15vAg1Rs", s17)]).toEqual([["h15vAg-1R"], ["h11vAb-1H"], ["h15vAg1R"]]);
    expect(rulesFor("h11vAb-1Hh", h17).standard[0]).toMatchObject({ doubles: true, stored: "h11vAb-1Hh" });
    // L12 hides only the figure read from the rule for both, never one typed for this table
    expect(at("h11vA", "h11vAg1D,h11vAb-3Hh,h11vAb-1Hh", h17)).toEqual(["h11vAb-3H*", "h11vAb-1H"]);
  });

  it("a change is for this table only, and changing it back gives the text there was", () => {
    const two = saveRule(null, "h15vAg1R", "h15vAg2Rh".slice(0, -1), h17);
    expect(two).toEqual({ countRules: std("h15vAg1R", "h15vAg1R", "h15vAg2Rh"), text: "h15vAg2Rh" });
    expect(saveRule(two.countRules, "h15vAg2Rh", "h15vAg-1R", h17).countRules).toBe(STANDARD_RULES);
    // the other way round: the stand-on-17 player's change leaves the H17 figure
    const s = saveRule(null, "h10vAg4D", "h10vAg5D", s17);
    expect(s).toEqual({ countRules: std("h10vAg4D", "h10vAg4D", "h10vAg5Ds"), text: "h10vAg5Ds" });
    expect(at("h10vA", s.countRules, h17)).toEqual(["h10vAg3D"]);
    expect(saveRule(s.countRules, "h10vAg5Ds", "h10vAg4D", s17).countRules).toBe(STANDARD_RULES);
    // the other table's figure, typed here, is this table's own
    expect(saveRule(null, "h15vAg1R", "h15vAg1R", h17).countRules).toBe(std("h15vAg1R", "h15vAg1R", "h15vAg1Rh"));
    // a figure of the player's for both tables: the other table's stays with no letter
    expect(saveRule("h15vAg5R", "h15vAg5R", "h15vAg7R", s17)).toEqual({ countRules: "h15vAg5R,h15vAg7Rs", text: "h15vAg7Rs" });
  });

  // the stand-on-17 player wrote this one: their rule has the letter, the other table's has none
  it("a rule with no letter that only this table sees stays so when it is changed, and changed back", () => {
    const changed = saveRule("h15vAg7R,h15vAg5Rs", "h15vAg7R", "h15vAg8R", h17);
    expect(changed).toEqual({ countRules: "h15vAg8R,h15vAg5Rs", text: "h15vAg8R" });
    expect(saveRule(changed.countRules, "h15vAg8R", "h15vAg7R", h17).countRules).toBe("h15vAg7R,h15vAg5Rs");
  });

  it("L12: another 'hit under' over the H17 figure keeps the double for a dealer who stands", () => {
    const saved = saveRule(null, "h11vAg1D", "h11vAb-3H", h17);
    expect(saved).toEqual({ countRules: std("h11vAg1D", "h11vAg1D", "h11vAb-3Hh"), text: "h11vAb-3Hh" });
    expect(COUNT_RULES.test(saved.countRules)).toBe(true);
    expect([-4, -3, -2, -1].map((tc) => ace(saved.countRules, tc, h17))).toEqual(["hit", "double", "double", "double"]);
    expect([-4, 0, 1].map((tc) => ace(saved.countRules, tc, s17))).toEqual(["hit", "hit", "double"]);
    expect(saveRule(saved.countRules, "h11vAb-3Hh", "h11vAb-1H", h17).countRules).toBe(STANDARD_RULES);
  });

  it("L12: a list saved without letters plays as it did", () => {
    const mine = `${STANDARD_RULES},h11vAb-3H`;
    expect([-4, -3, -2, -1].map((tc) => ace(mine, tc, h17))).toEqual(["hit", "double", "double", "double"]);
    expect([at("h11vA", mine, h17), at("h11vA", mine, s17)]).toEqual([["h11vAb-3H*"], ["h11vAb-3H*", "h11vAg1D"]]);
    for (const other of ["h11vAb-3S", "h11vAg-3H", "h11vAg5S"]) expect(at("h11vA", `${STANDARD_RULES},${other}`, h17), other).toContain("h11vAb-1H");
    // back to the table's figure: the stand-on-17 table keeps its 'hit under', and the stored rule says this table's
    const saved = saveRule(mine, "h11vAb-3H", "h11vAb-1H", h17);
    expect(saved).toEqual({ countRules: `${STANDARD_RULES},h11vAb-3Hs`, text: "h11vAg1D" });
  });

  it.each([["h10vAg4D", "h10vAg3D"], ["h15vAg1R", "h15vAg-1R"], ["h12v6b-1H", "h12v6b-3H"], ["h11vAg1D", "h11vAb-1H"]])(
    "L14: %s removed at H17 stays for a dealer who stands, and typing %s brings the standard rule back", (rule, shown) => {
      const cell = rule.split(/[gb]/)[0];
      const removed = remove(null, cell, h17);
      expect(removed).toEqual({ countRules: std(rule, `${rule}s`) });
      expect(saveRule(removed.countRules, null, shown, h17)).toEqual({ countRules: STANDARD_RULES, text: rule });
      // with no rule for the other table there is none to share: this table's alone
      expect(saveRule("", null, shown, h17)).toEqual({ countRules: `${shown}h`, text: `${shown}h` });
    });

  it("L12: an added 'hit under' takes the H17 figure's place also where that is stored for this table alone", () => {
    const removed = remove(null, "h11vA", s17).countRules; // the S17 double goes: the H17 figure is now h11vAb-1Hh
    expect(at("h11vA", removed, h17)).toEqual(["h11vAb-1H"]);
    const added = saveRule(removed, null, "h11vAb-3H", h17).countRules;
    expect([at("h11vA", added, h17), at("h11vA", added, s17)]).toEqual([["h11vAb-3H*"], []]);
    const changed = saveRule(added, "h11vAb-3Hh", "h11vAb-4H", h17).countRules;
    expect(saveRule(changed, "h11vAb-4Hh", "h11vAb-3H", h17).countRules).toBe(added);
  });

  it("a removal brings nothing back into view", () => {
    // 'under -3' hides the H17 figure; removing it must not show that again
    const saved = remove("h11vAg1D,h11vAb-3H", "h11vA", h17).countRules;
    expect([at("h11vA", saved, h17), at("h11vA", saved, s17)]).toEqual([[], ["h11vAb-3H*", "h11vAg1D"]]);
  });

  it("changes an unlettered figure equal to the H17 one, though at this table only the standard rule can then say it", () => {
    const saved = remove("h15vAg-1R", "h15vA", s17).countRules;
    expect([saved, at("h15vA", saved, h17)]).toEqual(["h15vAg-1Rh", ["h15vAg-1R"]]);
  });

  it("other cells are changed in place, with no letter", () => {
    expect(saveRule(null, "h16v10g1S", "h16v10g4S", h17).countRules).toBe(std("h16v10g1S", "h16v10g4S"));
    expect(remove(null, "h16v10", h17).countRules).toBe(std("h16v10g1S"));
    // (a lettered rule there is not the editor's: one added beside it is hidden at that table)
    expect(saveRule("h9v3g1Dh", null, "h9v3g3D", h17)).toEqual({ countRules: "h9v3g1Dh,h9v3g3D", text: "h9v3g3D" });
  });

  it("refuses a 41st rule, a 4th shown in a cell, and a text the server would not take, on a removal too", () => {
    const forty = `${STANDARD_RULES},${Array.from({ length: 18 }, (_, i) => `h${5 + (i % 9)}v${3 + Math.floor(i / 9)}g7H`).join(",")}`;
    expect(forty.split(",")).toHaveLength(MAX_RULES);
    expect(saveRule(forty, "h11vAg1D", "h11vAb-3H", h17)).toEqual({ error: "A strategy holds up to 40 count rules. Remove one first." });
    expect(saveRule(forty, "h16v10g1S", "h16v10g4S", h17).countRules.split(",")).toHaveLength(MAX_RULES); // one in place of another
    expect(noRoom("h15vAg1R,h15vAg3S,h15vAg5H", "h15vA", h17)).toBe("A cell takes up to 3 count rules for each kind of table.");
    expect(noRoom("h15vAg1Rh,h15vAg3Sh,h15vAg5H", "h15vA", s17)).toBeNull(); // one shown there
    const long = ["h10vAg4D", ...Array(37).fill("p10v10b-20Ph"), "h9v10b-10H"].join(",");
    expect(long).toHaveLength(MAX_TEXT);
    expect(remove(long, "h10vA", h17)).toEqual({ error: "Your count rules would be too long to save. Remove another rule first." });
  });

  it("L13: names the four cells whose figure differs, and no other", () => {
    const cells = ["insurance", ...[...Array.from({ length: 16 }, (_, i) => `h${i + 5}`), ...Array.from({ length: 8 }, (_, i) => `s${i + 13}`), ...["2", "3", "4", "5", "6", "7", "8", "9", "10", "A"].map((r) => `p${r}`)]
      .flatMap((row) => UPS.map((up) => `${row}v${up}`))];
    expect(cells).toHaveLength(341);
    expect(cells.filter(differsAtH17).sort()).toEqual(["h10vA", "h11vA", "h12v6", "h15vA"]);
  });
});

// #260: everything that reads rules reads the table's letter. The oracle: at a table, a list with rules for each table behaves as the list
// that holds that table's rules with no letter (no figure here is a standard one, so nothing is replaced by the H17 figure).
describe("a list with rules for each table, followed everywhere (#260)", () => {
  const LETTERED = [["h10vAg5Dh", "h10vAg2Ds"], ["h11vAb4Hh", "h11vAg3Ds"], ["h15vAg4Rh", "h15vAg-2Rs"], ["h12v6b2Hh", "h12v6b-4Hs"]];
  const replaced = ["h10vAg4D", "h11vAg1D", "h15vAg1R", "h12v6b-1H"];
  const rest = STANDARD_RULES.split(",").filter((r) => !replaced.includes(r));
  const both = [...rest, ...LETTERED.flat()].join(",");
  const HANDS = [["h10vA", ["6", "4"], "A"], ["h11vA", ["6", "5"], "A"], ["h15vA", ["10", "5"], "A"], ["h12v6", ["10", "2"], "6"]];
  const TABLES = [["hits", true, 0], ["stands on", false, 1]].map(([name, dealerHitsSoft17, column]) => [
    name, table({ dealerHitsSoft17 }), [...rest, ...LETTERED.map((pair) => pair[column].slice(0, -1))].join(","),
  ]);

  it("the two tables do play it differently", () => {
    for (const [, ranks, against] of HANDS) {
      const moves = TABLES.map(([, settings]) => Array.from({ length: 21 }, (_, i) => move(ranks, against, own(both), i - 10, ALL, settings)).join());
      expect(moves[0], ranks.join()).not.toBe(moves[1]);
    }
  });

  describe.each(TABLES)("where the dealer %s soft 17", (_, settings, plain) => {
    const mine = own(both);
    const like = own(plain);

    it("Coach, grading, the round's tip and its mistakes, at every count", () => {
      for (const [cell, ranks, against] of HANDS) {
        for (let tc = -8; tc <= 8; tc++) {
          const [got, wanted] = [mine, like].map((strategy) => recommend(hand(...ranks), up(against), ALL, strategy, tc, settings));
          expect([got.action, got.deviation?.index], `${cell} ${tc}`).toEqual([wanted.action, wanted.deviation?.index]);
          expect(explain(got)).toBe(explain(wanted));
          for (const made of ["hit", "stand", "double", "surrender"]) {
            const decision = { tag: 1, spot: 0, phase: "play", action: made, ranks, up: against === "A" ? "ace" : against, tc, legal: ALL, stake: 10 };
            expect(gradeDecision(decision, mine, settings)).toEqual(gradeDecision(decision, like, settings));
            const round = (strategy) => ({
              n: 0, strategy, settings, hands: [{ tag: 1, spot: 0, cards: ranks.map(card), bet: 10, payout: 0, result: "Lose" }],
              dealer: { cards: ["10", "9"].map(card), total: 19 }, decisions: [decision],
            });
            expect(roundTip(round(mine), {})).toBe(roundTip(round(like), {}));
            expect(findMistakes([decision], mine, settings, {}).length).toBe(findMistakes([decision], like, settings, {}).length);
          }
        }
      }
    });

    it("insurance and the chart's marks", () => {
      for (let tc = -8; tc <= 8; tc++) {
        expect(recommendOffer("insurance", hand("10", "6"), up("A"), ALL, mine, tc, settings).action).toBe(recommendOffer("insurance", hand("10", "6"), up("A"), ALL, like, tc, settings).action);
      }
      for (const [cell] of [...HANDS, ["p5vA"], ["p6v6"]]) {
        for (const code of ["H", "S", "D", "R"]) {
          expect(countRulesAt(cell, code, true, settings, both), `${cell} ${code}`).toEqual(countRulesAt(cell, code, true, settings, plain));
        }
      }
    });

    it("the simulator keeps the letters and plays this table's", () => {
      const raw = (countRules) => ({ v: 1, rules: { ...settings }, spots: 1, rounds: 10000, bankroll: 1_000_000, bet: 10, seed: 7, strategy: { name: "Mine", chart: null, deviations: true, betRamp: null, countRules } });
      const params = cleanParams(raw(both));
      expect(params.strategy.countRules).toBe(both);
      expect(params.rules.dealerHitsSoft17).toBe(settings.dealerHitsSoft17);
      expect(playRun(params)).toEqual(playRun(cleanParams(raw(plain))));
    }, 60_000);
  });

  it("the working copy and a kept draft hold the letters, and a letter alone makes it dirty", () => {
    const draft = draftOf({ id: "id", name: "Mine", chart: "S".repeat(340), deviations: true, betRamp: null, countRules: both }, true);
    expect([recordOf(draft).countRules, isDirty(draft)]).toEqual([both, false]);
    expect(isDirty({ ...draft, countRules: both.replace("h10vAg5Dh", "h10vAg5Ds") })).toBe(true);
    keepDraft("alice", draft);
    expect(takeDraft("alice").countRules).toBe(both);
    sessionStorage.clear();
    expect(strategyNote(own(both))).toBe(strategyNote(own(TABLES[0][2])));
  });
});
