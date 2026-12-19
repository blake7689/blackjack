// One plain sentence on why the strategy says so (#3), from a recommend / recommendOffer answer.
const DO = { hit: "hit", stand: "stand", double: "double", split: "split", surrender: "surrender", insurance: "take insurance", evenMoney: "take even money" };

const DECLINE = {
  insurance: "Insurance loses money unless the shoe is rich in tens, so say no.",
  evenMoney: "Even money gives up value over time, so keep your blackjack.",
  surrender: "This hand is worth more than half your bet, so play it out.",
};

// `basic` is what basic strategy would do, given only for the player's own strategy: where it differs, basic's reasons would be false.
export function explain({ action, cell, offer, deviation }, basic) {
  if (deviation) {
    const count = `Count ${deviation.tc > 0 ? "+" : ""}${deviation.tc}`;
    return deviation.below
      ? `${count}: too few tens are left, so ${DO[action]}.`
      : `${count}: the shoe is rich enough in tens to ${DO[action]}.`;
  }
  if (basic && basic !== action) return `Your own strategy says this; basic strategy would ${basic === "decline" ? `not ${DO[offer]}` : DO[basic]}.`;
  if (action === "decline") return DECLINE[offer];
  if (action === "surrender") return "This hand loses so often that keeping half your bet is the better deal.";

  const [, type, row, up] = /^([hsp])(\d+|A)v(\d+|A)$/.exec(cell);
  const n = row === "A" ? 11 : Number(row);
  const dealer = up === "A" || up === "8" ? `an ${up === "A" ? "ace" : up}` : `a ${up}`;
  const weak = up !== "A" && Number(up) <= 6;

  if (action === "split") {
    return n === 11 || n === 8
      ? "Split aces and eights: two new hands do far better than a 12 or a 16."
      : `Against ${dealer}, two hands do better than playing this pair as one.`;
  }
  if (type === "p" && n === 10) return "Never split tens or fives: together they are already a strong start.";

  // A pair that is not split plays as its total.
  const soft = type === "s" || (type === "p" && n === 11);
  const total = type === "p" ? (n === 11 ? 12 : n * 2) : n;
  if (action === "double") {
    return soft
      ? `A soft hand can't bust with one more card, so double while the dealer shows a weak ${up}.`
      : `You're likely to finish ahead, so get more money in against ${dealer}.`;
  }
  if (action === "hit") {
    if (soft) return "A soft hand can't bust with one more card, and it can still improve.";
    return total <= 11
      ? "One card can't bust you, so take it."
      : `Standing on ${total} against ${dealer} loses more often than taking a card.`;
  }
  if (total >= 17) {
    return soft
      ? `Your soft ${total} is already good enough to stand on.`
      : `${total} is strong enough: another card is more likely to hurt than help.`;
  }
  return weak && total >= 12
    ? `The dealer's ${up} busts often, so don't risk busting first.`
    : `Standing is the best choice for ${total} against ${dealer}.`;
}
