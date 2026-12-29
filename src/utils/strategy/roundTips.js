// The tip line after a round (#252): every line of every case, and which one a round gets. Pure: a round's snapshot (gameReducer's
// `lastRound`) plus the odds answers of its decisions; no Math.random (the e2e seeds count the draws). Every line must be true in
// every round that can reach its case.
import { cents, earlyOffer, roundNet } from "../blackjackLogic";
import { BlackjackPayouts, SurrenderOptions } from "../constants/ruleOptions";
import { HandResult } from "../constants/handResult";
import { money } from "../money";
import { percent } from "../stats";
import { inForce, rulesFor } from "./deviations";
import { signedCount } from "./explain";
import { blockedChoice, card, isMatch, recommendDecision, recommendOffer, steady } from "./recommend";

// ---- which choices were wrong (also what a per-round mistake cost is made from) ----

// Playing the hand on instead of surrendering early, per $1: a dealer blackjack takes the bet, else the best other move.
function playingOn({ legal }, answer, settings) {
  const moves = ["stand", ...Object.keys(legal).filter((m) => legal[m] && m !== "surrender" && (m !== "triple" || settings.tripleDown))];
  if (answer.natural === undefined || moves.some((m) => answer[m] === undefined)) return undefined;
  return (1 - answer.natural) * Math.max(...moves.map((m) => answer[m])) - answer.natural;
}

// An action's average return per $1 of the hand's bet, from the decision's odds answer; undefined until the answer has it.
function valueOf(action, decision, answer, settings) {
  if (!answer) return undefined;
  if (action === "decline") {
    if (decision.offer === "insurance") return 0;
    return decision.offer === "evenMoney" ? answer.declineEvenMoney : playingOn(decision, answer, settings);
  }
  return action === "surrender" && decision.phase === "offer" ? -0.5 : answer[action];
}

// The decisions that differ from the strategy: [{ decision, rec, cost }]. `rec` is recommend's answer (what was wanted), `cost` what the
// choice gave up on average, in money at the stake of that moment; null while the odds answer can't price it.
export function findMistakes(decisions, strategy, settings, answers = {}) {
  return decisions.flatMap((decision) => {
    const rec = recommendDecision(decision, strategy, settings);
    if (isMatch(decision.action, rec.action)) return [];
    const answer = answers[decision.request];
    const made = valueOf(decision.action, decision, answer, settings);
    const wanted = valueOf(rec.action, decision, answer, settings);
    const cost = made === undefined || wanted === undefined ? null : Math.max(0, wanted - made) * decision.stake;
    return [{ decision, rec, cost }];
  });
}

export const mistakeCost = (mistakes) => cents(mistakes.reduce((sum, m) => sum + (m.cost ?? 0), 0));

// ---- what the session keeps for the lines ----

// The chance of winning each hand had at the move that finished it, from the odds answers; a hand with no such move or no answer is left out.
const ENDING = ["hit", "stand", "double", "triple"];
function lastChances(played, decisions, answers) {
  return played.flatMap((hand) => {
    const last = decisions.filter((d) => d.tag === hand.tag && d.phase === "play").at(-1);
    const win = ENDING.includes(last?.action) ? answers[last.request]?.win?.[last.action] : undefined;
    return win === undefined ? [] : [{ hand, win }];
  });
}

export const naturals = ({ blackjacks, dealerBlackjacks }, hands, dealer) => ({
  blackjacks: blackjacks + hands.filter((h) => h.isBlackjack).length,
  dealerBlackjacks: dealerBlackjacks + (dealer?.isBlackjack ? 1 : 0),
});

// A settled round added to the session: naturals seen, hands lost although they were favourite (`beat`: this round's), and the run of rounds
// won (above 0) or lost (below); a level round ends it.
export function sessionMarks(session, { decisions, hands, dealer }, answers, net) {
  const beat = lastChances(hands.filter((h) => h.bet > 0), decisions, answers).filter((c) => c.hand.result === HandResult.LOSE && c.win > 0.5).length;
  const streak = net > 0 ? Math.max(session.streak, 0) + 1 : net < 0 ? Math.min(session.streak, 0) - 1 : 0;
  return { beat, ...naturals(session, hands, dealer), beats: session.beats + beat, streak };
}

