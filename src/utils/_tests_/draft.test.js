// The strategy editor's working copy (#3).
import { describe, it, expect } from "vitest";
import { copyName, countRulesAt, draftOf, isDirty, rampInvalid, recordOf } from "../strategy/draft";
import { canDouble, earlyOffer } from "../blackjackLogic";
import { basicChart } from "../strategy/charts";
import { recommend } from "../strategy/recommend";
import { SurrenderOptions } from "../constants/ruleOptions";
import { RULE_PRESETS } from "../rulePresets";

const record = { id: "a", name: "Mine", chart: "H".repeat(340), deviations: true, betRamp: null };

describe("draftOf / recordOf", () => {
  it("round-trips a record, with and without a ramp; an unused ramp starts as the built-in one", () => {
    expect(recordOf(draftOf(record, true))).toEqual(record);
    expect(draftOf(record, true)).toMatchObject({ bet: false, unit: "25", units: ["1", "1", "2", "4", "8"] });
    const ramped = { ...record, betRamp: "10:1,2,3,4,5" };
    expect(recordOf(draftOf(ramped, true))).toEqual(ramped);
  });

  it("is dirty only while what a save would send differs from what was opened", () => {
    const draft = draftOf(record, true);
    expect(isDirty(null)).toBe(false);
    expect(isDirty(draft)).toBe(false);
    expect(isDirty({ ...draft, name: " Mine ", error: "x", unit: "99" })).toBe(false); // trimmed; the ramp is off
    expect(isDirty({ ...draft, name: "Other" })).toBe(true);
    expect(isDirty({ ...draft, bet: true })).toBe(true);
  });
});

describe("rampInvalid", () => {
  const ramp = (patch) => ({ bet: true, unit: "25", units: ["1", "1", "2", "4", "8"], ...patch });

  it("ignores the fields while there is no ramp", () => {
    expect(rampInvalid(ramp({ bet: false, unit: "x" }))).toBe(false);
  });

  it.each([["1"], ["99999"]])("takes unit %s with units 0 to 999", (unit) => {
    expect(rampInvalid(ramp({ unit, units: ["0", "1", "10", "100", "999"] }))).toBe(false);
  });

  it.each(["", "0", "00000", "100000", "-1", "1.5", "1e3", " 5"])("refuses unit %j", (unit) => {
    expect(rampInvalid(ramp({ unit }))).toBe(true);
  });

  it.each(["", "1000", "-1", "1.5", "a"])("refuses %j units", (units) => {
    expect(rampInvalid(ramp({ units: ["1", "1", units, "4", "8"] }))).toBe(true);
  });
});

describe("copyName", () => {
  it("adds 'copy' to the trimmed name", () => {
    expect(copyName(" Mine ")).toBe("Mine copy");
  });

  it("cuts the name to 35 so ' copy' fits in 40: a 40-character name's copy has a different name", () => {
    expect(copyName("a".repeat(40))).toBe(`${"a".repeat(35)} copy`);
    expect(copyName("a".repeat(35))).toBe(`${"a".repeat(35)} copy`);
  });

  it("never cuts a surrogate pair in half", () => {
    const name = `${"a".repeat(34)}\u{1F0A1}`; // the pair straddles the 35th unit
    expect(copyName(name)).toBe(`${"a".repeat(34)} copy`);
  });
});

