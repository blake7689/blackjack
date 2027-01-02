// Whole seeded sessions played through the real reducer, as GameProvider drives it, for mockRounds.test.js and oddsMonteCarlo.test.js (#238).
// The same seed plays the same session, so a failure is replayed by its seed. What is right or wrong is judge.js's business, not this file's.
import { gameReducer, initialGameState, nextAutoAction } from "../gameReducer";
import { createShoe, mulberry32 } from "../cards";
import { RULE_PRESETS } from "../rulePresets";
import { STRATEGIES } from "../strategy/recommend";
import { PRESETS } from "../strategy/betting";
import { tipFor } from "../strategy/advice";
import { legalMoves } from "./judge";

const HOLES = ["drawEarly_Check", "drawEarly_NoCheck", "drawAfter"];
const COUNTED_BETS = ["count", "martingale", "paroli", "1326", "flat"];

// Half the tables are a preset with one of the deck counts the published charts cover, half are any mix of rules.
function mockSettings(rng) {
  const pick = (list) => list[Math.floor(rng() * list.length)];
  const yes = (p = 0.5) => rng() < p;
  const common = { includeCutCard: yes(0.8), handSpots: pick([1, 1, 2, 3]), tripleDown: yes(0.3), tripleDrawsOnBust: yes(), doubleFaceDown: yes(0.3),
    resetInitialBet: yes(), strategyHelp: "coach", chipValues: "1,5,25,100", currency: "USD" };
  const preset = yes() ? pick(Object.keys(RULE_PRESETS)) : null;
  const rules = preset ? { ...RULE_PRESETS[preset], deckCount: pick([1, 2, 4, 6, 8]) } : {
    deckCount: pick([1, 1, 2, 3, 6, 8]), dealerHoleBehaviour: pick(HOLES), dealerHitsSoft17: yes(), blackjackPayout: pick(["3:2", "6:5"]),
    doubleOn: pick(["any", "9-11", "10-11"]), doubleAfterSplit: yes(), maxSplitHands: pick([0, 2, 3, 4]), resplitAces: yes(), hitSplitAces: yes(),
    noHoleCardLoss: pick(["all", "original"]), surrender: pick(["none", "late", "early", "earlyNoAce"]), insurance: yes(0.8), splitDeal: pick(["one", "both"]),
    blackJackOnSplit: yes(), dealerDrawsOnPlayerBust: yes(), dealerDrawsOnceOn21: yes(), dealerDrawsOnPlayerBlackjack: yes(), blackjackPaysImmediately: yes(),
  };
  return { preset, settings: { ...initialGameState.settings, ...common, ...rules } };
}

const TYPES = { hit: "HIT", stand: "STAND", double: "DOUBLE", triple: "TRIPLE", split: "SPLIT", surrender: "SURRENDER", insurance: "TAKE_INSURANCE", evenMoney: "EVEN_MONEY", decline: "DECLINE_OFFERS" };

// The hand as judge.js reads it.
export const plain = (h) => ({ cards: [...h.cards, ...h.hiddenCards].map((c) => c.rank), bet: h.bet, first: h.baseStake, insurance: h.insurance ?? 0,
  split: !!h.isSplit, surrendered: !!h.surrendered, evenMoney: !!h.evenMoney });
export const movesOf = (s, bank) => {
  const hand = s.hands[s.selectedHandIndex];
  return legalMoves(plain(hand), s.dealer.cards[0].rank, s.hands.filter((h) => h.spot === hand.spot).length, bank, s.settings);
};

// `watch` (each optional) sees: step({ before, after, bank, fresh }) after every action, `fresh` being the ids of a new shoe asked for in it;
// betting({ s, bank, bettingId, tip }) before each deal, decision({ s, bank, coach, preset }) before every choice (true ends the session there), and
// round({ s, start, bank, staked }) once it is settled. Answers the rounds played.
export function playSession(seed, rounds, watch) {
  const rng = mulberry32(seed);
  const pick = (list) => list[Math.floor(rng() * list.length)];
  const { preset, settings } = mockSettings(rng);
  const obeys = rng() < 0.5; // plays Coach's move, else any legal one
  const bettingId = pick(COUNTED_BETS);
  let bank = pick([200, 1000, 1e6]);
  let s = { ...initialGameState, settings, strategy: pick([STRATEGIES.basic, STRATEGIES.basic, STRATEGIES["basic-dev"]]), betting: PRESETS.find((p) => p.id === bettingId) };
  let logged = s.creditSeq;
  let staked = 0;

  const step = (action) => {
    let fresh = null;
    const newShoe = () => {
      const shoe = createShoe(settings.deckCount, settings.includeCutCard, rng);
      fresh = new Set(shoe.filter((c) => c.type === "card").map((c) => c.id));
      return shoe;
    };
    const before = s;
    const needsShoe = action.type === "START_GAME" || action.type === "END_ROUND";
    s = gameReducer(s, { refill: newShoe, credits: bank, handIdx: s.selectedHandIndex, ...(needsShoe && { shoe: newShoe() }), ...action });
    // the player's balance and the ledger, as PlayerProvider moves them
    for (const e of s.creditEvents) {
      if (e.seq <= logged) continue;
      logged = e.seq;
      if (e.kind === "bet") staked += e.amount;
      bank += e.kind !== "bet" ? e.amount : e.alreadyDeducted ? 0 : -e.amount;
    }
    while (s.pendingBets.length) s = gameReducer(s, { type: "BET_CONFIRMED", seq: s.pendingBets[0].seq });
    s = gameReducer(s, { type: "SIZE_BETS", balance: bank + s.betCircle }); // GameProvider's effect (#260)
    watch.step?.({ before, after: s, bank, fresh, action });
  };

  step({ type: "START_GAME" });
  let played = 0;
  for (; played < rounds; played++) {
    const start = bank + s.betCircle;
    if (s.betCircle === 0) {
      const most = Math.floor(bank / settings.handSpots);
      if (most < 5) break;
      step({ type: "ADD_BET", spots: Array(settings.handSpots).fill(Math.min(most, pick([5, 10, 15, 25, 100]))) });
    }
    staked = 0;
    watch.betting?.({ s, bank, bettingId, tip: tipFor(s, { credits: bank, busy: false }) });
    step({ type: "DEAL" });
    while (s.phase !== "postRound") {
      const auto = nextAutoAction(s);
      if (auto) {
        step({ type: auto });
        continue;
      }
      const coach = tipFor(s, { credits: bank, busy: false }).rec[0];
      if (watch.decision?.({ s, bank, coach, preset })) return played;
      const hand = s.hands[s.selectedHandIndex];
      const can = s.phase === "offers" ? { ...s.offers, insurance: s.offers.insurance && bank >= hand.bet / 2, peek: false } : movesOf(s, bank);
      const open = [s.phase === "offers" ? "decline" : "stand", ...Object.keys(can).filter((m) => can[m])];
      const move = obeys ? coach : pick(open);
      const before = s; // a refused move answers the same state
      step({ type: TYPES[move] });
      if (s === before) throw new Error(`seed ${seed}: the game refused ${move}, one of ${open}`);
    }
    watch.round?.({ s, start, bank, staked });
    step({ type: "CONTINUE" });
    step({ type: "END_ROUND" });
  }
  return played;
}
