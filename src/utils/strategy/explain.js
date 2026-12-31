// Every word of the tip line's "i" (#3, #252): why the strategy says so, from a recommend / recommendOffer answer, and the notes that go
// with it. The one place these sentences live.
import { percent } from "../odds/view";

const DO = { hit: "hit", stand: "stand", double: "double", split: "split", surrender: "surrender", insurance: "take insurance", evenMoney: "take even money" };

const DECLINE = {
  insurance: "Insurance loses money unless many tens are left.",
  evenMoney: "On average, your blackjack earns more without it.",
  surrender: "Playing on is worth more than half your bet.",
};

export const signedCount = (tc) => (tc > 0 ? `+${tc}` : `${tc}`);

// `basic` is what basic strategy would do, given only for the player's own strategy: where it differs, basic's reasons would be false.
export function explain({ action, cell, offer, deviation, sixToFive }, basic) {
  if (deviation) {
    const index = signedCount(deviation.index);
    // `only`: another rule takes over further along, so the index is not named; `own`: the player's rule, not a proven figure
    if (deviation.only) return `Your count rules say ${DO[action]} at this count.`;
    if (deviation.own) return `Your rule: ${deviation.below ? `under ${index}` : `at ${index} or more`}, ${DO[action]}.`;
    if (action === "insurance") return `Insurance pays off from count ${index}.`;
    if (action === "evenMoney") return `Take even money from count ${index}.`;
    return deviation.below ? `Under count ${index}, ${DO[action]}.` : `At count ${index} or more, ${DO[action]}.`;
  }
  if (basic && basic !== action) return `Your chart says ${action === "decline" ? `not to ${DO[offer]}` : DO[action]}.`;
  if (sixToFive) return "Blackjack pays only 6:5, so take the sure 1 to 1.";
  if (action === "decline") return DECLINE[offer];
  if (action === "surrender") return "You'd lose this often, so taking half back is better.";

  const [, type, row, up] = /^([hsp])(\d+|A)v(\d+|A)$/.exec(cell);
  const n = row === "A" ? 11 : Number(row);
  const dealer = up === "A" || up === "8" ? `an ${up === "A" ? "ace" : up}` : `a ${up}`;
  const weak = up !== "A" && Number(up) <= 6;

  if (action === "split") {
    return n === 11 || n === 8
      ? "Two hands beat playing a 12 or a 16."
      : `Two hands beat one against ${dealer}.`;
  }
  if (type === "p" && n === 10) return "Keep your 20. It's very strong.";

  // A pair that is not split plays as its total.
  const soft = type === "s" || (type === "p" && n === 11);
  const total = type === "p" ? (n === 11 ? 12 : n * 2) : n;
  if (action === "double") {
    return soft
      ? `You can't bust, and the dealer's ${up} is weak.`
      : `You have the edge: double against ${dealer}.`;
  }
  if (action === "hit") {
    if (soft) return "You can't bust, and the hand can get better.";
    return total <= 11
      ? "One card can't bust you."
      : `On average, standing on ${total} against ${dealer} loses more than hitting.`;
  }
  if (total >= 17) {
    return soft
      ? `Soft ${total} is strong enough.`
      : `${total} is strong enough. Another card likely hurts.`;
  }
  return weak && total >= 12
    ? `The dealer's ${up} busts often. Don't bust first.`
    : `Standing is best for ${total} against ${dealer}.`;
}

// The "b" is grey: what basic strategy would do instead (`action` is its answer to the same decision).
export const basicNote = (action, offer) => `Basic strategy says ${action === "decline" ? `not to ${DO[offer]}` : DO[action]}.`;

// The chart's first choice is not available (`move` is recommend.js blockedChoice's).
const BLOCKED = { double: "Doubling", split: "Splitting", surrender: "Surrender" };
export const blockedNote = (move) => `${BLOCKED[move]} is best here, but not possible now.`;

// The next best move (`other`) is within 2% of the bet of the suggested one (`pick`); for an `offer` each is its name or "decline". True whichever
// averages more, and not to be read as advice to make the other move.
const NEARLY = { hit: "hitting", stand: "standing", double: "doubling", split: "splitting", surrender: "surrendering", triple: "tripling" };
const NEARLY_OFFER = { insurance: ["taking insurance", "saying no"], evenMoney: ["taking even money", "keeping your blackjack"], surrender: ["surrendering", "playing on"] };
export function closeNote(other, pick, offer) {
  const doing = (move) => (offer ? NEARLY_OFFER[offer][move === "decline" ? 1 : 0] : NEARLY[move]);
  const kept = doing(pick);
  return `Nearly even odds: ${doing(other)} does about as well on average. ${kept[0].toUpperCase()}${kept.slice(1)} is still the suggestion.`;
}

// Another move wins more often than `mine`. Each is { name, win, ev, approx? }: `ev` its average return, which settles the ending.
const share = ({ win, approx }) => `${approx ? "about " : ""}${percent(win)}`;
export function winsMoreNote(other, mine) {
  const figures = `${other.name[0].toUpperCase()}${other.name.slice(1)} wins more often (${share(other)} vs ${share(mine)})`;
  return mine.ev >= other.ev ? `${figures}, but ${mine.name} earns more.` : `${figures} and earns more with these cards.`;
}

export const INSURANCE_NOTE = "Insurance % is the chance of dealer blackjack.";
export const LATE_NOTE = "Surrender loses the whole bet if the dealer has blackjack.";