// The line about the session or a long shot, before the round's ordinary one; null when there is nothing of the kind to say.
function highlight({ dealer, marks = {} }, played, choices, answers) {
  const chances = lastChances(played, choices, answers);
  const lucky = chances.find((c) => c.hand.result === HandResult.WIN && c.win <= 0.25);
  if (lucky) return { key: "longShot", params: { percent: `${percent(lucky.win, 1)}%` } };
  const robbed = chances.find((c) => c.hand.result === HandResult.LOSE && c.win >= 0.75);
  if (robbed) return { key: "badBeat", params: { percent: `${percent(robbed.win, 1)}%` } };
  if (marks.blackjacks > 1 && played.some((h) => h.isBlackjack)) return { key: "blackjackAgain", params: { count: marks.blackjacks } };
  if (marks.dealerBlackjacks > 2 && dealer.isBlackjack) return { key: "dealerBlackjackAgain", params: { count: marks.dealerBlackjacks } };
  if (marks.beat && marks.beats > 1) return { key: "favouriteLost", params: { count: marks.beats } };
  if (marks.streak > 2) return { key: "winStreak", params: { count: marks.streak } };
  // "played right" only with a choice to have been right about (mistakes were named before this)
  if (marks.streak < -2) return { key: choices.length ? "lossStreakRight" : "lossStreak", params: { count: -marks.streak } };
  return null;
}

// ---- the words ----

const VERBS = { hit: "hit", stand: "stand on", double: "double", split: "split", surrender: "surrender" };
const OFFERED = { insurance: "insurance", evenMoney: "even money" };

// A chart cell in words: "12 against a 3", "soft 18 against an ace", "8s against a 10" (the pair).
function handWords(cell) {
  const [, type, row, up] = /^([hsp])(\d+|A)v(\d+|A)$/.exec(cell);
  const hand = type === "p" ? (row === "A" ? "aces" : `${row}s`) : type === "s" ? `soft ${row}` : row;
  return `${hand} against ${up === "A" ? "an ace" : up === "8" ? "an 8" : `a ${up}`}`;
}

// The strategy's count rules that can change the answer for this cell (a pair that is not split is also its hard total).
function deviationsAt(cell, strategy, settings) {
  const pair = /^p(\d+)v(.+)$/.exec(cell);
  const cells = pair ? [cell, `h${pair[1] * 2}v${pair[2]}`] : [cell];
  const { own, standard } = rulesFor(strategy.countRules);
  return [...own, ...standard].filter((d) => cells.includes(d.cell) && inForce(d, strategy.chart, settings, cell));
}

// { lead, move } for one mistake: `lead` says when the advice holds ("next time", or the count), `move` what to do.
function advise({ decision, rec }, strategy, settings) {
  const { phase, offer, ranks, up, tc, legal } = decision;
  const { action, cell, deviation, sixToFive } = rec;
  const rules = strategy.deviations && offer !== "surrender" && !sixToFive ? deviationsAt(cell, strategy, settings) : [];
  let lead = "next time";
  if (deviation && steady(rec, (count) => recommendDecision({ ...decision, tc: count }, strategy, settings))) {
    lead = `${deviation.below ? "under" : "from"} count ${signedCount(deviation.index)}`;
  } else if (rules.length) lead = `at count ${signedCount(tc)}`;

  if (phase === "offer" && offer !== "surrender") return { lead, move: action === "decline" ? `say no to ${OFFERED[offer]}` : `take ${OFFERED[offer]}` };
  if (action === "decline") return { lead, move: `don't surrender ${handWords(cell)}` };
  // the advice for a fallback says so, or it would be wrong on the hand where the first choice can be made
  let cant = null;
  let early = false;
  if (phase === "play") {
    // blockedChoice is the first choice at this count with every move open (chart, standard figure or the player's own rule)
    cant = blockedChoice({ cards: ranks.map(card) }, card(up), legal, strategy, settings, tc);
    // the editor allows the split letters on any cell: a hand that is no pair was never going to split
    if (cant === "split" && !(ranks.length === 2 && card(ranks[0]).value === card(ranks[1]).value)) cant = null;
    // early surrender is offered at the deal only, so a three-card or split hand is never surrendered, but a fresh one with these cells is
    early = !!earlyOffer(card(up), settings)
      && recommendOffer("surrender", { cards: ranks.map(card) }, card(up), { ...legal, split: cant === "split" || legal.split }, strategy, tc, settings).action === "surrender";
    // "from count N" must also hold on a hand with every move open: a player's own rule may surrender or double further along, which
    // this hand (say three cards) could not do
    const open = { hit: true, stand: true, double: true, split: true, surrender: settings.surrender !== SurrenderOptions.NONE && !earlyOffer(card(up), settings), ...(cant && { [cant]: false }) };
    if (lead.includes("count") && !lead.startsWith("at ") && !steady(rec, (count) => recommendDecision({ ...decision, legal: open, tc: count }, strategy, settings))) lead = `at count ${signedCount(tc)}`;
  }
  // a pair that could not be split was read as its total, but the advice is about the pair: another 16 might be surrendered
  const named = cant === "split" ? `p${card(ranks[0]).value === 11 ? "A" : card(ranks[0]).value}v${cell.split("v")[1]}` : cell;
  const without = [cant, early && "surrender"].filter(Boolean).join(" or ");
  return { lead, move: `${VERBS[action]} ${handWords(named)}${without ? ` if no ${without}` : ""}` };
}

