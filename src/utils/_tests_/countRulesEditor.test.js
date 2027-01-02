// #260 L13/L14: the editor (saveRule / removeRule) over seeded random edit sequences at both kinds of table. The checks are worded from the
// behaviour, not from how the text is found: the other table keeps what it had, this one gets what it had less the old rule plus the new one.
import { describe, it, expect } from "vitest";
import { mulberry32 } from "../cards";
import { initialGameState } from "../gameReducer";
import { RULE_PRESETS } from "../rulePresets";
import { SurrenderOptions } from "../constants/ruleOptions";
import { card, recommend } from "../strategy/recommend";
import { DEVIATIONS, differsAtH17, MAX_RULES, MAX_TEXT, rulesFor, ruleText, STANDARD_RULES, validRules } from "../strategy/deviations";
import { removeRule, saveRule, storedAs } from "../strategy/draft";
import { COUNT_RULES } from "../../../e2e/fixtures.js";

const vegas = RULE_PRESETS.Vegas;
const table = (dealerHitsSoft17) => ({ ...initialGameState.settings, ...vegas, dealerHitsSoft17, surrender: SurrenderOptions.LATE });
const TABLES = { h: table(true), s: table(false) };
const FOUR = ["h10vA", "h11vA", "h15vA", "h12v6"];
const MOVES = ["hit", "stand", "double", "surrender"];
// what each table shows for the four standard rules
const FIGURE = {
  h: { h10vA: "h10vAg3D", h11vA: "h11vAb-1H", h15vA: "h15vAg-1R", h12v6: "h12v6b-3H" },
  s: Object.fromEntries(FOUR.map((cell) => [cell, ruleText(DEVIATIONS.find((d) => d.cell === cell))])),
};
const CELLS = [...new Set([...DEVIATIONS.map((d) => d.cell), "h9v3", "s18v9", "p5vA", ...FOUR])];
const OTHER_CELLS = ["h16v10", "h9v3", "p5vA", "s18v9"];

const shown = (countRules, cell, t) => {
  const { own, standard } = rulesFor(countRules, TABLES[t]);
  return [...own, ...standard].filter((r) => r.cell === cell);
};
const texts = (rules) => [...new Set(rules.map(ruleText))].sort();
const marked = (rules) => [...new Set(rules.map((r) => ruleText(r) + (r.own ? "*" : "")))].sort();

const ranks = { h10vA: ["6", "4"], h11vA: ["6", "5"], h15vA: ["10", "5"], h12v6: ["10", "2"], h16v10: ["10", "6"], h9v3: ["5", "4"], p5vA: ["5", "5"], s18v9: ["ace", "7"] };
const LEGAL = [
  { hit: true, stand: true, double: true, split: false, surrender: true },
  { hit: true, stand: true, double: false, split: false, surrender: false },
];
// every move at every count on the hand of a cell
const play = (countRules, cell, t) => {
  const up = cell.split("v")[1];
  const hand = { cards: ranks[cell].map(card) };
  const strategy = { id: "x", name: "Mine", chart: null, deviations: true, betRamp: null, countRules };
  const moves = [];
  for (let tc = -21; tc <= 21; tc++) for (const legal of LEGAL) moves.push(recommend(hand, card(up === "A" ? "ace" : up), legal, strategy, tc, TABLES[t]).action);
  return moves.join();
};

const NEXT = { h: "s", s: "h" };
const lettered = (countRules) => countRules.split(",").filter((r) => /[hs]$/.test(r));

// Accepted (b): a figure that was the player's own, stored with no letter and equal to the H17 one, reads as the standard rule at H17 once it
// has to be lettered.
const becameStandard = (before, after, rule) => before.own && !after.own && ruleText(before) === FIGURE.h[before.cell]
  && (before.stored ?? ruleText(before)) === ruleText(rule);

