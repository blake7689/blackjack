// #260 L13: lists saved before rules could end in h or s (no letters) play and show exactly as before, at both kinds of table. The
// reference below is the reading logic as it was (origin/main 167bd93, strategy/deviations.js), compared over seeded random lists.
import { describe, it, expect, vi } from "vitest";

const use = vi.hoisted(() => ({ old: null }));
// recommend() and the chart marks read their rules through rulesFor: this lets them be asked with the old one.
vi.mock("../strategy/deviations", async (original) => {
  const now = await original();
  return { ...now, rulesFor: (countRules, settings) => (use.old ?? now.rulesFor)(countRules, settings) };
});

import { mulberry32 } from "../cards";
import { initialGameState } from "../gameReducer";
import { RULE_PRESETS } from "../rulePresets";
import { SurrenderOptions } from "../constants/ruleOptions";
import { DealerHoleOptions } from "../constants/dealerHoleOptions";
import { card, recommend, recommendOffer } from "../strategy/recommend";
import { basicChart } from "../strategy/charts";
import { DEVIATIONS, INSURANCE, rulesFor, ruleText, STANDARD_RULES } from "../strategy/deviations";
import { countRulesAt } from "../strategy/draft";

// ---- the reference: the old logic, copied ----

const LETTERS = { H: "hit", S: "stand", D: "double", P: "split", R: "surrender", I: "insurance" };
const INDEX = "0|-?(?:[1-9]|1[0-9]|20)";
const RULE = new RegExp(`^(?:((?:h(?:[5-9]|1[0-9]|20)|s(?:1[3-9]|20)|p(?:[2-9]|10|A))v(?:[2-9]|10|A))([gb])(${INDEX})([HSDPR])|insg(${INDEX})I)$`);

function parseRule(text) {
  const parts = RULE.exec(text);
  if (!parts) return null;
  const [, cell, way, index, letter, insurance] = parts;
  if (!cell) return { cell: INSURANCE.cell, index: Number(insurance), action: INSURANCE.action };
  return { cell, index: Number(index), action: LETTERS[letter], ...(way === "b" && { below: true }) };
}

const listRules = (countRules) => (countRules ?? STANDARD_RULES).split(",").map(parseRule).filter(Boolean);

const H17 = {
  h10vA: { index: 3 },
  h15vA: { index: -1, noneBelow: true },
  h12v6: { index: -3 },
  h11vA: { index: -1, action: "hit", below: true, doubles: true },
};

function atH17(rule) {
  const figure = H17[rule.cell];
  if (!figure) return rule;
  if (!rule.own) return { ...rule, ...figure, stored: ruleText(rule) };
  return figure.noneBelow ? { ...rule, noneBelow: true } : rule;
}

const STANDARD = { own: [], standard: DEVIATIONS };
const parsed = new Map();
const hitting = new WeakMap();

function oldRulesFor(countRules, settings) {
  const found = written(countRules);
  if (!settings?.dealerHitsSoft17) return found;
  if (!hitting.has(found)) {
    const theirs = found.own.some((r) => r.cell === "h11vA" && r.below && r.action === "hit");
    hitting.set(found, { own: found.own, standard: found.standard.map(atH17).filter((r) => !(theirs && r.doubles)) });
  }
  return hitting.get(found);
}

function written(countRules) {
  if (typeof countRules !== "string") return STANDARD;
  let found = parsed.get(countRules);
  if (found) return found;
  found = { own: [], standard: [] };
  for (const rule of listRules(countRules)) {
    const like = DEVIATIONS.find((d) => d.cell === rule.cell && !d.below === !rule.below && d.action === rule.action);
    if (!like) found.own.push({ ...rule, own: true });
    else found.standard.push(like.index === rule.index ? like : { ...like, index: rule.index, own: true });
  }
  found.own.sort((a, b) => !!a.below - !!b.below || (a.below ? a.index - b.index : b.index - a.index));
  parsed.set(countRules, found);
  return found;
}

