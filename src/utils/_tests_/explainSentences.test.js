// Every sentence the tip line's "i" can say (#252), listed here by hand from the spec. The test drives the real recommender over the tables,
// hands, counts and charts that reach each branch, so an unlisted sentence, a missing one, an "undefined" or a wrong article fails.
// {dealer} is "a 2".."a 10", "an 8" or "an ace"; other {..} are numbers.
import { describe, it, expect } from "vitest";
import { handActions } from "../blackjackLogic";
import { recommend, recommendOffer, blockedChoice, STRATEGIES } from "../strategy/recommend";
import * as words from "../strategy/explain";
import { initialGameState } from "../gameReducer";
import { RULE_PRESETS } from "../rulePresets";

const SENTENCES = [
  // the count decided
  "Insurance pays off from count {index}.",
  "Take even money from count {index}.",
  "At count {index} or more, stand.",
  "At count {index} or more, split.",
  "At count {index} or more, double.",
  "At count {index} or more, surrender.",
  "Under count {index}, hit.",
  // the player's own chart differs from basic strategy
  "Your chart says hit.",
  "Your chart says stand.",
  "Your chart says double.",
  "Your chart says split.",
  "Your chart says surrender.",
  "Your chart says not to surrender.",
  // offers
  "Blackjack pays only 6:5, so take the sure 1 to 1.",
  "Insurance loses money unless many tens are left.",
  "On average, your blackjack earns more without it.",
  "Playing on is worth more than half your bet.",
  // basic strategy's reasons
  "You'd lose this often, so taking half back is better.",
  "Two hands beat playing a 12 or a 16.",
  "Two hands beat one against {dealer}.",
  "Keep your 20. It's very strong.",
  "You can't bust, and the dealer's {up} is weak.",
  "You have the edge: double against {dealer}.",
  "You can't bust, and the hand can get better.",
  "One card can't bust you.",
  "On average, standing on {total} against {dealer} loses more than hitting.",
  "Soft {total} is strong enough.",
  "{total} is strong enough. Another card likely hurts.",
  "The dealer's {up} busts often. Don't bust first.",
  "Standing is best for {total} against {dealer}.",
];

const V = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const card = (v) => ({ value: v, rank: v === 11 ? "ace" : String(v) });
const HANDS = [
  ...V.flatMap((a) => V.filter((b) => b >= a).map((b) => [a, b])),
  [2, 3, 4], [4, 4, 4], [5, 5, 5], [2, 2, 11], [11, 2, 4], [3, 3, 10],
];
const tables = [];
for (const deckCount of [1, 6]) for (const dealerHitsSoft17 of [true, false]) for (const surrender of ["late", "early"]) {
  for (const hole of ["drawEarly_Check", "drawAfter"]) tables.push({ ...initialGameState.settings, ...RULE_PRESETS.Vegas, deckCount, dealerHitsSoft17, surrender, dealerHoleBehaviour: hole });
}