const starts = ({ lead, move }) => `${lead[0].toUpperCase()}${lead.slice(1)}${lead === "next time" ? ":" : ","} ${move}.`;
const goesOn = ({ lead, move }) => `${lead}${lead === "next time" ? "" : ","} ${move}.`;

// The opening words give way (to `bare`) where they would take a line past 80 characters.
const titled = (title, line, bare = line) => (title.length + line.length > 80 ? bare : `${title}${line}`);

// Every line. Each takes its case's params; a case rotates through its own list by the round's number.
export const LINES = {
  mistake: [(p) => starts(p), (p) => titled("Worth knowing. ", starts(p)), (p) => titled("One to remember. ", starts(p))],
  mistakeWon: ["Nice win! Still, ", "You won! But ", "A win! Even so, "].map((title) => (p) => titled(title, goesOn(p), starts(p))),
  spots: [(p) => `${p.summary}. Every hand played right.`, (p) => `${p.summary}. Spot-on choices.`, (p) => `${p.summary}. Every move was right.`],
  spotsNoMoves: [(p) => `${p.summary}.`, (p) => `${p.summary}. No moves needed.`, (p) => `${p.summary}, straight off the deal.`],
  splitUp: [(p) => `Great split: ${p.amount} up.`, (p) => `Your split made ${p.amount}. Nicely done.`, (p) => `Split and paid: ${p.amount} up.`],
  splitDown: [(p) => `Right to split. Tough cards: ${p.amount} down.`, (p) => `Good split, bad luck: ${p.amount} down.`, (p) => `The split was right. The cards weren't: ${p.amount} down.`],
  splitEven: [() => "Split played right, and you broke even.", () => "Good split. All square.", () => "Split well, and finished level."],
  insuranceWon: [() => "Insurance paid off: the dealer had blackjack.", () => "Smart cover: insurance paid 2 to 1.", (p) => `Good cover: insurance won ${p.amount}.`],
  insuranceLostWon: [() => "No dealer blackjack, but your hand won.", () => "Insurance lost, but you won the hand. Nice.", () => "Cover not needed, and you won the hand."],
  insuranceLostPush: [() => "Insurance lost, but your hand is safe: a push.", () => "No dealer blackjack. Insurance gone, hand safe.", () => "Your hand pushed. Only the insurance was lost."],
  insuranceLostLost: [() => "Right call on insurance. The cards went cold.", () => "No blackjack and no win, but you played it right.", () => "Unlucky: both bets lost, but the calls were right."],
  insuranceLostSurrender: [() => "Insurance lost, but surrender saved half the hand.", () => "No dealer blackjack. Surrender kept half your bet.", () => "Smart surrender: half your hand bet came back."],
  push: [(p) => `${p.total} each: a push. Well played.`, () => "Even match. Your stake comes back.", () => "A push. Good play, nothing lost."],
  pushBlackjack: [() => "Blackjack each! Your stake comes back.", () => "Two naturals: a push. So close!", () => "Great hand, matched by the dealer. Stake back."],
  surrendered: [(p) => `Smart surrender: ${p.amount} saved.`, () => "Good call. Half your bet is safe.", (p) => `Wise move: ${p.amount} stays yours.`],
  surrenderLost: [() => "Good call, bad timing: dealer blackjack.", () => "Unlucky: the dealer's blackjack beat a right call.", () => "Dealer blackjack. Your choice was still right."],
  evenMoney: [(p) => `Even money: ${p.amount}, guaranteed. Nicely taken.`, (p) => `Smart: ${p.amount} banked for sure.`, (p) => `You locked in ${p.amount}. Good call.`],
  blackjack: [(p) => `Blackjack! ${p.odds} turns ${p.bet} into ${p.amount} profit.`, (p) => `A natural, paid ${p.odds}: ${p.amount} won!`, (p) => `Blackjack! ${p.odds} wins you ${p.amount}.`],
  dealerBust: [() => "Great play! The dealer went bust.", () => "Dealer bust! Nicely played.", () => "The dealer went over. You get paid."],
  won: [() => "Nicely done!", () => "Great play, and it paid.", () => "You got it right and got paid."],
  dealerBlackjack: [() => "Unlucky! The dealer had blackjack.", () => "Bad luck, dealer blackjack. Shake it off.", () => "Dealer blackjack. That was luck, not your play."],
  unlucky: [(p) => `Right move! Unlucky: you win that ${p.percent} of the time.`, (p) => `Great call. Bad luck: it wins ${p.percent} of the time.`, (p) => `Played perfectly. That one wins ${p.percent} of the time.`],
  bust: [() => "Right move, unlucky card.", () => "Good decision. The card let you down.", () => "You made the right call. Just bad luck."],
  bustNoDealer: [() => "Right move, unlucky card. The dealer never drew.", () => "Good call. Bad card before the dealer even drew.", () => "The right play, just the wrong card."],
  outdrawn: [() => "Right move! The dealer just had better cards.", () => "Well played. This one was just luck.", () => "Right call. Unlucky: the dealer had more."],
  longShot: [(p) => `Long shot landed! That hand wins only ${p.percent} of the time.`, (p) => `What a break! You only win that one ${p.percent} of the time.`, (p) => `Lucky you! That hand only comes in ${p.percent} of the time.`],
  badBeat: [(p) => `So unlucky! You win that hand ${p.percent} of the time.`, (p) => `A rare bad break: that one wins ${p.percent} of the time.`, (p) => `Hard luck. That hand comes in ${p.percent} of the time.`],
  blackjackAgain: [(p) => `Blackjack again! That's ${p.count} this session.`, (p) => `${p.count} blackjacks this session now. Lovely cards!`, (p) => `Another natural: that makes ${p.count} this session!`],
  dealerBlackjackAgain: [(p) => `That makes ${p.count} dealer blackjacks this session.`, (p) => `Dealer blackjack again: ${p.count} this session. Stay with it.`, (p) => `The dealer has had ${p.count} blackjacks this session.`],
  favouriteLost: [(p) => `That's ${p.count} hands lost as favourite this session.`, (p) => `${p.count} hands this session got away with the odds on your side.`, (p) => `Favourite but beaten: ${p.count} hands this session. Hang in.`],
  winStreak: [(p) => `${p.count} wins in a row. You're on a roll!`, (p) => `That's ${p.count} straight wins. Lovely stuff!`, (p) => `${p.count} in a row for you. Great run!`],
  lossStreakRight: [(p) => `${p.count} losses in a row, but you played this round right.`, (p) => `Tough run of ${p.count}. This round was played right: stick with it.`, (p) => `${p.count} losses running. Your choices this round were right.`],
  lossStreak: [(p) => `${p.count} losses in a row. The next round is a fresh start.`, (p) => `Tough run of ${p.count}. Shake it off.`, (p) => `${p.count} straight losses. Stay with it.`],
};

