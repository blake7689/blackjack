// Bad answers, reloads and second tabs in the real app against the real API (#238). Run by hand, never in CI: `node scripts/mock-faults.mjs [--only=double] [--headed]`
// (`--only`: the checks whose name contains it). Set-up as for mock-rounds.mjs, but build or start the app with VITE_API_URL=http://localhost:5267/api: that port is
// this script's own proxy, which passes everything on to MOCK_API and spoils the one ledger call a check is about. So the browser's own network code is tested too.
// After every check: the balance on screen = the server's = the sum of the ledger, each round settled exactly once with the right stakes, and the next round plays.
import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { chromium } from "@playwright/test";
import { inPage } from "./mock-page.mjs";

const { MOCK_API: API = "http://localhost:5266/api", MOCK_APP: APP = "http://localhost:5273", MOCK_PROXY_PORT = "5267", MOCK_SQL: SQL_SERVER = "localhost", MOCK_DB: DB = "BlackJackDB_final_test", MOCK_TOPUP_CODE } = process.env;
if (!DB.endsWith("_final_test")) throw new Error("MOCK_DB must be a throwaway database whose name ends in _final_test");
if (![API, APP].every((url) => ["localhost", "127.0.0.1"].includes(new URL(url).hostname))) throw new Error("local servers only");
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}`))?.split("=")[1] ?? (process.argv.includes(`--${name}`) ? "" : undefined);
const AT_ONCE = 8;

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const until = async (what, test, ms = 20_000) => { for (const end = Date.now() + ms; ;) { const got = await test(); if (got) return got; if (Date.now() > end) throw new Error(`timed out: ${what}`); await wait(40); } };
const cents = (n) => Math.round(n * 100) / 100;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- the proxy ----

const byName = new Map(); // user name -> its Player here
const byToken = new Map();
// A fault: { on(op, body), answer(n, started) }; `answer` says what happens to the nth such call: undefined = passed on, or
//   { status, cors, retryAfter } not passed on   { hold } passed on after that many ms   { then: "slow" | "drop" | "cut" | 500, ms } passed on, then its answer spoiled
const proxy = createServer(async (req, res) => {
  const body = await new Promise((resolve) => { const parts = []; req.on("data", (d) => parts.push(d)); req.on("end", () => resolve(Buffer.concat(parts))); });
  const token = req.headers.authorization?.slice(7);
  const json = body.length ? JSON.parse(body) : null;
  const login = req.url === "/api/auth/login" && req.method === "POST";
  const player = login ? byName.get(json.usernameOrEmail) : byToken.get(token);
  const op = req.method === "POST" && /\/ledger\/(\w+)$/.exec(req.url)?.[1];
  const fault = op && player?.fault?.on(op, json) ? player.fault : null;
  if (op) player?.calls.push({ op, ...json });
  const cors = { "access-control-allow-origin": APP, "access-control-expose-headers": "Retry-After" };
  let act;
  if (fault) {
    fault.started ??= Date.now();
    fault.seen = (fault.seen ?? 0) + 1;
    act = fault.answer(fault.seen - 1, fault.started);
  }
  if (act?.status) {
    const html = act.cors === false; // a gateway in front of the API: no CORS header, a page instead of JSON
    res.writeHead(act.status, { ...(!html && cors), "content-type": html ? "text/html" : "application/json", ...(act.retryAfter && { "retry-after": act.retryAfter }) });
    return res.end(html ? "<html><body>Service unavailable</body></html>" : JSON.stringify({ status: act.status, message: act.message ?? "Made up by the test proxy." }));
  }
  if (act?.hold > 0) await wait(act.hold);
  const { host: _host, connection: _connection, "content-length": _length, "accept-encoding": _encoding, ...headers } = req.headers;
  let answer;
  try {
    answer = await fetch(`${API.slice(0, -4)}${req.url}`, { method: req.method, headers: { ...headers, ...(login && { origin: APP }) }, body: body.length ? body : undefined, redirect: "manual" });
  } catch { return req.socket.destroy(); } // the API itself is down
  const text = Buffer.from(await answer.arrayBuffer());
  if (login && answer.ok) byToken.set(JSON.parse(text).accessToken, player);
  if (fault) fault.applied = (fault.applied ?? 0) + (answer.ok ? 1 : 0);
  const out = Object.fromEntries([...answer.headers].filter(([k]) => !["transfer-encoding", "content-encoding", "connection", "content-length"].includes(k)));
  if (act?.then === "slow") await wait(act.ms);
  if (act?.then === "drop") return req.socket.destroy();
  if (act?.then === 500) { res.writeHead(500, { ...cors, "content-type": "application/json" }); return res.end('{"status":500,"message":"Made up by the test proxy."}'); }
  res.writeHead(answer.status, answer.status === 204 ? out : { ...out, "content-length": text.length });
  if (act?.then === "cut") { res.write(text.subarray(0, text.length >> 1)); return setTimeout(() => req.socket.destroy(), 50); }
  res.end(text);
});

// ---- the server ----

const call = async (method, path, token, body) => {
  const res = await fetch(`${API}${path}`, { method, headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
};
const rowsOf = (query) => new Promise((resolve, reject) => {
  execFile("sqlcmd", ["-S", SQL_SERVER, "-E", "-C", "-d", DB, "-b", "-y", "0", "-Q", `set nocount on; select isnull((${query} for json path), '[]')`], { maxBuffer: 1e8 }, (err, out) => (err ? reject(new Error(`${err.message} ${out}`)) : resolve(JSON.parse(out.replace(/\r?\n/g, "")))));
});

// ---- a player and a tab ----

// Vegas, one spot, $25: the ranks on top of the shoe, the moves, and the ledger rows they must give (dealt: spot, up, spot, hole, draws).
const DEALS = {
  win: { cards: ["10", "6", "10", "10", "10"], moves: ["Stand"], rows: [["bet", 25], ["settle", 50]] },
  double: { cards: ["6", "6", "5", "10", "10", "10"], moves: ["Double"], rows: [["bet", 25], ["bet", 25], ["settle", 100]] },
  split: { cards: ["8", "6", "8", "10", "10", "10", "10"], moves: ["Split", "Stand", "Stand"], rows: [["bet", 25], ["bet", 25], ["settle", 100]] },
  insurance: { cards: ["10", "ace", "9", "king"], moves: ["Insurance $12.50"], rows: [["bet", 25], ["bet", 12.5], ["settle", 37.5]] },
  insuredSplit: { cards: ["8", "ace", "8", "7", "10", "10", "10"], moves: ["Insurance $12.50", "Split", "Stand", "Stand"], rows: [["bet", 25], ["bet", 12.5], ["bet", 25], ["settle", 0]] }, // 18 and 18 against a soft 18 that hits a ten: 18
  loss: { cards: ["10", "10", "7", "10"], moves: ["Stand"], rows: [["bet", 25], ["settle", 0]] },
};
DEALS.insuredSplit.rows[3][1] = 50; // two pushes

let made = 0;
class Player {
  constructor() {
    this.name = `fault${Date.now()}${made++}`;
    this.password = crypto.randomUUID();
    this.calls = [];
    this.want = []; // the ledger rows of each round, in the order they opened
    byName.set(this.name, this);
  }

  async open(settings = {}) {
    ({ accessToken: this.token } = await call("POST", "/auth/register", null, { userName: this.name, email: `${this.name}@mock.test`, password: this.password, firstName: "Fault", lastName: "Check" }));
    await call("PUT", "/player/me/settings", this.token, { v: 5, playTimeout: 100, tableMessages: "all", currency: "USD", chipValues: "5,25,100", ...settings });
    return this;
  }
  // Leaves `keep` of the credits: the rest is staked on a round nobody plays.
  async setAside(keep) {
    const { credits } = await call("GET", "/player/me", this.token);
    await call("POST", "/ledger/bet", this.token, { amount: credits - keep, newRound: true, requestId: crypto.randomUUID(), roundId: crypto.randomUUID() });
    this.want.push([["bet", credits - keep]]);
  }

  async ledger() { return rowsOf(`select e.Id, Kind, Amount, lower(e.RoundId) RoundId, e.Credits, e.OpenStake from LedgerEntries e join Players p on p.PlayerId=e.PlayerId join AspNetUsers u on u.Id=p.UserId where u.UserName='${this.name}' order by e.Id`); }
  async history() { return rowsOf(`select r.Stake, r.Payout from Rounds r join Players p on p.PlayerId=r.PlayerId join AspNetUsers u on u.Id=p.UserId where u.UserName='${this.name}' order by r.Id`); }
  async settled(n) { return until(`${n} settles`, async () => (await this.ledger()).filter((e) => e.Kind === "settle").length >= n, 90_000); }

  // The books: every round's rows as wanted (so one settle each), the balances a chain from 1,000, one history row a settle, and every tab in `tabs` showing the server's.
  async books(tabs, credits = this.token && undefined) {
    const list = await this.ledger();
    const rounds = Object.values(Object.groupBy(list, (e) => e.RoundId ?? e.Kind)).map((r) => r.map((e) => [e.Kind, e.Amount]));
    const wrong = [];
    if (!same(rounds, this.want)) wrong.push({ ledger: rounds, wanted: this.want });
    let sum = 1000;
    for (const e of list) { sum = cents(sum + (e.Kind === "bet" ? -e.Amount : e.Amount)); if (e.Credits !== sum) wrong.push({ entry: e, sum }); }
    const [{ Credits: server }] = await rowsOf(`select p.Credits from Players p join AspNetUsers u on u.Id=p.UserId where u.UserName='${this.name}'`);
    if (server !== sum) wrong.push({ server, sum });
    const settles = list.filter((e) => e.Kind === "settle");
    const history = await this.history();
    if (history.length !== settles.length || cents(history.reduce((s, r) => s + r.Payout, 0)) !== cents(settles.reduce((s, e) => s + e.Amount, 0))) wrong.push({ history, settles: settles.length });
    for (const [i, tab] of tabs.entries()) {
      const shown = await until("the balance", async () => { const { balance } = await tab.look(); return balance === (credits ?? server) && { balance }; }, 5000).catch(() => null);
      if (!shown) wrong.push({ tab: i, shown: (await tab.look()).balance, server });
    }
    return wrong;
  }
}

class Tab {
  constructor(player, page) { Object.assign(this, { player, page, dialogs: [] }); }

  static async open(player, browser, deal, context) {
    context ??= await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" });
    const tab = new Tab(player, await context.newPage());
    const { page } = tab;
    page.setDefaultTimeout(60_000);
    page.on("dialog", (d) => { tab.dialogs.push(d.type()); d.accept().catch(() => {}); });
    page.on("pageerror", (e) => { tab.error = e.message; });
    await page.addInitScript(inPage, { seed: 5, decks: 6, stacked: true });
    await page.addInitScript((next) => { if (!sessionStorage.getItem("mock.next")) sessionStorage.setItem("mock.next", next); }, JSON.stringify(DEALS[deal].cards));
    await page.goto(`${APP}/login`);
    await tab.signIn();
    return tab;
  }
  async signIn(password = this.player.password) {
    await this.page.getByPlaceholder("Username or Email").fill(this.player.name);
    await this.page.getByPlaceholder("Password").fill(password);
    await this.page.getByRole("button", { name: "Log in", exact: true }).click();
    await this.at("bet");
  }
  look() { return this.page.evaluate(() => window.mockLook?.() ?? {}); }
  async at(...kinds) { return (await this.page.waitForFunction((wanted) => { const look = window.mockLook?.(); return wanted.includes(look?.at) && look; }, kinds, { polling: "raf", timeout: 90_000 })).jsonValue(); }
  key(label) { return this.page.locator('.dock button.key:not([aria-disabled="true"])', { has: this.page.locator("span", { hasText: new RegExp(`^${label.replace(/[$.]/g, "\\$&")}$`) }) }); }
  press(label) { return this.key(label).click(); }
  // The next shoe (the one built when this round ends) starts with these cards.
  next(deal) { return this.page.evaluate((cards) => sessionStorage.setItem("mock.next", cards), JSON.stringify(DEALS[deal].cards)); }
  async bet() {
    await this.at("bet");
    await this.page.locator('.rack [data-chip="25"]').click();
    await this.page.locator("button.spot").first().click();
  }
  async deal() { await this.bet(); await this.press("Deal"); }
  // Plays a whole round; `before(move)` runs before each press.
  async round(deal, before = () => {}, then = "win") {
    await this.bet();
    await this.next(then);
    await before("Deal");
    await this.press("Deal");
    for (const move of DEALS[deal].moves) { await this.key(move).waitFor({ timeout: 90_000 }); await before(move); await this.press(move); }
    return this.at("results");
  }
  async more(deal = "win") {
    if ((await this.look()).at === "results") await this.press("Next hand");
    this.player.want.push(DEALS[deal].rows);
    await this.round(deal);
    await until("the settle", async () => (await this.player.ledger()).at(-1).Kind === "settle");
  }
}

// ---- the checks ----

const checks = {};

// Part 1: each fault on each kind of ledger call.
const always = (n, act) => (i) => (i < n ? act : undefined);
const FAULTS = {
  "an answer 12 s late": always(1, { then: "slow", ms: 12_000 }),
  "nothing answered for 40 s": (_, started) => ({ hold: started + 40_000 - Date.now() }),
  "two answers dropped after it was applied": always(2, { then: "drop" }),
  "applied, but answered 500": always(1, { then: 500 }),
  "500 three times": always(3, { status: 500 }),
  "503 from a gateway twice": always(2, { status: 503, cors: false }),
  "409 twice": always(2, { status: 409 }),
  "429 with Retry-After twice": always(2, { status: 429, retryAfter: "2" }),
  "an answer cut off half way": always(1, { then: "cut" }),
  "offline, then online": null,
};
const ON = {
  bet: { deal: "win", at: "Deal", on: (op, b) => op === "bet" && b.newRound },
  double: { deal: "double", at: "Double", on: (op, b) => op === "bet" && !b.newRound },
  split: { deal: "split", at: "Split", on: (op, b) => op === "bet" && !b.newRound },
  insurance: { deal: "insurance", at: "Insurance $12.50", on: (op, b) => op === "bet" && !b.newRound },
  settle: { deal: "win", at: "Stand", on: (op) => op === "settle" },
};
async function offline(tab, act) {
  await tab.page.context().setOffline(true);
  await act();
  await tab.page.getByText("Reconnecting").first().waitFor();
  await tab.page.context().setOffline(false);
}
for (const [name, answer] of Object.entries(FAULTS)) {
  for (const [what, { deal, at, on }] of Object.entries(ON)) {
    checks[`${what}: ${name}`] = async (browser) => {
      const player = await new Player().open();
      const tab = await Tab.open(player, browser, deal);
      const fault = player.fault = answer && { on, answer };
      player.want.push(DEALS[deal].rows);
      await tab.bet();
      await tab.next("win");
      for (const move of ["Deal", ...DEALS[deal].moves]) {
        await tab.key(move).waitFor({ timeout: 90_000 });
        if (move === at && !answer) await offline(tab, () => tab.press(move));
        else await tab.press(move);
      }
      await tab.at("results");
      await player.settled(1);
      const wrong = await player.books([tab]);
      if (answer && !fault.seen) wrong.push("the fault never came up");
      delete player.fault;
      await tab.more();
      wrong.push(...await player.books([tab]));
      return { wrong, tab, facts: { tries: fault?.seen, applied: fault?.applied } };
    };
  }
  checks[`top-up: ${name}`] = async (browser) => {
    if (!MOCK_TOPUP_CODE) return { wrong: ["MOCK_TOPUP_CODE is not set"] };
    const player = await new Player().open();
    await player.setAside(50);
    const tab = await Tab.open(player, browser, "win");
    const fault = player.fault = answer && { on: (op) => op === "topup", answer };
    for (let tap = 0; tap < 7; tap++) await tab.page.locator(".bal").click();
    const box = tab.page.getByRole("dialog");
    const send = async () => { await box.locator("input").fill(MOCK_TOPUP_CODE); await box.locator("input").press("Enter"); };
    if (answer) await send(); else await offline(tab, send);
    if (/^429/.test(name)) for (let n = 0; n < 2; n++) { await box.getByRole("alert").getByText("Too many attempts").waitFor(); await until("the lockout answer", () => fault.seen === n + 1); await send(); } // a lockout: told so, never resent by itself
    await box.waitFor({ state: "detached", timeout: 90_000 });
    player.want.push([["topup", 10_000]]);
    const wrong = await player.books([tab]);
    if (answer && !fault.seen) wrong.push("the fault never came up");
    await tab.more();
    wrong.push(...await player.books([tab]));
    return { wrong, tab, facts: { tries: fault?.seen, applied: fault?.applied } };
  };
}
// A clash that never ends is a refusal: nothing was taken, and the round goes on (or is called off) without it.
const REFUSED = { bet: [], double: [["bet", 25], ["settle", 50]], split: [["bet", 25], ["settle", 50]], insurance: [["bet", 25], ["settle", 0]], settle: [["bet", 25]] };
for (const [what, { deal, at, on }] of Object.entries(ON)) {
  checks[`${what}: 409 for ever`] = async (browser) => {
    const player = await new Player().open();
    const tab = await Tab.open(player, browser, deal);
    player.fault = { on, answer: () => ({ status: 409 }) };
    if (REFUSED[what].length) player.want.push(REFUSED[what]);
    await tab.bet();
    await tab.next("win");
    for (const move of ["Deal", ...DEALS[deal].moves]) { await tab.key(move).waitFor(); await tab.press(move); if (move === at && what === "bet") break; }
    const notice = await until("the refusal", async () => (await tab.look()).notice, 40_000);
    if (what !== "bet") await tab.at("results");
    delete player.fault;
    if (!["bet", "settle"].includes(what)) await player.settled(1);
    const wrong = await player.books([tab]);
    await tab.more();
    wrong.push(...await player.books([tab]));
    return { wrong, tab, facts: { notice } };
  };
}

// Part 2: gone in every phase. `rows`: what the server must have after it, by whether the page itself went (a reload, a closed tab) or only the table (Home) or nothing (Settings).
const lost = [["bet", 25]];
const paid = DEALS.win.rows;
const PHASES = {
  "before the deal": { go: (t) => t.bet(), rows: { page: null, home: null, away: null } },
  "at the offers": { deal: "insurance", go: async (t) => { await t.deal(); await t.at("offers"); }, rows: { page: lost, home: lost, away: lost } },
  "on your turn": { go: async (t) => { await t.deal(); await t.at("play"); }, rows: { page: lost, home: lost, away: lost } },
  "after a double's bet": { deal: "double", slow: 3000, go: async (t) => { await t.deal(); await t.at("play"); await t.press("Double"); await until("both bets", async () => (await t.player.ledger()).length === 2); },
    rows: { page: [["bet", 25], ["bet", 25]], home: [["bet", 25], ["bet", 25]], away: DEALS.double.rows } },
  "on the dealer's turn": { slow: 3000, go: async (t) => { await t.deal(); await t.at("play"); await t.press("Stand"); }, rows: { page: lost, home: lost, away: paid } },
  "at the results, not paid yet": { slow: 5000, go: async (t) => { await t.deal(); await t.at("play"); await t.press("Stand"); await t.page.locator(".verdict").waitFor(); }, rows: { page: lost, home: paid, away: paid } },
  "at the results, paid": { go: async (t) => { await t.deal(); await t.at("play"); await t.press("Stand"); await t.at("results"); await t.player.settled(1); }, rows: { page: paid, home: paid, away: paid } },
  "after the round": { go: async (t) => { await t.round("win"); await t.press("Next hand"); await t.at("bet"); }, rows: { page: paid, home: paid, away: paid } },
};
const menu = async (page, item) => { await page.getByRole("button", { name: "Menu" }).click(); await page.getByRole("button", { name: item, exact: true }).click(); };
// `.settings-screen`, not a name: the felt has a "Table rules" button too, and going on before the table is gone makes the next chip tap a double tap
const back = (t) => t.page.getByRole("button", { name: "Table", exact: true }).first().click();
const LEAVE = {
  "a reload": { kind: "page", go: (t) => t.page.reload() },
  "the tab closed, signed in again": { kind: "page", go: async (t) => { const context = t.page.context(); await t.page.close({ runBeforeUnload: true }); t.page = (await Tab.open(t.player, null, "win", context)).page; } },
  Home: { kind: "home", go: async (t) => { await menu(t.page, "Home"); const ask = t.page.getByRole("button", { name: "Leave", exact: true }); const play = t.page.getByRole("link", { name: "Play", exact: true }); await ask.or(play).first().waitFor(); if (await ask.count()) await ask.click(); await play.click(); } },
  "Settings and back": { kind: "away", go: async (t) => { await t.page.getByRole("button", { name: "Settings", exact: true }).click(); await t.page.locator(".settings-screen").waitFor(); await wait(1500); await back(t); } },
  "Analytics and back": { kind: "away", go: async (t) => { await menu(t.page, "Analytics"); await t.page.getByRole("button", { name: /^Overview/ }).waitFor(); await wait(1500); await back(t); } },
  "the browser's Back and Forward": { kind: "away", go: async (t) => { await t.page.getByRole("button", { name: "Settings", exact: true }).click(); await t.page.locator(".settings-screen").waitFor(); await t.page.goBack(); } },
};
for (const [phase, { deal = "win", slow, go, rows }] of Object.entries(PHASES)) {
  for (const [how, leave] of Object.entries(LEAVE)) {
    checks[`${how}: ${phase}`] = async (browser) => {
      const player = await new Player().open({ ...(slow && { playTimeout: slow }) });
      const tab = await Tab.open(player, browser, deal);
      await go(tab);
      if (deal !== "win" || leave.kind !== "away") await tab.next("win");
      const asked = tab.dialogs.length;
      await leave.go(tab);
      const want = rows[leave.kind];
      if (want) player.want.push([...want]);
      const wrong = [];
      if (leave.kind === "away" && want === lost) { // the hand is still there: play it out
        for (const move of phase === "at the offers" ? ["No thanks"] : ["Stand"]) await tab.press(move);
        await tab.at("results");
        player.want[0] = phase === "at the offers" ? [["bet", 25], ["settle", 0]] : [...paid];
      }
      const look = await tab.at("bet", "results");
      if (want?.at(-1)[0] === "settle" || leave.kind === "away" && want) await player.settled(1);
      if (phase === "before the deal" && leave.kind === "away") { if (look.seats[0].bet !== 25) wrong.push({ bet: look.seats[0].bet }); await tab.page.getByRole("button", { name: "Clear" }).click(); }
      wrong.push(...await player.books([tab]));
      await tab.more();
      wrong.push(...await player.books([tab]));
      return { wrong, tab, facts: { warned: tab.dialogs.length > asked || undefined } };
    };
  }
}
// A reload while a payout is unanswered (#260): the page warns, keeps it, and after the reload sends the very same settle, so it is paid, once.
for (const [name, answer, applied] of [
  ["a reload while a payout is reconnecting", () => ({ status: 503, cors: false }), false], // the server never saw it
  ["a reload after a payout's answer was lost", () => ({ then: "drop" }), true], // the server has it: the re-send is a replay
]) {
  checks[name] = async (browser) => {
    const player = await new Player().open();
    const tab = await Tab.open(player, browser, "win");
    const fault = player.fault = { on: ON.settle.on, answer };
    player.want.push(paid);
    await tab.round("win").catch(() => {});
    await tab.page.getByText("Reconnecting").first().waitFor();
    if (applied) await player.settled(1);
    const sent = player.calls.length;
    await tab.page.reload();
    delete player.fault;
    await until("the settle sent again", () => player.calls.slice(sent).some((c) => c.op === "settle"), 60_000);
    await player.settled(1);
    await tab.at("bet");
    const wrong = await player.books([tab]);
    const ids = new Set(player.calls.filter((c) => c.op === "settle").map((c) => c.requestId));
    if (ids.size !== 1) wrong.push({ requestIds: [...ids] });
    if (!fault.seen) wrong.push("the fault never came up");
    if (!tab.dialogs.includes("beforeunload")) wrong.push("no warning before the reload");
    await tab.more();
    wrong.push(...await player.books([tab]));
    return { wrong, tab, facts: { tries: fault.seen, applied: fault.applied } };
  };
}

// Part 3: two tabs, one account. Both open a round, then settle in either order.
for (const [a, b] of [["double", "split"], ["split", "double"], ["win", "loss"], ["insuredSplit", "double"], ["double", "double"]]) {
  for (const order of ["first tab first", "second tab first"]) {
    checks[`two tabs, ${a} and ${b}, ${order}`] = async (browser) => {
      const player = await new Player().open();
      const tabs = [await Tab.open(player, browser, a), await Tab.open(player, browser, b)];
      const deals = [a, b];
      const steps = tabs.map((t, i) => ["Deal", ...DEALS[deals[i]].moves].map((move) => async () => { if (move === "Deal") { await t.bet(); await t.next("win"); } await t.key(move).waitFor(); await t.press(move); }));
      for (const i of [0, 1]) { await steps[i].shift()(); await tabs[i].at("play", "offers"); player.want.push(DEALS[deals[i]].rows); }
      // the added stakes interleaved, the last move of each held back
      while (steps.some((s) => s.length > 1)) for (const s of steps) if (s.length > 1) await s.shift()();
      for (const i of order === "first tab first" ? [0, 1] : [1, 0]) { await steps[i].shift()(); await tabs[i].at("results"); await player.settled(order === "first tab first" ? i + 1 : 2 - i); }
      const wrong = await player.books([tabs[order === "first tab first" ? 1 : 0]]);
      for (const t of tabs) { await t.more(); wrong.push(...await player.books([t])); } // the other tab catches up with its next answer
      return { wrong, tab: tabs[0] };
    };
  }
}

// Part 4: the token gone in the middle of a round.
const REVOKE = {
  "the password changed elsewhere": async (t) => { const next = crypto.randomUUID(); await call("PUT", "/player/me/password", t.player.token, { currentPassword: t.player.password, newPassword: next }); t.player.password = next; ({ accessToken: t.player.token } = await call("POST", "/auth/login", null, { usernameOrEmail: t.player.name, password: next })); },
  "the token removed from the browser": (t) => t.page.evaluate(() => sessionStorage.removeItem("bj.token")),
};
for (const [how, revoke] of Object.entries(REVOKE)) {
  // After Stand the round is decided: its settle gets the 401, is kept over the page load (#260) and paid at the next sign-in. The others stay lost.
  for (const [move, deal, rows] of [["Double", "double", lost], ["Stand", "win", paid], ["Split", "split", lost], ["Deal", "win", null]]) {
    checks[`${how}, then ${move}`] = async (browser) => {
      const player = await new Player().open();
      const tab = await Tab.open(player, browser, deal);
      if (move === "Deal") await tab.bet(); else { await tab.deal(); await tab.at("play"); await until("the bet", async () => (await player.ledger()).length === 1); }
      await revoke(tab);
      await tab.next("win");
      await tab.press(move);
      if (rows) player.want.push(rows);
      const told = await tab.page.getByText("You were signed out.").first().waitFor({ timeout: 8000 }).then(() => tab.page.getByText("You were signed out.").first().textContent(), () => null);
      const wrong = [];
      if (!told) { await wait(3000); wrong.push({ "not told": (await tab.look()), url: tab.page.url() }); }
      await tab.page.goto(`${APP}/login`);
      if (await tab.page.getByPlaceholder("Password").waitFor({ timeout: 8000 }).then(() => true, () => false)) await tab.signIn();
      if (rows === paid) await player.settled(1);
      wrong.push(...await player.books([tab]));
      await tab.more();
      wrong.push(...await player.books([tab]));
      return { wrong, tab, facts: { told } };
    };
  }
}

// ---- the run ----

await new Promise((resolve) => { proxy.listen(Number(MOCK_PROXY_PORT), "localhost", resolve); });
const browser = await chromium.launch({ headless: arg("headed") === undefined });
const only = arg("only");
const list = Object.entries(checks).filter(([name]) => !only || name.includes(only));
const started = Date.now();
let bad = 0;
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (let next; (next = list.shift());) {
    const [name, run] = next;
    const at = Date.now();
    let result;
    try { result = await run(browser); } catch (err) { result = { wrong: [`stopped: ${err.message.split("\n")[0]}`, err.stack.split("\n").filter((l) => l.includes("mock-faults")).slice(0, 3).join(" < ").trim()] }; }
    if (result.tab?.error) result.wrong.push({ pageerror: result.tab.error });
    if (result.wrong.length) bad += 1;
    console.log(`${result.wrong.length ? "FAIL" : "ok  "} ${name} (${((Date.now() - at) / 1000).toFixed(0)} s) ${JSON.stringify(result.facts ?? {})}${result.wrong.length ? `\n       ${result.wrong.map((w) => JSON.stringify(w)).join("\n       ")}` : ""}`);
    await result.tab?.page.context().close().catch(() => {});
  }
}));
await browser.close();
proxy.close();
proxy.closeAllConnections();
console.log(`${bad} failed, ${((Date.now() - started) / 60_000).toFixed(1)} minutes`);
process.exitCode = bad ? 1 : 0;
