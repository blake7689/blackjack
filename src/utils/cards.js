// ---- BUILD DECK ----

const SUITS = ["hearts", "diamonds", "clubs", "spades"];
const RANKS = [
  { code: "2", value: 2, count: 1 }, { code: "3", value: 3, count: 1 }, 
  { code: "4", value: 4, count: 1 }, { code: "5", value: 5, count: 1 }, 
  { code: "6", value: 6, count: 1 }, { code: "7", value: 7, count: 0 }, 
  { code: "8", value: 8, count: 0 }, { code: "9", value: 9, count: 0 }, 
  { code: "10", value: 10, count: -1 }, 
  { code: "jack", value: 10, count: -1 }, 
  { code: "queen", value: 10, count: -1 }, 
  { code: "king", value: 10, count: -1 }, 
  { code: "ace", value: 11, altValue: 1, count: -1 },
];

// A small seeded generator for the simulator's shoes: the same seed gives the same numbers in [0, 1).
export function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Fisher-Yates shuffle //
function shuffle(arr, rng = Math.random) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
export { shuffle }; //for testing

// Build a single deck //
function buildDeck(deckIndex = 0) {
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      let count = 0;
      deck.push({
        id: `${rank.code}-${suit}-${deckIndex}-${++count}`,
        rank: rank.code,
        suit,
        value: rank.value,
        count: rank.count,
        altValue: rank.altValue ? rank.altValue : rank.value,
        type: "card"
      });
    }
  }
  return deck;
}
export { buildDeck }; //for testing

// Build a shoe with n decks and a cut card //
let shoesBuilt = 0; // part of every card id, so no two shoes share one (a mid-round refill meets cards still on the table)
export function createShoe(deckCount = 2, includeCutCard = true, rng = Math.random) {
  let shoe = [];
  shoesBuilt++;
  for (let i = 0; i < deckCount; i++) {
    shoe.push(...buildDeck(i).map((card) => ({ ...card, id: `${card.id}-${shoesBuilt}` })));
  }
  shoe = shuffle(shoe, rng);
  shoe = shuffle(shoe, rng);

  if (includeCutCard)
  {
    const idx = Math.floor(shoe.length * (0.6 + rng() * 0.2));
    const cut = { id: `CUT-1`, type: "cut" };
    shoe.splice(idx, 0, cut);
  }
  return shoe;
}

///////////////////////////////////////////////////////////////////////////////////////////////////

// ---- DRAW CARD ----

// Draw top card from shoe, skipping cut card if encountered //
export function drawCardFromShoe(shoe, setCutCardFound, resetShoe) {
  if (!shoe) throw new Error("Shoe is undefined");
  let card;

  do {
    // Refill in place so every caller holding this shoe keeps drawing from it.
    // shortcut: a fresh shoe can repeat a card face (rank and suit) still on the table, never an id; fine for play, upgrade when discards are tracked.
    if (shoe.length === 0) shoe.push(...resetShoe(true));
    card = shoe.shift();
    if (card.type === "cut") setCutCardFound(true);
  } while (card.type === "cut");

  return card;
}

// Real cards left in the shoe (the cut card is not a card) //
export function cardsRemaining(shoe) {
  return shoe.reduce((n, c) => (c.type === "card" ? n + 1 : n), 0); // no copy: the simulator asks at every decision
}

// Running count per deck left (at least one deck), rounded: the figure the table shows and the strategy compares with //
export function shownTrueCount(runningCount, cardsLeft) {
  return Math.round(runningCount / Math.max(1, cardsLeft / 52));
}

export function trueCount(runningCount, shoe) {
  return shownTrueCount(runningCount, cardsRemaining(shoe));
}

///////////////////////////////////////////////////////////////////////////////////////////////////
// Cards in the discard pile (#81): dealt from the shoe and no longer on the table. Never below 0: a refill in the middle of a round starts the count again. //
export function discardCount(deckCount, shoe, onTable) {
  return Math.max(0, deckCount * 52 - cardsRemaining(shoe) - onTable);
}