// One edit, checked. `op`: { cell, t, old (a shown rule, or null), next (text, or null to remove) }. Returns the list after it.
function edit(countRules, { cell, t, old, next }) {
  const settings = TABLES[t];
  const oldText = old && storedAs(old);
  const result = next === null ? removeRule(countRules, old, settings) : saveRule(countRules, oldText, next, settings);
  const label = `${countRules} | ${t} ${cell} ${oldText ?? "+"} -> ${next ?? "removed"}`;
  if (result.error) {
    expect(result.error, label).toMatch(/already a rule|up to 3 count rules|up to 40 count rules|too long to save/);
    return countRules;
  }
  const after = result.countRules;
  const where = `${label} => ${after}`;

  // the server takes it
  expect(after === "" || (validRules(after) && COUNT_RULES.test(after)), where).toBe(true);
  expect(after.split(",").length, where).toBeLessThanOrEqual(MAX_RULES);
  expect(after.length, where).toBeLessThanOrEqual(MAX_TEXT);
  // letters on the four cells only
  expect(lettered(after).filter((r) => !differsAtH17(r.split(/[gb]/)[0])), where).toEqual([]);

  // no other cell changes, at either table
  for (const other of CELLS.filter((c) => c !== cell)) {
    for (const at of ["h", "s"]) expect(marked(shown(after, other, at)), `${where}: ${other} at ${at}`).toEqual(marked(shown(countRules, other, at)));
  }

  // this table: what it showed, less the old rule, plus the new one
  const wasMine = shown(countRules, cell, t);
  // accepted (a): an added "hit under" of the player's own on 11 v A takes the H17 figure's place
  const aside = t === "h" && cell === "h11vA" && old === null && next && /^h11vAb-?\d+H$/.test(next) && next !== FIGURE.h.h11vA;
  const kept = wasMine.filter((r) => storedAs(r) !== oldText && !(aside && !r.own && r.below));
  const isMine = shown(after, cell, t);
  expect(texts(isMine), where).toEqual([...new Set([...kept.map(ruleText), ...(next ? [next] : [])])].sort());

  if (differsAtH17(cell)) {
    // the other table: exactly what it showed and played
    const other = NEXT[t];
    const was = shown(countRules, cell, other);
    const is = shown(after, cell, other);
    expect(texts(is), `${where}: other table`).toEqual(texts(was));
    let excepted = false;
    for (const rule of was) {
      const now = is.find((r) => ruleText(r) === ruleText(rule) && !!r.own === !!rule.own);
      if (now) continue;
      expect(other === "h" && is.some((r) => ruleText(r) === ruleText(rule) && becameStandard(rule, r, rule)), `${where}: ${ruleText(rule)} at ${other}`).toBe(true);
      excepted = true;
    }
    if (!excepted) expect(play(after, cell, other), `${where}: play at ${other}`).toBe(play(countRules, cell, other));
    // the table's own standard figure, typed, is the standard rule here
    if (next === FIGURE[t][cell]) expect(isMine.find((r) => ruleText(r) === next).own, where).toBeFalsy();
  }

  // what the picker needs: a stored text per row, no two alike, and the saved rule's to put the focus on
  for (const at of ["h", "s"]) {
    const stored = shown(after, cell, at).map(storedAs);
    expect(new Set(stored).size, `${where}: keys at ${at}`).toBe(stored.length);
    expect(stored.every((s) => after.split(",").includes(s)), `${where}: stored at ${at}`).toBe(true);
    expect(stored.length, `${where}: three a table`).toBeLessThanOrEqual(3);
  }
  if (next) expect(isMine.map(storedAs), where).toContain(result.text);
  return after;
}

// An edit as the picker could make it: Add on a cell, or Change / Remove on a rule it shows.
function randomOp(random, countRules, cells) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const cell = pick(cells);
  const t = pick(["h", "s"]);
  const rules = shown(countRules, cell, t);
  const kind = pick(rules.length ? ["add", "change", "change", "remove"] : ["add"]);
  const old = kind === "add" ? null : pick(rules);
  if (kind === "remove") return { cell, t, old, next: null };
  // mostly near the figures, so that changes meet the standard rules and each other
  const figure = random() < 0.4 ? pick([FIGURE.h[cell], FIGURE.s[cell]].filter(Boolean)) : undefined;
  const next = figure ?? `${cell}${pick(["g", "b"])}${pick([-3, -1, 0, 1, 2, 3, 4, 5])}${pick(["H", "S", "D", "R"])}`;
  if (old && ruleText(old) === next) return null; // the picker writes nothing then
  return { cell, t, old, next };
}