// ---- random lists as they could have been saved ----

const FOUR = ["h10vA", "h11vA", "h15vA", "h12v6"];
// the four cells, the pairs that also follow them, and cells of every other kind
const CELLS = [...FOUR, ...FOUR, "p5vA", "p6v6", "h16v10", "h15v10", "s18v9", "s13v2", "p8v10", "pAv6", "p10v10", "h5v2", "h20vA"];
const H17_FIGURES = ["h10vAg3D", "h11vAb-1H", "h15vAg-1R", "h12v6b-3H"];

function makeList(random) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const near = () => pick([-20, -10, -6, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 10, 20]);
  const rule = () => {
    const kind = random();
    if (kind < 0.1) return pick(H17_FIGURES);
    if (kind < 0.15) return `insg${near()}I`;
    if (kind < 0.4) return ruleText({ ...pick(DEVIATIONS.slice(1)), index: near() }); // a standard rule, moved or not
    if (kind < 0.5) return `h11vAb${near()}H`;
    const cell = pick(CELLS);
    return `${cell}${pick(["g", "g", "b"])}${near()}${pick(cell[0] === "p" ? ["H", "S", "D", "P", "R"] : ["H", "S", "D", "R"])}`;
  };
  // from the standard list (some rules moved or dropped), or from nothing; then more rules, duplicates included
  let list = random() < 0.6 ? STANDARD_RULES.split(",") : [];
  list = list.flatMap((r) => (random() < 0.08 ? [] : random() < 0.08 ? [ruleText({ ...DEVIATIONS.find((d) => ruleText(d) === r), index: near() })] : [r]));
  const more = Math.floor(random() * 12);
  for (let i = 0; i < more; i++) list.splice(Math.floor(random() * (list.length + 1)), 0, random() < 0.1 && list.length ? pick(list) : rule());
  return list.slice(0, 40).join(",");
}

const random = mulberry32(260);
const LISTS = [null, undefined, "", STANDARD_RULES, `${STANDARD_RULES},h11vAb-3H`, "h11vAb-1H", "h11vAg1D,h11vAb-1H", "h15vAg1R,h15vAg-1R", ...Array.from({ length: 600 }, () => makeList(random))];

// ---- the comparison ----
// rules are compared for every list; play and marks (slower) for the first FEW
const FEW = LISTS.slice(0, 90);

const vegas = RULE_PRESETS.Vegas;
const table = (patch) => ({ ...initialGameState.settings, ...vegas, dealerHitsSoft17: false, surrender: SurrenderOptions.LATE, ...patch });
const TABLES = [false, true].flatMap((dealerHitsSoft17) => [
  table({ dealerHitsSoft17 }),
  table({ dealerHitsSoft17, surrender: SurrenderOptions.NONE, dealerHoleBehaviour: DealerHoleOptions.EU, noHoleCardLoss: "all" }),
]);
const answer = (old, ask) => {
  use.old = old ? oldRulesFor : null;
  try {
    return ask();
  } finally {
    use.old = null;
  }
};
const said = ({ action, cell, deviation: d }) => (d ? `${action} ${cell} ${d.cell} ${d.index} ${d.action} ${!!d.below} ${!!d.noneBelow} ${!!d.own} ${d.stored} ${d.tc}` : `${action} ${cell}`);

const ALL = { hit: true, stand: true, double: true, split: true, surrender: true };
const LEGAL = [ALL, { ...ALL, surrender: false }, { ...ALL, surrender: false, double: false }, { ...ALL, split: false }];
const COUNTS = [-21, -20, -11, -10, -7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3, 4, 5, 6, 7, 10, 11, 20, 21];
const ranksOf = (cell) => {
  const [, type, row] = /^([hsp])(\d+|A)/.exec(cell);
  if (type === "p") return row === "A" ? ["ace", "ace"] : [row, row];
  if (type === "s") return ["ace", String(Number(row) - 11)];
  const first = Math.min(10, Number(row) - 2);
  return [String(first), String(Number(row) - first)];
};
const HANDS = [...new Set(CELLS)].map((cell) => ({ cell, hand: { cards: ranksOf(cell).map(card) }, up: card(cell.split("v")[1] === "A" ? "ace" : cell.split("v")[1]) }));