describe("countRulesAt (#252): the count marks of a chart cell", () => {
  const rules = (patch) => ({ ...RULE_PRESETS.Vegas, dealerHitsSoft17: false, surrender: SurrenderOptions.LATE, ...patch });
  const marks = (cell, code, settings) => countRulesAt(cell, code, true, settings).map((r) => `${r.mark} ${r.text}`);

  it("says nothing with deviations off", () => {
    expect(countRulesAt("h16v10", "H", false, rules())).toEqual([]);
  });

  it("follows the soft 17 rule: the figures against an ace and 12 v 6 differ when the dealer hits it", () => {
    expect(marks("h11vA", "H", rules())).toEqual(["+1 at count +1 or more, double"]);
    expect(marks("h12v6", "S", rules())).toEqual(["<-1 under count -1, hit"]);
    const h17 = rules({ dealerHitsSoft17: true });
    expect(marks("h11vA", "D", h17)).toEqual(["<-1 under count -1, hit"]);
    expect(marks("h12v6", "S", h17)).toEqual(["<-3 under count -3, hit"]);
    expect(marks("h10vA", "H", h17)).toEqual(["+3 at count +3 or more, double"]);
    expect(marks("h15vA", "R", h17)).toEqual(["<-1 under count -1, hit"]);
  });

  it("follows the surrender rule", () => {
    expect(marks("h15v10", "H", rules())).toEqual(["+0 at count 0 or more, surrender", "+4 at count +4 or more, stand when you can't surrender"]);
    expect(marks("h15v10", "R", rules())).toEqual(["<0 under count 0, hit", "+4 at count +4 or more, stand when you can't surrender"]);
    expect(marks("h15v10", "H", rules({ surrender: SurrenderOptions.NONE }))).toEqual(["+4 at count +4 or more, stand"]);
    expect(marks("h16v10", "R", rules())).toEqual(["+1 at count +1 or more, stand when you can't surrender"]);
    expect(marks("h14v10", "R", rules())).toEqual([]); // the chart surrenders anyway
  });

  it("reads a pair that is not split as its total too", () => {
    expect(marks("p5v10", "H", rules())).toEqual(["+4 at count +4 or more, double"]);
    expect(marks("p10v6", "S", rules())).toEqual(["+4 at count +4 or more, split"]);
    expect(marks("pAvA", "P", rules())).toEqual([]);
  });

  // The oracle is what `recommend` really plays with that letter in that place: the marks must say exactly the moves the count changes.
  const UPS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "A"];
  const ROWS = [
    ...Array.from({ length: 16 }, (_, i) => [`h${i + 5}`, i]),
    ...Array.from({ length: 8 }, (_, i) => [`s${i + 13}`, i + 16]),
    ...["2", "3", "4", "5", "6", "7", "8", "9", "10", "A"].map((v, i) => [`p${v}`, i + 24]),
  ];
  const hand = (row) => {
    const n = row === "pA" ? 11 : Number(row.slice(1));
    const of = (...values) => ({ cards: values.map((value) => ({ value, rank: value === 11 ? "ace" : String(value) })) });
    if (row[0] === "p") return of(n, n);
    if (row[0] === "s") return of(11, n - 11 || 11);
    if (n > 19) return of(10, n - 12, 2); // hard 20 is no two-card hand but a pair
    const first = n <= 11 ? 2 : n - 10;
    return of(first, n - first);
  };
  it.each(Object.values(SurrenderOptions))("agrees with recommend in every cell, for every letter, with surrender %s", (surrender) => {
    const wrong = [];
    for (const dealerHitsSoft17 of [false, true]) for (const doubleAfterSplit of [false, true]) {
      const settings = rules({ surrender, dealerHitsSoft17, doubleAfterSplit });
      for (const [row, index] of ROWS) for (const [c, up] of UPS.entries()) for (const code of "HSDdPpRrq") {
        const cell = `${row}v${up}`;
        const upCard = { value: up === "A" ? 11 : Number(up), rank: up === "A" ? "ace" : up };
        const basic = basicChart(settings); // one cell changed, so the standard figures stand everywhere else
        const chart = basic.slice(0, index * 10 + c) + code + basic.slice(index * 10 + c + 1);
        const held = hand(row);
        const found = countRulesAt(cell, code, true, settings, undefined, chart).map(({ text }) => {
          const [, side, at, move, only] = /^(at|under) count ([+-]?\d+)(?: or more)?, (hit|stand|double|split|surrender)(?: when you (can|can't) surrender)?$/.exec(text);
          return { under: side === "under", at: Number(at), move, only };
        });
        const offered = earlyOffer(upCard, settings) || surrender === SurrenderOptions.NONE || (surrender === SurrenderOptions.EARLY_NO_ACE && up === "A");
        // with surrender to be had on the turn (where the rules allow one), and without
        for (const canGiveUp of offered ? [false] : [true, false]) {
          const legal = { hit: true, double: held.cards.length === 2 && canDouble(held, settings), split: row[0] === "p", surrender: canGiveUp };
          const base = recommend(held, upCard, legal, { chart, deviations: false }, 0, settings).action;
          for (let tc = -8; tc <= 8; tc++) {
            const played = recommend(held, upCard, legal, { chart, deviations: true }, tc, settings).action;
            // a surrender mark and a "when you can" one speak of the hand that may surrender, a "when you can't" one of the hand that may not
            const applies = found.filter((r) => (r.under ? tc < r.at : tc >= r.at) && !(r.only && (r.only === "can") !== canGiveUp) && !(r.move === "surrender" && !canGiveUp)
              && !(r.move === "double" && !legal.double));
            const said = applies.length ? applies[0].move : base;
            if (said !== played) wrong.push(`${cell} ${code} h17=${dealerHitsSoft17} das=${doubleAfterSplit} canGiveUp=${canGiveUp} tc=${tc}: marks say ${said}, recommend plays ${played}`);
          }
        }
      }
    }
    expect(wrong.slice(0, 15)).toEqual([]);
  });
});