// A list as it was saved before letters: one rule per cell, way and count, three per cell.
function oldList(random) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  let list = random() < 0.7 ? STANDARD_RULES.split(",") : [];
  const more = Math.floor(random() * 10);
  for (let i = 0; i < more; i++) {
    const cell = pick(FOUR);
    const rule = random() < 0.3 ? pick([FIGURE.h[cell], FIGURE.s[cell]]) : `${cell}${pick(["g", "b"])}${pick([-3, -1, 0, 1, 3, 4, 5])}${pick(["H", "S", "D", "R"])}`;
    const same = (r) => r.startsWith(cell);
    const way = (r) => r.slice(0, -1);
    if (list.filter(same).length >= 3 || list.some((r) => way(r) === way(rule))) continue;
    list.push(rule);
  }
  return list.join(",");
}

describe("any run of edits in the picker, at either table (#260)", () => {
  it.each([
    ["from the standard list", () => null],
    ["from no rules", () => ""],
    ["from a list saved before letters", oldList],
  ])("keeps the other table as it was and shows this one as edited: %s", (_, start) => {
    let done = 0;
    let both = 0;
    for (let seed = 0; seed < 60; seed++) {
      const random = mulberry32(1000 + seed);
      let countRules = start(random);
      for (let step = 0; step < 30; step++) {
        const op = randomOp(random, countRules, random() < 0.85 ? FOUR : OTHER_CELLS);
        if (!op) continue;
        const after = edit(countRules, op);
        if (after !== countRules) done += 1;
        if (after && /h(,|$)/.test(after) && /s(,|$)/.test(after)) both += 1;
        countRules = after;
      }
    }
    expect(done).toBeGreaterThan(700);
    expect(both).toBeGreaterThan(100); // the runs do get lists with rules for each table
  }, 120_000);

  // 40 rules: an edit that would need a 41st is refused in words and the list stays
  it("stays within 40 rules and 500 characters on a full list", () => {
    const full = [...STANDARD_RULES.split(","), ...Array.from({ length: 18 }, (_, i) => `h${5 + (i % 9)}v${3 + Math.floor(i / 9)}g-10H`)].join(",");
    expect(full.split(",")).toHaveLength(MAX_RULES);
    const errors = new Set();
    let countRules = full;
    const random = mulberry32(40);
    for (let step = 0; step < 300; step++) {
      const op = randomOp(random, countRules, FOUR);
      if (!op) continue;
      const result = op.next === null ? removeRule(countRules, op.old, TABLES[op.t]) : saveRule(countRules, op.old && storedAs(op.old), op.next, TABLES[op.t]);
      if (result.error) errors.add(result.error);
      countRules = edit(countRules, op);
    }
    expect([...errors]).toContain("A strategy holds up to 40 count rules. Remove one first.");
  }, 60_000);
});