// a chart with some of the affected squares changed
function changedChart(settings, seed) {
  const r = mulberry32(seed);
  const chart = [...basicChart(settings)];
  const ROW_OF = { h: -5, s: 3, p: 22 };
  for (const { cell } of HANDS) {
    const [, type, row, up] = /^([hsp])(\d+|A)v(\d+|A)$/.exec(cell);
    const value = (rank) => (rank === "A" ? 11 : Number(rank));
    if (r() < 0.3) chart[(value(row) + ROW_OF[type]) * 10 + value(up) - 2] = "HSD"[Math.floor(r() * 3)];
  }
  return chart.join("");
}

describe("a list saved with no letters reads as it did before (#260)", () => {
  it("is a meaningful sample", () => {
    const joined = LISTS.filter(Boolean);
    for (const figure of [...H17_FIGURES, "h11vAb-3H"]) expect(joined.some((l) => l.split(",").includes(figure)), figure).toBe(true);
    expect(joined.some((l) => new Set(l.split(",")).size < l.split(",").length)).toBe(true); // duplicates
    expect(joined.every((l) => l.split(",").every((r) => RULE.test(r)))).toBe(true); // no letter anywhere
  });

  it("gives the same rules, own and standard, in the same order, at both tables", () => {
    for (const countRules of LISTS) {
      for (const settings of [undefined, table(), table({ dealerHitsSoft17: true })]) {
        expect(rulesFor(countRules, settings), `${countRules} ${settings?.dealerHitsSoft17}`).toEqual(oldRulesFor(countRules, settings));
      }
    }
  });

  it("recommends the same move, for the same reason, at every count, with a changed chart too", () => {
    const different = [];
    let asked = 0;
    FEW.forEach((countRules, n) => {
      const settings = TABLES[n % TABLES.length];
      const other = TABLES[(n + 2) % TABLES.length]; // the other soft 17 rule
      for (const rules of [settings, other]) {
        for (const chart of [null, changedChart(rules, n)]) {
          const strategy = { id: "x", name: "Mine", chart, deviations: true, betRamp: null, countRules };
          for (const { cell, hand, up } of HANDS) {
            for (const tc of COUNTS) {
              for (const legal of LEGAL) {
                const ask = () => said(recommend(hand, up, legal, strategy, tc, rules));
                const [was, is] = [answer(true, ask), answer(false, ask)];
                asked += 1;
                if (was !== is) different.push({ countRules, cell, tc, legal, h17: rules.dealerHitsSoft17, was, is });
              }
              const offer = () => said(recommendOffer("insurance", hand, up, ALL, strategy, tc, rules));
              if (answer(true, offer) !== answer(false, offer)) different.push({ countRules, tc, offer: "insurance" });
            }
          }
        }
        if (different.length) break;
      }
    });
    expect(different.slice(0, 3)).toEqual([]);
    expect(asked).toBeGreaterThan(200_000);
  }, 120_000);

  it("marks the chart's squares the same", () => {
    const different = [];
    FEW.forEach((countRules, n) => {
      for (const settings of [TABLES[n % TABLES.length], TABLES[(n + 2) % TABLES.length]]) {
        for (const chart of [basicChart(settings), changedChart(settings, n)]) {
          for (const { cell } of HANDS) {
            for (const code of ["H", "S", "D", "R", "q"]) {
              const ask = () => JSON.stringify(countRulesAt(cell, code, true, settings, countRules, chart));
              const [was, is] = [answer(true, ask), answer(false, ask)];
              if (was !== is) different.push({ countRules, cell, code, h17: settings.dealerHitsSoft17, was, is });
            }
          }
        }
      }
    });
    expect(different.slice(0, 3)).toEqual([]);
  }, 60_000);
});
