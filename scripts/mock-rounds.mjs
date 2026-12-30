// Mock rounds in the real app against the real API (#238). Run by hand, never in CI: `node scripts/mock-rounds.mjs [--only=3,7] [--seed=1] [--headed]`.
// Playwright plays the page as a player would. What it sees (cards, bets, keys, figures) is held to `_tests_/judge.js`, which shares no code with the game,
// and to the rows the API wrote. The page's Math.random is seeded, so `--only=<session>` with the same `--seed` deals a failed session's cards again.
// Needs a throwaway database made by the API's own `migrate`, the API (raised RateLimits__*, Cors__Origins__0 = the app, a dummy TopUp__Code) and the app:
//   MOCK_API  http://localhost:5266/api     MOCK_APP  http://localhost:5273      MOCK_TOPUP_CODE  the dummy code (none: the top-up is left out)
//   MOCK_SQL  <server>\<instance>           MOCK_DB   BlackJackDB_final_test     (read with sqlcmd and the Windows sign-in; its name must end in _final_test)
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { runnerImport } from "vite";

const { MOCK_API: API = "http://localhost:5266/api", MOCK_APP: APP = "http://localhost:5273", MOCK_SQL: SQL_SERVER = "localhost", MOCK_DB: DB = "BlackJackDB_final_test", MOCK_TOPUP_CODE } = process.env;
if (!DB.endsWith("_final_test")) throw new Error("MOCK_DB must be a throwaway database whose name ends in _final_test");
if (![API, APP].every((url) => ["localhost", "127.0.0.1"].includes(new URL(url).hostname))) throw new Error("local servers only");
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}`))?.split("=")[1] ?? (process.argv.includes(`--${name}`) ? "" : undefined);
const SEED = Number(arg("seed") ?? 1);
const ONLY = arg("only")?.split(",").map(Number);

const load = async (path) => (await runnerImport(fileURLToPath(new URL(`../src/utils/_tests_/${path}`, import.meta.url)))).module;
const { add, BETTING, chartMove, dealerFault, hiLo, isNatural, legalMoves, money: cents, nextBet, nextStep, payout, trueCount, valueOf } = await load("judge.js");
const { chartFor, HANDS } = await load("publishedCharts.js");

// ---- the tables, as the rules screen names them; typed here, so a preset that changed by mistake shows up as wrong payouts or keys ----

const US = { dealerHoleBehaviour: "drawEarly_Check", blackjackPaysImmediately: true };
const EU = { dealerHoleBehaviour: "drawAfter", blackjackPaysImmediately: false };
const COMMON = { includeCutCard: true, blackjackPayout: "3:2", doubleAfterSplit: true, resplitAces: false, hitSplitAces: false, insurance: true, splitDeal: "one", blackJackOnSplit: false,
  dealerDrawsOnPlayerBust: false, dealerDrawsOnceOn21: false, dealerDrawsOnPlayerBlackjack: true };
const PRESETS = {
  Vegas: { ...COMMON, ...US, deckCount: 6, dealerHitsSoft17: true, doubleOn: "any", maxSplitHands: 4, noHoleCardLoss: "original", surrender: "late" },
  "Atlantic City": { ...COMMON, ...EU, deckCount: 8, dealerHitsSoft17: false, doubleOn: "any", maxSplitHands: 4, noHoleCardLoss: "original", surrender: "late" },
  Europe: { ...COMMON, ...EU, deckCount: 6, dealerHitsSoft17: false, doubleOn: "9-11", maxSplitHands: 0, noHoleCardLoss: "all", surrender: "none" },
  Australia: { ...COMMON, ...EU, deckCount: 6, dealerHitsSoft17: false, doubleOn: "9-11", maxSplitHands: 3, noHoleCardLoss: "original", surrender: "none" },
  Singapore: { ...COMMON, ...EU, deckCount: 6, dealerHitsSoft17: false, doubleOn: "any", maxSplitHands: 3, noHoleCardLoss: "original", surrender: "earlyNoAce" },
};
const NAMES = Object.keys(PRESETS);

// The player's own strategy: a preset's published chart with rows of its own, and count rules (none of them a standard one, one per cell).
const ownChart = (preset) => ({ ...chartFor[preset](6), 12: "SSSSSSSSSS", A7: "SSSSSSSSSS", 99: "PPPPPPPPPP", 8: "HHHDDHHHHH" });
const chartText = (rows) => HANDS.toSpliced(HANDS.indexOf("A2"), 0, "20").map((h) => (rows[h] ?? "SSSSSSSSSS").replace(/[yzQ]/g, "P")).join("");
const OWN_RULES = [["h12v10", "g", 0, "H"], ["h13v10", "g", 0, "S"], ["h14v9", "b", 0, "S"], ["s18v9", "g", -2, "H"], ["h9v8", "g", 0, "D"]];
const RULE_MOVES = { H: "hit", S: "stand", D: "double" };
const OWN_INSURANCE = -1;
const OWN_RAMP = [25, 50, 75, 100, 200];
const ownPlans = {
  climb: { api: { unit: 25, maxBet: 100, steps: "1,2,3,5", onWin: "next", onLoss: "back", atEnd: "stay", count: null }, bet: (step) => [25, 50, 75, 100][step],
    next: (step, net) => (net > 0 ? Math.min(3, step + 1) : net < 0 ? Math.max(0, step - 1) : step) },
  sitter: { api: { unit: 10, maxBet: 60, steps: "1,2", onWin: "stay", onLoss: "next", atEnd: "first", count: "0,1,2,4,8" }, bet: (step, tc) => Math.min(60, 10 * [1, 2][step] * [0, 1, 2, 4, 8][Math.max(1, Math.min(5, tc)) - 1]),
    next: (step, net) => (net < 0 ? 1 - step : step) },
};

// ---- the sessions ----

const HELP = ["coach", "check", "coach", "off"];
const STRATEGY = ["basic", "own", "basic", "basic-dev", "basic", "ownNoRules"];
const BETS = ["strategy", "flat", "count", "martingale", "paroli", "1326", "climb", "sitter"];
// `stacked`: every round is dealt from a shoe that starts with the cards of a few hands worth having (SCENES), and is shuffled after it.
const session = (i, stacked, rounds) => ({ rounds, stacked, preset: NAMES[i % 5], help: HELP[(i + Math.floor(i / 5)) % 4], spots: 1 + (i % 3), strategy: STRATEGY[(i * 5 + Math.floor(i / 6)) % 6],
  betting: BETS[(i * 3) % 8], odds: i % 2 === 0, auto: i % 4 === 3, delay: i % 8 === 7 ? 0 : 1000, motion: i % 3 === 1, keyboard: i % 3 === 2, triple: stacked && i % 2 === 0, faceDown: stacked && i % 4 >= 2 });
const SESSIONS = [
  ...Array.from({ length: 12 }, (_, i) => session(i, false, 10)),
  ...Array.from({ length: 12 }, (_, i) => session(i + 12, true, 10)),
  // Vegas and Singapore, the two tables that ask something the others don't, once more with Coach
  { ...session(0, true, 6), spots: 3, triple: true, faceDown: true }, { ...session(4, true, 6), help: "coach", spots: 2, strategy: "own", betting: "climb" },
  { ...session(0, true, 12), kind: "refused", spots: 2, betting: "flat", strategy: "basic" }, { ...session(1, true, 12), kind: "refused", help: "check", spots: 2, motion: false, strategy: "basic", auto: false },
  { ...session(0, true, 6), kind: "broke", spots: 1, auto: false }, { ...session(2, true, 6), kind: "broke", spots: 1, auto: true, delay: 1000 },
];
const TEST_EVERY = 50; // rounds between two looks at the stats and the Analytics page

// The cards of a hand worth having: the player's two, the dealer's two, then what is drawn. `move`: what to do first, where the table allows it.
const SCENES = [
  { id: "split", hand: "8 8", up: "6", hole: "10", move: "split" }, { id: "resplit", hand: "8 8", up: "5", hole: "10", draw: "8 3 8 2", move: "split" }, { id: "aces", hand: "ace ace", up: "9", hole: "7", move: "split" },
  { id: "double", hand: "6 5", up: "6", hole: "10", move: "double" }, { id: "triple", hand: "5 5", up: "4", hole: "9", move: "triple" }, { id: "triple", hand: "6 4", up: "5", hole: "9", draw: "10 6", move: "triple" },
  { id: "surrender", hand: "10 6", up: "king", hole: "9", move: "surrender" }, { id: "surrender", hand: "9 6", up: "10", hole: "ace", move: "surrender" }, { id: "surrender", hand: "queen 5", up: "jack", hole: "7", move: "surrender" },
  { id: "insurance", hand: "10 9", up: "ace", hole: "king", move: "insurance" }, { id: "insurance", hand: "queen 8", up: "ace", hole: "6", move: "insurance" },
  { id: "even", hand: "ace king", up: "ace", hole: "10", move: "evenMoney" }, { id: "even", hand: "10 ace", up: "ace", hole: "5", move: "evenMoney" }, { id: "natural", hand: "ace queen", up: "ace", hole: "jack", move: "decline" },
  { id: "natural", hand: "ace king", up: "7", hole: "10" }, { id: "dealerNatural", hand: "10 9", up: "king", hole: "ace" }, { id: "push", hand: "10 9", up: "9", hole: "10", move: "stand" },
];
const LOSER = { id: "loser", hand: "10 7", up: "king", hole: "queen", move: "stand" };
// Table order: a first card to each spot, the up card, a second card each, then (with a peek) the hole card before anyone draws, else after. Drawn cards go to the
// first hand that takes one, so with several spots only the opening cards are certain.
function dealOf(scenes, rules) {
  const [firsts, seconds] = [0, 1].map((n) => scenes.map((s) => s.hand.split(" ")[n]));
  const draws = scenes[0].draw?.split(" ") ?? [];
  const { up, hole } = scenes[0];
  return rules.dealerHoleBehaviour === "drawAfter" ? [...firsts, up, ...seconds, ...draws, hole] : [...firsts, up, ...seconds, hole, ...draws];
}

function mulberry(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---- in the page ----

// Seeds Math.random, and (`stacked`) steers it: a shoe is built in one go (two Fisher-Yates passes over the decks, then the cut card's place), so with the
// first pass followed, the second can be made to put the ranks in sessionStorage "mock.next" on top and the cut card first, which means a new shoe every round.
function inPage({ seed, decks, stacked }) {
  let a = seed + 7919 * Number(sessionStorage.getItem("mock.loads") ?? 0);
  sessionStorage.setItem("mock.loads", Number(sessionStorage.getItem("mock.loads") ?? 0) + 1);
  const random = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const RANKS = ["2", "3", "4", "5", "6", "7", "8", "9", "10", "jack", "queen", "king", "ace"];
  const size = decks * 52;
  let calls = 0;
  let order;
  let target;
  const swap = (i, j) => { [order[i], order[j]] = [order[j], order[i]]; };
  Math.random = () => {
    if (!stacked) return random();
    if (calls === 0) {
      order = Array.from({ length: size }, (_, i) => i);
      queueMicrotask(() => { calls = 0; });
    }
    const n = calls++ % (2 * size - 1);
    if (n === 0) order = order.map((_, i) => i);
    if (n < size - 1) { // the first pass: random, followed
      const r = random();
      swap(size - 1 - n, Math.floor(r * (size - n)));
      return r;
    }
    if (n === 2 * size - 2) return -2.99; // the cut card on top
    if (n === size - 1) {
      const wanted = JSON.parse(sessionStorage.getItem("mock.next") ?? "[]");
      const left = [...order];
      target = wanted.map((rank) => left.splice(left.findIndex((card) => RANKS[card % 13] === rank), 1)[0]).concat(left);
    }
    const i = size - 1 - (n - (size - 1));
    const j = order.indexOf(target[i]);
    swap(i, j);
    return (j + 0.5) / (i + 1);
  };

  const all = (selector, root = document) => [...root.querySelectorAll(selector)];
  const number = (text) => { const found = /(-?)\+?[$]([\d,]+(?:\.\d+)?)/.exec(text ?? ""); return found && Number(`${found[1]}${found[2].replaceAll(",", "")}`); };
  const cards = (root) => all(".fan-slot", root).map((slot) => /cards\/(.+)_of_/.exec(slot.querySelector("img.fly-front")?.src ?? "")?.[1] ?? null);
  // Everything a player can see, read at one moment. `at`: what the page waits for, null while it is busy.
  window.mockLook = () => {
    const dock = document.querySelector(".dock-in");
    if (!dock) return { at: null };
    const face = dock.dataset.face;
    const keys = all("button.key", dock).map((b) => ({ label: b.querySelector("span")?.textContent, name: b.getAttribute("aria-label"), off: b.getAttribute("aria-disabled") === "true",
      rec: b.hasAttribute("aria-describedby"), win: /(\d+)%/.exec(b.querySelector("small")?.textContent ?? "")?.[1] }));
    const on = (label) => keys.some((k) => k.label === label && !k.off);
    const busy = !!document.querySelector(".board.busy");
    const note = dock.querySelector(".dock-note")?.textContent;
    const at = busy ? null : face === "betting" ? (note || dock.querySelector(".rack-wrap:not(.off)") ? "bet" : null) : face === "offers" ? (on("No thanks") ? "offers" : null)
      : face === "results" ? "results" : on("Stand") ? "play" : null;
    const msg = document.querySelector(".msg");
    return {
      at, keys, note,
      balance: number(document.querySelector("#bal")?.textContent),
      count: all(".count b").map((b) => Number(b.textContent)),
      rows: all(".tip-text .tip-row").map((r) => r.textContent), tip: document.querySelector(".tip-text")?.textContent ?? "", label: document.querySelector(".tip-label")?.textContent,
      seats: all(".seat").map((s) => ({ cards: cards(s), active: s.classList.contains("active"), bet: number(s.querySelector("button.spot").getAttribute("aria-label")), tag: s.querySelector(".amt .tag")?.textContent })),
      dealer: cards(document.querySelector(".dealer-area") ?? document.createElement("i")),
      verdict: msg?.querySelector(".verdict b")?.textContent, notice: msg?.querySelector(".notice")?.textContent,
      net: number(dock.querySelector(".s-l b")?.textContent), summary: dock.querySelector(".s-l small")?.textContent, shownBalance: number(dock.querySelector(".s-r b")?.textContent),
      cut: !!document.querySelector(".cut-rest.out"), circles: !!document.querySelector("button.spot:not(:disabled)"), paused: keys.some((k) => k.label === "Resume"),
    };
  };
}

// ---- the server ----

const call = async (method, path, token, body) => {
  const res = await fetch(`${API}${path}`, { method, headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
};
const sql = (query) => new Promise((resolve, reject) => {
  execFile("sqlcmd", ["-S", SQL_SERVER, "-E", "-C", "-d", DB, "-b", "-y", "0", "-Q", `set nocount on; ${query}`], { maxBuffer: 1e8 }, (err, out) => (err ? reject(new Error(`${err.message} ${out}`)) : resolve(out.trim())));
});
const rowsOf = async (query) => JSON.parse((await sql(`select isnull((${query} for json path), '[]')`)).replace(/\r?\n/g, ""));

// ---- the run ----

const problems = [];
const seen = {};
const spread = {};
const saw = (what, n = 1) => { seen[what] = (seen[what] ?? 0) + n; };
const played = []; // every round, as this script worked it out: { net, stake, hands, wins, losses, pushes, blackjacks, decisions, misses, up, cards, preset, id }
const userName = `mock${Date.now()}`;
const password = crypto.randomUUID();
const own = { strategies: {}, plans: {} };
const $ = (n) => `$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })}`;
const plus = (n) => `${n > 0 ? "+" : n < 0 ? "-" : ""}${$(n)}`;
const share = (part, whole) => { const n = Math.round((100 * part) / whole); return part > 0 && part < whole ? Math.min(99, Math.max(1, n)) : n; };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

let token; // the "second tab": the same player signed in from here, for the settings, the lists and the refused bets
let lastEntry = 0;
let credits; // the server's balance after the last entry read

class Table {
  constructor(index, spec) {
    this.spec = spec;
    this.index = index;
    this.rng = mulberry(SEED * 1000 + index);
    this.rules = { ...PRESETS[spec.preset], tripleDown: spec.triple, doubleFaceDown: spec.faceDown };
    this.chart = spec.strategy.startsWith("own") ? ownChart(spec.preset) : chartFor[spec.preset](6);
    this.expect400 = false;
    this.busy = 0;
    this.settles = [];
    this.fresh();
  }

  wrong(what, facts) {
    const { preset, help, spots, strategy, betting, auto } = this.spec;
    problems.push({ session: this.index, round: this.round, what, ...facts });
    console.log(`  PROBLEM session ${this.index} (${[preset, help, spots, strategy, betting, auto && "auto"].filter(Boolean).join(", ")}) round ${this.round}: ${what} ${JSON.stringify(facts)}`);
  }

  check(what, app, judge, facts) { if (!same(app, judge)) this.wrong(what, { app, judge, ...facts }); }

  pick(list) { return list[Math.floor(this.rng() * list.length)]; }

  // What a new sign-in or a reload starts again: the session line, the count and the betting step.
  fresh() {
    this.session = { rounds: 0, net: 0, wins: 0, losses: 0, decisions: 0, misses: 0, blackjacks: 0, dealerBlackjacks: 0, streak: 0, beats: 0, sureOfBeats: this.spec.odds };
    this.running = 0;
    this.gone = 0;
    this.step = 0;
    this.last = null;
  }

  async open(browser) {
    const { spec, rules } = this;
    const id = (kind, name) => own[kind][name]?.id ?? name;
    await call("PUT", "/player/me/settings", token, { v: 5, ...rules, handSpots: spec.spots, playTimeout: 250, strategyHelp: spec.help, showOdds: spec.odds, strategyId: id("strategies", spec.strategy === "own" || spec.strategy === "ownNoRules" ? `${spec.strategy} ${spec.preset}` : spec.strategy),
      bettingId: id("plans", spec.betting), suggestBets: true, autoDeal: spec.auto, resetInitialBet: spec.auto, autoDealDelay: spec.delay, chipValues: "5,25,100", currency: "USD", tableMessages: "all" });
    this.context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: spec.motion ? "no-preference" : "reduce" });
    const page = this.page = await this.context.newPage();
    page.setDefaultTimeout(20_000);
    this.scenes = this.sceneSet();
    await page.addInitScript(inPage, { seed: SEED * 1000 + this.index, decks: rules.deckCount, stacked: spec.stacked });
    await page.addInitScript((next) => { if (!sessionStorage.getItem("mock.next")) sessionStorage.setItem("mock.next", next); }, JSON.stringify(spec.stacked ? dealOf(this.scenes, rules) : []));
    page.on("console", (m) => { if (m.type() === "error" && !(this.expect400 && /refused|status of 400/.test(m.text()))) this.wrong("a console error", { text: m.text() }); });
    page.on("pageerror", (e) => this.wrong("a page error", { text: e.message }));
    page.on("requestfailed", (r) => { if (!this.leaving) this.wrong("a failed request", { url: r.url(), why: r.failure()?.errorText }); });
    page.on("request", (r) => {
      if (!r.url().startsWith(API)) return;
      this.busy++;
      if (r.url().endsWith("/ledger/settle") && r.method() === "POST") this.settles.push(r.postDataJSON());
    });
    const over = (r) => { if (r.url().startsWith(API)) this.busy--; };
    page.on("requestfinished", over);
    page.on("requestfailed", over);
    page.on("response", (r) => { if (r.status() >= 400 && !(this.expect400 && r.status() === 400)) this.wrong("an error answer", { url: r.url(), status: r.status() }); });
    await page.goto(`${APP}/login`);
    await page.getByPlaceholder("Username or Email").fill(userName);
    await page.getByPlaceholder("Password").fill(password);
    await page.getByRole("button", { name: "Log in", exact: true }).click();
    await this.until("bet");
    await this.quiet();
  }

  async reload() {
    this.leaving = true;
    await this.page.reload();
    this.leaving = false;
    this.fresh();
    await this.until("bet");
    await this.quiet();
  }

  // Waits until the page wants something of the player: one of `kinds`.
  async until(...kinds) {
    try {
      const handle = await this.page.waitForFunction((wanted) => { const look = window.mockLook?.(); return wanted.includes(look?.at) && look; }, kinds, { polling: "raf" });
      return await handle.jsonValue();
    } catch (err) {
      throw new Error(`waiting for ${kinds}: ${err.message.split("\n")[0]} ${JSON.stringify(await this.page.evaluate(() => window.mockLook?.()))}`, { cause: err });
    }
  }
  look() { return this.page.evaluate(() => window.mockLook()); }
  // Every request answered (and the page has had the time to act on it).
  async quiet() {
    for (let still = 0; still < 2;) {
      still = this.busy === 0 ? still + 1 : 0;
      await new Promise((resolve) => { setTimeout(resolve, 15); });
    }
  }

  async press(label) {
    const HOTKEYS = { Hit: "h", Stand: "s", Double: "d", Split: "p", Surrender: "r", Triple: "t", "No thanks": "n", "Even money": "e", Deal: " ", "Next hand": " ", Rebet: "b" };
    if (this.spec.keyboard && (HOTKEYS[label] || label.startsWith("Insurance"))) {
      await this.page.evaluate(() => document.activeElement?.blur());
      await this.page.keyboard.press(HOTKEYS[label] ?? "i");
    } else await this.page.locator(".dock button.key", { has: this.page.locator("span", { hasText: new RegExp(`^${label.replace(/[$.]/g, "\\$&")}$`) }) }).click();
  }

  sceneSet() {
    const { spec, rules } = this;
    if (spec.kind === "broke") return [LOSER];
    const fits = SCENES.filter((s) => (s.move !== "surrender" || rules.surrender !== "none") && (s.id !== "triple" || rules.tripleDown));
    const first = spec.kind === "refused" ? { double: SCENES[3], split: SCENES[0], insurance: SCENES[10] }[this.refusal()] ?? SCENES[3] : this.pick(fits);
    return Array.from({ length: spec.spots }, (_, i) => (i === 0 ? first : this.pick(fits)));
  }
  refusal() { return ["double", "opening", "split", "insurance", "spot"][(this.next ?? 0) % 5]; }

  // ---- what the player's strategy says, by the published chart and this script's own reading of the count rules ----

  // null: basic strategy with the standard deviations, where the count changed the move (its own list is not held to a second source here)
  wanted(hand, up, can, tc, look) {
    if (this.spec.strategy === "basic-dev" && (this.spec.help !== "coach" || look.label?.startsWith("Count"))) return null;
    const move = chartMove(this.chart, hand, up, can);
    if (this.spec.strategy !== "own" || (hand.cards.length === 2 && valueOf(hand.cards[0]) === valueOf(hand.cards[1]) && (move === "split" || hand.cards[0] === "ace"))) return move;
    const { total, soft } = add(hand.cards);
    const cell = `${soft ? "s" : "h"}${total}v${valueOf(up) === 11 ? "A" : valueOf(up)}`;
    const rule = OWN_RULES.find(([at, way, index, letter]) => at === cell && (way === "g" ? tc >= index : tc < index) && (letter === "S" || can[RULE_MOVES[letter]]));
    return rule ? RULE_MOVES[rule[3]] : move;
  }
  takesInsurance(tc) { return { own: tc >= OWN_INSURANCE, "basic-dev": tc >= 3 }[this.spec.strategy] ?? false; }

  suggestion(tc) {
    const { betting, strategy } = this.spec;
    if (betting in ownPlans) return ownPlans[betting].bet(this.step, tc);
    if (betting !== "strategy") return nextBet(BETTING[betting], this.step, tc);
    if (strategy === "basic-dev") return nextBet(BETTING.count, 0, tc);
    return strategy.startsWith("own") ? OWN_RAMP[Math.max(1, Math.min(5, tc)) - 1] : null;
  }

  // ---- one round ----

  // The count the page must show: every card seen since the shuffle, per deck left (a card face down has left the shoe too).
  counts(look) {
    const cards = [...look.seats.flatMap((s) => s.cards), ...look.dealer];
    const running = this.running + cards.filter(Boolean).reduce((sum, rank) => sum + hiLo(rank), 0);
    return [running, trueCount(running, this.rules.deckCount * 52 - this.gone - cards.length)];
  }

  async bets(look) {
    const { spec } = this;
    if (this.spec.kind === "broke") return [25];
    const tc = look.count[1];
    const suggested = this.suggestion(tc);
    if (spec.help === "coach") {
      const line = look.rows.at(-1) ?? "";
      const balance = credits;
      const text = suggested === null ? null : suggested === 0 ? "Suggested: sit out" : `Suggested bet ${$(suggested)}${spec.spots > 1 ? " per spot" : ""}`;
      if (text === null ? /Suggested/.test(line) : balance >= suggested * spec.spots && line !== text) this.wrong("the suggested bet", { line, judge: text, step: this.step, tc });
      if (text) saw("suggested bets checked");
    }
    const amount = () => (suggested && suggested * spec.spots * 3 <= credits && this.rng() < 0.6 ? suggested : this.pick([5, 10, 25, 30, 50, 100, 125]));
    const list = Array.from({ length: spec.spots }, amount);
    if (spec.spots > 1 && !spec.stacked && this.rng() < 0.25) list[Math.floor(this.rng() * spec.spots)] = 0;
    return list;
  }

  async place(amounts, look) {
    const { page } = this;
    if (this.last && same(this.last, amounts) && look.keys.some((k) => k.label === "Rebet" && !k.off)) { await this.press("Rebet"); saw("rebets"); return; }
    for (const [spot, amount] of amounts.entries()) {
      let left = amount;
      for (const chip of [100, 25, 5]) {
        for (; left >= chip; left -= chip) {
          await page.locator(`.rack [data-chip="${chip}"]:not([aria-pressed="true"])`).click({ timeout: 500 }).catch(() => {});
          await page.locator("button.spot").nth(spot).click();
        }
      }
    }
  }

  sessionLine() {
    const s = this.session;
    return [`Session ${plus(s.net)}`, `${s.wins} won, ${s.losses} lost`, ...(s.decisions ? [`${share(s.decisions - s.misses, s.decisions)}% correct moves`] : [])].join(" · ");
  }

  async play(number) {
    const { spec, rules, page } = this;
    this.round = number;
    this.next = number;
    this.expect400 = spec.kind === "refused";
    if (number > 0 && !spec.kind) spread.rounds = (spread.rounds ?? 0) + 1;
    let look = await this.until(...(spec.auto && number > 0 && !spec.kind ? ["bet", "offers", "play", "results"] : ["bet"]));
    const start = credits;
    let amounts = this.last;
    if (look.at === "bet") {
      if (!spec.auto || !this.last) {
        this.check("the balance before the bet", look.balance, credits);
        this.check("the count before the deal", look.count, this.counts({ seats: [], dealer: [] }));
        amounts = await this.bets(look);
        await this.place(amounts, look);
        look = await this.look();
        this.check("the bets on the table", look.seats.map((s) => s.bet), amounts);
        if (spec.help !== "off" && this.session.rounds) {
          this.check("the session line", look.rows[0], this.sessionLine());
          saw("session lines checked");
        }
        if (spec.kind === "refused" && this.refusal() === "opening") await this.drain(1, 0, 0);
        if (spec.kind === "refused" && this.refusal() === "spot") await this.drain(amounts[0] + 1, 0, 1);
        await this.press("Deal");
      } else {
        this.check("the count before the deal", look.count, this.counts({ seats: [], dealer: [] }));
        saw("rounds dealt by auto deal");
      }
    } else saw("rounds dealt by auto deal");
    this.last = amounts;
    const total = amounts.reduce((sum, n) => sum + n, 0);
    const hands = amounts.flatMap((bet, spot) => (bet ? [{ spot, cards: [], bet, first: bet, insurance: 0, split: false, surrendered: false, evenMoney: false, d: [] }] : []));
    const stakes = hands.map((h) => h.bet); // the bets the server must have, in order
    if (spec.kind === "refused" && this.refusal() === "spot") { hands[1].bet = 0; hands[1].first = 0; stakes.pop(); }
    const bank = () => (this.drained ? cents(this.purse - stakes.slice(this.mark).reduce((sum, n) => sum + n, 0)) : cents(start - total - stakes.slice(amounts.filter(Boolean).length).reduce((sum, n) => sum + n, 0)));

    if (spec.kind === "refused" && this.refusal() === "opening") {
      await this.quiet();
      look = await this.until("bet");
      this.check("the notice of a refused bet", look.notice, "The server refused your bet, so the round was cancelled.");
      this.check("nothing settled", this.settles.length, 0);
      saw("refused opening bets");
      await this.undrain([]);
      return;
    }

    let turn = 0;
    for (look = await this.until("offers", "play", "results"); look.at !== "results"; look = await this.until("offers", "play", "results")) {
      if (spec.kind === "refused") { await this.quiet(); look = await this.until("offers", "play", "results"); if (look.at === "results") break; }
      if (spec.odds && look.at === "play") look = await this.figures(look);
      await this.decide(look, hands, stakes, bank, turn++);
    }

    // The results: the page, the settle request, the judge and the database must all say the same.
    await this.quiet();
    const settled = await this.look(); // the credit effect runs one commit after the results are drawn, so the balance is read once the server has answered
    if (settled.net !== undefined && settled.net !== null) look.shownBalance = settled.shownBalance;
    this.check("hands on the table", look.seats.length, hands.length);
    hands.forEach((h, i) => { h.cards = look.seats[i]?.cards ?? []; });
    const dealer = look.dealer;
    if (dealer.includes(null) || hands.some((h) => h.cards.includes(null))) this.wrong("a card still face down at the results", { dealer, hands });
    let back = 0;
    for (const h of hands) { h.back = h.bet ? payout(h, dealer, rules) : 0; back += h.back; }
    back = cents(back);
    const stake = cents(hands.reduce((sum, h) => sum + h.bet + h.insurance, 0));
    const net = cents(back - stake);
    // the dealer plays before a face-down double turns over, so for "stopped too early" a hand that only then turned out bust counts as live
    const atPlay = hands.filter((h) => h.bet || true).map((h) => (h.faceDown ? { ...h, cards: h.cards.slice(0, -1) } : h));
    const fault = dealerFault(dealer, atPlay, rules);
    if (fault) this.wrong(fault, { dealer, hands: atPlay });
    const settle = this.settles.splice(0);
    this.check("one settle a round", settle.length, 1);
    this.check("the payout sent", settle[0]?.payout, back, { hands, dealer });
    this.check("the dock's net", look.net, net);
    this.check("the dock's words", look.summary, net > 0 ? "You won" : net < 0 ? "You lost" : "Even round");
    const live = hands.filter((h) => h.bet);
    const results = hands.map((h) => this.resultOf(h, dealer));
    if (hands.length > 1) this.check("the tags under the hands", look.seats.map((s) => s.tag), results.map((r) => ({ win: "WIN", lose: "LOSE", push: "PUSH", bust: "BUST", surrender: "SURRENDER", even: "EVEN MONEY", bj: "BLACKJACK" })[r]));
    await this.stored({ hands, results, dealer, stakes, back, stake, net, start, settle: settle[0], look });
    if (spec.kind === "refused") { this.refusedNotice(look); await this.undrain(stakes); }

    const naturals = live.filter((h) => isNatural(h, rules)).length;
    const dealerNatural = dealer.length === 2 && add(dealer).total === 21;
    const s = this.session;
    s.rounds++; s.net = cents(s.net + net); s.wins += net > 0; s.losses += net < 0; s.blackjacks += naturals; s.dealerBlackjacks += dealerNatural;
    s.streak = net > 0 ? Math.max(0, s.streak) + 1 : net < 0 ? Math.min(0, s.streak) - 1 : 0;
    const d = hands.flatMap((h) => h.d);
    s.decisions += d.length; s.misses += d.filter((x) => x.miss).length;
    for (const h of live) {
      const last = h.d.filter((x) => x.phase === "play").at(-1);
      const win = last?.a === "split" ? undefined : last?.win; // the move that finished the hand: Split's figure is the two hands' average (split aces)
      if (this.resultOf(h, dealer) !== "lose" && this.resultOf(h, dealer) !== "bust") continue;
      if (Number(win) === 50) s.sureOfBeats = false; // 50.4% or 49.6%: the page knows, this script does not
      if (win > 50) { s.beats++; h.beat = true; }
    }
    if (spec.help !== "off") this.line(look.tip, { hands: live, dealer, net, dealerNatural, naturals, decisions: live.flatMap((h) => h.d) });
    else this.check("a tip with help off", look.tip, "");
    const { betting } = spec;
    this.step = betting in ownPlans ? ownPlans[betting].next(this.step, net) : betting === "strategy" ? 0 : nextStep(BETTING[betting], this.step, net);

    // on to the next hand: a shoe whose cut card came out is shuffled
    [this.running] = look.cut ? [0] : this.counts(look);
    this.gone = look.cut ? 0 : this.gone + dealer.length + hands.reduce((sum, h) => sum + h.cards.length, 0);
    if (spec.stacked) {
      this.next = number + 1;
      this.scenes = this.sceneSet();
      await page.evaluate((next) => sessionStorage.setItem("mock.next", next), JSON.stringify(dealOf(this.scenes, rules)));
    }
    if (spec.kind === "refused") return this.reload();
    if (!spec.auto) {
      await page.waitForFunction(() => window.mockLook().keys.some((k) => k.label === "Next hand" && !k.off));
      await this.press("Next hand");
    } else await page.waitForFunction(() => window.mockLook().net === null); // auto deal's own Next hand
    if (spec.kind === "broke") await this.broke();
  }

  resultOf(h, dealer) {
    if (h.surrendered) return h.back || (!h.bet && !(dealer.length === 2 && add(dealer).total === 21)) ? "surrender" : "lose";
    if (h.evenMoney) return "even";
    if (add(h.cards).total > 21) return "bust";
    // a dealer blackjack beats it even where "only the first bet is lost" gives all of a split-off hand's stake back
    if (dealer.length === 2 && add(dealer).total === 21 && !isNatural(h, this.rules)) return "lose";
    if (h.bet ? h.back === h.bet : add(h.cards).total === add(dealer).total) return "push";
    if (h.bet ? h.back < h.bet : add(h.cards).total < add(dealer).total && add(dealer).total <= 21) return "lose";
    return isNatural(h, this.rules) ? "bj" : "win";
  }

  // Waits for the figures under the keys (every move that has one), as a player who reads them would.
  async figures(look) {
    await this.page.waitForFunction(() => window.mockLook().keys.filter((k) => !k.off && ["Hit", "Stand", "Double", "Split"].includes(k.label)).every((k) => k.win), undefined, { timeout: 8000 })
      .catch(() => this.wrong("no odds within 8 s", { keys: look.keys }));
    return this.look();
  }

  async decide(look, hands, stakes, bank, turn) {
    const { spec, rules } = this;
    this.check("hands on the table", look.seats.length, hands.length);
    const offering = look.at === "offers";
    const index = Math.max(0, look.seats.findIndex((s) => s.active));
    const hand = hands[index];
    hands.forEach((h, i) => { h.cards = look.seats[i].cards.filter(Boolean); });
    this.check("the bets during the hand", look.seats.map((s) => s.bet), hands.map((h) => h.bet), { stakes });
    const [up] = look.dealer;
    this.check("the count during the hand", look.count, this.counts(look));
    const tc = look.count[1];
    const keys = Object.fromEntries(look.keys.map((k) => [k.label.split(" $")[0], k]));
    const scene = this.scenes?.[hand.spot];
    const scripted = spec.stacked && hand.d.length === 0 && !hand.split ? scene?.move : undefined;
    const obeys = this.rng() < 0.6;

    if (offering) {
      const natural = isNatural(hand, rules);
      const offer = keys["Even money"] ? "evenMoney" : keys.Insurance ? "insurance" : "surrender";
      this.check("what is offered", Object.keys(keys), natural ? ["Even money", "No thanks"] : [...(bank() >= hand.bet / 2 || keys.Insurance?.off ? ["Insurance"] : []), "No thanks"], { hand, up });
      const wanted = offer === "surrender" ? null : this.takesInsurance(tc) ? offer : "decline";
      this.coach(look, wanted, { hand, up, tc });
      const move = scripted === offer || (!scripted && !obeys && this.rng() < 0.7) ? offer : obeys && wanted && !scripted ? wanted : "decline";
      const act = move === "decline" || keys[offer === "insurance" ? "Insurance" : "Even money"].off ? "decline" : offer;
      // an offer the player has no money for is no choice
      if (act !== "decline" || !keys.Insurance?.off) hand.d.push({ phase: "offer", offer, a: act, want: wanted, miss: act !== wanted });
      saw({ insurance: "insurance", evenMoney: "even money", decline: `declined ${offer}` }[act]);
      if (act === "insurance") {
        const half = cents(hand.bet / 2);
        if (spec.kind === "refused" && this.refusal() === "insurance" && !this.drained) {
          await this.drain(1, cents(credits - bank()), stakes.length);
          saw("refused insurance");
        }
        else { hand.insurance = half; stakes.push(half); }
      }
      hand.evenMoney = act === "evenMoney";
      await this.press(act === "decline" ? "No thanks" : look.keys.find((k) => k.label.startsWith(offer === "insurance" ? "Insurance" : "Even money")).label);
      return;
    }

    const onSpot = hands.filter((h) => h.spot === hand.spot).length;
    const can = legalMoves(hand, up, onSpot, hand.bet ? bank() : -1, rules);
    const shown = { hit: keys.Hit, double: keys.Double, split: keys.Split, surrender: keys.Surrender, triple: keys.Triple };
    this.check("the moves the keys allow", Object.fromEntries(Object.entries(shown).map(([m, k]) => [m, !!k && !k.off])), Object.fromEntries(Object.keys(shown).map((m) => [m, !!can[m]])), { hand, up, bank: bank() });
    const wanted = this.wanted(hand, up, can, tc, look);
    this.coach(look, wanted, { hand, up, tc });
    if (look.label?.startsWith("Count")) this.check("the count on the tip's label", look.label, `Count ${tc > 0 ? "+" : ""}${tc}`);
    const open = ["stand", ...Object.keys(can).filter((m) => can[m])];
    const goal = wanted ?? look.keys.find((k) => k.rec)?.label.toLowerCase();
    let move = scripted && open.includes(scripted) ? scripted : obeys && goal ? goal : this.pick(open);
    if (scene?.id === "resplit" && can.split) move = "split";
    if (turn > 40) move = "stand";
    const { total, soft } = add(hand.cards);
    const pair = hand.cards.length === 2 && valueOf(hand.cards[0]) === valueOf(hand.cards[1]);
    const words = [`${soft ? "soft " : ""}${total}`, ...(pair ? [hand.cards[0] === "ace" ? "aces" : `${valueOf(hand.cards[0])}s`] : [])].map((w) => `${w} against ${up === "ace" ? "an ace" : up === "8" ? "an 8" : `a ${valueOf(up)}`}`);
    hand.d.push({ phase: "play", a: move, want: wanted, miss: wanted === null ? null : (move === "triple" ? "double" : move) !== wanted, words, win: look.keys.find((k) => k.label.toLowerCase() === move)?.win });
    const refused = spec.kind === "refused" && this.refusal() === move && !this.drained; // the app has the last bet's answer, so only money gone after it makes a refusal
    if (refused) await this.drain(hand.bet - 1, cents(credits - bank()), stakes.length);
    if (move === "double" && !refused) { stakes.push(hand.bet); hand.bet *= 2; }
    if (move === "triple") { stakes.push(hand.bet * 2); hand.bet *= 3; }
    if (move === "double" && rules.doubleFaceDown) { hand.faceDown = true; saw("face-down doubles"); }
    if (move === "surrender") hand.surrendered = true;
    if (move === "split") {
      if (!refused) stakes.push(hand.bet);
      if (hand.split) saw("resplits");
      hand.split = true;
      hands.splice(index + 1, 0, { ...hand, bet: refused ? 0 : hand.bet, first: 0, insurance: 0, d: [], cards: [] });
    }
    saw(refused ? `refused ${move}s` : `${move}s`);
    await this.press(move[0].toUpperCase() + move.slice(1));
  }

  coach(look, wanted, facts) {
    const marked = look.keys.filter((k) => k.rec).map((k) => k.label.split(" $")[0].toLowerCase());
    if (this.spec.help !== "coach") return this.check("a move marked without Coach", marked, []);
    if (wanted === null) return saw("Coach's count moves (not held to a second source)");
    saw("Coach's moves checked");
    this.check("Coach's move", marked, [{ decline: "no thanks", evenMoney: "even money" }[wanted] ?? wanted], { ...facts, tip: look.tip, label: look.label });
  }

  // The rows the API wrote for this round.
  async stored({ hands, results, dealer, stakes, back, stake, net, start, settle, look }) {
    const entries = await rowsOf(`select Id, Kind, Amount, NewRound, RoundId, Credits, OpenStake from LedgerEntries where Id > ${lastEntry} and PlayerId = (select PlayerId from Players p join AspNetUsers u on u.Id = p.UserId where u.UserName = '${userName}') order by Id`);
    const mine = entries.filter((e) => e.RoundId?.toLowerCase() === settle?.roundId);
    this.chain(entries, start);
    this.check("the ledger's bets and one settle", mine.map((e) => [e.Kind, e.Amount]), [...stakes.map((amount) => ["bet", amount]), ["settle", back]]);
    this.check("only the first bet opens the round", mine.map((e) => e.NewRound), mine.map((_, i) => i === 0));
    this.check("the round's stake is closed", mine.at(-1)?.OpenStake, 0);
    this.check("the balance shown", look.shownBalance, cents(credits));
    this.check("the balance by this round's own entries", cents(credits), cents(mine.reduce((sum, e) => sum + (e.Kind === "bet" ? -e.Amount : e.Amount), this.drained ? credits - net : start)));
    await this.page.waitForFunction((balance) => window.mockLook().balance === balance, cents(credits), { timeout: 3000 }).catch(async () => this.wrong("the balance on the top bar", { app: (await this.look()).balance, judge: credits }));

    const [row, ...more] = await rowsOf(`select top 2 * from Rounds where RequestId = '${settle?.requestId}'`);
    if (!row || more.length) return this.wrong("the round's row", { rows: row ? 2 : 0 });
    const live = hands.filter((h) => h.bet);
    const count = (...kinds) => hands.filter((h, i) => h.bet && kinds.includes(results[i])).length;
    const d = hands.flatMap((h) => h.d);
    const detail = JSON.parse(row.Detail);
    const short = (cards) => cards.map((rank) => ({ ace: "A", king: "K", queen: "Q", jack: "J" })[rank] ?? rank);
    const unsuited = (cards) => cards.map((c) => c.slice(0, -1));
    const unsure = d.some((x) => x.want === null); // standard deviations: graded by the app alone, so its own figure is taken
    if (unsure) d.forEach((x, i) => { x.miss = detail.hands.flatMap((h) => h.d)[i]?.a !== undefined && !this.isMatch(detail.hands.flatMap((h) => h.d)[i]); });
    this.check("the round's row", { hands: row.Hands, spots: row.Spots, wins: row.Wins, losses: row.Losses, pushes: row.Pushes, blackjacks: row.Blackjacks, decisions: row.Decisions, misses: row.Misses, stake: row.Stake, payout: row.Payout, up: row.DealerUp, preset: row.Preset },
      { hands: live.length, spots: new Set(live.map((h) => h.spot)).size, wins: count("win", "bj", "even"), losses: count("lose", "bust", "surrender"), pushes: count("push"), blackjacks: hands.filter((h) => h.bet && isNatural(h, this.rules)).length,
        decisions: d.length, misses: d.filter((x) => x.miss).length, stake, payout: back, up: valueOf(dealer[0]), preset: this.spec.preset }, { hands, dealer });
    this.check("the cards in the row", { dealer: unsuited(detail.dealer.cards), hands: detail.hands.map((h) => unsuited(h.cards)) }, { dealer: short(dealer), hands: hands.map((h) => short(h.cards)) });
    if (!unsure) this.check("the choices in the row", detail.hands.map((h) => h.d.map((x) => [x.a, x.want])), hands.map((h) => h.d.map((x) => [x.a, x.want])));
    if (row.Misses && row.MistakeCost !== undefined) saw("rounds with a mistake's cost");
    played.push({ id: Number(row.Id), net, stake, hands: live.length, wins: row.Wins, losses: row.Losses, pushes: row.Pushes, blackjacks: row.Blackjacks, decisions: d.length, misses: d.filter((x) => x.miss).length, cost: row.Misses ? row.MistakeCost ?? null : null,
      up: valueOf(dealer[0]), preset: this.spec.preset, cards: `${hands.map((h) => short(h.cards).join(" ")).join(" · ")} vs ${short(dealer).join(" ")}` });
  }
  isMatch({ a, want }) { return (a === "triple" ? "double" : a) === want; }

  // Every entry follows from the one before it, whoever made it.
  chain(entries, start) {
    let sum = this.drained ? this.before : start;
    for (const e of entries) {
      sum = cents(sum + (e.Kind === "bet" ? -e.Amount : e.Amount));
      if (e.Credits !== sum) this.wrong("the credits chain", { entry: e, judge: sum });
    }
    if (entries.length) lastEntry = entries.at(-1).Id;
    credits = sum;
  }

  // ---- the line after a round: every figure and claim in it ----

  line(text, { hands, dealer, net, dealerNatural, naturals, decisions }) {
    saw("tip lines checked");
    const s = this.session;
    const [hand] = hands;
    const kinds = hands.map((h) => this.resultOf(h, dealer));
    const missed = decisions.filter((d) => d.miss);
    const say = (why, facts) => this.wrong(`the line after the round: ${why}`, { text, ...facts, hands, dealer, net });
    const advice = /(?:next time:?|(?:at|from|under) count [+-]?\d+,) (hit|stand on|double|split|surrender|don't surrender|say no to|take) (.+?)(?: if no .+)?\.$/i.exec(text);
    if (!!advice !== missed.length > 0) return say(advice ? "advice after a round with no mistake" : "a mistake is not named", { missed });
    if (advice) {
      saw("mistake lines");
      const [, verb, about] = advice;
      const fits = missed.some((d) => (d.phase === "offer" ? (d.want === "decline" ? verb === "say no to" : verb === "take") && about === { insurance: "insurance", evenMoney: "even money" }[d.offer]
        : (d.want === null || { hit: "hit", "stand on": "stand", double: "double", split: "split", surrender: "surrender" }[verb] === d.want) && d.words.includes(about)));
      if (!fits) say("not one of the mistakes made", { missed });
      if (/^(Nice win|You won|A win)/.test(text) && !(net > 0)) say("a win that was none");
      return;
    }
    const claims = [
      [/^Long shot landed|^What a break|^Lucky you/, () => kinds.some((k, i) => ["win"].includes(k) && this.wins(hands[i], text, (w) => w <= 25))],
      [/^So unlucky|^A rare bad break|^Hard luck/, () => kinds.some((k, i) => ["lose", "bust"].includes(k) && this.wins(hands[i], text, (w) => w >= 75))],
      [/^Blackjack again! That's (\d+)|^(\d+) blackjacks this session now|makes (\d+) this session!$/, (n) => naturals > 0 && n === s.blackjacks && n > 1],
      [/^That makes (\d+) dealer|^Dealer blackjack again: (\d+)|^The dealer has had (\d+)/, (n) => dealerNatural && n === s.dealerBlackjacks && n > 2],
      [/^That's (\d+) hands lost as favourite|^(\d+) hands this session got away|^Favourite but beaten: (\d+)/, (n) => !s.sureOfBeats || (n === s.beats && hands.some((h) => h.beat))],
      [/^(\d+) wins in a row|^That's (\d+) straight wins|^(\d+) in a row for you/, (n) => n === s.streak && n > 2],
      [/^(\d+) losses in a row|^Tough run of (\d+)|^(\d+) losses running|^(\d+) straight losses/, (n) => n === -s.streak && n > 2 && /right/.test(text) === decisions.length > 0],
      [/^((?:\w+ (?:won|lost|surrendered|pushed)(?:, )?)+|(?:Both|All \w+) hands \w+)[.,]/, () => this.summary(text, kinds) && (new Set(hands.map((h) => h.spot)).size > 1 || hands.some((h) => h.insurance)) && /right|Spot-on/.test(text) === decisions.length > 0],
      [/^Great split|^Your split made|^Split and paid/, () => net > 0 && text.includes(`${$(net)}`)],
      [/^Right to split|^Good split, bad luck|^The split was right/, () => net < 0 && text.includes(`${$(net)} down`)],
      [/^Split played right|^Good split\. All square|^Split well/, () => net === 0 && hands.length > 1],
      [/^Insurance paid off|^Smart cover|^Good cover/, () => dealerNatural && hand.insurance > 0 && (!text.includes("$") || text.includes(`won ${$(hand.insurance * 2)}.`))],
      [/^No dealer blackjack, but your hand won|^Insurance lost, but you won|^Cover not needed/, () => hand.insurance > 0 && !dealerNatural && ["win", "bj"].includes(kinds[0])],
      [/^Insurance lost, but your hand is safe|^No dealer blackjack\. Insurance gone|^Your hand pushed/, () => hand.insurance > 0 && !dealerNatural && kinds[0] === "push"],
      [/^Right call on insurance|^No blackjack and no win|^Unlucky: both bets lost/, () => hand.insurance > 0 && !dealerNatural && ["lose", "bust"].includes(kinds[0])],
      [/^Insurance lost, but surrender|^No dealer blackjack\. Surrender|^Smart surrender: half/, () => hand.insurance > 0 && !dealerNatural && kinds[0] === "surrender"],
      [/^(\d+) each: a push|^Even match|^A push\. Good/, (n) => kinds[0] === "push" && (!n || n === add(hand.cards).total)],
      [/^Blackjack each|^Two naturals|^Great hand, matched/, () => kinds[0] === "push" && naturals === 1 && dealerNatural],
      [/^Smart surrender: \$|^Good call\. Half|^Wise move/, () => kinds[0] === "surrender" && (!text.includes("$") || text.includes($(hand.back)))],
      [/^Good call, bad timing|^Unlucky: the dealer's blackjack|^Dealer blackjack\. Your choice/, () => hand.surrendered && dealerNatural && hand.back === 0],
      [/^Even money: |^Smart: |^You locked in /, () => kinds[0] === "even" && text.includes($(hand.bet))],
      [/^Blackjack! 3 to 2|^A natural, paid 3 to 2/, () => kinds[0] === "bj" && text.includes($(net)) && (!text.includes("turns") || text.includes(`turns ${$(hand.bet)} into`))],
      [/^Great play! The dealer went bust|^Dealer bust|^The dealer went over/, () => net > 0 && add(dealer).total > 21],
      [/^Nicely done|^Great play, and it paid|^You got it right/, () => net > 0 && add(dealer).total <= 21],
      [/^Unlucky! The dealer had blackjack|^Bad luck, dealer blackjack|^Dealer blackjack\. That was luck/, () => net < 0 && dealerNatural],
      [/^Right move! Unlucky: you win|^Great call\. Bad luck: it wins|^Played perfectly/, () => net < 0 && this.wins(hand, text, (w) => w >= 60)],
      [/^Right move, unlucky card\. The dealer never drew|^Good call\. Bad card before|^The right play, just/, () => kinds[0] === "bust" && dealer.length < 2],
      [/^Right move, unlucky card\.$|^Good decision\. The card|^You made the right call/, () => kinds[0] === "bust" && dealer.length >= 2],
      [/^Right move! The dealer just had|^Well played\. This one|^Right call\. Unlucky/, () => kinds[0] === "lose" && !dealerNatural],
    ];
    for (const [words, holds] of claims) {
      const found = words.exec(text);
      if (!found) continue;
      if (!holds(Number(found.slice(1).find(Boolean)))) say("not true", { kinds, session: { ...s } });
      return;
    }
    say("a line this script does not know");
  }
  // The percentage in a line is the one that stood under the key pressed last on that hand (known where the odds were on show).
  wins(h, text, fits) {
    const said = Number(/(\d+)% of the time/.exec(text)?.[1]);
    const win = h.d.filter((d) => d.phase === "play").at(-1)?.win;
    return fits(said) && (win === undefined || Number(win) === said);
  }
  summary(text, kinds) {
    const NUMBERS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, both: 2 };
    const count = { won: kinds.filter((k) => ["win", "bj", "even"].includes(k)).length, lost: kinds.filter((k) => ["lose", "bust"].includes(k)).length, surrendered: kinds.filter((k) => k === "surrender").length, pushed: kinds.filter((k) => k === "push").length };
    const parts = [...text.toLowerCase().matchAll(/(?:all )?(\w+)(?: hands)? (won|lost|surrendered|pushed)\b/g)].map(([, n, what]) => [what, NUMBERS[n]]);
    return same(Object.entries(count).filter(([, n]) => n).sort(), parts.sort());
  }

  // ---- a bet the server refuses: the same player spends the money from somewhere else first ----

  // Leaves the player `keep`: `spent` of the last known balance is on the table by now, and stakes from number `mark` on come out of what is kept.
  async drain(keep, spent, mark) {
    this.before = credits;
    this.purse = spent || !mark ? keep : 1; // a second spot's bet is refused by the first one's: what stays is the 1 beside it
    this.mark = mark;
    this.drained = { stake: cents(credits - spent - keep), roundId: crypto.randomUUID() };
    await call("POST", "/ledger/bet", token, { amount: this.drained.stake, newRound: true, requestId: crypto.randomUUID(), roundId: this.drained.roundId });
  }
  async undrain() {
    if (!this.drained) return this.wrong("no refused bet came up", { refusal: this.refusal() });
    const entries = await rowsOf(`select Id, Kind, Amount, Credits from LedgerEntries where Id > ${lastEntry} and PlayerId = (select PlayerId from Players p join AspNetUsers u on u.Id = p.UserId where u.UserName = '${userName}') order by Id`);
    if (entries.length) this.chain(entries, credits);
    ({ credits } = await call("POST", "/ledger/settle", token, { payout: this.drained.stake, requestId: crypto.randomUUID(), roundId: this.drained.roundId }));
    [{ Id: lastEntry }] = await rowsOf("select max(Id) Id from LedgerEntries");
    this.drained = null;
    if (this.refusal() === "opening") {
      this.next = this.round + 1;
      this.scenes = this.sceneSet();
      await this.page.evaluate((next) => sessionStorage.setItem("mock.next", next), JSON.stringify(dealOf(this.scenes, this.rules)));
      await this.reload();
    }
  }
  refusedNotice(look) {
    const words = { double: "of your stake; that hand plays for less.", split: "of your stake; that hand plays for less.", insurance: "insurance bet; the hand is not insured.", spot: "bet on spot 2; it plays for nothing." }[this.refusal()];
    if (this.refusal() === "spot") saw("refused spots");
    if (!look.notice?.endsWith(words)) this.wrong("the notice of a refused bet", { app: look.notice, judge: words });
  }

  // ---- out of money ----

  async broke() {
    const look = await this.until("bet");
    this.check("the balance once broke", [look.balance, look.note], [0, "Out of credits. Your balance is $0."]);
    if (this.spec.auto) this.check("auto deal once broke", [look.notice, look.paused], ["Not enough credits to rebet $25: auto deal paused", true]);
    saw("broke");
    if (MOCK_TOPUP_CODE && this.round === this.spec.rounds - 1) {
      for (let tap = 0; tap < 7; tap++) await this.page.locator(".bal").click();
      await this.page.getByRole("dialog").locator("input").fill(MOCK_TOPUP_CODE);
      await this.page.getByRole("dialog").locator("input").press("Enter");
      await this.page.waitForFunction(() => window.mockLook().balance === 10_000);
      saw("top-ups");
      this.chain(await rowsOf(`select Id, Kind, Amount, Credits from LedgerEntries where Id > ${lastEntry} and PlayerId = (select PlayerId from Players p join AspNetUsers u on u.Id = p.UserId where u.UserName = '${userName}') order by Id`), credits);
      this.check("the balance after a top-up", credits, 10_000);
    }
  }

  async run(browser) {
    const { spec } = this;
    if (spec.kind === "broke") await setAside(25);
    await this.open(browser);
    for (let n = 0; n < spec.rounds; n++) {
      await this.play(n);
      if (spec.kind === "broke") {
        await putBack();
        if (n === spec.rounds - 1) break;
        await setAside(25);
        this.leaving = true;
        await this.reload();
      }
      if (played.length >= (this.constructor.tested ?? 0) + TEST_EVERY && !spec.auto && spec.kind !== "broke") await this.analytics();
    }
    if (ONLY) await this.analytics();
    this.leaving = true;
    await this.context.close();
  }

  // ---- the stats endpoint, the Overview and the History against this script's own rounds ----

  async analytics() {
    Table.tested = played.length;
    const { page } = this;
    await this.until("bet");
    const sum = (rows, key) => cents(rows.reduce((total, r) => total + r[key], 0));
    let streak = 0;
    const best = played.filter((r) => r.net !== 0).reduce((top, r) => Math.max(top, streak = r.net > 0 ? streak + 1 : 0), 0);
    const missed = played.filter((r) => r.misses);
    const ups = [...new Set(played.map((r) => r.up))].sort((a, b) => a - b).map((up) => { const rows = played.filter((r) => r.up === up); return { up, rounds: rows.length, stake: sum(rows, "stake"), net: sum(rows, "net") }; });
    const judge = { rounds: played.length, ...Object.fromEntries(["hands", "wins", "losses", "pushes", "blackjacks", "stake", "net", "decisions", "misses"].map((k) => [k, sum(played, k)])),
      biggestWin: Math.max(0, ...played.map((r) => r.net)), biggestLoss: Math.max(0, ...played.map((r) => -r.net)), bestStreak: best, mistakeCost: sum(missed.filter((r) => r.cost !== null), "cost"), mistakeCostRounds: missed.filter((r) => r.cost !== null).length, missRounds: missed.length, dealer: ups };
    const { daily, ...stats } = await call("GET", "/player/me/rounds/stats", token);
    this.check("the stats endpoint", stats, judge);
    this.check("the days add up", [sum(daily, "rounds"), sum(daily, "net")], [judge.rounds, judge.net]);
    const preset = await call("GET", `/player/me/rounds/stats?preset=${encodeURIComponent(this.spec.preset)}`, token);
    const those = played.filter((r) => r.preset === this.spec.preset);
    this.check("the stats of one rules preset", [preset.rounds, preset.net], [those.length, sum(those, "net")]);

    await page.getByRole("button", { name: "Menu" }).click();
    await page.getByRole("button", { name: "Analytics" }).click();
    const open = async (name) => { const head = page.getByRole("button", { name: new RegExp(`^${name}`) }); if (await head.getAttribute("aria-expanded") !== "true") await head.click(); };
    const tiles = async () => {
      await open("Overview");
      await page.locator(".tile").first().waitFor();
      return Object.fromEntries(await page.locator(".tile").evaluateAll((list) => list.map((t) => [t.querySelector("dt").textContent, [...t.querySelector("dd").childNodes].filter((n) => n.nodeName !== "SMALL").map((n) => n.textContent).join("").trim()])));
    };
    const rates = ups.filter((u) => u.stake > 0).map((u) => ({ ...u, rate: u.net / u.stake }));
    const card = (rate) => rates.filter((r) => r.rate === rate).map((r) => (r.up === 11 ? "Ace" : r.up)).join(", ");
    const shown = await tiles();
    this.check("the Overview", Object.fromEntries(Object.keys(shown).filter((k) => k !== "What mistakes cost").map((k) => [k, shown[k].replace("−", "-")])), {
      Net: plus(judge.net), Rounds: String(judge.rounds), Hands: String(judge.hands), Accuracy: `${share(judge.decisions - judge.misses, judge.decisions)}%`, "Total bet": $(judge.stake), "Average bet": $(cents(judge.stake / judge.rounds)),
      "Return per $100 bet": $(cents((100 * (judge.stake + judge.net)) / judge.stake)), "Best winning streak": `${best} round${best === 1 ? "" : "s"}`, "Biggest win": plus(judge.biggestWin), "Biggest loss": plus(-judge.biggestLoss),
      "Best dealer card": card(Math.max(...rates.map((r) => r.rate))), "Worst dealer card": card(Math.min(...rates.map((r) => r.rate))) });
    // the Session range: this sign-in's rounds alone
    if (this.session.rounds) {
      await page.getByLabel("Range").selectOption("session");
      await page.waitForFunction((n) => [...document.querySelectorAll(".tile")].some((t) => t.textContent === `Rounds${n}`), this.session.rounds, { timeout: 5000 })
        .catch(async () => this.wrong("the Session range", { app: await tiles(), judge: this.session }));
      this.check("the Session range's net", (await tiles()).Net.replace("−", "-"), plus(this.session.net));
      await page.getByLabel("Range").selectOption("all");
    }
    await open("History");
    for (let pages = 0; pages < 4; pages++) {
      const rows = await page.locator(".rnd-h").count().then(async (n) => { if (!n) await page.locator(".rnd-h").first().waitFor(); return n; });
      await page.waitForFunction(() => !document.querySelector('.btn.more[aria-disabled="true"]'));
      const more = page.getByRole("button", { name: "Load more" });
      if (!(await more.count())) break;
      await more.click();
      await page.waitForFunction((n) => document.querySelectorAll(".rnd-h").length > n, rows);
    }
    const history = await page.locator(".rnd-h").evaluateAll((list) => list.map((r) => [r.querySelector(".rnd-cards").textContent, r.children[1].textContent.replace("−", "-")]));
    this.check("the History", history, played.toReversed().slice(0, history.length).map((r) => [r.cards.replaceAll(/ (?=vs)/g, " "), plus(r.net)]).map(([cards, net], i) => [this.unsuit(history[i]?.[0]) === cards ? history[i][0] : cards, net]));
    saw("looks at Analytics");
    await page.getByRole("button", { name: /^(Back|Table)/ }).first().click();
    await this.until("bet");
    this.last = null; // back at the table nothing is placed
  }
  unsuit(text = "") { return text.replace(/[♥♦♣♠]/g, ""); }
}

// Money moved out of the player's reach (a round left open from here) and back.
let aside = null;
async function setAside(leave) {
  const { credits: now } = await call("GET", "/player/me", token);
  aside = { stake: cents(now - leave), roundId: crypto.randomUUID() };
  ({ credits } = await call("POST", "/ledger/bet", token, { amount: aside.stake, newRound: true, requestId: crypto.randomUUID(), roundId: aside.roundId }));
  [{ Id: lastEntry }] = await rowsOf("select max(Id) Id from LedgerEntries");
}
async function putBack() {
  ({ credits } = await call("POST", "/ledger/settle", token, { payout: aside.stake, requestId: crypto.randomUUID(), roundId: aside.roundId }));
  [{ Id: lastEntry }] = await rowsOf("select max(Id) Id from LedgerEntries");
  aside = null;
}

const started = Date.now();
({ accessToken: token } = await call("POST", "/auth/register", null, { userName, email: `${userName}@mock.test`, password, firstName: "Mock", lastName: "Rounds" }));
({ credits } = await call("GET", "/player/me", token));
// a bankroll that lasts the run (a new player has 1,000): play money in a throwaway database
await sql(`update Players set Credits = 20000 where UserId = (select Id from AspNetUsers where UserName = '${userName}')`);
credits = 20_000;
for (const preset of NAMES) {
  for (const [name, countRules] of [["own", [...OWN_RULES.map((r) => r.join("")), `insg${OWN_INSURANCE}I`].join(",")], ["ownNoRules", ""]]) {
    const id = crypto.randomUUID();
    own.strategies[`${name} ${preset}`] = { id };
    await call("PUT", `/player/me/strategies/${id}`, token, { name: `${name} ${preset}`, chart: chartText(ownChart(preset)), deviations: true, betRamp: `25:${OWN_RAMP.map((n) => n / 25).join(",")}`, countRules });
  }
}
for (const [name, { api }] of Object.entries(ownPlans)) {
  own.plans[name] = { id: crypto.randomUUID() };
  await call("PUT", `/player/me/betting-strategies/${own.plans[name].id}`, token, { name, ...api });
}

const browser = await chromium.launch({ headless: arg("headed") === undefined });
for (const [index, spec] of SESSIONS.entries()) {
  if (ONLY && !ONLY.includes(index)) continue;
  const before = played.length;
  const at = Date.now();
  const table = new Table(index, spec);
  try {
    await table.run(browser);
  } catch (err) {
    table.wrong("the session stopped", { error: err.message, at: err.stack?.split("\n")[1]?.trim() });
    await table.context?.close().catch(() => {});
    if (aside) await putBack();
    if (table.drained) await table.undrain().catch(() => {});
    ({ credits } = await call("GET", "/player/me", token));
    [{ Id: lastEntry }] = await rowsOf("select max(Id) Id from LedgerEntries");
  }
  const n = played.length - before;
  for (const [key, value] of Object.entries({ preset: spec.preset, help: spec.help, spots: spec.spots, strategy: spec.strategy, betting: spec.betting, auto: spec.auto, odds: spec.odds, animations: spec.motion })) (spread[key] ??= {})[value] = (spread[key][value] ?? 0) + n;
  console.log(`session ${index}: ${n} rounds in ${((Date.now() - at) / 1000).toFixed(1)} s, ${problems.length} problems so far`);
}
await browser.close();
delete spread.rounds;
console.log(JSON.stringify({ player: userName, seed: SEED, rounds: played.length, minutes: Number(((Date.now() - started) / 60_000).toFixed(1)), problems: problems.length, spread, seen }, null, 2));
process.exitCode = problems.length ? 1 : 0;