// ---- which case a round is ----

const COUNTS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const OUTCOMES = [[HandResult.WIN, "won"], [HandResult.LOSE, "lost"], [HandResult.SURRENDER, "surrendered"], [HandResult.PUSH, "pushed"]];

// "Two won, one lost", "Both hands lost", "All three hands won".
function summarise(hands) {
  const parts = OUTCOMES.map(([result, word]) => [hands.filter((h) => h.result === result).length, word]).filter(([n]) => n > 0);
  const [[first, word], ...rest] = parts;
  const say = (n) => COUNTS[n] ?? String(n);
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  if (!rest.length) return first === 2 ? `Both hands ${word}` : `All ${say(first)} hands ${word}`;
  return [`${cap(say(first))} ${word}`, ...rest.map(([n, w]) => `${say(n)} ${w}`)].join(", ");
}

// A lost hand with every choice right.
function lost(hand, dealer, decisions, answers) {
  if (hand.surrendered) return { key: "surrenderLost" };
  if (dealer.isBlackjack && !hand.isBusted) return { key: "dealerBlackjack" };
  const last = decisions.filter((d) => d.tag === hand.tag && d.phase === "play").at(-1);
  const win = last && answers[last.request]?.win?.[last.action];
  if (win >= 0.6) return { key: "unlucky", params: { percent: `${Math.round(win * 100)}%` } };
  if (hand.isBusted) return { key: dealer.cards.length < 2 ? "bustNoDealer" : "bust" };
  return { key: "outdrawn" };
}