function collect() {
  const seen = new Map(); // normalised sentence -> the raw ones
  const note = (raw) => {
    const key = raw
      .replace(/([Aa]gainst) an? (?:\d+|ace)/g, "$1 {dealer}")
      .replace(/(dealer's) \d+/, "$1 {up}")
      .replace(/(count) [+-]?\d+/, "$1 {index}")
      .replace(/(standing on|Soft|best for) \d+/, "$1 {total}").replace(/^\d+ (is strong)/, "{total} $1");
    (seen.get(key) ?? seen.set(key, new Set()).get(key)).add(raw);
  };
  const ask = (hand, up, settings, strategy, tc, mine) => {
    const legal = handActions(hand, { cards: [card(up)] }, 1, 1000, settings);
    const basicRec = () => recommend(hand, card(up), legal, STRATEGIES.basic, tc, settings).action;
    note(words.explain(recommend(hand, card(up), legal, strategy, tc, settings), mine ? basicRec() : undefined));
    if (hand.cards.length !== 2) return;
    for (const offer of ["insurance", "evenMoney", "surrender"]) {
      // the offers the table can make: insurance and even money on an ace, early surrender in a peek game on an ace or ten
      if (offer !== "surrender" && up !== 11) continue;
      if (offer === "surrender" && !(settings.surrender === "early" && up >= 10)) continue;
      const rec = recommendOffer(offer, hand, card(up), legal, strategy, tc, settings);
      note(words.explain(rec, mine ? recommendOffer(offer, hand, card(up), legal, STRATEGIES.basic, tc, settings).action : undefined));
    }
  };
  const each = (settings, strategy, mine) => {
    for (const values of HANDS) for (const up of V) for (const tc of [-9, 0, 9]) ask({ cards: values.map(card), bet: 10 }, up, settings, strategy, tc, mine);
  };
  for (const settings of tables) for (const strategy of [STRATEGIES.basic, STRATEGIES["basic-dev"]]) each(settings, strategy, false);
  // 6:5 takes even money whatever the strategy
  each({ ...tables[0], blackjackPayout: "6:5" }, STRATEGIES.basic, false);
  // a player's own chart: every letter everywhere, with and without the count's plays
  for (const letter of "HSDdPpRrq") for (const deviations of [false, true]) {
    for (const surrender of ["late", "early"]) each({ ...tables[0], surrender }, { id: "mine", name: "Mine", chart: letter.repeat(340), deviations, betRamp: null }, true);
  }
  return seen;
}

describe("every sentence explain() can say (#252)", () => {
  const seen = collect();
  const raw = [...seen.values()].flatMap((set) => [...set]);

  it("is exactly the listed ones", () => {
    expect([...seen.keys()].sort()).toEqual([...SENTENCES].sort());
  });

  it("is whole sentences with the right article before 8 and ace, and nothing missing from them", () => {
    expect(raw.length).toBeGreaterThan(SENTENCES.length);
    for (const sentence of raw) {
      expect(sentence).toMatch(/^([A-Z]|1[0-9]|2[01]).*\.$/);
      expect(sentence).not.toMatch(/undefined|NaN|null|\[object|\{|\}| {2}/);
      expect(sentence, sentence).not.toMatch(/\ba (8|11|ace|A)\b/i);
      for (const [, word] of sentence.matchAll(/\ban (\w+)/g)) expect(["8", "ace"], sentence).toContain(word);
    }
    expect(raw).toEqual(expect.arrayContaining([
      "Two hands beat one against an 8.",
      "Two hands beat one against an ace.",
      "You have the edge: double against an ace.",
      "On average, standing on 16 against an 8 loses more than hitting.",
    ]));
  });

  it("only calls a 2 to 6 weak or often bust", () => {
    for (const sentence of raw) {
      // a chart of the player's own never gets basic strategy's reason where it differs, but may agree with it on the same cell
      const up = /dealer's (\w+)/.exec(sentence)?.[1];
      if (up) expect(["2", "3", "4", "5", "6"], sentence).toContain(up);
    }
  });

  it("names every other note by its offer or move, with no hole in any of them", () => {
    const notes = [
      ...["hit", "stand", "double", "split", "surrender"].map((m) => words.basicNote(m)),
      words.basicNote("decline", "insurance"), words.basicNote("decline", "evenMoney"), words.basicNote("decline", "surrender"), words.basicNote("surrender", "surrender"),
      ...["double", "split", "surrender"].map((m) => words.blockedNote(m)),
      // closeNote(other move, suggested move, offer)
      ...["hit", "double", "split", "surrender", "triple"].map((m) => words.closeNote(m, "stand")), words.closeNote("stand", "hit"),
      ...["insurance", "evenMoney", "surrender"].flatMap((offer) => [words.closeNote(offer, "decline", offer), words.closeNote("decline", offer, offer)]),
      words.winsMoreNote({ name: "Split", win: 0.4, ev: 0.1, approx: true }, { name: "Stand", win: 0.3, ev: 0.2 }),
      words.winsMoreNote({ name: "Stand", win: 0.4, ev: 0.3 }, { name: "Hit", win: 0.3, ev: 0.2 }),
      words.INSURANCE_NOTE, words.LATE_NOTE,
    ];
    expect(notes).toEqual([
      "Basic strategy says hit.", "Basic strategy says stand.", "Basic strategy says double.", "Basic strategy says split.", "Basic strategy says surrender.",
      "Basic strategy says not to take insurance.", "Basic strategy says not to take even money.", "Basic strategy says not to surrender.", "Basic strategy says surrender.",
      "Doubling is best here, but not possible now.", "Splitting is best here, but not possible now.", "Surrender is best here, but not possible now.",
      "Nearly even odds: hitting does about as well on average. Standing is still the suggestion.",
      "Nearly even odds: doubling does about as well on average. Standing is still the suggestion.",
      "Nearly even odds: splitting does about as well on average. Standing is still the suggestion.",
      "Nearly even odds: surrendering does about as well on average. Standing is still the suggestion.",
      "Nearly even odds: tripling does about as well on average. Standing is still the suggestion.",
      "Nearly even odds: standing does about as well on average. Hitting is still the suggestion.",
      "Nearly even odds: taking insurance does about as well on average. Saying no is still the suggestion.",
      "Nearly even odds: saying no does about as well on average. Taking insurance is still the suggestion.",
      "Nearly even odds: taking even money does about as well on average. Keeping your blackjack is still the suggestion.",
      "Nearly even odds: keeping your blackjack does about as well on average. Taking even money is still the suggestion.",
      "Nearly even odds: surrendering does about as well on average. Playing on is still the suggestion.",
      "Nearly even odds: playing on does about as well on average. Surrendering is still the suggestion.",
      "Split wins more often (about 40% vs 30%), but Stand earns more.",
      "Stand wins more often (40% vs 30%) and earns more with these cards.",
      "Insurance % is the chance of dealer blackjack.", "Surrender loses the whole bet if the dealer has blackjack.",
    ]);
    // blockedChoice only ever names a move blockedNote has words for
    const named = new Set();
    for (const values of HANDS) for (const up of V) for (const surrender of ["none", "late"]) {
      const settings = { ...tables[0], surrender };
      for (const letter of "HSDdPpRrq") {
        named.add(blockedChoice({ cards: values.map(card) }, card(up), {}, { chart: letter.repeat(340) }, settings));
      }
    }
    expect([...named].sort()).toEqual([null, "double", "split", "surrender"].sort());
  });
});
