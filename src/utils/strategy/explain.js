// Every word of the tip line's "i" (#3, #252): why the strategy says so, from a recommend / recommendOffer answer, and the notes that go
// with it. The one place these sentences live.
const DO = { hit: "hit", stand: "stand", double: "double", split: "split", surrender: "surrender", insurance: "take insurance", evenMoney: "take even money" };

const DECLINE = {
  insurance: "Insurance loses money unless the shoe is rich in tens.",
  evenMoney: "Keeping your blackjack earns more over time than even money.",
  surrender: "This hand is worth more than half your bet, so play it.",
};

export const signedCount = (tc) => (tc > 0 ? `+${tc}` : `${tc}`);

// `basic` is what basic strategy would do, given only for the player's own strategy: where it differs, basic's reasons would be false.
export function explain({ action, cell, offer, deviation, sixToFive }, basic) {
  if (deviation) {
    const count = `The count is ${signedCount(deviation.tc)}.`;
    const index = signedCount(deviation.index);
    // `only`: another rule takes over further along, so the index is not named; `own`: the player's rule, not a proven figure
    if (deviation.only) return `${count} Your count rules say to ${DO[action]} here.`;
    if (deviation.own) return `${count} Your count rule: ${deviation.below ? `under ${index}` : `from ${index} up`}, ${DO[action]} here.`;
    if (action === "insurance") return `${count} From ${index} up, insurance pays off.`;
    if (action === "evenMoney") return `${count} From ${index} up, take even money.`;
    return deviation.below ? `${count} Under ${index}, ${DO[action]} here.` : `${count} From ${index} up, ${DO[action]} here.`;
  }
  if (basic && basic !== action) return `Your own chart says ${action === "decline" ? `not to ${DO[offer]}` : `to ${DO[action]}`} here.`;
  if (sixToFive) return "Blackjack pays only 6:5 here, so a sure 1 to 1 is worth more.";
  if (action === "decline") return DECLINE[offer];
  if (action === "surrender") return "This hand loses so often that getting half back is the better deal.";

  const [, type, row, up] = /^([hsp])(\d+|A)v(\d+|A)$/.exec(cell);
  const n = row === "A" ? 11 : Number(row);
  const dealer = up === "A" || up === "8" ? `an ${up === "A" ? "ace" : up}` : `a ${up}`;
  const weak = up !== "A" && Number(up) <= 6;

  if (action === "split") {
    return n === 11 || n === 8
      ? "Split aces and eights: two new hands do better than a 12 or a 16."
      : `Against ${dealer}, two hands do better than playing this pair as one.`;
  }
  if (type === "p" && n === 10) return "Keep your 20: splitting trades a very strong hand for two weaker ones.";

  // A pair that is not split plays as its total.
  const soft = type === "s" || (type === "p" && n === 11);
  const total = type === "p" ? (n === 11 ? 12 : n * 2) : n;
  if (action === "double") {
    return soft
      ? `A soft hand can't bust with one more card, so double against a weak ${up}.`
      : `You have the edge here, so double your bet against ${dealer}.`;
  }
  if (action === "hit") {
    if (soft) return "A soft hand can't bust with one more card, and it can still improve.";
    return total <= 11
      ? "One card can't bust you, so take it."
      : `Standing on ${total} against ${dealer} loses more money over time than taking a card.`;
  }
  if (total >= 17) {
    return soft
      ? `Your soft ${total} is already strong enough to stand on.`
      : `${total} is strong enough: another card is more likely to hurt than help.`;
  }
  return weak && total >= 12
    ? `The dealer's ${up} busts often, so don't risk busting first.`
    : `Standing is the best choice for ${total} against ${dealer}.`;
}

// The "b" is grey: what basic strategy would do instead (`action` is its answer to the same decision).
export const basicNote = (action, offer) => `Basic strategy would ${action === "decline" ? `not ${DO[offer]}` : DO[action]}.`;

// The chart's first choice is not available (`move` is recommend.js blockedChoice's).
const BLOCKED = { double: "Doubling", split: "Splitting", surrender: "Surrender" };
export const blockedNote = (move) => `${BLOCKED[move]} is the first choice here, but you can't right now.`;

// The next best move is within 2% of the bet. `offer` and its `action` for an offer; else `move`. `asGood`: it averages at least as much.
const NEARLY = { hit: "hitting", stand: "standing", double: "doubling", split: "splitting", surrender: "surrendering", triple: "tripling" };
const NEARLY_OFFER = { insurance: ["taking insurance", "saying no"], evenMoney: ["taking even money", "keeping your blackjack"], surrender: ["surrendering", "playing on"] };
export const closeNote = (move, offer, asGood) => `Close call: ${offer ? NEARLY_OFFER[offer][move === "decline" ? 1 : 0] : NEARLY[move]} is ${asGood ? "just" : "nearly"} as good.`;

// Another move wins more often than `mine`. Each is { name, win, ev, approx? }: `ev` its average return, which settles the ending.
const share = ({ win, approx }) => `${approx ? "about " : ""}${Math.round(win * 100)}%`;
export function winsMoreNote(other, mine) {
  const figures = `${other.name} wins more often (${share(other)} vs ${share(mine)})`;
  return mine.ev >= other.ev ? `${figures}, but ${mine.name} earns more on average.` : `With the cards seen, though, ${figures} and earns more.`;
}

export const PERCENT_NOTE = "Percentages are your chance to win; ties aren't counted.";
export const INSURANCE_NOTE = "Insurance shows the chance the dealer has blackjack.";
export const LATE_NOTE = "If the dealer has blackjack, surrender loses the whole bet.";