// { key, params } into LINES for a settled round, or null when nothing was played. A hand whose stake was refused (bet 0) is not counted.
export function roundCase(round, answers = {}) {
  const { decisions, hands, dealer, strategy, settings } = round;
  const played = hands.filter((h) => h.bet > 0);
  if (!played.length) return null;
  const net = roundNet(played);
  // nor are the choices made on it
  const unstaked = hands.filter((h) => !(h.bet > 0)).map((h) => h.tag);
  const choices = decisions.filter((d) => !unstaked.includes(d.tag));

  const mistakes = findMistakes(choices, strategy, settings, answers);
  if (mistakes.length) {
    // a surrender turned down at the deal is the mistake to name for that spot: how its hands were played after is beside the point
    const gaveUp = mistakes.filter((m) => m.decision.offer === "surrender" && m.rec.action === "surrender").map((m) => m.decision.spot);
    const worst = mistakes.filter((m) => m.decision.phase !== "play" || !gaveUp.includes(m.decision.spot))
      .reduce((top, m) => ((m.cost ?? 0) > (top.cost ?? 0) ? m : top)); // the first when none costs more
    return { key: net > 0 ? "mistakeWon" : "mistake", params: advise(worst, strategy, settings) };
  }
  const extra = highlight(round, played, choices, answers);
  if (extra) return extra;
  if (new Set(played.map((h) => h.spot)).size > 1) return { key: choices.length ? "spots" : "spotsNoMoves", params: { summary: summarise(played) } };
  if (played.some((h) => h.isSplit)) {
    const made = cents(played.reduce((sum, h) => sum + h.payout - (h.insurancePayout ?? 0) - h.bet, 0)); // the hands alone, no insurance
    const amount = made || net; // level hands with the insurance lost is money down
    return { key: amount > 0 ? "splitUp" : amount < 0 ? "splitDown" : "splitEven", params: { amount: money(amount) } };
  }

  const [hand] = played;
  if (hand.insurance > 0) {
    if (hand.insurancePayout > 0) return { key: "insuranceWon", params: { amount: money(cents(hand.insurancePayout - hand.insurance)) } };
    const after = { [HandResult.WIN]: "Won", [HandResult.PUSH]: "Push", [HandResult.SURRENDER]: "Surrender", [HandResult.LOSE]: "Lost" };
    return { key: `insuranceLost${after[hand.result]}` };
  }
  if (hand.result === HandResult.LOSE) return lost(hand, dealer, choices, answers);
  if (hand.result === HandResult.PUSH) {
    return hand.isBlackjack && dealer.isBlackjack ? { key: "pushBlackjack" } : { key: "push", params: { total: hand.total } };
  }
  if (hand.result === HandResult.SURRENDER) return { key: "surrendered", params: { amount: money(hand.payout) } };
  const won = money(cents(hand.payout - hand.bet));
  if (hand.evenMoney) return { key: "evenMoney", params: { amount: won } };
  if (hand.isBlackjack) {
    const odds = settings.blackjackPayout === BlackjackPayouts.SIX_FIVE ? "6 to 5" : "3 to 2";
    return { key: "blackjack", params: { amount: won, bet: money(hand.bet), odds } };
  }
  return { key: dealer.isBusted ? "dealerBust" : "won" };
}

// The line, or null. `n` is the round's number, so a case that comes up twice running says it another way.
export function roundTip(round, answers) {
  const found = roundCase(round, answers);
  if (!found) return null;
  const lines = LINES[found.key];
  return lines[round.n % lines.length](found.params);
}