// Accepted exception (c) covers lists where two rules have merged into one; in the ordinary cases below the text is exactly restored.
describe("there and back again, from the standard list (#260)", () => {
  const rows = ["h", "s"].flatMap((t) => FOUR.map((cell) => [t, cell]));

  it.each(rows)("at %s, %s changed to any rule and back is the list as it was", (t, cell) => {
    const settings = TABLES[t];
    const [standard] = shown(STANDARD_RULES, cell, t);
    const original = ruleText(standard);
    const different = [];
    for (const way of ["g", "b"]) {
      for (let index = -20; index <= 20; index++) {
        for (const move of MOVES) {
          const next = `${cell}${way}${index}${{ hit: "H", stand: "S", double: "D", surrender: "R" }[move]}`;
          if (next === original) continue;
          const there = saveRule(null, storedAs(standard), next, settings);
          const changed = shown(there.countRules, cell, t).find((r) => ruleText(r) === next);
          const back = saveRule(there.countRules, storedAs(changed), original, settings).countRules;
          if (back !== STANDARD_RULES) different.push([next, back.split(",").filter((r) => r.startsWith(cell))]);
        }
      }
    }
    expect(different).toEqual([]);
  }, 60_000);

  it.each(rows)("at %s, %s removed and typed again is the list as it was", (t, cell) => {
    const [standard] = shown(STANDARD_RULES, cell, t);
    const removed = removeRule(null, standard, TABLES[t]).countRules;
    expect(shown(removed, cell, t)).toEqual([]);
    expect(saveRule(removed, null, ruleText(standard), TABLES[t]).countRules).toBe(STANDARD_RULES);
  });

  it.each(rows)("at %s, %s with a rule added and removed is the list as it was", (t, cell) => {
    const different = [];
    for (const way of ["g", "b"]) {
      for (const index of [-20, -5, -2, 0, 2, 6, 20]) {
        for (const move of ["H", "S", "D", "R"]) {
          const next = `${cell}${way}${index}${move}`;
          if (t === "h" && cell === "h11vA" && way === "b" && move === "H") continue; // accepted (a)
          const there = saveRule(null, null, next, TABLES[t]);
          if (there.error) continue;
          const back = removeRule(there.countRules, shown(there.countRules, cell, t).find((r) => ruleText(r) === next), TABLES[t]).countRules;
          if (back !== STANDARD_RULES) different.push([next, back.split(",").filter((r) => r.startsWith(cell))]);
        }
      }
    }
    expect(different).toEqual([]);
  });

  // accepted (a), pinned: the figure gives way to the added "hit under" and does not come back with its removal
  it("at h, an own 'hit under' added on 11 v A takes the standard figure's place, and its removal leaves none there", () => {
    const h = TABLES.h;
    const added = saveRule(null, null, "h11vAb-3H", h).countRules;
    expect(texts(shown(added, "h11vA", "h"))).toEqual(["h11vAb-3H"]);
    const removed = removeRule(added, shown(added, "h11vA", "h")[0], h).countRules;
    expect(shown(removed, "h11vA", "h")).toEqual([]);
    expect(texts(shown(removed, "h11vA", "s"))).toEqual(["h11vAg1D"]);
  });

  // accepted (b), pinned
  it("at h, an old unlettered own figure equal to the H17 one becomes the standard rule once a later edit has to letter it", () => {
    expect(shown("h15vAg-1R", "h15vA", "h")[0]).not.toHaveProperty("stored"); // before: read from the unlettered text
    const edited = removeRule("h15vAg-1R", shown("h15vAg-1R", "h15vA", "s")[0], TABLES.s).countRules;
    expect(edited).toBe("h15vAg-1Rh");
    expect(shown(edited, "h15vA", "h")[0].own).toBeFalsy();
  });
});

// "Fewest stored rules": no smaller set of the cell's rules, with or without letters, gives both tables the same rows.
describe("an edit stores as few rules as say it (#260)", () => {
  function* subsets(list, size, from = 0) {
    if (!size) yield [];
    else for (let i = from; i <= list.length - size; i++) for (const rest of subsets(list, size - 1, i + 1)) yield [list[i], ...rest];
  }

  it("over random edits on the four cells", () => {
    let checked = 0;
    for (let seed = 0; seed < 25; seed++) {
      const random = mulberry32(7000 + seed);
      let countRules = seed % 2 ? null : oldList(random);
      for (let step = 0; step < 15; step++) {
        const op = randomOp(random, countRules, FOUR);
        if (!op) continue;
        const result = op.next === null ? removeRule(countRules, op.old, TABLES[op.t]) : saveRule(countRules, op.old && storedAs(op.old), op.next, TABLES[op.t]);
        if (result.error) continue;
        countRules = result.countRules;
        const here = countRules.split(",").filter((r) => r.startsWith(op.cell));
        const rows = (list) => JSON.stringify(["h", "s"].map((t) => marked(shown(list.join(","), op.cell, t))));
        const wanted = rows(here);
        const bare = [...here.map((r) => r.replace(/[hs]$/, "")), FIGURE.h[op.cell], FIGURE.s[op.cell]];
        const candidates = [...new Set(bare.flatMap((r) => [r, `${r}h`, `${r}s`]))];
        for (let size = 0; size < here.length; size++) {
          for (const smaller of subsets(candidates, size)) expect(rows(smaller), `${here} could be ${smaller}`).not.toBe(wanted);
        }
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(200);
  }, 120_000);
});
