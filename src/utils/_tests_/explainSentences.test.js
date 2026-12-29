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
  "The count is {count}. From {index} up, insurance pays off.",
  "The count is {count}. From {index} up, take even money.",
  "The count is {count}. From {index} up, stand here.",
  "The count is {count}. From {index} up, split here.",
  "The count is {count}. From {index} up, double here.",
  "The count is {count}. From {index} up, surrender here.",
  "The count is {count}. Under {index}, hit here.",
  // the player's own chart differs from basic strategy
  "Your own chart says to hit here.",
  "Your own chart says to stand here.",
  "Your own chart says to double here.",
  "Your own chart says to split here.",
  "Your own chart says to surrender here.",
  "Your own chart says not to surrender here.",
  // offers
  "Blackjack pays only 6:5 here, so a sure 1 to 1 is worth more.",
  "Insurance loses money unless the shoe is rich in tens.",
  "Keeping your blackjack earns more over time than even money.",
  "This hand is worth more than half your bet, so play it.",
  // basic strategy's reasons
  "This hand loses so often that getting half back is the better deal.",
  "Split aces and eights: two new hands do better than a 12 or a 16.",
  "Against {dealer}, two hands do better than playing this pair as one.",
  "Keep your 20: splitting trades a very strong hand for two weaker ones.",
  "A soft hand can't bust with one more card, so double against a weak {up}.",
  "You have the edge here, so double your bet against {dealer}.",
  "A soft hand can't bust with one more card, and it can still improve.",
  "One card can't bust you, so take it.",
  "Standing on {total} against {dealer} loses more money over time than taking a card.",
  "Your soft {total} is already strong enough to stand on.",
  "{total} is strong enough: another card is more likely to hurt than help.",
  "The dealer's {up} busts often, so don't risk busting first.",
  "Standing is the best choice for {total} against {dealer}.",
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
      .replace(/(dealer's) \d+/, "$1 {up}").replace(/(a weak) \w+/, "$1 {up}")
      .replace(/(count is) [+-]?\d+/, "$1 {count}").replace(/(From|Under) [+-]?\d+/, "$1 {index}")
      .replace(/(Standing on|Your soft|choice for) \d+/, "$1 {total}").replace(/^\d+ (is strong)/, "{total} $1");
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
      "Against an 8, two hands do better than playing this pair as one.",
      "Against an ace, two hands do better than playing this pair as one.",
      "You have the edge here, so double your bet against an ace.",
      "Standing on 16 against an 8 loses more money over time than taking a card.",
    ]));
  });

  it("only calls a 2 to 6 weak or often bust", () => {
    for (const sentence of raw) {
      // a chart of the player's own never gets basic strategy's reason where it differs, but may agree with it on the same cell
      const up = /(?:a weak|dealer's) (\w+)/.exec(sentence)?.[1];
      if (up) expect(["2", "3", "4", "5", "6"], sentence).toContain(up);
    }
  });

  it("names every other note by its offer or move, with no hole in any of them", () => {
    const notes = [
      ...["hit", "stand", "double", "split", "surrender"].map((m) => words.basicNote(m)),
      words.basicNote("decline", "insurance"), words.basicNote("decline", "evenMoney"), words.basicNote("decline", "surrender"), words.basicNote("surrender", "surrender"),
      ...["double", "split", "surrender"].map((m) => words.blockedNote(m)),
      // "nearly" where the other move averages less, "just as good" where it averages at least as much
      ...[false, true].flatMap((asGood) => [
        ...["hit", "stand", "double", "split", "surrender", "triple"].map((m) => words.closeNote(m, undefined, asGood)),
        ...["insurance", "evenMoney", "surrender"].flatMap((offer) => [words.closeNote(offer, offer, asGood), words.closeNote("decline", offer, asGood)]),
      ]),
      words.winsMoreNote({ name: "Split", win: 0.4, ev: 0.1, approx: true }, { name: "Stay", win: 0.3, ev: 0.2 }),
      words.winsMoreNote({ name: "Stay", win: 0.4, ev: 0.3 }, { name: "Hit", win: 0.3, ev: 0.2 }),
      words.PERCENT_NOTE, words.INSURANCE_NOTE, words.LATE_NOTE,
    ];
    expect(notes).toEqual([
      "Basic strategy would hit.", "Basic strategy would stand.", "Basic strategy would double.", "Basic strategy would split.", "Basic strategy would surrender.",
      "Basic strategy would not take insurance.", "Basic strategy would not take even money.", "Basic strategy would not surrender.", "Basic strategy would surrender.",
      "Doubling is the first choice here, but you can't right now.", "Splitting is the first choice here, but you can't right now.", "Surrender is the first choice here, but you can't right now.",
      "Close call: hitting is nearly as good.", "Close call: standing is nearly as good.", "Close call: doubling is nearly as good.", "Close call: splitting is nearly as good.",
      "Close call: surrendering is nearly as good.", "Close call: tripling is nearly as good.",
      "Close call: taking insurance is nearly as good.", "Close call: saying no is nearly as good.", "Close call: taking even money is nearly as good.",
      "Close call: keeping your blackjack is nearly as good.", "Close call: surrendering is nearly as good.", "Close call: playing on is nearly as good.",
      "Close call: hitting is just as good.", "Close call: standing is just as good.", "Close call: doubling is just as good.", "Close call: splitting is just as good.",
      "Close call: surrendering is just as good.", "Close call: tripling is just as good.",
      "Close call: taking insurance is just as good.", "Close call: saying no is just as good.", "Close call: taking even money is just as good.",
      "Close call: keeping your blackjack is just as good.", "Close call: surrendering is just as good.", "Close call: playing on is just as good.",
      "Split wins more often (about 40% vs 30%), but Stay earns more on average.",
      "With the cards seen, though, Stay wins more often (40% vs 30%) and earns more.",
      "Percentages are your chance to win; ties aren't counted.", "Insurance shows the chance the dealer has blackjack.", "If the dealer has blackjack, surrender loses the whole bet.",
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
